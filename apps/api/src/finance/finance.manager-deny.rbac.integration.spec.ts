import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  sweepManagerDeny,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Finance controllers: MANAGER default deny over the real app (manager-role plan PR 2).
 *
 * 1. Sweep: every handler of the nine finance controllers answers the ONBOARDED MANAGER with
 *    the handler's own 403 — RolesGuard for `@Roles` handlers, the service assert for the rest.
 * 2. The handlers the sweep cannot judge on absent ids get a seeded row the ADMIN control sees:
 *    the lists are empty for the MANAGER, the row reads / writes are refused.
 * 3. `getExchangeRate` stays open: a public FX rate, no person or ledger data (owner decision
 *    2026-11-29, an explicit exception to AC 2; PR body "Owner decisions").
 */

const FINANCE_CONTROLLERS = [
  'BalanceController',
  'PendingObligationsController',
  'PendingSettlementController',
  'TransactionsController',
  'PayoutRequestsController',
  'FinanceSummaryController',
  'ProjectFinanceSettingsController',
  'PartnerAccountsController',
] as const

const EXCEPT = {
  'TransactionsController.findAll': 'list — empty for MANAGER, proved with a seeded row',
  'TransactionsController.findOne': 'row read — proved with a seeded row',
  'TransactionsController.updateSeniorIncome': 'row write — proved with a seeded row',
  'TransactionsController.attachReceipt': 'row write — proved with a seeded row and a valid body',
  'PayoutRequestsController.findAll': 'list — empty for MANAGER, proved with a seeded row',
  'FinanceSummaryController.getExchangeRate': 'public FX rate, no person or ledger data',
  // Manager-role plan PR 7b part 1: granted cash writes, each proved in its own spec.
  'TransactionsController.createExpense':
    'PR 7b grant — manager-cash-expense.rbac.integration.spec.ts',
  'TransactionsController.createAdminIncome':
    'PR 7b grant — manager-cash-income.rbac.integration.spec.ts',
  'FinanceSummaryController.declareUsdtProjectIncome':
    'PR 7b grant — manager-cash-income.rbac.integration.spec.ts',
  'TransactionsController.createSalary':
    'PR 7b grant — manager-cash-salary.rbac.integration.spec.ts',
  'TransactionsController.paySalary': 'PR 7b grant — manager-cash-salary.rbac.integration.spec.ts',
  'TransactionsController.confirmPayout':
    'PR 7b grant — manager-cash-payout.rbac.integration.spec.ts',
  'PendingSettlementController.settleAdminBySourceTransaction':
    'PR 7b grant — manager-cash-settle.rbac.integration.spec.ts',
  'TransactionsController.createAdminTransfer':
    'PR 7b grant — manager-cash-transfer.rbac.integration.spec.ts',
  // QA-MED-1: a scoped read behind the salary create form: every part of a receiver and month he may
  // record a salary for, else only the parts of his own list.
  'FinanceSummaryController.getSalaryParts':
    'PR 7b grant (scoped read) — manager-cash-salary.rbac.integration.spec.ts',
  // Owner 2026-12-20: whom he may pay a salary, id + displayName + role only.
  'FinanceSummaryController.listSalaryRecipients':
    'salary recipients grant — manager-any-employee-salary.rbac.integration.spec.ts',
  // Manager-role plan PR 9a: his own partner account (summary + by id), a foreign id is 403.
  'FinanceSummaryController.getSummary':
    'PR 9 grant (his own partner account) — partner-accounts.rbac.integration.spec.ts',
  'PartnerAccountsController.getOne':
    'PR 9 grant (his own id only) — partner-accounts.rbac.integration.spec.ts',
}

const NS = 'b2a10002-0002'
const TX_ID = nsId(NS, 10)
const PAYOUT_ID = nsId(NS, 11)
// SR-M-1: an income row of the MANAGER's own project, later archived.
const OWN_PROJECT_ID = nsId(NS, 12)
const OWN_SENIOR_ID = nsId(NS, 13)
const OWN_TX_ID = nsId(NS, 14)

