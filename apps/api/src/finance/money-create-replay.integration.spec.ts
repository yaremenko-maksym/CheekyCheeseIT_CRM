import { randomBytes, randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { PoolClient } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type HttpMethod,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'

/**
 * Backlog 529 (G2): every HTTP endpoint that writes a `transactions` row, sent the same request
 * twice — one after the other, and twice at once — writes the rows one request writes, no more.
 * The route list comes from the booted app's controller metadata: a mutating route that is in
 * neither CASES nor the exclusions below fails the spec, so a new money endpoint cannot be
 * missed silently.
 *
 * The parallel case is made to overlap: a test connection holds `LOCK TABLE transactions IN
 * SHARE MODE`, which lets reads through and stops every insert, until both requests wait on a
 * lock; then it commits.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://<user>@localhost:5432/<scratch_db> \
 *     pnpm --filter @crm/api exec vitest run src/finance/money-create-replay.integration.spec.ts
 */

const NS = 'b2a10529-0e06'
const SENIOR: Session = { id: nsId(NS, 0x10), email: `senior-${NS}@g2.spec`, role: 'SENIOR' }
const DROP: Session = { id: nsId(NS, 0x11), email: `drop-${NS}@g2.spec`, role: 'DROP' }
const JUNIOR_ID = nsId(NS, 0x12)
const HR_ID = nsId(NS, 0x13)
const ADMIN_PROJECT = nsId(NS, 0x20)
const SENIOR_PROJECT = nsId(NS, 0x21)
const DROP_PROJECT = nsId(NS, 0x22)
const USDT_PROJECT = nsId(NS, 0x23)
const PROJECT_IDS = [ADMIN_PROJECT, SENIOR_PROJECT, DROP_PROJECT, USDT_PROJECT]
const SPEC_USER_IDS = [SENIOR.id, DROP.id, JUNIOR_ID, HR_ID]
const WALLET = '0x529000000000000000000000000000000000c0de'

const explorerTx = () => `https://etherscan.io/tx/0x${randomBytes(32).toString('hex')}`
const txHash = () => `0x${randomBytes(32).toString('hex')}`
const kyivMonth = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' }).slice(0, 7)

interface Req {
  who: Session
  method: HttpMethod
  url: string
  body: unknown
}

/** Why a mutating route is not a case. Each one writes no `transactions` row. */
const EDITS_EXISTING = 'changes or removes an existing row; inserts no transactions row'
const NO_MONEY = 'writes no transactions row'

describe.skipIf(!hasDatabaseUrl())('G2 — a repeated money create writes one set of rows', () => {
  let app: ManagerDenyApp
  let backfillMonth = 0
  // The backfill marks every active HR/JUNIOR, not only this spec's users, so its
  // rows are found by month: no seed or other spec uses this year.
  const BACKFILL_YEAR = '2019'

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const allIds = async () =>
    (await q<{ id: string }>(`SELECT id FROM transactions`)).map((r) => r.id)

  /** The rows written since `before`, as a sorted list of types (the compared row set). */
  const writtenSince = async (before: string[]) =>
    (
      await q<{ type: string }>(`SELECT type FROM transactions WHERE NOT (id = ANY($1::uuid[]))`, [
        before,
      ])
    )
      .map((r) => r.type)
      .sort()

  /** A VALIDATED senior income and the senior's payout request over it; returns the request id. */
  async function seedPayoutRequest(): Promise<string> {
    const incomeId = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, senior_share_percent,
         created_by, tx_date, period_month)
       VALUES ($1, 'SENIOR_INCOME', 'VALIDATED', 500, 'USDT', $2, 26, $2, now(), $3)`,
      [incomeId, SENIOR.id, kyivMonth()],
    )
    const res = await app.call(SENIOR, 'POST', '/api/payout-requests', {
      transactionIds: [incomeId],
    })
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
    const [req] = await q<{ id: string }>(
      `SELECT payout_request_id AS id FROM transactions WHERE id = $1`,
      [incomeId],
    )
    expect(req?.id).toBeTruthy()
    return req!.id
  }

  /** A PENDING_PAYMENT payout the senior owes on his project, as a payout request leaves it. */
  async function seedPendingPayout(): Promise<string> {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_id, project_id,
         period_month, tx_date, created_by)
       VALUES ($1, 'PAYOUT', 'PENDING_PAYMENT', 300, 'USD', $2, $3, $4, now(), $2)`,
      [id, SENIOR.id, SENIOR_PROJECT, kyivMonth()],
    )
    return id
  }

  /** One fresh request per call: the fixture it needs is created here, before the rows are counted. */
  const CASES: Record<string, () => Promise<Req>> = {
    'TransactionsController.createAdminIncome': async () => ({
      who: app.admin,
      method: 'POST',
      url: '/api/transactions/admin-income',
      body: {
        idempotencyKey: randomUUID(),
        projectId: ADMIN_PROJECT,
        amount: 100,
        currency: 'USD',
        receiptExternalUrl: 'https://example.com/g2-admin-income',
      },
    }),
    'TransactionsController.createSeniorIncome': async () => ({
      who: SENIOR,
      method: 'POST',
      url: '/api/transactions/senior-income',
      body: {
        idempotencyKey: randomUUID(),
        projectId: SENIOR_PROJECT,
        amount: 100,
        currency: 'USD',
        receiptExternalUrl: 'https://example.com/g2-senior-income',
      },
    }),
    'TransactionsController.createDropIncome': async () => ({
      who: DROP,
      method: 'POST',
      url: '/api/transactions/drop-income',
      body: {
        idempotencyKey: randomUUID(),
        projectId: DROP_PROJECT,
        amount: 100,
        currency: 'USD',
        receiptExternalUrl: 'https://example.com/g2-drop-income',
      },
    }),
    'TransactionsController.createExpense': async () => ({
      who: app.admin,
      method: 'POST',
      url: '/api/transactions/expense',
      body: {
        idempotencyKey: randomUUID(),
        amount: 50,
        currency: 'USDT',
        category: 'Other',
        receiptExternalUrl: explorerTx(),
      },
    }),
    'TransactionsController.createSalary': async () => ({
      who: app.admin,
      method: 'POST',
      url: '/api/transactions/salary',
      body: {
        idempotencyKey: randomUUID(),
        receiverId: JUNIOR_ID,
        amount: 500,
        currency: 'USD',
        salaryMonth: kyivMonth(),
      },
    }),
    'TransactionsController.createAdminTransfer': async () => ({
      who: app.admin,
      method: 'POST',
      url: '/api/transactions/admin-transfer',
      body: {
        idempotencyKey: randomUUID(),
        receiverId: app.manager.id,
        amount: 200,
        currency: 'USDT',
        receiptExternalUrl: explorerTx(),
      },
    }),
    'TransactionsController.createManagerPayout': async () => ({
      who: app.admin,
      method: 'POST',
      url: '/api/transactions/manager-payout',
      body: {
        idempotencyKey: randomUUID(),
        receiverId: app.manager.id,
        amount: 300,
        currency: 'USDT',
        receiptExternalUrl: explorerTx(),
      },
    }),
    'TransactionsController.confirmPayout': async () => ({
      who: app.admin,
      method: 'POST',
      url: `/api/transactions/${await seedPendingPayout()}/confirm-payout`,
      body: { recipientAdminId: app.admin.id, method: 'CASH' },
    }),
    'FinanceSummaryController.declareUsdtProjectIncome': async () => ({
      who: app.admin,
      method: 'POST',
      url: '/api/finance/usdt-income',
      body: {
        idempotencyKey: randomUUID(),
        projectId: USDT_PROJECT,
        amount: 100,
        currency: 'USDT',
        receiverId: app.admin.id,
        receiptExternalUrl: explorerTx(),
      },
    }),
    // A month of its own per request: the HR employee below has a monthly salary, so the month
    // gets his salary reminder exactly once.
    'FinanceSummaryController.backfillSalaryMonth': async () => ({
      who: app.admin,
      method: 'POST',
      url: '/api/finance/salary-month-backfill',
      body: { month: `${BACKFILL_YEAR}-${String(++backfillMonth).padStart(2, '0')}` },
    }),
    'PayoutRequestsController.create': async () => {
      const incomeId = randomUUID()
      await q(
        `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, senior_share_percent,
           created_by, tx_date, period_month)
         VALUES ($1, 'SENIOR_INCOME', 'VALIDATED', 500, 'USDT', $2, 26, $2, now(), $3)`,
        [incomeId, SENIOR.id, kyivMonth()],
      )
      return {
        who: SENIOR,
        method: 'POST',
        url: '/api/payout-requests',
        body: { transactionIds: [incomeId] },
      }
    },
    'PayoutRequestsController.pay': async () => ({
      who: SENIOR,
      method: 'PATCH',
      url: `/api/payout-requests/${await seedPayoutRequest()}/pay`,
      body: { txHash: txHash(), simulateResult: 'success' },
    }),
    'PayoutRequestsController.manualConfirm': async () => ({
      who: app.admin,
      method: 'POST',
      url: `/api/payout-requests/${await seedPayoutRequest()}/manual-confirm`,
      body: { method: 'CASH' },
    }),
  }

  /** Mutating routes that are not cases, by `Controller.handler`, each with its reason. */
  const EXCLUDED: Record<string, string> = {
    'TransactionsController.updateSeniorIncome': EDITS_EXISTING,
    'TransactionsController.updateDropIncome': EDITS_EXISTING,
    'TransactionsController.confirmHandover': EDITS_EXISTING,
    'TransactionsController.validate': EDITS_EXISTING,
    'TransactionsController.paySalary': EDITS_EXISTING,
    'TransactionsController.adminEdit': EDITS_EXISTING,
    'TransactionsController.attachReceipt': EDITS_EXISTING,
    'TransactionsController.releaseOnChainHash': EDITS_EXISTING,
    'TransactionsController.adminDelete': EDITS_EXISTING,
    'TransactionsController.restore': EDITS_EXISTING,
  }
  /** Whole controllers none of whose mutating routes writes a `transactions` row. */
  const EXCLUDED_CONTROLLERS: Record<string, string> = {
    AuthController: NO_MONEY,
    CompanyDetailsController: NO_MONEY,
    ContactController: NO_MONEY,
    ContractTemplatesController: NO_MONEY,
    CredentialsController: NO_MONEY,
    CspReportsController: NO_MONEY,
    DocumentsController: NO_MONEY,
    EmployeeContractsController: NO_MONEY,
    InterviewRecordingsController: NO_MONEY,
    InterviewsController: NO_MONEY,
    InvoicesController: NO_MONEY,
    JobQueueController: NO_MONEY,
    JobSourceAdminController: NO_MONEY,
    JobSourceSwitchController: NO_MONEY,
    JobSourcingController: NO_MONEY,
    LegendsController: NO_MONEY,
    ManagerShareSettingsController: NO_MONEY,
    MeetingRecorderAdminController: NO_MONEY,
    MeetingRecorderWebhookController: NO_MONEY,
    NotificationsController: NO_MONEY,
    PendingSettlementController: NO_MONEY,
    ProjectFinanceSettingsController: NO_MONEY,
    ProjectsController: NO_MONEY,
    PublicVacanciesController: NO_MONEY,
    RecordingMediaController: NO_MONEY,
    SeniorAvailabilityController: NO_MONEY,
    SeniorResumesController: NO_MONEY,
    SignedContractsController: NO_MONEY,
    TailoredResumesController: NO_MONEY,
    TeamsController: NO_MONEY,
    TelemetryController: NO_MONEY,
    TosController: NO_MONEY,
    TransactionManagerAttributionController: NO_MONEY,
    UserCredentialsController: NO_MONEY,
    UsersController: NO_MONEY,
    VacanciesController: NO_MONEY,
  }

  async function cleanup() {
    const ids = [...SPEC_USER_IDS, app.admin.id, app.manager.id, app.otherManager.id]
    const txs = `SELECT id FROM transactions WHERE project_id = ANY($2::uuid[])
      OR sender_id = ANY($1::uuid[]) OR receiver_id = ANY($1::uuid[]) OR created_by = ANY($1::uuid[])
      OR salary_month LIKE '${BACKFILL_YEAR}-%'`
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [ids, PROJECT_IDS])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [ids, PROJECT_IDS],
    )
    await q(`DELETE FROM pending_obligations WHERE source_transaction_id IN (${txs})`, [
      ids,
      PROJECT_IDS,
    ])
    await q(`UPDATE transactions SET payout_request_id = NULL WHERE id IN (${txs})`, [
      ids,
      PROJECT_IDS,
    ])
    await q(`DELETE FROM payout_requests WHERE senior_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM transactions WHERE id IN (${txs})`, [ids, PROJECT_IDS])
    await q(
      `DELETE FROM salary_month_initializations
       WHERE receiver_id = ANY($1::uuid[]) OR initialized_by = ANY($1::uuid[])
          OR salary_month LIKE '${BACKFILL_YEAR}-%'`,
      [ids],
    )
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECT_IDS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [SPEC_USER_IDS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [SPEC_USER_IDS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [SPEC_USER_IDS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [id, email, role, salary] of [
      [SENIOR.id, SENIOR.email, 'SENIOR', null],
      [DROP.id, DROP.email, 'DROP', null],
      [JUNIOR_ID, `junior-${NS}@g2.spec`, 'JUNIOR', null],
      [HR_ID, `hr-${NS}@g2.spec`, 'HR', '700'],
    ] as const) {
      await q(
        `INSERT INTO users (id, email, display_name, role, monthly_salary)
         VALUES ($1, $2, $3, $4::role, $5)`,
        [id, email, `G2 ${role}`, role, salary],
      )
    }
    await app.signContracts([SENIOR.id, DROP.id])
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, v.id FROM unnest($1::uuid[]) AS u, tos_versions v WHERE v.is_active
       ON CONFLICT DO NOTHING`,
      [[SENIOR.id, DROP.id]],
    )
    await q(`UPDATE users SET wallet_usdt_erc20 = $2 WHERE id = $1`, [app.admin.id, WALLET])
    for (const [id, seniorId, dropId, paymentType] of [
      [ADMIN_PROJECT, app.admin.id, null, 'FOP'],
      [SENIOR_PROJECT, SENIOR.id, null, 'FOP'],
      [DROP_PROJECT, SENIOR.id, DROP.id, 'FOP'],
      [USDT_PROJECT, SENIOR.id, null, 'USDT'],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, drop_id, rate,
           status, payment_type)
         VALUES ($1, $2, 'G2 Co', 'Other', now(), $3, $4, 1000, 'ACTIVE', $5::project_payment_type)`,
        [id, `G2 ${id.slice(-2)}`, seniorId, dropId, paymentType],
      )
    }
  }, 300_000)

  let restoreSoleAdmin: (() => Promise<void>) | undefined
  beforeEach(async () => {
    restoreSoleAdmin = await isolateSoleAdmin(drizzle(app.pool), app.admin.id)
  })
  afterEach(async () => {
    await restoreSoleAdmin?.()
    restoreSoleAdmin = undefined
  })

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('every mutating route is a case or excluded with a reason, and no entry is stale', () => {
    const mutating = app.routes.filter((r) => r.method !== 'GET')
    const keys = new Set(mutating.map((r) => `${r.controller}.${r.handler}`))
    const controllers = new Set(mutating.map((r) => r.controller))
    const unclassified = [...keys].filter(
      (k) => !(k in CASES) && !(k in EXCLUDED) && !(k.split('.')[0]! in EXCLUDED_CONTROLLERS),
    )
    const stale = [
      ...Object.keys(CASES).filter((k) => !keys.has(k)),
      ...Object.keys(EXCLUDED).filter((k) => !keys.has(k)),
      ...Object.keys(EXCLUDED_CONTROLLERS).filter((c) => !controllers.has(c)),
    ]
    expect(mutating.length).toBeGreaterThan(0)
    expect(unclassified.sort()).toEqual([])
    expect(stale).toEqual([])
  })

  /** Sends `req` twice at once while inserts into `transactions` are held, then lets them go. */
  async function sendTwiceAtOnce(req: Req) {
    const holder: PoolClient = await app.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('LOCK TABLE transactions IN SHARE MODE')
      const both = Promise.all([
        app.call(req.who, req.method, req.url, req.body),
        app.call(req.who, req.method, req.url, req.body),
      ])
      let waiting = 0
      for (let i = 0; i < 200 && waiting < 2; i++) {
        await new Promise((r) => setTimeout(r, 25))
        const { rows } = await holder.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`,
        )
        waiting = rows[0]!.n
      }
      await holder.query('COMMIT')
      return { results: await both, waiting }
    } catch (err) {
      await holder.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      holder.release()
    }
  }

  describe.each(Object.keys(CASES))('%s', (key) => {
    let single: string[] = []

    it('one request writes money rows', async () => {
      const req = await CASES[key]!()
      const before = await allIds()
      const res = await app.call(req.who, req.method, req.url, req.body)
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
      single = await writtenSince(before)
      expect(single.length).toBeGreaterThan(0)
    })

    it('the same request twice in a row writes what one writes', async () => {
      expect(single.length).toBeGreaterThan(0)
      const req = await CASES[key]!()
      const before = await allIds()
      const first = await app.call(req.who, req.method, req.url, req.body)
      expect(first.status, JSON.stringify(first.body)).toBeLessThan(300)
      await app.call(req.who, req.method, req.url, req.body)
      expect(await writtenSince(before)).toEqual(single)
    })

    it('the same request twice at once writes what one writes', async () => {
      expect(single.length).toBeGreaterThan(0)
      const req = await CASES[key]!()
      const before = await allIds()
      const { results, waiting } = await sendTwiceAtOnce(req)
      // Both requests were in flight together: each was waiting on a lock before either finished.
      expect(waiting).toBeGreaterThanOrEqual(2)
      expect(
        results.some((r) => r.status < 300),
        JSON.stringify(results.map((r) => r.body)),
      ).toBe(true)
      expect(await writtenSince(before)).toEqual(single)
    })
  })
})
