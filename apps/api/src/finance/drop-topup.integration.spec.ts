import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import type { SessionUser } from '@crm/shared'
import { MAKSYM_ID } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { DocumentsService } from '../documents/documents.service'
import { PendingSettlementService } from './pending-settlement.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { computeCompanyAccountBalanceFromLedger } from './company-account-balance'
import type { EtherscanService } from './etherscan.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import {
  companyAccount,
  documents,
  pendingObligations,
  projects,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'

/**
 * task-drop-topup (task 3b of the paid-transaction-edit-cascade decomposition)
 * — closing the REMAINDER of a partly paid drop obligation, against real
 * Postgres.
 *
 * WHY A REAL DATABASE IS NOT OPTIONAL HERE. The two figures this task moves —
 * `transactions.amount` and `transactions.settled_amount` on a drop row — are
 * now written by ONE `sql\`coalesce(...) + delta\`` expression, and Stryker has
 * no mutator for arithmetic inside a template literal. The unit double
 * (`pending-settlement.drop-currency.spec.ts`) can prove the two expressions are
 * IDENTICAL, which is the property that makes them unable to disagree; only
 * Postgres can prove what they EVALUATE TO. The mutation gate cannot execute
 * this file at all (`.claude/rules/common/mutation-gate-integration-specs.md`),
 * so the two are complements, never duplicates.
 *
 * THE FIXTURE, and why it is shaped this way (inherited from
 * `cascade-apply.integration.spec.ts`, same reasoning): the source income is
 * declared to an ADMIN PERSONALLY, so `funding_source` stays NULL on it and it
 * sits in NO ledger term. The drop settle IS company-funded, so the drop
 * derivative — and nothing else — moves the company balance. That is what lets
 * every balance assertion below be an exact equality instead of "equal after
 * subtracting the income delta".
 *
 * The senior derivative of the same income is never settled here, so it too
 * stays out of every ledger term; it exists only because a project has a
 * senior.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api exec vitest run drop-topup.integration.spec
 */

const SENIOR: SessionUser = {
  id: 'd0b70b00-0000-4000-bb00-000000000001',
  email: 'drop-topup-senior@test.spec',
  displayName: 'Top-up Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 20,
  locale: 'uk',
  legalFullName: null,
}
const DROP: SessionUser = {
  ...SENIOR,
  id: 'd0b70b00-0000-4000-bb00-000000000002',
  email: 'drop-topup-drop@test.spec',
  displayName: 'Top-up Drop',
  role: 'DROP',
}
const ADMIN: SessionUser = {
  ...SENIOR,
  id: MAKSYM_ID,
  email: 'drop-topup-admin@test.spec',
  displayName: 'Top-up Admin',
  role: 'ADMIN',
  seniorSharePercent: 0,
}

const TEST_OWN_USER_IDS = [SENIOR.id, DROP.id]
const ACCOUNT_ID = 'd0b70b00-0000-4000-cc00-000000000001'
const PROJECT = 'd0b70b00-0000-4000-dd00-000000000001'
const DEPOSIT_LABEL = 'drop-topup-spec-deposit'
const SENIOR_SHARE = 20
/** 10% of a 1000 income is 100, and of 1300 is 130 — every figure below is exact. */
const DROP_SHARE = 10
const WALLET = '0xD0B0FF0000000000000000000000000000000abc'

/** A rate that is nowhere near 1, so a UAH figure can never be mistaken for a USDT one. */
const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20260823' }),
}
const fakeEtherscan = {
  verifyDeposit: () =>
    Promise.resolve({
      found: false,
      toMatches: false,
      confirmed: false,
      confirmations: 0,
      amountUsdt: null,
    }),
} as unknown as EtherscanService

/** Same rationale as `cascade-apply.integration.spec.ts`: the invoice side has its own real-DB coverage. */
const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
  voidAndReissueInvoiceForAmountEdit: () => Promise.resolve(),
  reissueSalaryInvoiceIfVoided: () => Promise.resolve('NOT_NEEDED'),
} as never
const stubDocuments = {} as never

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

