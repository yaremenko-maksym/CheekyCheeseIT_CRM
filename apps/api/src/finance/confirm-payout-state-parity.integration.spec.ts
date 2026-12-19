/**
 * Issue #1696 — the two ways to settle one payout request leave the SAME state.
 *
 * `confirmPayout` (the per-row confirmation) and `applyPayoutPaidCascade` (`manualConfirmPayout`,
 * `payPayoutRequest`) are compared on Postgres: every transaction of the request, its pending
 * obligations, the request row, the audit trail, the hash claims and the invoice trigger. Each
 * test lists, by path, every field that may differ; a new difference or a vanished one fails.
 *
 * Fixtures go through the real `createPayoutRequest`. Run against a scratch DB only:
 *   DATABASE_URL=postgresql://…/<scratch> pnpm --filter @crm/api exec vitest run \
 *     src/finance/confirm-payout-state-parity.integration.spec.ts
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import {
  consumedTxHashes,
  payoutRequests,
  pendingObligations,
  projects,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import type { InvoicesService } from '../invoices/invoices.service'
import { hasDatabaseUrl } from '../test/require-real-db'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { outcomeOf, runIntoDeadlock } from './__test-helpers__/real-locks'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { withPeriodMonth } from './period-month.util'
import { formatTransactionBusinessDate, resolveTransactionDate } from './transaction-date.util'
import type { TransactionsService } from './transactions.service'

const persona = (n: number, role: SessionUser['role']): SessionUser => ({
  id: `16960000-0000-4000-aa00-00000000000${n}`,
  email: `parity-${n}@test.spec`,
  displayName: `Parity ${n}`,
  avatarUrl: null,
  role,
  seniorSharePercent: role === 'SENIOR' ? 26 : 0,
  legalFullName: null,
  locale: 'uk',
})
const ADMIN = persona(1, 'ADMIN')
const SENIOR = persona(2, 'SENIOR')
const DROP = persona(3, 'DROP')
const MANAGER = persona(4, 'MANAGER')
const ALL = [ADMIN, SENIOR, DROP, MANAGER]
const TEST_USER_IDS = ALL.map((u) => u.id)
const WALLET = '0x1696169616961696169616961696169616961696'

const SENIOR_PROJECT = '16960000-0000-4000-bb00-000000000001'
const DROP_PROJECT = '16960000-0000-4000-bb00-000000000002'

/**
 * Who bundles the income, and on which project. In `seniorOnDrop` the drop did not pay, so his
 * obligation stays open; in `drop` the drop pays and keeps his own share.
 */
const FIXTURES = {
  senior: { payer: SENIOR, type: 'SENIOR_INCOME', projectId: SENIOR_PROJECT },
  drop: { payer: DROP, type: 'DROP_INCOME', projectId: DROP_PROJECT },
  seniorOnDrop: { payer: SENIOR, type: 'SENIOR_INCOME', projectId: DROP_PROJECT },
} as const
type Fixture = keyof typeof FIXTURES

const DAY_MS = 24 * 60 * 60 * 1000
/** `YYYY-MM-DD`, `n` Kyiv business days ago. */
const daysAgo = (n: number) => formatTransactionBusinessDate(new Date(Date.now() - n * DAY_MS))

/** A distinct, valid transfer hash per call, so re-runs never collide in the registry. */
const freshHash = () =>
  '0x' + Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join('')

/** Rounds per race. Both transactions start together, so the winner varies between rounds. */
const RACE_ROUNDS = 25

interface SeededRequest {
  requestId: string
  payoutTxId: string
  incomeId: string
}
type State = Record<string, unknown>

/** The fields where two states differ, as `path: confirmPayout value | request path value`. */
function differences(confirmed: State, settled: State): string[] {
  return [...new Set([...Object.keys(confirmed), ...Object.keys(settled)])]
    .filter((key) => confirmed[key] !== settled[key])
    .sort()
    .map((key) => `${key}: ${String(confirmed[key])} | ${String(settled[key])}`)
}

// ── The allowed differences (task-finance-s2-followups, "Allowed differences"), each by name ──

