/**
 * Audit H: property tests on the split and payout services against real Postgres.
 *
 *   H1/H2  the admin USDT income declaration books shares that, with the company remainder, add
 *          up to the income to the cent, none negative (`declareUsdtProjectIncome`).
 *   H3     the two ways to settle one payout request leave the same money state: the per-row
 *          `confirmPayout` and the request cascade `manualConfirmPayout` (which shares
 *          `applyPayoutPaidCascade` with the on-chain `payPayoutRequest`).
 *   H4     an amount edit followed by its reversal restores the money state
 *          (`getEditCascadePreview` + `adminUpdateTransaction`, a fresh preview token each time).
 *
 * Every generated case seeds and cleans inside the property body: Vitest hooks run per `it`, not
 * per case. Fixed seed and few runs (each case is several transactions); fast-check prints the
 * seed and path of a failure. Scratch database only:
 *   DATABASE_URL=postgresql://…/<scratch> pnpm --filter @crm/api exec vitest run \
 *     src/finance/finance-split.property.integration.spec.ts
 */
import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, or } from 'drizzle-orm'
import { Pool } from 'pg'
import fc from 'fast-check'
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import {
  createUsdtIncomeSchema,
  kyivDayOf,
  MAX_TRANSACTION_AMOUNT,
  MONEY_SCALE,
  updateProjectSchema,
  type SessionUser,
} from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import {
  payoutRequests,
  pendingObligations,
  projects,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { outcomeOf } from './__test-helpers__/real-locks'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import type { NbuCurrencyService } from './nbu-currency.service'
import { PendingSettlementService } from './pending-settlement.service'
import { withPeriodMonth } from './period-month.util'
import { resolveTransactionDate } from './transaction-date.util'
import type { TransactionsService } from './transactions.service'

const SEED = 20_261_223
const CENT_MINOR = MONEY_SCALE / 100
const MAX_MINOR = MAX_TRANSACTION_AMOUNT * MONEY_SCALE
const CASE_TIMEOUT = 120_000

const persona = (n: number, role: SessionUser['role']): SessionUser => ({
  id: `a0d1a000-0000-4000-aa00-00000000000${n}`,
  email: `audit-h-${n}@test.spec`,
  displayName: `Audit H ${n}`,
  avatarUrl: null,
  role,
  seniorSharePercent: role === 'SENIOR' ? 26 : 0,
  legalFullName: null,
  locale: 'uk',
})
const ADMIN = persona(1, 'ADMIN')
const SENIOR = persona(2, 'SENIOR')
const DROP = persona(3, 'DROP')
const ALL = [ADMIN, SENIOR, DROP]
const USER_IDS = ALL.map((u) => u.id)
const WALLET = '0xa0d1a0d1a0d1a0d1a0d1a0d1a0d1a0d1a0d1a0d1'

const SENIOR_PROJECT = 'a0d1a000-0000-4000-bb00-000000000001'
const DROP_PROJECT = 'a0d1a000-0000-4000-bb00-000000000002'
const PROJECT_IDS = [SENIOR_PROJECT, DROP_PROJECT]

/** Who bundles the income into a payout request, and on which project (as in the #1696 parity spec). */
const FIXTURES = {
  senior: { payer: SENIOR, type: 'SENIOR_INCOME', projectId: SENIOR_PROJECT },
  drop: { payer: DROP, type: 'DROP_INCOME', projectId: DROP_PROJECT },
  seniorOnDrop: { payer: SENIOR, type: 'SENIOR_INCOME', projectId: DROP_PROJECT },
} as const

// ── Generators: the domain the API accepts, each value asserted against the production schema ──
const amountMinorArb = fc.integer({ min: 1, max: MAX_MINOR })
const percentArb = fc.integer({ min: 0, max: 100 })
const currencyArb = fc.constantFrom('USDT', 'USD', 'EUR', 'UAH' as const)

function apiAmount(minor: number): number {
  const amount = minor / MONEY_SCALE
  expect(createUsdtIncomeSchema.shape.amount.safeParse(amount).success).toBe(true)
  return amount
}
function apiShares(senior: number, drop: number | null): void {
  const parsed = updateProjectSchema.safeParse({
    seniorSharePercentOverride: senior,
    dropSharePercentOverride: drop,
  })
  expect(parsed.success).toBe(true)
}
const minor = (value: string | number | null): number =>
  value === null ? 0 : Math.round(Number(value) * MONEY_SCALE)
const codeOf = (err: unknown): unknown =>
  err === null ? null : ((err as { response?: { code?: string } }).response?.code ?? String(err))
const byKey = <T>(items: T[], key: (item: T) => string) =>
  [...items].sort((a, b) => key(a).localeCompare(key(b)))

describe.skipIf(!hasDatabaseUrl())('audit H — split and payout properties (real DB)', () => {
  let pool: Pool
  let dbSvc: DatabaseService
  let svc: TransactionsService
  let settleSvc: PendingSettlementService
  let restoreAdmins: () => Promise<void> = () => Promise.resolve()

  async function cleanup() {
    const db = dbSvc.db
    await db.delete(pendingObligations).where(inArray(pendingObligations.creditorUserId, USER_IDS))
    await db
      .delete(transactions)
      .where(
        or(
          inArray(transactions.createdBy, USER_IDS),
          inArray(transactions.receiverId, USER_IDS),
          inArray(transactions.projectId, PROJECT_IDS),
        ),
      )
    await db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, USER_IDS))
    await sweepOrphanConsumedTxHashes(dbSvc)
  }

  /** Each case runs on a clean ledger, whatever the previous case left. */
  async function inCase<T>(body: () => Promise<T>): Promise<T> {
    await cleanup()
    try {
      return await body()
    } finally {
      await cleanup()
    }
  }

  const setProject = (id: string, fields: Partial<typeof projects.$inferInsert>) =>
    dbSvc.db.update(projects).set(fields).where(eq(projects.id, id))

  /**
   * The money state of a set of transactions and their obligations: amounts, currencies, statuses,
   * parties and funding markers. Ids, instants, notes, hashes, labels and the audit trail are out.
   */
  async function moneyState(txIds: string[], requestId?: string) {
    const rows = await dbSvc.db
      .select()
      .from(transactions)
      .where(
        requestId
          ? or(inArray(transactions.id, txIds), eq(transactions.payoutRequestId, requestId))
          : inArray(transactions.id, txIds),
      )
    const ids = rows.map((r) => r.id)
    const obligations = ids.length
      ? await dbSvc.db
          .select()
          .from(pendingObligations)
          .where(
            requestId
              ? or(
                  inArray(pendingObligations.sourceTransactionId, ids),
                  eq(pendingObligations.payoutRequestId, requestId),
                )
              : inArray(pendingObligations.sourceTransactionId, ids),
          )
      : []
    const request = requestId
      ? await dbSvc.db.query.payoutRequests.findFirst({ where: eq(payoutRequests.id, requestId) })
      : undefined
    return {
      rows: byKey(
        rows.map((r) => ({
          type: r.type,
          status: r.status,
          amount: minor(r.amount),
          currency: r.currency,
          receiverId: r.receiverId,
          recipientId: r.recipientId,
          senderId: r.senderId,
          fundingSource: r.fundingSource,
          settled: minor(r.settledAmount),
          deleted: r.deletedAt !== null,
        })),
        (r) => `${r.type}|${r.amount}|${r.receiverId}`,
      ),
      obligations: byKey(
        obligations.map((o) => ({
          creditor: o.creditorUserId,
          debtor: o.debtorUserId,
          debtorType: o.debtorType,
          amount: minor(o.amount),
          currency: o.currency,
          status: o.status,
        })),
        (o) => `${o.creditor}|${o.amount}|${o.status}`,
      ),
      request: request && {
        status: request.status,
        incomeAmount: minor(request.incomeAmount),
        payableAmount: minor(request.payableAmount),
      },
    }
  }

  function declare(projectId: string, amount: number) {
    return svc.declareUsdtProjectIncome(
      {
        projectId,
        amount,
        currency: 'USDT',
        receiverId: ADMIN.id,
        idempotencyKey: randomUUID(),
        receiptExternalUrl: `https://etherscan.io/address/0x${randomUUID().replace(/-/g, '')}`,
      } as Parameters<TransactionsService['declareUsdtProjectIncome']>[0],
      ADMIN,
    )
  }
  const adminIncomeOn = (projectId: string) =>
    dbSvc.db.query.transactions.findFirst({
      where: and(eq(transactions.projectId, projectId), eq(transactions.type, 'ADMIN_INCOME')),
    })
  const derivativesOf = async (sourceId: string) =>
    (
      await dbSvc.db
        .select()
        .from(pendingObligations)
        .innerJoin(transactions, eq(transactions.id, pendingObligations.sourceTransactionId))
        .where(eq(transactions.sourceIncomeTransactionId, sourceId))
    ).map((r) => ({ tx: r.transactions, obligation: r.pending_obligations }))

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 5 })
    const { rows } = await pool.query<{ db: string }>('SELECT current_database() AS db')
    if (rows[0]!.db === 'crm_db') throw new Error('refusing to write to the live database')
    dbSvc = Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, {
      db: drizzle(pool, { schema }),
    })
    svc = makeTransactionsService({ db: dbSvc })
    const nbu = {
      getRates: () =>
        Promise.resolve({ usdUah: '41.50', usdtUah: '41.50', eurUah: '44.80', date: '2026-06-28' }),
    } as unknown as NbuCurrencyService
    settleSvc = new PendingSettlementService(
      dbSvc,
      { autoCreateForSeniorPayout: () => Promise.resolve() } as never,
      nbu,
    )
    await cleanup()
    await dbSvc.db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
    await dbSvc.db.delete(users).where(inArray(users.id, USER_IDS))
    await dbSvc.db.insert(users).values(
      ALL.map((user) => ({
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        seniorSharePercent: user.seniorSharePercent,
        googleId: `test-google-audit-h-${user.id}`,
        ...(user.role === 'ADMIN' ? { walletUsdtErc20: WALLET } : {}),
        ...(user.role === 'DROP' ? { dropSharePercent: 10 } : {}),
      })),
    )
    const project = {
      companyName: 'Audit H client',
      domain: 'fintech' as const,
      startDate: new Date('2025-01-01'),
      seniorId: SENIOR.id,
      currency: 'USDT' as const,
      rate: 1000,
    }
    await dbSvc.db.insert(projects).values([
      { ...project, id: SENIOR_PROJECT, name: 'Audit H senior' },
      { ...project, id: DROP_PROJECT, name: 'Audit H drop', dropId: DROP.id },
    ])
  }, 30_000)

  beforeEach(async () => {
    restoreAdmins = await isolateSoleAdmin(dbSvc.db, ADMIN.id)
  })
  afterEach(async () => {
    await restoreAdmins()
  })
  afterAll(async () => {
    try {
      await cleanup()
      await dbSvc.db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
      await dbSvc.db.delete(users).where(inArray(users.id, USER_IDS))
    } finally {
      await pool.end()
    }
  }, 30_000)

  // ── H1/H2: the admin USDT income declaration ──────────────────────────────────────────────────

  it(
    'H1/H2: declared shares + company remainder equal the income to the cent, none negative',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          amountMinorArb,
          percentArb,
          fc.option(percentArb, { nil: null }),
          async (incomeMinor, seniorPct, dropPct) =>
            inCase(async () => {
              const amount = apiAmount(incomeMinor)
              apiShares(seniorPct, dropPct)
              const projectId = dropPct === null ? SENIOR_PROJECT : DROP_PROJECT
              await setProject(projectId, {
                paymentType: 'USDT',
                currency: 'USDT',
                seniorSharePercentOverride: seniorPct,
                dropSharePercentOverride: dropPct,
              })
              const err = await outcomeOf(declare(projectId, amount))
              // Owner decision 2026-12-23 (F2): over 100 % is refused with the drop path's own
              // rule, before any write; exactly 100 % and below always books.
              const overHundred = seniorPct + (dropPct ?? 0) > 100
              expect(codeOf(err)).toBe(overHundred ? 'FINANCE_SHARES_SUM_EXCEEDS_100' : null)
              const source = await adminIncomeOn(projectId)
              // A refusal writes nothing: no income row (and so no obligation) exists after it.
              expect(source === undefined).toBe(err !== null)
              if (err !== null) return
              const shares = await derivativesOf(source!.id)
              const sharesMinor = shares.reduce((sum, s) => sum + minor(s.obligation.amount), 0)
              const companyMinor = incomeMinor - sharesMinor
              // Owner decision 2026-12-23 (F1): only a double half-unit tie may push the two
              // shares one minor unit past the income.
              const doubleTie =
                dropPct !== null &&
                (incomeMinor * seniorPct) % 100 === 50 &&
                (incomeMinor * dropPct) % 100 === 50
              for (const s of shares) expect(minor(s.obligation.amount)).toBeGreaterThanOrEqual(0)
              expect(companyMinor).toBeGreaterThanOrEqual(doubleTie ? -1 : 0)
              const keptPct = 100 - seniorPct - (dropPct ?? 0)
              expect(Math.abs(companyMinor - (incomeMinor * keptPct) / 100)).toBeLessThan(
                CENT_MINOR,
              )
            }),
        ),
        {
          seed: SEED,
          numRuns: 25,
          examples: [
            [CENT_MINOR, 40, 10],
            [MAX_MINOR, 100, null],
            [1, 50, 50],
            [MAX_MINOR, 80, 60],
          ],
        },
      )
    },
    CASE_TIMEOUT,
  )

  // ── H3: per-row confirmation vs the request cascade ───────────────────────────────────────────

  it(
    'H3: confirmPayout and manualConfirmPayout leave the same money state; payable is within [0, income]',
    async () => {
      const txDate = kyivDayOf(new Date())
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('senior', 'drop', 'seniorOnDrop' as const),
          amountMinorArb,
          percentArb,
          percentArb,
          currencyArb,
          fc.constantFrom('FOP', 'GIG_CONTRACT' as const),
          async (fixture, incomeMinor, keptPct, dropUserPct, currency, paymentType) =>
            inCase(async () => {
              const amount = apiAmount(incomeMinor)
              apiShares(keptPct, dropUserPct)
              const { payer, type, projectId } = FIXTURES[fixture]
              await setProject(projectId, {
                paymentType,
                currency,
                seniorSharePercentOverride: null,
                dropSharePercentOverride: null,
              })
              await dbSvc.db
                .update(users)
                .set({ dropSharePercent: dropUserPct })
                .where(eq(users.id, DROP.id))

              async function seedRequest() {
                const [income] = await dbSvc.db
                  .insert(transactions)
                  .values(
                    withPeriodMonth({
                      type,
                      status: 'VALIDATED',
                      amount: amount.toFixed(6),
                      currency,
                      senderLabel: 'Audit H client',
                      receiverId: payer.id,
                      recipientId: payer.id,
                      projectId,
                      ...(type === 'DROP_INCOME'
                        ? { dropSharePercent: keptPct, dropSharePercentSource: 'USER_DEFAULT' }
                        : {
                            seniorSharePercent: keptPct,
                            seniorSharePercentSource: 'USER_DEFAULT',
                          }),
                      createdBy: payer.id,
                      txDate: resolveTransactionDate(null),
                    }),
                  )
                  .returning({ id: transactions.id })
                const err = await outcomeOf(svc.createPayoutRequest([income!.id], payer))
                const linked = await dbSvc.db.query.transactions.findFirst({
                  where: eq(transactions.id, income!.id),
                })
                const requestId = linked!.payoutRequestId
                const payout = requestId
                  ? (
                      await dbSvc.db.query.transactions.findMany({
                        where: eq(transactions.payoutRequestId, requestId),
                      })
                    ).find((row) => row.type === 'PAYOUT')
                  : undefined
                return { err: codeOf(err), incomeId: income!.id, requestId, payoutId: payout?.id }
              }

              const a = await seedRequest()
              const b = await seedRequest()
              expect(b.err).toBe(a.err)
              if (a.err !== null) return // both refused the same request alike (asserted above)

              const confirmErr = await outcomeOf(
                svc.confirmPayout(a.payoutId!, ADMIN.id, ADMIN, { method: 'CASH', txDate }),
              )
              const manualErr = await outcomeOf(
                svc.manualConfirmPayout(b.requestId!, 'CASH', ADMIN, { txDate }),
              )
              expect(codeOf(manualErr)).toBe(codeOf(confirmErr))

              const stateA = await moneyState([a.incomeId], a.requestId!)
              const stateB = await moneyState([b.incomeId], b.requestId!)
              expect(stateB).toEqual(stateA)

              // H1/H2 on the request: payable + kept = income (kept is the difference), both ≥ 0.
              const { incomeAmount, payableAmount } = stateA.request!
              expect(payableAmount).toBeGreaterThanOrEqual(0)
              expect(payableAmount).toBeLessThanOrEqual(incomeAmount)
              for (const o of stateA.obligations) expect(o.amount).toBeGreaterThanOrEqual(0)
              for (const r of stateA.rows) expect(r.amount).toBeGreaterThanOrEqual(0)
            }),
        ),
        {
          seed: SEED,
          numRuns: 20,
          examples: [
            ['seniorOnDrop', 1, 50, 50, 'USDT', 'FOP'],
            ['drop', MAX_MINOR, 0, 0, 'EUR', 'GIG_CONTRACT'],
            ['senior', CENT_MINOR, 100, 0, 'UAH', 'FOP'],
            ['seniorOnDrop', MAX_MINOR, 95, 10, 'USD', 'FOP'],
          ],
        },
      )
    },
    CASE_TIMEOUT * 2,
  )

  // ── H4: an amount edit and its reversal ───────────────────────────────────────────────────────

  it(
    'H4: editing a declared income A → B → A restores the money state, settled share or not',
    async () => {
      async function edit(sourceId: string, amount: number) {
        const preview = await svc.getEditCascadePreview(sourceId, amount, ADMIN)
        await svc.adminUpdateTransaction(
          sourceId,
          { amount, cascadeVersion: preview.version! },
          ADMIN,
        )
      }
      // CR-M-2: a refused declaration or first edit compares a state with itself, so a regression
      // that refuses every edit would stay green. Count the cases that really took both edits,
      // and the settled shares a raise really reopened and the reversal really closed again.
      let edited = 0
      const reopenedThenClosed = { senior: 0, drop: 0 }
      const creditorOf = { senior: SENIOR.id, drop: DROP.id } as const
      await fc.assert(
        fc.asyncProperty(
          amountMinorArb,
          amountMinorArb,
          percentArb,
          fc.option(percentArb, { nil: null }),
          fc.constantFrom('none', 'senior', 'drop' as const),
          async (aMinor, bMinor, seniorPct, dropPct, settleWho) =>
            inCase(async () => {
              const a = apiAmount(aMinor)
              const b = apiAmount(bMinor)
              apiShares(seniorPct, dropPct)
              const projectId = dropPct === null ? SENIOR_PROJECT : DROP_PROJECT
              await setProject(projectId, {
                paymentType: 'USDT',
                currency: 'USDT',
                seniorSharePercentOverride: seniorPct,
                dropSharePercentOverride: dropPct,
              })
              if ((await outcomeOf(declare(projectId, a))) !== null) return // H1/H2's subject
              const source = (await adminIncomeOn(projectId))!
              const settled =
                settleWho === 'none'
                  ? undefined
                  : (await derivativesOf(source.id)).find(
                      (d) =>
                        d.obligation.creditorUserId === creditorOf[settleWho] &&
                        minor(d.obligation.amount) > 0,
                    )
              if (settled) await settleSvc.settleByAdmin(settled.obligation.id, ADMIN)
              const statusOfSettled = async () =>
                (await derivativesOf(source.id)).find(
                  (d) => d.obligation.id === settled?.obligation.id,
                )?.obligation.status
              const txIds = async () => [
                source.id,
                ...(await derivativesOf(source.id)).map((d) => d.tx.id),
              ]
              const before = await moneyState(await txIds())

              // A refused first edit changes nothing; an accepted one must be reversible.
              const there = await outcomeOf(edit(source.id, b))
              const reopened = there === null && settled && (await statusOfSettled()) === 'PENDING'
              const back = there === null ? await outcomeOf(edit(source.id, a)) : null
              expect(codeOf(back)).toBeNull()
              expect(await moneyState(await txIds())).toEqual(before)
              if (there === null) edited += 1
              if (reopened && settleWho !== 'none' && (await statusOfSettled()) === 'PAID') {
                reopenedThenClosed[settleWho] += 1
              }
            }),
        ),
        {
          seed: SEED,
          numRuns: 20,
          examples: [
            [MAX_MINOR, 1, 40, 10, 'senior'],
            [CENT_MINOR, MAX_MINOR, 26, null, 'none'],
            [3, 1, 50, 50, 'none'],
            // Settle → raise → revert: the raise reopens the paid share, the revert closes it.
            [100 * MONEY_SCALE, 300 * MONEY_SCALE, 26, null, 'senior'],
            [100 * MONEY_SCALE, 300 * MONEY_SCALE, 40, 10, 'senior'],
            [100 * MONEY_SCALE, 300 * MONEY_SCALE, 40, 10, 'drop'],
          ],
        },
      )
      // 6 pinned + 20 generated cases; the pinned ones alone take the edit path 6 times.
      expect(edited).toBeGreaterThanOrEqual(10)
      expect(reopenedThenClosed.senior).toBeGreaterThanOrEqual(2)
      expect(reopenedThenClosed.drop).toBeGreaterThanOrEqual(1)
    },
    CASE_TIMEOUT * 2,
  )
})
