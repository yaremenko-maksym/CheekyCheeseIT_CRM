import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { MAKSYM_ID, roundShareAmount } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { BalanceService } from './balance.service'
import { PendingSettlementService } from './pending-settlement.service'
import { SummaryService } from './summary.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { computeCompanyAccountBalanceFromLedger } from './company-account-balance'
import type { NbuCurrencyService } from './nbu-currency.service'
import { settledObligationNote } from './pending-settlement-tx.util'
import { withPeriodMonth } from './period-month.util'
import { formatTransactionBusinessDate } from './transaction-date.util'
import {
  pendingObligations,
  projects,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { outcomeOf, waitUntilBlockedBy } from './__test-helpers__/real-locks'

/**
 * Owner decision 2026-12-25: a DIRECT edit of a reopened share's amount that leaves nothing to pay
 * closes the share, in the same transaction and with the same resulting state as the cascade's
 * close (audit H, `cascade-apply.integration.spec.ts`). The mutation gate cannot run this file;
 * its unit side is `close-paid-out-share.unit.spec.ts`.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api exec vitest run direct-edit-close.integration.spec
 */

const SENIOR: SessionUser = {
  id: 'd1ec7c10-0000-4000-bb00-000000000001',
  email: 'direct-close-senior@test.spec',
  displayName: 'Direct Close Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const DROP: SessionUser = {
  ...SENIOR,
  id: 'd1ec7c10-0000-4000-bb00-000000000002',
  email: 'direct-close-drop@test.spec',
  displayName: 'Direct Close Drop',
  role: 'DROP',
}
const ADMIN: SessionUser = {
  ...SENIOR,
  id: MAKSYM_ID,
  email: 'direct-close-admin@test.spec',
  displayName: 'Direct Close Admin',
  role: 'ADMIN',
  seniorSharePercent: 0,
}

const TEST_OWN_USER_IDS = [SENIOR.id, DROP.id]
const PROJECT = 'd1ec7c10-0000-4000-dd00-000000000001'
const SENIOR_SHARE = 26
const DROP_SHARE = 5
/** The income the shares are paid at; reopening doubles it, so half of each share stays unpaid. */
const SETTLED_INCOME = 1000
const REOPENED_INCOME = 2000
const SENIOR_PAID = roundShareAmount(SETTLED_INCOME, SENIOR_SHARE)
const DROP_PAID = roundShareAmount(SETTLED_INCOME, DROP_SHARE)

const RATES = { usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20261225' }
const fakeNbu = {
  getRates: () => Promise.resolve(RATES),
  getRatesForDays: (days: readonly string[]) =>
    Promise.resolve(new Map(days.map((day) => [day, RATES]))),
} as unknown as NbuCurrencyService

/** The invoice re-issue after commit has its own real-DB specs; only the call matters here. */
const reissued: string[] = []
const stubInvoices = {
  autoCreateForSeniorPayout: () => Promise.resolve(),
  voidAndReissueInvoiceForAmountEdit: (id: string) => {
    reissued.push(id)
    return Promise.resolve('NOT_NEEDED')
  },
  reissueSalaryInvoiceIfVoided: () => Promise.resolve('NOT_NEEDED'),
} as never

let _pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        _pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        const db = drizzle(_pool, { schema })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool: _pool, db })
        Object.defineProperty(instance, 'onModuleInit', {
          value: () => Promise.resolve(),
          writable: false,
          enumerable: false,
          configurable: true,
        })
        Object.defineProperty(instance, 'onModuleDestroy', {
          value: () => _pool?.end() ?? Promise.resolve(),
          writable: false,
          enumerable: false,
          configurable: true,
        })
        return instance
      },
    },
  ],
  exports: [DatabaseService],
})
class TestDatabaseModule {}

