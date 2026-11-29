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
 * 1. Sweep: every handler of the eight finance controllers answers the ONBOARDED MANAGER with
 *    the handler's own 403 — RolesGuard for `@Roles` handlers, the service assert for the rest.
 * 2. The handlers the sweep cannot judge on absent ids get a seeded row the ADMIN control sees:
 *    the lists are empty for the MANAGER, the row reads / writes are refused.
 * 3. `getExchangeRate` stays open: a public FX rate, no person or ledger data (A1, PR body).
 */

const FINANCE_CONTROLLERS = [
  'BalanceController',
  'PendingObligationsController',
  'CompanyAccountController',
  'PendingSettlementController',
  'TransactionsController',
  'PayoutRequestsController',
  'FinanceSummaryController',
  'ProjectFinanceSettingsController',
] as const

const EXCEPT = {
  'TransactionsController.findAll': 'list — empty for MANAGER, proved with a seeded row',
  'TransactionsController.findOne': 'row read — proved with a seeded row',
  'TransactionsController.updateSeniorIncome': 'row write — proved with a seeded row',
  'TransactionsController.attachReceipt': 'row write — proved with a seeded row and a valid body',
  'PayoutRequestsController.findAll': 'list — empty for MANAGER, proved with a seeded row',
  'FinanceSummaryController.getExchangeRate': 'public FX rate, no person or ledger data',
}

const NS = 'b2a10002-0002'
const TX_ID = nsId(NS, 10)
const PAYOUT_ID = nsId(NS, 11)

describe.skipIf(!hasDatabaseUrl())('finance — MANAGER deny over HTTP', () => {
  let app: ManagerDenyApp
  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await app.pool.query(
      `INSERT INTO transactions (id, type, status, amount, tx_date, created_by, receiver_id)
       VALUES ($1, 'SENIOR_INCOME', 'REJECTED', 100, now(), $2, $2)`,
      [TX_ID, app.admin.id],
    )
    await app.pool.query(
      `INSERT INTO payout_requests (id, senior_id, income_amount, payable_amount, contract_address)
       VALUES ($1, $2, 100, 60, '0xdeny')`,
      [PAYOUT_ID, app.admin.id],
    )
  }, 300_000)
  afterAll(async () => {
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
    expect(swept.length).toBeGreaterThan(40)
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
})