@Module({
  imports: [TestDatabaseModule],
  providers: [
    {
      provide: TransactionsService,
      useFactory: (db: DatabaseService) =>
        makeTransactionsService({
          db,
          invoicesService: stubInvoices,
          documentsService: stubDocuments,
          nbuCurrencyService: fakeNbu as NbuCurrencyService,
          etherscanService: fakeEtherscan,
        }),
      inject: [DatabaseService],
    },
    {
      provide: PendingSettlementService,
      useFactory: (db: DatabaseService) =>
        new PendingSettlementService(db, stubInvoices as never, fakeNbu as NbuCurrencyService),
      inject: [DatabaseService],
    },
  ],
})
class DropTopUpTestModule {}

describe.skipIf(!hasDatabaseUrl())('task-drop-topup — closing a drop remainder for real', () => {
  let svc: TransactionsService
  let settleSvc: PendingSettlementService
  let dbSvc: DatabaseService

  const FIRST_RECEIPT = 'https://etherscan.io/address/0xfirstdroppayment'
  const SECOND_RECEIPT = 'https://etherscan.io/address/0xseconddroppayment'

  function declare(amount: number) {
    return svc.declareUsdtProjectIncome(
      {
        projectId: PROJECT,
        amount,
        receiverId: ADMIN.id,
        idempotencyKey: randomUUID(),
        receiptExternalUrl: `https://etherscan.io/address/0x${randomUUID().replace(/-/g, '')}`,
        // SR-809-H-1 (CR-H-1): the income — and so the drop obligation derived
        // from it — is dated a few days BACK, which is what makes two distinct
        // settle days legal below. See the `dayOf` comment for why that matters.
        // Well inside the 31-day backdating window, so no reason is required.
        txDate: SOURCE_TX_DATE,
      },
      ADMIN,
    )
  }

  async function sourceIncome() {
    const row = await dbSvc.db.query.transactions.findFirst({
      where: and(eq(transactions.projectId, PROJECT), eq(transactions.type, 'ADMIN_INCOME')),
    })
    if (!row) throw new Error('no source income row')
    return row
  }

  async function derivativeFor(creditorId: string) {
    const obligation = await dbSvc.db.query.pendingObligations.findFirst({
      where: eq(pendingObligations.creditorUserId, creditorId),
    })
    if (!obligation) throw new Error(`no obligation for creditor ${creditorId}`)
    const row = await dbSvc.db.query.transactions.findFirst({
      where: eq(transactions.id, obligation.sourceTransactionId),
    })
    if (!row) throw new Error('no derivative row for the obligation')
    return { obligation, row }
  }

  const balance = () => computeCompanyAccountBalanceFromLedger(dbSvc.db)

  /** Preview + apply, the way the UI does it: the token always comes from the preview. */
  async function editWithPreview(sourceId: string, newAmount: number) {
    const preview = await svc.getEditCascadePreview(sourceId, newAmount, ADMIN)
    await svc.adminUpdateTransaction(
      sourceId,
      { amount: newAmount, cascadeVersion: preview.version! },
      ADMIN,
    )
    return preview
  }

  /**
   * Dates of record for the two payments. Computed rather than hard-coded: the
   * obligation is created by the fixture at run time, and the settle is bounded
   * at BOTH ends relative to it.
   *
   * SR-809-H-1 (CR-H-1) — why these moved. `SECOND_TX_DATE` used to be
   * `dayOf(1)`, i.e. tomorrow, and the comment here recorded only the LOWER
   * bound ("the settle refuses a txDate earlier than the obligation's creation
   * day") — so going forwards was simply the cheap way to obtain a second
   * distinct day. Owner decision D-2 then added the upper bound, and a drop
   * top-up is an EXECUTED settle: it books a PAID `PAYOUT_DROP` row for money
   * that has already moved, so it cannot be dated tomorrow. The policy was
   * right to refuse it and the fixture was wrong.
   *
   * What the test actually needs is two DISTINGUISHABLE days, not a future one
   * — it asserts that the row's single `txDate` column is overwritten by the
   * second payment while the first survives only in the audit journal. So the
   * source income is backdated (`SOURCE_TX_DATE`) and both payments sit in the
   * past, between that day and today. That is also what two real payments on
   * different days look like.
   */
  const dayOf = (offsetDays: number) =>
    new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10)
  const SOURCE_TX_DATE = dayOf(-5)
  const FIRST_TX_DATE = dayOf(-3)
  const SECOND_TX_DATE = dayOf(-1)

  /** The company-funded drop settle this task is about, receipt and date and all. */
  function settleDropFromCompany(
    obligationId: string,
    receiptExternalUrl: string,
    txDate: string = FIRST_TX_DATE,
  ) {
    return settleSvc.settleByAdmin(obligationId, ADMIN, {
      fundingSource: 'COMPANY_ACCOUNT',
      currency: 'USDT',
      receiptExternalUrl,
      txDate,
    })
  }

  /** declare 1000 → drop IOU of 100 → pay it from the company account. */
  async function paidDropOf100() {
    await declare(1000)
    const first = await derivativeFor(DROP.id)
    await settleDropFromCompany(first.obligation.id, FIRST_RECEIPT)
    return sourceIncome()
  }

  async function clearLedger() {
    await dbSvc.db
      .delete(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, TEST_OWN_USER_IDS))
    await dbSvc.db.delete(transactions).where(eq(transactions.projectId, PROJECT))
    await dbSvc.db.delete(transactions).where(eq(transactions.senderLabel, DEPOSIT_LABEL))
    await sweepOrphanConsumedTxHashes(dbSvc)
  }

  beforeAll(async () => {
    const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const which = await probe.query('SELECT current_database() AS db')
    if (which.rows[0]?.db === 'crm_db') {
      await probe.end()
      throw new Error('[drop-topup] REFUSING to run against the live crm_db')
    }
    const check = await probe.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_name='transactions' AND column_name='settled_amount' LIMIT 1`,
    )
    await probe.end()
    if (check.rowCount === 0) {
      throw new Error('[drop-topup] FAILED — schema not migrated (no transactions.settled_amount)')
    }

    const moduleRef = await Test.createTestingModule({ imports: [DropTopUpTestModule] }).compile()
    await moduleRef.init()
    svc = moduleRef.get(TransactionsService)
    settleSvc = moduleRef.get(PendingSettlementService)
    dbSvc = moduleRef.get(DatabaseService)

    const db = dbSvc.db
    await clearLedger()
    await db.delete(projects).where(eq(projects.id, PROJECT))
    await db.delete(users).where(inArray(users.id, TEST_OWN_USER_IDS))
    await db
      .insert(users)
      .values([
        {
          id: SENIOR.id,
          email: SENIOR.email,
          displayName: SENIOR.displayName,
          role: SENIOR.role,
          seniorSharePercent: SENIOR_SHARE,
          googleId: `test-google-${SENIOR.id}`,
        },
        {
          id: DROP.id,
          email: DROP.email,
          displayName: DROP.displayName,
          role: DROP.role,
          dropSharePercent: DROP_SHARE,
          googleId: `test-google-${DROP.id}`,
        },
        {
          id: ADMIN.id,
          email: ADMIN.email,
          displayName: ADMIN.displayName,
          role: ADMIN.role,
          seniorSharePercent: 0,
          googleId: `test-google-${ADMIN.id}`,
        },
      ])
      .onConflictDoNothing()
    await db
      .insert(projects)
      .values({
        id: PROJECT,
        name: 'Drop Top-up Project',
        companyName: 'Top-up Co',
        domain: 'fintech',
        startDate: new Date('2025-01-01'),
        seniorId: SENIOR.id,
        dropId: DROP.id,
        currency: 'USDT',
        rate: 1000,
        paymentType: 'USDT',
      })
      .onConflictDoNothing()

    const existing = await db.query.companyAccount.findFirst()
    if (!existing) {
      await db.insert(companyAccount).values({ id: ACCOUNT_ID, walletAddress: WALLET })
    } else {
      await db.update(companyAccount).set({ walletAddress: WALLET })
    }
  })

  beforeEach(async () => {
    await clearLedger()
    await dbSvc.db.insert(transactions).values(
      withPeriodMonth({
        type: 'COMPANY_DEPOSIT',
        status: 'PAID',
        amount: '100000',
        currency: 'USDT',
        senderLabel: DEPOSIT_LABEL,
        createdBy: MAKSYM_ID,
        txDate: resolveTransactionDate(null),
      }),
    )
  })

  // S2 (L-B, D11): IOU booking and settle resolve the sole active ADMIN; archive the others per test.
  let restoreSoleAdmin: (() => Promise<void>) | undefined
  beforeEach(async () => {
    restoreSoleAdmin = await isolateSoleAdmin(drizzle(_pool as Pool), MAKSYM_ID)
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

  // ── risk 1 — the drop must not be paid the whole obligation twice ────────

  it('risk 1: the top-up pays the REMAINDER — the accumulator reaches 130, not 230', async () => {
    // The expensive failure this task can produce. Lifting the two refusals
    // without switching the conversion input pays 130 on a debt of which 100 is
    // already paid: 230 is paid for a 130 obligation, and the drop is
    // 100 USDT richer than anyone owed them.
    const source = await paidDropOf100()
    const afterFirstPayment = await balance()

    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)

    await settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT)

    // S2: every settle is ADMIN_PERSONAL paid by the sole ADMIN, so the company
    // ledger does not move on either payment.
    expect(await balance()).toBeCloseTo(afterFirstPayment, 6)

    const closed = await derivativeFor(DROP.id)
    expect(closed.row.fundingSource).toBe('ADMIN_PERSONAL')
    expect(closed.row.senderId).toBe(ADMIN.id)
    expect(closed.row.settledAmount).toBe('130.000000')
    expect(closed.row.amount).toBe('130.000000')
    // The unit label travels with each figure — a number without one is how
    // this class of defect gets written in the first place.
    expect(closed.row.settledCurrency).toBe('USDT')
    expect(closed.row.currency).toBe('USDT')
    expect(closed.obligation.status).toBe('PAID')
    expect(closed.obligation.currency).toBe('USDT')
  })

  // ── risk 2 / risk 3 — the payment fact describes the closure ─────────────

  it('risk 2: the triplet describes the CLOSURE, and the identity it asserts is true', async () => {
    const source = await paidDropOf100()
    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)
    await settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT)

    const { row } = await derivativeFor(DROP.id)
    expect(row.originalAmount).toBe('130.000000')
    expect(row.originalCurrency).toBe('USDT')
    // Two USDT payments; each converted nothing, so the closure's rate is 1.
    // Recording 30/130 here (the LAST payment over the obligation) would make
    // the row assert a conversion that never happened.
    expect(row.exchangeRate).toBe('1.00000000')
    // T1, stated as the identity rather than as three separate values.
    expect(Number(row.amount)).toBeCloseTo(Number(row.originalAmount) * Number(row.exchangeRate), 6)
  })

  it('risk 3: the stamp is MOVED to the new obligation, not left over from the first payment', async () => {
    // Asserting "not the old value" as well as "the new one" is what tells a
    // re-stamp apart from an implementation that simply never touched the
    // columns — the old value is a perfectly plausible-looking number.
    const source = await paidDropOf100()
    expect((await derivativeFor(DROP.id)).row.originalAmount).toBe('100.000000')

    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)
    await settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT)

    const { row } = await derivativeFor(DROP.id)
    expect(row.originalAmount).not.toBe('100.000000')
    expect(row.originalAmount).toBe('130.000000')
  })

  // ── risk 4 — the window between the edit and the top-up ─────────────────

  it('risk 4: a reverted row does not claim it was paid, and keeps every record that is still true', async () => {
    // This is the state the owner LOOKS AT while deciding how much to top up.
    // A triplet left behind would have the row asserting `amount(130) =
    // original(100) × 1` — false — for exactly that long.
    const source = await paidDropOf100()
    await editWithPreview(source.id, 1300)

    const { row, obligation } = await derivativeFor(DROP.id)
    expect(row.type).toBe('DROP_PENDING_PAYOUT')
    expect(row.status).toBe('PENDING_PAYMENT')
    expect(row.amount).toBe('130.000000')
    // Retracted: the three columns whose truth was stated relative to `amount`.
    expect(row.originalAmount).toBeNull()
    expect(row.originalCurrency).toBeNull()
    expect(row.exchangeRate).toBeNull()
    // Kept: every column that is a self-standing record of a payment that
    // really happened. Monotonic accumulator included — the money did leave.
    expect(row.settledAmount).toBe('100.000000')
    expect(row.settledCurrency).toBe('USDT')
    expect(row.settledSharePercent).toBe(DROP_SHARE)
    // S2: the legacy COMPANY_ACCOUNT body is settled as ADMIN_PERSONAL by the sole ADMIN.
    expect(row.fundingSource).toBe('ADMIN_PERSONAL')
    expect(row.senderId).toBe(ADMIN.id)
    expect(row.receiptExternalUrl).toBe(FIRST_RECEIPT)
    expect(row.txDate?.toISOString()).toBe(`${FIRST_TX_DATE}T00:00:00.000Z`)
    expect(row.currency).toBe('USDT')
    expect(obligation.status).toBe('PENDING')
    expect(obligation.amount).toBe('130.000000')
    // SR-L-2: and it stops calling itself a payment. `notes` is what an
    // operator reads in the list, and «Выплата drop IOU» on a row awaiting
    // payment is simply untrue.
    expect(row.notes).not.toMatch(/^Выплата/)
    expect(row.notes).toContain('Повернення в очікування виплати')
    expect(row.notes).toContain(obligation.id)
  })

  // ── risk 5 — the round trip has to come back on the drop side too ────────

  it('risk 5: edit up, then back down — the obligation closes on a zero remainder', async () => {
    // Reachable, not hypothetical: the cascade floors both copies of the figure
    // at the accumulator, so an income edited up and back down leaves an
    // obligation exactly as large as what is already paid.
    //
    // Audit H (F3, owner decision 2026-12-23): the save that leaves nothing to
    // pay closes it itself, so no zero settle is needed and none is accepted.
    const source = await paidDropOf100()
    const afterFirstPayment = await balance()

    await editWithPreview(source.id, 1300)
    await editWithPreview(source.id, 1000)

    const reopened = await derivativeFor(DROP.id)
    expect(reopened.obligation.amount).toBe('100.000000')
    expect(reopened.obligation.status).toBe('PAID')
    await expect(
      settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINANCE_OBLIGATION_ALREADY_CLOSED' }),
    })

    const closed = await derivativeFor(DROP.id)
    expect(closed.row.type).toBe('PAYOUT_DROP')
    expect(closed.row.status).toBe('PAID')
    expect(closed.row.settledAmount).toBe('100.000000')
    expect(closed.row.amount).toBe('100.000000')
    // risk 10b: closing on a zero remainder is LEDGER-NEUTRAL — the row leaves
    // term 9 carrying `settled_amount` and enters term 8 carrying `amount`, and
    // this task is what makes those two the same number.
    expect(await balance()).toBeCloseTo(afterFirstPayment, 6)
  })

  it('risk 5b: a row a save before audit H left PENDING with nothing to pay still settles, not refused as dust', async () => {
    // Since audit H the round trip of risk 5 closes the row itself, so the zero-remainder
    // settle is reached here from the state an earlier save left behind: reopened, then
    // floored back to exactly what is already paid, still PENDING. That shape is set by
    // hand; the settle itself is the real path.
    const source = await paidDropOf100()
    const afterFirstPayment = await balance()
    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)
    expect(reopened.obligation.status).toBe('PENDING')
    await dbSvc.db
      .update(pendingObligations)
      .set({ amount: '100.000000' })
      .where(eq(pendingObligations.id, reopened.obligation.id))
    await dbSvc.db
      .update(transactions)
      .set({ amount: '100.000000' })
      .where(eq(transactions.id, reopened.row.id))

    await settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT, SECOND_TX_DATE)

    const closed = await derivativeFor(DROP.id)
    expect(closed.obligation.status).toBe('PAID')
    expect(closed.row.type).toBe('PAYOUT_DROP')
    expect(closed.row.status).toBe('PAID')
    // Nothing added to the accumulator, and it equals the amount (ledger term 9 stays true).
    expect(closed.row.settledAmount).toBe('100.000000')
    expect(closed.row.amount).toBe('100.000000')
    expect(await balance()).toBeCloseTo(afterFirstPayment, 6)
  })

  // ── risk 6 / 6b — the currency boundary, both sides of it ────────────────

  it('risk 6: a top-up in another currency is refused, and writes nothing in either table', async () => {
    const source = await paidDropOf100()
    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)
    const before = await balance()

    await expect(
      settleSvc.settleByAdmin(reopened.obligation.id, ADMIN, {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: ADMIN.id,
        currency: 'UAH',
        receiptExternalUrl: 'https://drive.google.com/file/uah-topup-receipt',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'FINANCE_SETTLEMENT_CURRENCY_MISMATCH_MANUAL_ONLY',
        statusCode: 400,
      }),
    })

    const after = await derivativeFor(DROP.id)
    expect(after.obligation.status).toBe('PENDING')
    expect(after.row.status).toBe('PENDING_PAYMENT')
    expect(after.row.settledAmount).toBe('100.000000')
    expect(after.row.settledCurrency).toBe('USDT')
    expect(after.row.originalAmount).toBeNull()
    expect(await balance()).toBeCloseTo(before, 6)
  })

  it('risk 6b: the SAME refusal is silent on a first settle — a drop payout in UAH still works', async () => {
    // The mirror. Without it, "refuse a cross-currency top-up" would be
    // indistinguishable from "refuse every cross-currency drop payout", which
    // would silently delete an existing feature (task-drop-payout-currency).
    await declare(1000)
    const first = await derivativeFor(DROP.id)
    await settleSvc.settleByAdmin(first.obligation.id, ADMIN, {
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: ADMIN.id,
      currency: 'UAH',
      receiptExternalUrl: 'https://drive.google.com/file/uah-first-receipt',
    })

    const { row } = await derivativeFor(DROP.id)
    expect(row.currency).toBe('UAH')
    expect(row.settledCurrency).toBe('UAH')
    // 100 USDT × 40 UAH/USD — the figure and its unit, both checked.
    expect(Number(row.amount)).toBeCloseTo(4000, 2)
    expect(row.originalAmount).toBe('100.000000')
    expect(row.originalCurrency).toBe('USDT')
    expect(Number(row.exchangeRate)).toBeCloseTo(40, 6)
  })

  // ── risk 9 / 10 / 12 — the invariant, the ledger, and the chain ──────────

  it('risk 10: the company ledger stays put across the revert and the top-up', async () => {
    const source = await paidDropOf100()
    const b1 = await balance()

    await editWithPreview(source.id, 1300)
    // The revert moves no money, so the balance is where it was before the edit.
    expect(await balance()).toBeCloseTo(b1, 6)

    const reopened = await derivativeFor(DROP.id)
    await settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT)
    // S2: the top-up is ADMIN_PERSONAL — the company account pays nothing.
    expect(await balance()).toBeCloseTo(b1, 6)
  })

  it('risk 9 / 12: a chain of edits and top-ups keeps the accumulator monotonic and equal to the amount', async () => {
    const source = await paidDropOf100()
    const seen: number[] = [100]

    for (const income of [1300, 1700]) {
      await editWithPreview(source.id, income)
      const reopened = await derivativeFor(DROP.id)
      await settleDropFromCompany(reopened.obligation.id, `${SECOND_RECEIPT}-${income}`)
      const { row } = await derivativeFor(DROP.id)
      // §1.2 after EVERY closure — the invariant ledger term 9 stands on.
      expect(row.amount).toBe(row.settledAmount)
      expect(row.currency).toBe(row.settledCurrency)
      seen.push(Number(row.settledAmount))
    }

    expect(seen).toEqual([100, 130, 170])
    // Strictly growing: an accumulator that ever went down would mean money was
    // un-paid, which is not a thing.
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThan(seen[i - 1]!)
    // S2: the sole ADMIN paid every closure personally; the company deposit is untouched.
    expect(await balance()).toBeCloseTo(100000, 6)
  })

  // ── risk 11 — the top-up comes from the same pot and the same person ─────

  it('risk 11: a personal-account top-up on a legacy company-paid drop row is refused', async () => {
    const source = await paidDropOf100()
    // S2: a company-paid row exists only as history now; produce one by hand.
    const { row: paidRow } = await derivativeFor(DROP.id)
    await dbSvc.db
      .update(transactions)
      .set({ fundingSource: 'COMPANY_ACCOUNT', senderId: null, senderLabel: 'COMPANY' })
      .where(eq(transactions.id, paidRow.id))
    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)
    const before = await balance()

    await expect(
      settleSvc.settleByAdmin(reopened.obligation.id, ADMIN, {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: ADMIN.id,
        currency: 'USDT',
        receiptExternalUrl: SECOND_RECEIPT,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'FINANCE_SETTLEMENT_FUNDING_SOURCE_MUST_MATCH',
        statusCode: 400,
      }),
    })

    // Nothing moved: without the guard the row would drop out of term 7 (its
    // funding marker gone) AND out of term 9 (no longer PENDING_PAYMENT), and
    // 100 USDT that really left the account would vanish from the ledger.
    expect(await balance()).toBeCloseTo(before, 6)
    expect((await derivativeFor(DROP.id)).obligation.status).toBe('PENDING')
  })

  // S2: the first payment was ADMIN_PERSONAL, so a top-up (legacy body included) matches it.
  it('risk 11 (control): the same top-up on a personal-paid drop row goes through', async () => {
    const source = await paidDropOf100()
    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)
    await expect(
      settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT),
    ).resolves.toBeDefined()
    expect((await derivativeFor(DROP.id)).obligation.status).toBe('PAID')
  })

  // ── risk 13 — the first payment's proof must survive the second ──────────

  it('risk 13: the journal keeps the retracted payment fact, receipt link included', async () => {
    // The row has ONE pair of receipt columns and the closure now has two
    // payments, so the top-up overwrites the first payment's proof. That is
    // acceptable only because the revert recorded it — inside the money
    // transaction, not best-effort afterwards.
    const source = await paidDropOf100()
    const { row: paidRow } = await derivativeFor(DROP.id)
    expect(paidRow.receiptExternalUrl).toBe(FIRST_RECEIPT)

    await editWithPreview(source.id, 1300)

    const entries = await dbSvc.db.query.transactionAuditLog.findMany({
      where: and(
        eq(transactionAuditLog.targetId, paidRow.id),
        eq(transactionAuditLog.action, 'CASCADE_REOPEN'),
      ),
    })
    expect(entries).toHaveLength(1)
    const before = (entries[0]!.metadata as Record<string, unknown>)['before'] as Record<
      string,
      unknown
    >
    expect(before['amount']).toBe(100)
    expect(before['type']).toBe('PAYOUT_DROP')
    expect(before['status']).toBe('PAID')
    expect(before['originalAmount']).toBe(100)
    expect(before['originalCurrency']).toBe('USDT')
    expect(before['exchangeRate']).toBe('1.00000000')
    expect(before['receiptDocumentId']).toBeNull()
    expect(before['receiptExternalUrl']).toBe(FIRST_RECEIPT)
    // SR-M-1: the DAY of the retracted payment, same family and same fate as
    // the receipt — the row keeps one date column for a closure that now has
    // two payments.
    expect(before['txDate']).toBe(`${FIRST_TX_DATE}T00:00:00.000Z`)

    // And after the top-up the row itself carries the SECOND payment's proof
    // and the SECOND payment's date — which is precisely why the journal entry
    // above is the only surviving copy of the first payment's.
    const reopened = await derivativeFor(DROP.id)
    await settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT, SECOND_TX_DATE)
    const closed = await derivativeFor(DROP.id)
    expect(closed.row.receiptExternalUrl).toBe(SECOND_RECEIPT)
    expect(closed.row.txDate?.toISOString()).toBe(`${SECOND_TX_DATE}T00:00:00.000Z`)
  })

  // Backlog 556. A USDT payment needs an explorer link now; rows from before that rule carry a file,
  // and after a reopen the journal entry above is what names it.
  describe('the receipt FILE of the first payment', () => {
    const FILE = 'd0b70b00-0000-4000-ee00-000000000001'
    const removeFile = () => dbSvc.db.delete(documents).where(eq(documents.id, FILE))
    const file = () => dbSvc.db.query.documents.findFirst({ where: eq(documents.id, FILE) })

    /** Paid with the file, then reopened by an edit of the income. */
    async function reopenedDrop() {
      const source = await paidDropOf100()
      const { row } = await derivativeFor(DROP.id)
      await dbSvc.db
        .update(transactions)
        .set({ receiptDocumentId: FILE, receiptExternalUrl: null })
        .where(eq(transactions.id, row.id))
      await editWithPreview(source.id, 1300)
      return derivativeFor(DROP.id)
    }

    beforeEach(async () => {
      await removeFile()
      await dbSvc.db.insert(documents).values({
        id: FILE,
        ownerId: ADMIN.id,
        uploadedBy: ADMIN.id,
        category: 'RECEIPT',
        name: 'first-payment.pdf',
        s3Key: `spec/${FILE}.pdf`,
        sizeBytes: 10,
        mimeType: 'application/pdf',
      })
    })
    afterEach(async () => {
      await clearLedger()
      await removeFile()
    })

    it('cannot be deleted by its owner once the remainder is paid', async () => {
      const { obligation } = await reopenedDrop()
      await settleDropFromCompany(obligation.id, SECOND_RECEIPT)
      expect((await derivativeFor(DROP.id)).row.receiptDocumentId).toBeNull()

      const docs = new DocumentsService(dbSvc, {} as never, {} as never, {} as never)
      await expect(docs.softDelete(ADMIN, FILE)).rejects.toMatchObject({
        response: { code: 'DOCUMENT_OWNED_BY_TRANSACTION', statusCode: 409 },
      })
      expect((await file())?.deletedAt).toBeNull()
    })

    it('stays when another receipt is attached to the reopened row', async () => {
      const { row } = await reopenedDrop()
      expect(row.receiptDocumentId).toBe(FILE)

      await svc.attachOrReplaceReceipt(row.id, { receiptExternalUrl: SECOND_RECEIPT }, ADMIN)

      expect((await derivativeFor(DROP.id)).row.receiptExternalUrl).toBe(SECOND_RECEIPT)
      expect(await file()).toBeDefined()
    })
  })

  // ── risk 12 — the closed row stays closed to a direct edit ───────────────

  it('risk 12: a topped-up drop row still refuses a DIRECT amount edit', async () => {
    // AC13 is a disjunction, so clearing the triplet on a revert opens nothing:
    // a closed drop row is held by its accumulator and by its closed obligation
    // independently of it.
    const source = await paidDropOf100()
    await editWithPreview(source.id, 1300)
    const reopened = await derivativeFor(DROP.id)
    await settleDropFromCompany(reopened.obligation.id, SECOND_RECEIPT)

    const { row } = await derivativeFor(DROP.id)
    await expect(svc.adminUpdateTransaction(row.id, { amount: 5 }, ADMIN)).rejects.toThrow()
    expect((await derivativeFor(DROP.id)).row.amount).toBe('130.000000')
  })

  it('risk 12 (the negative): the ordinary income edit this whole decomposition exists for still works', async () => {
    await declare(1000)
    const source = await sourceIncome()
    await expect(editWithPreview(source.id, 2500)).resolves.toBeDefined()
    expect((await sourceIncome()).amount).toBe('2500.000000')
  })
})