/** The PAYOUT row names its reviewer only on the per-row confirmation. */
const reviewerStamp = (reviewer: string) => [
  'tx PAYOUT@740.validatedAt: <instant> | null',
  `tx PAYOUT@740.validatedBy: ${reviewer} | null`,
]
/** The note names the actor and the method; it is on the PAYOUT, the credit and the audit row. */
const note = (confirmActor: string, confirmMethod: string, manualMethod: string) => {
  const text = (actor: string, method: string) =>
    `Manual payout confirmation by ${actor} at <instant> (method=${method})`
  const pair = `${text(confirmActor, confirmMethod)} | ${text('ADMIN', manualMethod)}`
  return [
    `audit PAYOUT_SETTLED.metadata.note: ${pair}`,
    `tx PAYOUT@740.notes: ${pair}`,
    `tx PAYOUT_CONFIRMED@740.notes: ${pair}`,
  ]
}
/** The method marker of each path's own method. */
const methodMarker = (confirm: string, manual: string) => [
  `audit PAYOUT_SETTLED.metadata.payoutMethod: ${confirm} | ${manual}`,
  `tx PAYOUT_CONFIRMED@740.senderLabel: PAYOUT_METHOD:${confirm} | PAYOUT_METHOD:${manual}`,
]
/** A hash without an on-chain transfer: none here, a generated marker on the request path. */
const syntheticHash = [
  'audit PAYOUT_SETTLED.metadata.txHash: null | <0xMANUAL>',
  'request.txHash: null | <0xMANUAL>',
  'tx PAYOUT@740.txHash: null | <0xMANUAL>',
  'tx PAYOUT_CONFIRMED@740.txHash: null | <0xMANUAL>',
]
/** No date given: the confirmation is dated today, the request path keeps the PAYOUT's date. */
const omittedDate = (payoutDay: string) => [
  `audit PAYOUT_SETTLED.metadata.txDateAfter: ${daysAgo(0)} | undefined`,
  `audit PAYOUT_SETTLED.metadata.txDateBefore: ${payoutDay} | undefined`,
  `tx PAYOUT@740.txDate: ${daysAgo(0)} | ${payoutDay}`,
  `tx PAYOUT_CONFIRMED@740.txDate: ${daysAgo(0)} | ${payoutDay}`,
]