describe.skipIf(!hasDatabaseUrl())('finance — MANAGER deny over HTTP', () => {
  let app: ManagerDenyApp
  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await app.pool.query(
      `INSERT INTO transactions (id, type, status, amount, tx_date, period_month, created_by, receiver_id)
       VALUES ($1, 'SENIOR_INCOME', 'REJECTED', 100, now(), to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM'), $2, $2)`,
      [TX_ID, app.admin.id],
    )
    await app.pool.query(
      `INSERT INTO payout_requests (id, senior_id, income_amount, payable_amount, contract_address)
       VALUES ($1, $2, 100, 60, '0xdeny')`,
      [PAYOUT_ID, app.admin.id],
    )
  }, 300_000)
  afterAll(async () => {
    await app?.pool.query(`DELETE FROM transaction_audit_log WHERE target_id = $1`, [OWN_TX_ID])
    await app?.pool.query(`DELETE FROM transactions WHERE id = $1`, [OWN_TX_ID])
    await app?.pool.query(`DELETE FROM projects WHERE id = $1`, [OWN_PROJECT_ID])
    await app?.pool.query(`DELETE FROM users WHERE id = $1`, [OWN_SENIOR_ID])
    await app?.pool.query(`DELETE FROM payout_requests WHERE id = $1`, [PAYOUT_ID])
    await app?.pool.query(`DELETE FROM transaction_audit_log WHERE target_id = $1`, [TX_ID])
    await app?.pool.query(`DELETE FROM transactions WHERE id = $1`, [TX_ID])
    await app?.close()
  })

  it('sweep: every other finance handler refuses the MANAGER with its own 403', async () => {
    const { swept, failures, unknownKeys } = await sweepManagerDeny(app, FINANCE_CONTROLLERS, {
      except: EXCEPT,
    })
    expect(unknownKeys).toEqual([])
    // A non-vacuity floor, not a count: PR 7b moved eight finance handlers to MANAGER grants,
    // and company-account removal S2 deleted the six CompanyAccountController handlers.
    expect(swept.length).toBeGreaterThan(30)
    expect(failures).toEqual([])
  })

  it('transactions list: ADMIN sees the seeded row, MANAGER gets []', async () => {
    const admin = await app.call(app.admin, 'GET', '/api/transactions')
    expect(admin.status).toBe(200)
    expect((admin.body as Array<{ id: string }>).map((t) => t.id)).toContain(TX_ID)
    const mgr = await app.call(app.manager, 'GET', '/api/transactions')
    expect(mgr).toEqual({ status: 200, body: [] })
  })

  it('transaction detail: ADMIN 200, MANAGER refused', async () => {
    expect((await app.call(app.admin, 'GET', `/api/transactions/${TX_ID}`)).status).toBe(200)
    const mgr = await app.call(app.manager, 'GET', `/api/transactions/${TX_ID}`)
    expect(deniedReason(mgr)).toBeNull()
  })

  it('senior-income edit and receipt attach on a real row: MANAGER refused', async () => {
    const edit = await app.call(app.manager, 'PATCH', `/api/transactions/senior-income/${TX_ID}`, {
      notes: 'manager edit',
    })
    expect(deniedReason(edit)).toBeNull()
    const receipt = await app.call(app.manager, 'PATCH', `/api/transactions/${TX_ID}/receipt`, {
      receiptExternalUrl: 'https://example.com/receipt',
    })
    expect(deniedReason(receipt)).toBeNull()
    const { rows } = await app.pool.query(
      `SELECT notes, receipt_external_url FROM transactions WHERE id = $1`,
      [TX_ID],
    )
    expect(rows).toEqual([{ notes: null, receipt_external_url: null }])
  })

  it('payout requests list: ADMIN sees the seeded row, MANAGER gets []', async () => {
    const admin = await app.call(app.admin, 'GET', '/api/payout-requests')
    expect(admin.status).toBe(200)
    expect(JSON.stringify(admin.body)).toContain(PAYOUT_ID)
    const mgr = await app.call(app.manager, 'GET', '/api/payout-requests')
    expect(mgr).toEqual({ status: 200, body: [] })
  })

  // A malformed date is answered by the handler's own check before any NBU call, so the pin
  // proves the route is open to the MANAGER (no guard or role branch refuses him) offline.
  it('exchange rate: open to the MANAGER, the handler itself answers a malformed date', async () => {
    const mgr = await app.call(app.manager, 'GET', '/api/finance/exchange-rate?date=bad')
    expect(mgr.status).toBe(400)
    expect(JSON.stringify(mgr.body)).toContain('FINANCE_DATE_FORMAT_INVALID')
  })

  // Owner decision 2026-11-29 (SPEC-H-4): the rate is public data, so the MANAGER gets it too. A
  // persisted past day is answered from `nbu_daily_rates`, so the 200 needs no live NBU fetch.
  it('exchange rate: the MANAGER gets 200 and the rate itself (owner exception to AC 2)', async () => {
    await app.pool.query(
      `INSERT INTO nbu_daily_rates (rate_date, usd_uah, eur_uah, source_id)
       VALUES ('2001-02-03', 41.2345, 44.5678, 'manager-deny-spec')
       ON CONFLICT (rate_date) DO UPDATE SET usd_uah = 41.2345, eur_uah = 44.5678, source_id = 'manager-deny-spec'`,
    )
    try {
      const mgr = await app.call(app.manager, 'GET', '/api/finance/exchange-rate?date=20010203')
      expect(mgr.status).toBe(200)
      expect(mgr.body).toMatchObject({ rateDate: '20010203', stale: false })
      expect(Number((mgr.body as { usdUah: unknown }).usdUah)).toBe(41.2345)
    } finally {
      await app.pool.query(`DELETE FROM nbu_daily_rates WHERE rate_date = '2001-02-03'`)
    }
  })

  // SR-M-1 (owner Q1 + Q3): the MANAGER reads the income rows of his own projects, but an archived
  // project is out of his scope — its rows leave his list and the detail is refused; ADMIN keeps them.
  it('income row of his own project: visible while live and still readable once the project is archived', async () => {
    await app.pool.query(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Deny spec senior', 'SENIOR')`,
      [OWN_SENIOR_ID, `senior-${NS}@deny.spec`],
    )
    await app.pool.query(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Deny spec own project', 'Deny Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [OWN_PROJECT_ID, OWN_SENIOR_ID, app.manager.id],
    )
    await app.pool.query(
      // PR 7a: a MANAGER reads money by the row's manager snapshot, which the income writer stamps.
      `INSERT INTO transactions (id, type, status, amount, tx_date, period_month, created_by, receiver_id, project_id, manager_id)
       VALUES ($1, 'SENIOR_INCOME', 'VALIDATED', 100, now(), to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM'), $2, $2, $3, $4)`,
      [OWN_TX_ID, OWN_SENIOR_ID, OWN_PROJECT_ID, app.manager.id],
    )
    const ids = (r: { body: unknown }) => (r.body as Array<{ id: string }>).map((t) => t.id)

    // control: while the project is live, the row is his (otherwise "gone" below proves nothing)
    const live = await app.call(app.manager, 'GET', '/api/transactions')
    expect(live.status).toBe(200)
    expect(ids(live)).toContain(OWN_TX_ID)
    expect((await app.call(app.manager, 'GET', `/api/transactions/${OWN_TX_ID}`)).status).toBe(200)

    await app.pool.query(`UPDATE projects SET archived_at = now() WHERE id = $1`, [OWN_PROJECT_ID])

    // #1615 g3 (owner 2026-12-10, supersedes Q1): his archived project's row stays readable.
    const archived = await app.call(app.manager, 'GET', '/api/transactions')
    expect(archived.status).toBe(200)
    expect(ids(archived)).toContain(OWN_TX_ID)
    const detail = await app.call(app.manager, 'GET', `/api/transactions/${OWN_TX_ID}`)
    expect(detail.status).toBe(200)

    const admin = await app.call(app.admin, 'GET', `/api/transactions/${OWN_TX_ID}`)
    expect(admin.status).toBe(200)
    expect((admin.body as { id: string }).id).toBe(OWN_TX_ID)
    expect(ids(await app.call(app.admin, 'GET', '/api/transactions'))).toContain(OWN_TX_ID)
  })
})