describe.skipIf(!hasDatabaseUrl())('a direct edit closes a paid-out share — real Postgres', () => {
  let svc: TransactionsService
  let settleSvc: PendingSettlementService
  let dbSvc: DatabaseService
  let balanceSvc: BalanceService
  let summarySvc: SummaryService

  async function sourceIncome() {
    const row = await dbSvc.db.query.transactions.findFirst({
      where: and(eq(transactions.projectId, PROJECT), eq(transactions.type, 'ADMIN_INCOME')),
    })
    if (!row) throw new Error('no source income row')
    return row
  }

  async function shareOf(creditorId: string) {
    const obligation = await dbSvc.db.query.pendingObligations.findFirst({
      where: eq(pendingObligations.creditorUserId, creditorId),
    })
    if (!obligation) throw new Error(`no obligation for creditor ${creditorId}`)
    const row = await dbSvc.db.query.transactions.findFirst({
      where: eq(transactions.id, obligation.sourceTransactionId),
    })
    if (!row) throw new Error('no share row for the obligation')
    return { obligation, row }
  }

  const withoutUpdatedAt = (row: object) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'updatedAt'))

  /** Every column of the pair except the update timestamps. */
  async function stateOf(creditorId: string) {
    const { obligation, row } = await shareOf(creditorId)
    return { obligation: withoutUpdatedAt(obligation), row: withoutUpdatedAt(row) }
  }

  async function editIncome(amount: number) {
    const source = await sourceIncome()
    const preview = await svc.getEditCascadePreview(source.id, amount, ADMIN)
    await svc.adminUpdateTransaction(source.id, { amount, cascadeVersion: preview.version! }, ADMIN)
  }

  const directEdit = (
    id: string,
    data: Parameters<TransactionsService['adminUpdateTransaction']>[1],
  ) => svc.adminUpdateTransaction(id, data, ADMIN)

  /** Declare the income with both shares and pay both. */
  async function settleBoth() {
    await svc.declareUsdtProjectIncome(
      {
        projectId: PROJECT,
        amount: SETTLED_INCOME,
        receiverId: ADMIN.id,
        idempotencyKey: randomUUID(),
        receiptExternalUrl: `https://etherscan.io/address/0x${randomUUID().replace(/-/g, '')}`,
      },
      ADMIN,
    )
    for (const creditor of [SENIOR.id, DROP.id]) {
      await settleSvc.settleByAdmin((await shareOf(creditor)).obligation.id, ADMIN)
    }
  }

  async function reopened(creditorId: string) {
    await settleBoth()
    await editIncome(REOPENED_INCOME)
    const share = await shareOf(creditorId)
    expect(share.obligation.status).toBe('PENDING')
    expect(share.row.status).toBe('PENDING_PAYMENT')
    return share
  }

  const journalFor = (targetId: string, action: string) =>
    dbSvc.db.query.transactionAuditLog.findMany({
      where: and(
        eq(transactionAuditLog.targetId, targetId),
        eq(transactionAuditLog.action, action),
      ),
    })

  /** Not closed: both rows open, both amounts in step, no close on record. */
  async function expectStillOpen(creditorId: string, amount: string) {
    const { obligation, row } = await shareOf(creditorId)
    expect(obligation.status).toBe('PENDING')
    expect(obligation.closingTransactionId).toBeNull()
    expect(obligation.amount).toBe(amount)
    expect(row.status).toBe('PENDING_PAYMENT')
    expect(row.type).toMatch(/_PENDING_PAYOUT$/)
    expect(row.amount).toBe(amount)
    expect(await journalFor(row.id, 'CASCADE_CLOSE')).toHaveLength(0)
  }

  /** Closed and whole: the pair agrees and holds exactly what was paid. */
  async function expectClosedAt(creditorId: string, amount: number) {
    const { obligation, row } = await shareOf(creditorId)
    expect(obligation.status).toBe('PAID')
    expect(obligation.closingTransactionId).toBe(row.id)
    expect(row.status).toBe('PAID')
    expect(row.amount).toBe(amount.toFixed(6))
    expect(row.settledAmount).toBe(row.amount)
    expect(obligation.amount).toBe(row.amount)
    return { obligation, row }
  }

  async function clearLedger() {
    await dbSvc.db
      .delete(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, TEST_OWN_USER_IDS))
    await dbSvc.db.delete(transactions).where(eq(transactions.projectId, PROJECT))
    await sweepOrphanConsumedTxHashes(dbSvc)
  }

  beforeAll(async () => {
    const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const which = await probe.query('SELECT current_database() AS db')
    await probe.end()
    if (which.rows[0]?.db === 'crm_db') {
      throw new Error('[direct-edit-close] REFUSING to run against the live crm_db')
    }

    const moduleRef = await Test.createTestingModule({ imports: [TestDatabaseModule] }).compile()
    await moduleRef.init()
    dbSvc = moduleRef.get(DatabaseService)
    svc = makeTransactionsService({
      db: dbSvc,
      invoicesService: stubInvoices,
      documentsService: {} as never,
      nbuCurrencyService: fakeNbu,
    })
    settleSvc = new PendingSettlementService(dbSvc, stubInvoices, fakeNbu)
    balanceSvc = new BalanceService(dbSvc, fakeNbu)
    summarySvc = new SummaryService(dbSvc, fakeNbu)

    const db = dbSvc.db
    await clearLedger()
    await db.delete(projects).where(eq(projects.id, PROJECT))
    await db.delete(users).where(inArray(users.id, TEST_OWN_USER_IDS))
    await db
      .insert(users)
      .values(
        [SENIOR, DROP, ADMIN].map((user) => ({
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
          seniorSharePercent: user.role === 'SENIOR' ? SENIOR_SHARE : 0,
          ...(user.role === 'DROP' && { dropSharePercent: DROP_SHARE }),
          googleId: `test-google-${user.id}`,
        })),
      )
      .onConflictDoNothing()
    await db.insert(projects).values({
      id: PROJECT,
      name: 'Direct Close Project',
      companyName: 'Direct Close Co',
      domain: 'fintech',
      startDate: new Date('2025-01-01'),
      seniorId: SENIOR.id,
      dropId: DROP.id,
      currency: 'USDT',
      rate: 1000,
      paymentType: 'USDT',
    })
  })

  // S2 (design note D11): booking and a default-payer settle resolve the sole active ADMIN.
  let restoreSoleAdmin: (() => Promise<void>) | undefined
  beforeEach(async () => {
    await clearLedger()
    reissued.length = 0
    restoreSoleAdmin = await isolateSoleAdmin(dbSvc.db, MAKSYM_ID)
  })
  afterEach(async () => {
    await restoreSoleAdmin?.()
    restoreSoleAdmin = undefined
  })

  afterAll(async () => {
    if (dbSvc) {
      await clearLedger()
      await dbSvc.db.delete(projects).where(eq(projects.id, PROJECT))
      await dbSvc.db.delete(users).where(inArray(users.id, TEST_OWN_USER_IDS))
    }
    if (_pool) await _pool.end()
  })

  // ── the same resulting state as the cascade's close ──────────────────────

  describe.each([
    { kind: 'senior', creditor: SENIOR.id, paid: SENIOR_PAID },
    { kind: 'drop', creditor: DROP.id, paid: DROP_PAID },
  ])('$kind share', ({ creditor, paid }) => {
    it('closed by a direct edit equals the same share closed by the cascade, column by column', async () => {
      await settleBoth()
      const settled = await stateOf(creditor)

      await editIncome(REOPENED_INCOME)
      await editIncome(SETTLED_INCOME)
      const closedByCascade = await stateOf(creditor)

      await editIncome(REOPENED_INCOME)
      const { row } = await shareOf(creditor)
      expect(row.status).toBe('PENDING_PAYMENT')
      await directEdit(row.id, { amount: paid })

      const closedDirectly = await stateOf(creditor)
      expect(closedDirectly).toEqual(closedByCascade)
      expect(closedDirectly).toEqual(settled)
      expect(closedDirectly.obligation['status']).toBe('PAID')
    })

    it('an amount below the paid one is held at the paid one, and that closes the share too', async () => {
      const { row } = await reopened(creditor)

      await directEdit(row.id, { amount: paid - 1 })

      await expectClosedAt(creditor, paid)
    })

    it('one minor unit left to pay keeps the share open, with both amounts in step', async () => {
      const { row } = await reopened(creditor)

      await directEdit(row.id, { amount: paid + 0.000001 })

      await expectStillOpen(creditor, (paid + 0.000001).toFixed(6))
    })
  })

  it('leaves the other share of the same income alone', async () => {
    const { row } = await reopened(SENIOR.id)
    const drop = await stateOf(DROP.id)

    await directEdit(row.id, { amount: SENIOR_PAID })

    await expectClosedAt(SENIOR.id, SENIOR_PAID)
    expect(await stateOf(DROP.id)).toEqual(drop)
  })

  // ── the record: who closed it and what caused it ─────────────────────────

  it('journals the close as caused by the edited row itself, next to the amount change', async () => {
    const { obligation, row } = await reopened(SENIOR.id)
    const source = await sourceIncome()

    await directEdit(row.id, { amount: SENIOR_PAID - 1 })

    const closes = await journalFor(row.id, 'CASCADE_CLOSE')
    expect(closes).toHaveLength(1)
    expect(closes[0]!.actorId).toBe(ADMIN.id)
    expect(closes[0]!.metadata).toEqual({
      obligationId: obligation.id,
      causedBy: row.id,
      directEdit: true,
      settledAmount: SENIOR_PAID,
      sharePercent: SENIOR_SHARE,
      before: {
        amount: 2 * SENIOR_PAID,
        type: 'SENIOR_PENDING_PAYOUT',
        status: 'PENDING_PAYMENT',
        originalAmount: null,
        originalCurrency: null,
        exchangeRate: null,
      },
      after: { amount: SENIOR_PAID, type: 'SENIOR_INCOME', status: 'PAID' },
    })
    expect(closes[0]!.metadata).not.toMatchObject({ causedBy: source.id })
    const edits = await journalFor(row.id, 'AMOUNT_OR_RECEIVER_CHANGE')
    expect(edits).toHaveLength(1)
    expect(edits[0]!.metadata).toMatchObject({ amount: { flooredFrom: SENIOR_PAID - 1 } })
    expect(reissued).toContain(row.id)
  })

  // ── what else the same save carries ──────────────────────────────────────

  it('keeps the note, the receipt and the date sent together with the closing amount', async () => {
    const { row } = await reopened(SENIOR.id)
    const receiptExternalUrl = 'https://example.com/closing-receipt'

    await directEdit(row.id, {
      amount: SENIOR_PAID,
      notes: 'typed with the closing amount',
      receiptExternalUrl,
      txDate: formatTransactionBusinessDate(row.txDate!),
    })

    const { row: closed } = await expectClosedAt(SENIOR.id, SENIOR_PAID)
    expect(closed.notes).toBe('typed with the closing amount')
    expect(closed.receiptExternalUrl).toBe(receiptExternalUrl)
    expect(closed.txDate).toEqual(row.txDate)
    const receipts = [
      ...(await journalFor(row.id, 'ATTACH')),
      ...(await journalFor(row.id, 'REPLACE')),
    ]
    expect(receipts.map(({ metadata }) => metadata)).toContainEqual(
      expect.objectContaining({ newExtUrl: receiptExternalUrl }),
    )
  })

  // A row that was paid keeps its business date, so there is no other date for a close to keep.
  it('another date refuses the whole save: nothing is written, the share stays open', async () => {
    const { row } = await reopened(SENIOR.id)
    const before = await stateOf(SENIOR.id)

    await expect(
      directEdit(row.id, { amount: SENIOR_PAID, notes: 'typed', txDate: '2020-01-15' }),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_LOCKED_ROW' } })

    expect(await stateOf(SENIOR.id)).toEqual(before)
  })

  it('a stored note sent back unchanged gives way to the settle note', async () => {
    const { obligation, row } = await reopened(SENIOR.id)
    expect(row.notes).toBeTruthy()

    await directEdit(row.id, { amount: SENIOR_PAID, notes: row.notes })

    const { row: closed } = await expectClosedAt(SENIOR.id, SENIOR_PAID)
    expect(closed.notes).toBe(settledObligationNote(false, obligation.id))
  })

  // ── no money moves ───────────────────────────────────────────────────────

  describe('balances', () => {
    /** The admin's view: the other roles get no holdings, and comparing nothing proves nothing. */
    async function adminSummary() {
      const summary = await summarySvc.getSummary(ADMIN)
      if (!('dropBalances' in summary)) throw new Error('an admin summary carries every holding')
      expect(summary.adminBalances.map(({ userId }) => userId)).toContain(ADMIN.id)
      expect(summary.dropBalances.map(({ userId }) => userId)).toContain(DROP.id)
      return summary
    }

    /** Every account a share can be paid from, and every drop holding but this drop's own. */
    async function wallets() {
      const summary = await adminSummary()
      return {
        company: await computeCompanyAccountBalanceFromLedger(dbSvc.db),
        admin: await balanceSvc.getAdminBalance(ADMIN.id),
        adminHoldings: summary.adminBalances,
        otherDropHoldings: summary.dropBalances.filter(({ userId }) => userId !== DROP.id),
      }
    }

    /**
     * What each creditor has received. These readers count PAID rows only, so the REOPEN (not the
     * close) takes the sum already paid out of them, and any close shows it again: a figure equal
     * to the one right after the payment is the proof that the close added nothing of its own.
     */
    async function received() {
      const summary = await adminSummary()
      return {
        senior: await balanceSvc.getSeniorBalance(SENIOR.id),
        drop: {
          earned: await balanceSvc.getTotalEarned(DROP.id),
          holding: summary.dropBalances.find(({ userId }) => userId === DROP.id),
        },
      }
    }

    it.each([
      { kind: 'senior' as const, creditor: SENIOR.id, paid: SENIOR_PAID, by: 'an admin' },
      { kind: 'drop' as const, creditor: DROP.id, paid: DROP_PAID, by: 'an admin' },
      { kind: 'senior' as const, creditor: SENIOR.id, paid: SENIOR_PAID, by: 'the company' },
      { kind: 'drop' as const, creditor: DROP.id, paid: DROP_PAID, by: 'the company' },
    ])(
      'the close of a $kind share paid by $by moves no money',
      async ({ kind, creditor, paid, by }) => {
        const companyBefore = await computeCompanyAccountBalanceFromLedger(dbSvc.db)
        await settleBoth()
        const { row } = await shareOf(creditor)
        if (by === 'the company') {
          // The historical funding of a share; new settles are paid by an admin.
          await dbSvc.db
            .update(transactions)
            .set({ fundingSource: 'COMPANY_ACCOUNT', senderId: null })
            .where(eq(transactions.id, row.id))
        }
        const receivedWhenPaid = await received()
        await editIncome(REOPENED_INCOME)
        const walletsBefore = await wallets()
        const rowsBefore = await dbSvc.db.$count(transactions)

        await directEdit(row.id, { amount: paid })

        await expectClosedAt(creditor, paid)
        expect(await wallets()).toEqual(walletsBefore)
        expect(walletsBefore.company).toBeCloseTo(
          companyBefore - (by === 'the company' ? paid : 0),
          6,
        )
        expect(await dbSvc.db.$count(transactions)).toBe(rowsBefore)
        expect((await received())[kind]).toEqual(receivedWhenPaid[kind])
      },
    )
  })

  // ── what never closes ────────────────────────────────────────────────────

  it('a share nothing was ever paid on stays open whatever the amount', async () => {
    await svc.declareUsdtProjectIncome(
      {
        projectId: PROJECT,
        amount: SETTLED_INCOME,
        receiverId: ADMIN.id,
        idempotencyKey: randomUUID(),
        receiptExternalUrl: `https://etherscan.io/address/0x${randomUUID().replace(/-/g, '')}`,
      },
      ADMIN,
    )
    const { row } = await shareOf(SENIOR.id)

    await directEdit(row.id, { amount: 1 })

    await expectStillOpen(SENIOR.id, '1.000000')
  })

  // ── one currency for the row, the paid amount and the debt ───────────────

  describe('a share whose currencies differ', () => {
    const PAIR = 'FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE'
    const DEBT = 'FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH'

    /** No API path writes these states today; they are set by hand to pin the rule. */
    async function reopenedWith(
      row: Partial<typeof transactions.$inferInsert> = {},
      obligationCurrency: 'USDT' | 'USD' = 'USDT',
    ) {
      const share = await reopened(SENIOR.id)
      await dbSvc.db
        .update(transactions)
        .set({ settledCurrency: 'USDT', ...row })
        .where(eq(transactions.id, share.row.id))
      await dbSvc.db
        .update(pendingObligations)
        .set({ currency: obligationCurrency })
        .where(eq(pendingObligations.id, share.obligation.id))
      return share
    }

    async function expectRefused(
      id: string,
      data: Parameters<typeof directEdit>[1],
      response: Record<string, unknown>,
    ) {
      const before = await stateOf(SENIOR.id)
      await expect(directEdit(id, data)).rejects.toMatchObject({ status: 400, response })
      expect(await stateOf(SENIOR.id)).toEqual(before)
      expect(await journalFor(id, 'AMOUNT_OR_RECEIVER_CHANGE')).toHaveLength(0)
      expect(await journalFor(id, 'CASCADE_CLOSE')).toHaveLength(0)
    }

    const expectPreviewRefused = (id: string, response: Record<string, unknown>) =>
      expect(svc.getEditCascadePreview(id, SENIOR_PAID, ADMIN)).rejects.toMatchObject({
        status: 400,
        response,
      })

    // Down to the paid figure, below it, and above it: none is comparable across currencies.
    it.each([SENIOR_PAID, 1, 3 * SENIOR_PAID])(
      'paid in another currency: an amount of %d is refused and nothing is written',
      async (amount) => {
        const { row } = await reopenedWith({ settledCurrency: 'USD' })
        await expectRefused(
          row.id,
          { amount, currency: 'USDT', notes: 'a note' },
          { code: PAIR, params: { settledCurrency: 'USD', currency: 'USDT' } },
        )
      },
    )

    it('paid in a currency that was never recorded: refused', async () => {
      const { row } = await reopenedWith({ settledCurrency: null })
      const refusal = { code: PAIR, params: { settledCurrency: 'UNKNOWN', currency: 'USDT' } }
      await expectRefused(row.id, { amount: SENIOR_PAID }, refusal)
      await expectPreviewRefused(row.id, refusal)
    })

    it('a new currency is judged against the paid one, with or without a new amount', async () => {
      const { row } = await reopenedWith()
      const refusal = { code: PAIR, params: { settledCurrency: 'USDT', currency: 'USD' } }
      await expectRefused(row.id, { amount: SENIOR_PAID, currency: 'USD' }, refusal)
      await expectRefused(row.id, { currency: 'USD' }, refusal)
    })

    it('a share nothing was paid on keeps the currency of its open obligation', async () => {
      const { row } = await reopenedWith({ settledAmount: null, settledCurrency: null })
      await expectRefused(row.id, { currency: 'USD' }, { code: DEBT })
      await expectRefused(row.id, { amount: 1, currency: 'USD' }, { code: DEBT })
    })

    it('an obligation already in another currency: an amount edit is refused', async () => {
      const { row } = await reopenedWith({}, 'USD')
      await expectRefused(row.id, { amount: SENIOR_PAID }, { code: DEBT })
      await expectPreviewRefused(row.id, { code: DEBT })
    })

    it('the currency can go back to the one of the debt, and that alone closes nothing', async () => {
      const paid = SENIOR_PAID.toFixed(6)
      const { obligation, row } = await reopenedWith({ currency: 'USD', amount: paid })
      await dbSvc.db
        .update(pendingObligations)
        .set({ amount: paid })
        .where(eq(pendingObligations.id, obligation.id))

      await directEdit(row.id, { amount: SENIOR_PAID, currency: 'USDT' })

      await expectStillOpen(SENIOR.id, paid)
      const after = await shareOf(SENIOR.id)
      expect(after.row.currency).toBe('USDT')
      expect(after.obligation.currency).toBe('USDT')
    })

    it('a note saves with the form sending the stored amount and currency back', async () => {
      // Below the paid figure: the floor must not raise it, the currencies do not compare.
      const { obligation, row } = await reopenedWith({ settledCurrency: 'USD', amount: '100' })

      await directEdit(row.id, { amount: 100, currency: 'USDT', notes: 'a note' })

      const after = await shareOf(SENIOR.id)
      expect(after.row).toMatchObject({ amount: '100.000000', currency: 'USDT', notes: 'a note' })
      expect(after.obligation.amount).toBe(obligation.amount)
      expect(await journalFor(row.id, 'AMOUNT_OR_RECEIVER_CHANGE')).toHaveLength(0)
    })
  })

  it('an obligation that is not PENDING is never rewritten, and the row stays as it was', async () => {
    const { obligation, row } = await reopened(SENIOR.id)
    await dbSvc.db
      .update(pendingObligations)
      .set({ status: 'CANCELLED' })
      .where(eq(pendingObligations.id, obligation.id))

    await directEdit(row.id, { amount: SENIOR_PAID })

    const after = await shareOf(SENIOR.id)
    expect(after.obligation.status).toBe('CANCELLED')
    expect(after.obligation.amount).toBe(obligation.amount)
    expect(after.row.status).toBe('PENDING_PAYMENT')
    expect(await journalFor(row.id, 'CASCADE_CLOSE')).toHaveLength(0)
  })

  it('an edit that does not move the amount never closes, even with nothing left to pay', async () => {
    const { obligation, row } = await reopened(SENIOR.id)
    // The state a direct edit left behind before this decision.
    const stored = SENIOR_PAID.toFixed(6)
    await dbSvc.db.update(transactions).set({ amount: stored }).where(eq(transactions.id, row.id))
    await dbSvc.db
      .update(pendingObligations)
      .set({ amount: stored })
      .where(eq(pendingObligations.id, obligation.id))

    await directEdit(row.id, { notes: 'a note' })
    await directEdit(row.id, { receiptExternalUrl: 'https://example.com/receipt' })
    await directEdit(row.id, { amount: SENIOR_PAID })

    await expectStillOpen(SENIOR.id, stored)
    expect((await shareOf(SENIOR.id)).row.notes).toBe('a note')
  })

  // ── concurrency: real locks, both orders ─────────────────────────────────

  describe('races', () => {
    const codeOf = (outcome: unknown) =>
      outcome === null
        ? null
        : ((outcome as { response?: { code?: string } }).response?.code ?? String(outcome))

    /** Queue `first`, then `second`, behind a rival's lock on the row; then let them go. */
    async function raceFor(
      lockedId: string,
      first: () => Promise<unknown>,
      second: () => Promise<unknown>,
      table: 'pending_obligations' | 'transactions' = 'pending_obligations',
    ) {
      const rival = await _pool!.connect()
      try {
        await rival.query('BEGIN')
        await rival.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [lockedId])
        const a = outcomeOf(first())
        await waitUntilBlockedBy(_pool!, rival, 1)
        const b = outcomeOf(second())
        await waitUntilBlockedBy(_pool!, rival, 2)
        await rival.query('ROLLBACK')
        return (await Promise.all([a, b])).map(codeOf)
      } finally {
        rival.release(true)
      }
    }

    it('direct edit, then settle: the edit closes, the settle finds nothing to pay', async () => {
      const { obligation, row } = await reopened(SENIOR.id)

      const outcomes = await raceFor(
        obligation.id,
        () => directEdit(row.id, { amount: SENIOR_PAID }),
        () => settleSvc.settleByAdmin(obligation.id, ADMIN),
      )

      expect(outcomes).toEqual([null, 'FINANCE_OBLIGATION_ALREADY_CLOSED'])
      await expectClosedAt(SENIOR.id, SENIOR_PAID)
      expect(await journalFor(row.id, 'CASCADE_CLOSE')).toHaveLength(1)
    })

    it('settle, then direct edit: the payment stands whole and the edit is refused', async () => {
      const { obligation, row } = await reopened(SENIOR.id)

      const outcomes = await raceFor(
        obligation.id,
        () => settleSvc.settleByAdmin(obligation.id, ADMIN),
        () => directEdit(row.id, { amount: SENIOR_PAID }),
      )

      expect(outcomes).toEqual([null, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'])
      await expectClosedAt(SENIOR.id, 2 * SENIOR_PAID)
      expect(await journalFor(row.id, 'CASCADE_CLOSE')).toHaveLength(0)
    })

    /** The cascade save, with the preview taken before the race. */
    async function incomeEdit(amount: number) {
      const source = await sourceIncome()
      const preview = await svc.getEditCascadePreview(source.id, amount, ADMIN)
      return () =>
        svc.adminUpdateTransaction(source.id, { amount, cascadeVersion: preview.version! }, ADMIN)
    }

    it('direct edit, then a cascade edit of the income: the share closes once, the preview is stale', async () => {
      const { obligation, row } = await reopened(SENIOR.id)

      const outcomes = await raceFor(
        obligation.id,
        () => directEdit(row.id, { amount: SENIOR_PAID }),
        await incomeEdit(3 * SETTLED_INCOME),
      )

      expect(outcomes).toEqual([null, 'FINANCE_CASCADE_PREVIEW_STALE'])
      await expectClosedAt(SENIOR.id, SENIOR_PAID)
      expect(await journalFor(row.id, 'CASCADE_CLOSE')).toHaveLength(1)
    })

    it('a cascade edit that raises the share, then the direct edit: the raised debt is not closed unseen', async () => {
      const { obligation, row } = await reopened(SENIOR.id)

      const outcomes = await raceFor(obligation.id, await incomeEdit(3 * SETTLED_INCOME), () =>
        directEdit(row.id, { amount: SENIOR_PAID }),
      )

      expect(outcomes).toEqual([null, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'])
      await expectStillOpen(SENIOR.id, (3 * SENIOR_PAID).toFixed(6))
    })

    it('a cascade edit that closes the share, then the direct edit: closed once', async () => {
      const { obligation, row } = await reopened(SENIOR.id)

      const outcomes = await raceFor(obligation.id, await incomeEdit(SETTLED_INCOME), () =>
        directEdit(row.id, { amount: SENIOR_PAID }),
      )

      expect(outcomes).toEqual([null, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'])
      await expectClosedAt(SENIOR.id, SENIOR_PAID)
      expect(await journalFor(row.id, 'CASCADE_CLOSE')).toHaveLength(1)
    })

    it('a note saved from a stale form never puts an old currency back', async () => {
      const { row } = await reopened(SENIOR.id)
      await dbSvc.db
        .update(transactions)
        .set({ currency: 'USD' })
        .where(eq(transactions.id, row.id))

      const outcomes = await raceFor(
        row.id,
        () => directEdit(row.id, { currency: 'USDT' }),
        () => directEdit(row.id, { currency: 'USD', notes: 'a note' }),
        'transactions',
      )

      expect(outcomes).toEqual([null, null])
      const after = await shareOf(SENIOR.id)
      expect(after.row).toMatchObject({ currency: 'USDT', notes: 'a note' })
    })

    /** 41000 UAH, waiting to be paid: a row with no obligation to queue the edits on. */
    async function pendingSalary() {
      const id = randomUUID()
      await dbSvc.db.insert(transactions).values(
        withPeriodMonth({
          id,
          type: 'SALARY',
          status: 'PENDING',
          amount: '41000',
          currency: 'UAH',
          projectId: PROJECT,
          receiverId: SENIOR.id,
          createdBy: ADMIN.id,
          txDate: new Date('2026-12-01T12:00:00.000Z'),
        }),
      )
      return id
    }

    type DirectEdit = Parameters<typeof directEdit>[1]
    const CHANGED = 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'

    it.each<[string, DirectEdit, DirectEdit, string | null, Record<string, unknown>]>([
      [
        'a currency edit, then an amount edit: the amount is refused',
        { currency: 'USD' },
        { amount: 42000 },
        CHANGED,
        { amount: '41000.000000', currency: 'USD' },
      ],
      [
        'an amount edit, then a currency edit: the currency is refused',
        { amount: 42000 },
        { currency: 'USD' },
        CHANGED,
        { amount: '42000.000000', currency: 'UAH' },
      ],
      [
        'a currency edit that resends the amount it read: the newer amount stays',
        { amount: 42000 },
        { amount: 41000, currency: 'USD' },
        CHANGED,
        { amount: '42000.000000', currency: 'UAH' },
      ],
      [
        'a note saved with the figures it read: saved, and neither figure moves',
        { amount: 1000, currency: 'USD' },
        { amount: 41000, currency: 'UAH', notes: 'a note' },
        null,
        { amount: '1000.000000', currency: 'USD', notes: 'a note' },
      ],
    ])('a row without an obligation, %s', async (_label, first, second, code, stored) => {
      const id = await pendingSalary()

      const outcomes = await raceFor(
        id,
        () => directEdit(id, first),
        () => directEdit(id, second),
        'transactions',
      )

      expect(outcomes).toEqual([null, code])
      const row = await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, id) })
      expect(row).toMatchObject(stored)
    })

    it.each<[string, DirectEdit, DirectEdit, string]>([
      ['the currency first', { currency: 'USDT' }, { amount: 300, currency: 'USDT' }, '520.000000'],
      ['the amount first', { amount: 300, currency: 'USDT' }, { currency: 'USDT' }, '300.000000'],
    ])(
      'an open share, one edit of the currency and one of the amount, %s: the second is refused',
      async (_label, first, second, amount) => {
        const { obligation, row } = await reopened(SENIOR.id)
        await dbSvc.db
          .update(transactions)
          .set({ currency: 'USD', settledAmount: null, settledCurrency: null })
          .where(eq(transactions.id, row.id))

        const outcomes = await raceFor(
          obligation.id,
          () => directEdit(row.id, first),
          () => directEdit(row.id, second),
        )

        expect(outcomes).toEqual([null, CHANGED])
        const after = await shareOf(SENIOR.id)
        expect(after.row).toMatchObject({ amount, currency: 'USDT' })
        expect(after.obligation).toMatchObject({ amount, currency: 'USDT' })
      },
    )

    it('two direct edits: the second never writes over the close', async () => {
      const { obligation, row } = await reopened(SENIOR.id)

      const outcomes = await raceFor(
        obligation.id,
        () => directEdit(row.id, { amount: SENIOR_PAID }),
        () => directEdit(row.id, { amount: 3 * SENIOR_PAID }),
      )

      expect(outcomes).toEqual([null, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'])
      await expectClosedAt(SENIOR.id, SENIOR_PAID)
      expect(await journalFor(row.id, 'CASCADE_CLOSE')).toHaveLength(1)
    })
  })
})