describe.skipIf(!hasDatabaseUrl())(
  'confirmPayout and the request settlement leave the same state (#1696, real DB)',
  () => {
    let pool: Pool
    let dbSvc: DatabaseService
    let svc: TransactionsService
    let restoreAdmins: () => Promise<void> = () => Promise.resolve()
    /** Every invoice trigger, with the PAYOUT status ANOTHER connection sees at that moment. */
    let invoiceCalls: { payoutTxId: string; committedStatus: string }[] = []

    async function cleanup() {
      const db = dbSvc.db
      await db
        .delete(pendingObligations)
        .where(inArray(pendingObligations.creditorUserId, TEST_USER_IDS))
      await db
        .delete(transactions)
        .where(
          or(
            inArray(transactions.createdBy, TEST_USER_IDS),
            inArray(transactions.receiverId, TEST_USER_IDS),
          ),
        )
      await db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, TEST_USER_IDS))
      await sweepOrphanConsumedTxHashes(dbSvc)
    }

    const rowsOf = (requestId: string) =>
      dbSvc.db
        .select()
        .from(transactions)
        .where(eq(transactions.payoutRequestId, requestId))
        .orderBy(asc(transactions.type))
    const obligationsOf = async (requestId: string) => {
      const ids = (await rowsOf(requestId)).map((row) => row.id)
      return dbSvc.db
        .select()
        .from(pendingObligations)
        .where(
          or(
            eq(pendingObligations.payoutRequestId, requestId),
            inArray(pendingObligations.sourceTransactionId, ids),
          ),
        )
    }
    const claimsOf = (txHash: string) =>
      dbSvc.db.select().from(consumedTxHashes).where(eq(consumedTxHashes.txHash, txHash))
    /** `{ type: status }` of every row of the request. */
    const statusesOf = async (requestId: string) =>
      Object.fromEntries((await rowsOf(requestId)).map((row) => [row.type, row.status]))

    /** A VALIDATED 1000 USDT income bundled into a request by the real `createPayoutRequest`. */
    async function seedRequest(
      fixture: Fixture,
      opts: { incomeDay?: string; payoutDay?: string; managed?: boolean } = {},
    ): Promise<SeededRequest> {
      const { payer, type, projectId } = FIXTURES[fixture]
      const [income] = await dbSvc.db
        .insert(transactions)
        .values(
          withPeriodMonth({
            type,
            status: 'VALIDATED',
            amount: '1000',
            currency: 'USDT',
            senderLabel: 'Parity client',
            receiverId: payer.id,
            recipientId: payer.id,
            projectId,
            // 26% either way, so the PAYOUT is 740 in every fixture.
            ...(type === 'DROP_INCOME'
              ? { dropSharePercent: 26, dropSharePercentSource: 'USER_DEFAULT' }
              : { seniorSharePercent: 26, seniorSharePercentSource: 'USER_DEFAULT' }),
            ...(opts.managed
              ? {
                  managerId: MANAGER.id,
                  managerSharePercent: 10,
                  managerSharePercentSource: 'USER_DEFAULT',
                }
              : {}),
            createdBy: payer.id,
            txDate: resolveTransactionDate(opts.incomeDay ?? null),
          }),
        )
        .returning({ id: transactions.id })
      await svc.createPayoutRequest([income!.id], payer, opts.payoutDay)
      const linked = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, income!.id),
      })
      const requestId = linked!.payoutRequestId!
      const payout = (await rowsOf(requestId)).find((row) => row.type === 'PAYOUT')!
      expect(payout).toMatchObject({ status: 'PENDING_PAYMENT', amount: '740.000000' })
      return { requestId, payoutTxId: payout.id, incomeId: income!.id }
    }

    /**
     * Everything the request left in the database, flat and comparable across two requests: ids
     * become role names, instants become `<instant>`, a business date stays a day, null stays null.
     */
    async function stateOf({ requestId }: SeededRequest): Promise<State> {
      const rows = await rowsOf(requestId)
      const nameOfRow = (row: (typeof rows)[number]) => `${row.type}@${Number(row.amount)}`
      const names = new Map<string, string>([
        [requestId, '<request>'],
        ...ALL.map((user) => [user.id, user.role] as const),
        ...rows.map((row) => [row.id, `<${nameOfRow(row)}>`] as const),
      ])
      const text = (value: string) =>
        [...names]
          .reduce((out, [id, name]) => out.replaceAll(id, name), value)
          .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<instant>')
          .replaceAll(/0xMANUAL[0-9a-zA-Z]+/g, '<0xMANUAL>')
          .replaceAll(/0x[0-9a-f]{64}/g, '<hash>')
      const state: State = {}
      const put = (key: string, value: unknown): void => {
        if (value instanceof Date) {
          state[key] = key.endsWith('.txDate') ? formatTransactionBusinessDate(value) : '<instant>'
        } else if (value !== null && typeof value === 'object') {
          for (const [field, nested] of Object.entries(value)) put(`${key}.${field}`, nested)
        } else {
          state[key] = typeof value === 'string' ? text(value) : value
        }
      }
      rows.forEach((row) => put(`tx ${nameOfRow(row)}`, row))
      for (const { id: _id, ...fields } of await obligationsOf(requestId)) {
        put(`obligation ${names.get(fields.sourceTransactionId)}`, fields)
      }
      put(
        'request',
        await dbSvc.db.query.payoutRequests.findFirst({ where: eq(payoutRequests.id, requestId) }),
      )
      const audit = await dbSvc.db
        .select()
        .from(transactionAuditLog)
        .where(
          inArray(
            transactionAuditLog.targetId,
            rows.map((row) => row.id),
          ),
        )
      // Keys are names, so a doubled row would overwrite its twin: the counts make it visible.
      put('count', { rows: rows.length, audit: audit.length })
      for (const { id: _id, action, ...fields } of audit) put(`audit ${action}`, fields)
      const claims = await dbSvc.db
        .select()
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.referenceId, requestId))
      claims.forEach(({ id: _id, ...fields }, i) => put(`claim ${i}`, fields))
      invoiceCalls
        .filter((call) => names.has(call.payoutTxId))
        .forEach((call, i) => put(`invoice ${i}`, call))
      return state
    }

    beforeAll(async () => {
      pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 10 })
      const { rows } = await pool.query<{ db: string }>('SELECT current_database() AS db')
      if (rows[0]!.db === 'crm_db') throw new Error('refusing to write to the live database')
      dbSvc = Object.assign(Object.create(DatabaseService.prototype) as DatabaseService, {
        db: drizzle(pool, { schema }),
      })
      svc = makeTransactionsService({
        db: dbSvc,
        invoicesService: {
          autoCreateForPayout: async (payoutTxId: string) => {
            const seen = await pool.query<{ status: string }>(
              'SELECT status FROM transactions WHERE id = $1',
              [payoutTxId],
            )
            invoiceCalls.push({ payoutTxId, committedStatus: seen.rows[0]!.status })
          },
        } as unknown as InvoicesService,
      })
      await cleanup()
      await dbSvc.db.delete(projects).where(inArray(projects.id, [SENIOR_PROJECT, DROP_PROJECT]))
      await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      await dbSvc.db.insert(users).values(
        ALL.map((user) => ({
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
          seniorSharePercent: user.seniorSharePercent,
          googleId: `test-google-parity-${user.id}`,
          ...(user.role === 'ADMIN' ? { walletUsdtErc20: WALLET } : {}),
          ...(user.role === 'DROP' ? { dropSharePercent: 10 } : {}),
        })),
      )
      const project = {
        companyName: 'Parity client',
        domain: 'fintech' as const,
        startDate: new Date('2025-01-01'),
        seniorId: SENIOR.id,
        currency: 'USDT' as const,
        rate: 1000,
      }
      await dbSvc.db.insert(projects).values([
        { ...project, id: SENIOR_PROJECT, name: 'Parity senior' },
        { ...project, id: DROP_PROJECT, name: 'Parity drop', dropId: DROP.id },
      ])
    }, 30_000)

    beforeEach(async () => {
      await cleanup()
      invoiceCalls = []
      restoreAdmins = await isolateSoleAdmin(dbSvc.db, ADMIN.id)
    })
    afterEach(async () => {
      vi.restoreAllMocks()
      await restoreAdmins()
    })
    afterAll(async () => {
      try {
        await cleanup()
        await dbSvc.db.delete(projects).where(inArray(projects.id, [SENIOR_PROJECT, DROP_PROJECT]))
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } finally {
        await pool.end()
      }
    }, 15_000)

    // ── #1696 point 1: the bundled incomes ──────────────────────────────────────────────────────

    it.each([
      ['senior', 'SENIOR_INCOME'],
      ['drop', 'DROP_INCOME'],
    ] as const)('point 1: confirmPayout marks the bundled %s income PAID', async (kind, type) => {
      const p = await seedRequest(kind)
      await svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CASH' })
      expect(await statusesOf(p.requestId)).toMatchObject({
        [type]: 'PAID',
        PAYOUT: 'PAID',
        PAYOUT_CONFIRMED: 'PAID',
      })
    })

    // ── #1696 point 2: the drop-project obligations ─────────────────────────────────────────────

    it('point 2: confirmPayout books the drop-project obligations, and they stay open', async () => {
      const p = await seedRequest('seniorOnDrop')
      await svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CASH' })
      const booked = (await obligationsOf(p.requestId)).map((o) => ({
        creditor: o.creditorUserId,
        debtor: o.debtorUserId,
        amount: Number(o.amount),
        status: o.status,
      }))
      // The payer (the senior) keeps his own 26%; the drop is owed 10% of the gross income.
      expect(booked).toHaveLength(2)
      expect(booked).toEqual(
        expect.arrayContaining([
          { creditor: SENIOR.id, debtor: ADMIN.id, amount: 260, status: 'CANCELLED' },
          { creditor: DROP.id, debtor: ADMIN.id, amount: 100, status: 'PENDING' },
        ]),
      )
      // The bulk PAID update has no type filter: booked before it, this row would read PAID.
      expect(await statusesOf(p.requestId)).toMatchObject({
        SENIOR_INCOME: 'PAID',
        DROP_PENDING_PAYOUT: 'PENDING_PAYMENT',
      })
    })

    // ── Full-state parity ───────────────────────────────────────────────────────────────────────

    describe.each(['senior', 'drop', 'seniorOnDrop'] as const)('parity, %s fixture', (kind) => {
      it('same date, a real transfer each: the reviewer stamp, the note, the method marker', async () => {
        const a = await seedRequest(kind)
        const b = await seedRequest(kind)
        const txDate = daysAgo(0)
        await svc.confirmPayout(a.payoutTxId, ADMIN.id, ADMIN, {
          method: 'CRYPTO',
          txHash: freshHash(),
          txDate,
        })
        await svc.manualConfirmPayout(b.requestId, 'ADMIN_USDT', ADMIN, {
          txHash: freshHash(),
          txDate,
        })
        const settled = await stateOf(b)
        // The comparison is not vacuous: the request path wrote every artefact compared here.
        expect(settled).toMatchObject({
          'request.status': 'PAID',
          'claim 0.purpose': 'PAYOUT',
          'invoice 0.committedStatus': 'PAID',
          'audit PAYOUT_SETTLED.targetId': '<PAYOUT@740>',
        })
        const obligations = Object.keys(settled).filter((k) => /^obligation .*\.status$/.test(k))
        expect(obligations).toHaveLength(kind === 'senior' ? 0 : 2)

        expect(differences(await stateOf(a), settled)).toEqual(
          [
            ...reviewerStamp('ADMIN'),
            ...note('ADMIN', 'CRYPTO', 'ADMIN_USDT'),
            ...methodMarker('CRYPTO', 'ADMIN_USDT'),
          ].sort(),
        )
      })

      it('CASH without a hash: the reviewer stamp, and no 0xMANUAL marker', async () => {
        const a = await seedRequest(kind)
        const b = await seedRequest(kind)
        const txDate = daysAgo(0)
        await svc.confirmPayout(a.payoutTxId, ADMIN.id, ADMIN, { method: 'CASH', txDate })
        await svc.manualConfirmPayout(b.requestId, 'CASH', ADMIN, { txDate })
        expect(differences(await stateOf(a), await stateOf(b))).toEqual(
          [...reviewerStamp('ADMIN'), ...syntheticHash].sort(),
        )
      })
    })

    it('parity without a date: the confirmation is dated today, the request keeps its date', async () => {
      const days = { incomeDay: daysAgo(5), payoutDay: daysAgo(3) }
      const a = await seedRequest('seniorOnDrop', days)
      const b = await seedRequest('seniorOnDrop', days)
      await svc.confirmPayout(a.payoutTxId, ADMIN.id, ADMIN, { method: 'CASH' })
      await svc.manualConfirmPayout(b.requestId, 'CASH', ADMIN)
      expect(differences(await stateOf(a), await stateOf(b))).toEqual(
        [...reviewerStamp('ADMIN'), ...syntheticHash, ...omittedDate(days.payoutDay)].sort(),
      )
    })

    it('parity for a MANAGER who takes the cash himself: only the actor and the receiver differ', async () => {
      const a = await seedRequest('seniorOnDrop', { managed: true })
      const b = await seedRequest('seniorOnDrop', { managed: true })
      const txDate = daysAgo(0)
      await svc.confirmPayout(a.payoutTxId, MANAGER.id, MANAGER, { method: 'CASH', txDate })
      await svc.manualConfirmPayout(b.requestId, 'CASH', ADMIN, { txDate })
      expect(differences(await stateOf(a), await stateOf(b))).toEqual(
        [
          ...reviewerStamp('MANAGER'),
          ...syntheticHash,
          ...note('MANAGER', 'CASH', 'CASH'),
          'audit PAYOUT_SETTLED.actorId: MANAGER | ADMIN',
          'tx DROP_PENDING_PAYOUT@100.createdBy: MANAGER | ADMIN',
          'tx PAYOUT_CONFIRMED@740.createdBy: MANAGER | ADMIN',
          'tx PAYOUT_CONFIRMED@740.receiverId: MANAGER | ADMIN',
          'tx PAYOUT_CONFIRMED@740.recipientId: MANAGER | ADMIN',
          'tx SENIOR_PENDING_PAYOUT@260.createdBy: MANAGER | ADMIN',
        ].sort(),
      )
    })

    // ── A1-4, AC 4 (repeat), AC 5 ───────────────────────────────────────────────────────────────

    it('A1-4: the request is already PAID while the payout is pending → refused, nothing written', async () => {
      const p = await seedRequest('seniorOnDrop')
      // No service leaves this pair of statuses; only a manual data edit can.
      await dbSvc.db
        .update(payoutRequests)
        .set({ status: 'PAID' })
        .where(eq(payoutRequests.id, p.requestId))
      const before = await stateOf(p)
      const H = freshHash()

      await expect(
        svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H }),
      ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT' } })

      // The payout claim and the hash claim ran before the refusal, and both are rolled back.
      expect(before['tx PAYOUT@740.status']).toBe('PENDING_PAYMENT')
      expect(await stateOf(p)).toEqual(before)
      expect(await claimsOf(H)).toHaveLength(0)
    })

    it('a repeated confirmation is refused and changes nothing', async () => {
      const p = await seedRequest('seniorOnDrop')
      const txHash = freshHash()
      await svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash })
      const settled = await stateOf(p)
      for (const again of [
        () => svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CASH' }),
        () => svc.manualConfirmPayout(p.requestId, 'CASH', ADMIN),
      ]) {
        expect(await outcomeOf(again())).toMatchObject({ status: 400 })
      }
      expect(await stateOf(p)).toEqual(settled)
    })

    it('AC 5: a PAYOUT without a request is confirmed alone; the request steps do nothing', async () => {
      const unrelated = await seedRequest('seniorOnDrop')
      const unrelatedBefore = await stateOf(unrelated)
      const bare = {
        status: 'PENDING_PAYMENT' as const,
        amount: '740',
        currency: 'USDT' as const,
        senderId: SENIOR.id,
        projectId: DROP_PROJECT,
        createdBy: SENIOR.id,
        txDate: resolveTransactionDate(null),
      }
      const [payout] = await dbSvc.db
        .insert(transactions)
        .values(withPeriodMonth({ ...bare, type: 'PAYOUT' }))
        .returning({ id: transactions.id })
      const H = freshHash()

      await svc.confirmPayout(payout!.id, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H })

      const withoutRequest = await dbSvc.db
        .select()
        .from(transactions)
        .where(
          and(isNull(transactions.payoutRequestId), inArray(transactions.createdBy, TEST_USER_IDS)),
        )
        .orderBy(asc(transactions.type))
      expect(withoutRequest).toMatchObject([
        { id: payout!.id, type: 'PAYOUT', status: 'PAID', txHash: H },
        { type: 'PAYOUT_CONFIRMED', status: 'PAID', txHash: H, receiverId: ADMIN.id },
      ])
      expect(await claimsOf(H)).toMatchObject([{ purpose: 'PAYOUT', referenceId: payout!.id }])
      expect(
        await dbSvc.db
          .select()
          .from(transactionAuditLog)
          .where(eq(transactionAuditLog.targetId, payout!.id)),
      ).toHaveLength(0)
      expect(
        await dbSvc.db
          .select()
          .from(pendingObligations)
          .where(inArray(pendingObligations.creditorUserId, TEST_USER_IDS)),
      ).toHaveLength(0)
      expect(invoiceCalls).toHaveLength(0)
      expect(await stateOf(unrelated)).toEqual(unrelatedBefore)
    })

    // ── AC 4: concurrency ───────────────────────────────────────────────────────────────────────

    /** One credit, one PAYOUT_SETTLED, one set of obligations, one claim, one invoice. */
    async function expectSettledOnce(p: SeededRequest): Promise<void> {
      expect((await rowsOf(p.requestId)).map((row) => `${row.type} ${row.status}`).sort()).toEqual([
        'DROP_PENDING_PAYOUT PENDING_PAYMENT',
        'PAYOUT PAID',
        'PAYOUT_CONFIRMED PAID',
        'SENIOR_INCOME PAID',
        'SENIOR_PENDING_PAYOUT PAID',
      ])
      expect((await obligationsOf(p.requestId)).map((o) => o.status).sort()).toEqual([
        'CANCELLED',
        'PENDING',
      ])
      expect(await stateOf(p)).toMatchObject({
        'count.rows': 5,
        'count.audit': 1,
        'audit PAYOUT_SETTLED.targetId': '<PAYOUT@740>',
        'request.status': 'PAID',
      })
      const claims = await dbSvc.db
        .select()
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.referenceId, p.requestId))
      expect(claims).toHaveLength(1)
      const request = await dbSvc.db.query.payoutRequests.findFirst({
        where: eq(payoutRequests.id, p.requestId),
      })
      expect(request!.txHash).toBe(claims[0]!.txHash)
      expect(invoiceCalls.filter((call) => call.payoutTxId === p.payoutTxId)).toEqual([
        { payoutTxId: p.payoutTxId, committedStatus: 'PAID' },
      ])
    }

    const confirmWithHash = (p: SeededRequest, txHash = freshHash()) =>
      svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash })

    it.each([
      ['two confirmPayout', confirmWithHash],
      [
        'confirmPayout and manualConfirmPayout',
        (p: SeededRequest) =>
          svc.manualConfirmPayout(p.requestId, 'ADMIN_USDT', ADMIN, { txHash: freshHash() }),
      ],
    ])(
      `AC 4: %s at once, ${RACE_ROUNDS} rounds: one settles, the other is refused`,
      async (label, rival) => {
        const tally = { confirmWon: 0, rivalWon: 0, retries: 0 }
        for (let round = 0; round < RACE_ROUNDS; round += 1) {
          const p = await seedRequest('seniorOnDrop')
          const transactionSpy = vi.spyOn(dbSvc.db, 'transaction')
          // Alternate who is called first, so neither path has a standing head start.
          const [first, second] =
            round % 2 === 0 ? [confirmWithHash, rival] : [rival, confirmWithHash]
          const pair = await Promise.all([outcomeOf(first(p)), outcomeOf(second(p))])
          const [confirm, other] = round % 2 === 0 ? pair : [pair[1], pair[0]]
          tally.retries += transactionSpy.mock.calls.length - 2
          transactionSpy.mockRestore()

          expect([confirm, other].filter((outcome) => outcome === null)).toHaveLength(1)
          expect(confirm ?? other).toMatchObject({
            status: 400,
            response: {
              code: expect.stringMatching(
                /^FINANCE_PAYOUT_(NOT_PENDING_PAYMENT|REQUEST_ALREADY_PAID)$/,
              ),
            },
          })
          tally[confirm === null ? 'confirmWon' : 'rivalWon'] += 1
          await expectSettledOnce(p)
        }
        console.info(`race: ${label}`, tally)
      },
      120_000,
    )

    it.each([
      [
        'the payout request, which the request path locks first',
        (p: SeededRequest) => ({
          lockedFirst: { table: 'transactions', id: p.payoutTxId } as const,
          lockedSecond: { table: 'payout_requests', id: p.requestId } as const,
        }),
      ],
      [
        'a bundled income row (the new lock of #1696)',
        (p: SeededRequest) => ({
          lockedFirst: { table: 'payout_requests', id: p.requestId } as const,
          lockedSecond: { table: 'transactions', id: p.incomeId } as const,
        }),
      ],
    ])(
      'AC 4: a real deadlock on %s → confirmPayout retries and settles once',
      async (_row, rows) => {
        const p = await seedRequest('seniorOnDrop')
        await runIntoDeadlock({ pool, db: dbSvc.db }, rows(p), () => confirmWithHash(p))
        await expectSettledOnce(p)
      },
      30_000,
    )
  },
)
