import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 7a (AC 4, 5, 6) over the real app and a real database: what a MANAGER
 * reads of the money (`managerMoneyScope`), and the IOU re-snapshot cascade of an ADMIN edit.
 *
 * Two managers share a junior (a member of a project of each). Rows carry the manager snapshot
 * the writers stamp; a row booked while manager A ran project B keeps A after the reassignment.
 */

const NS = 'b2a1007a-007a'
const SENIOR_A = nsId(NS, 10)
const JUNIOR_S = nsId(NS, 11) // member of PROJ_A and PROJ_B: in both managers' people scope
const PROJ_A = nsId(NS, 20)
const PROJ_B = nsId(NS, 21)
const PROJ_A_ARCH = nsId(NS, 22)
const T_A_INC = nsId(NS, 30) // A's income on his project
const T_B_INC = nsId(NS, 31) // B's income on his project
const T_REASSIGNED = nsId(NS, 32) // on PROJ_B (now B's), booked while A ran it
const T_A_OLD = nsId(NS, 33) // A's income at 2026-11: legacy, hidden
// #1615 g3 (owner 2026-12-10, supersedes owner Q1): his archived project's rows stay readable.
const T_A_ARCH = nsId(NS, 34) // A's income on his archived project: visible, read-only
const T_DIV = nsId(NS, 35) // a dividend, even stamped and paid to him: hidden
const T_GEN = nsId(NS, 36) // a GENERAL expense: hidden
const T_PEXP = nsId(NS, 37) // a PROJECT expense of A: shown
const T_DEPOSIT = nsId(NS, 38) // a company deposit: hidden
const T_MGR_PAY = nsId(NS, 39) // his own MANAGER_PAYOUT (no snapshot): shown as party cash
const T_IOU = nsId(NS, 40) // a cash IOU carrying A's snapshot: shown
const T_IOU_OLD = nsId(NS, 41) // the same at 2026-11: hidden
const C_INC = nsId(NS, 50) // cascade: an income moved across the cutoff
const C_IOU = nsId(NS, 51) // its unsettled IOU
const S_INC = nsId(NS, 52) // refusal: an income whose IOU is settled
const S_IOU = nsId(NS, 53)
const T_MGR_PAY_OLD = nsId(NS, 42) // his own MANAGER_PAYOUT at 2026-11 (receiver): hidden
const T_SENT_OLD = nsId(NS, 43) // an ADMIN_TRANSFER he sent at 2026-11: hidden
const R_INC = nsId(NS, 54) // record-only rewrite: an income whose IOU is retained (no money)
const R_IOU = nsId(NS, 55)
const X_INC = nsId(NS, 56) // record-only rewrite: an income whose IOU's obligation is cancelled
const X_IOU = nsId(NS, 57)
const P_INC = nsId(NS, 58) // SR-M-1: a PAID income whose IOU a real settle closed
const P_IOU = nsId(NS, 59)
// Former partner history (design 2026-12-12 §5.1): a MANAGER with `admin_until` and his ADMIN era.
const FORMER = nsId(NS, 12) // MANAGER, admin_until set: reads every row up to the cutoff
const JUNIOR_P = nsId(NS, 13) // receives the pre-cutoff salary (in no manager's people scope)
const T_FP_XFER = nsId(NS, 60) // an ADMIN_TRANSFER between the ADMIN and him at 2026-11
const T_FP_SAL = nsId(NS, 61) // a PENDING junior SALARY at 2026-11 (no snapshot)
const T_FP_IOU = nsId(NS, 62) // an open senior IOU at 2026-11 (no snapshot)
const FP_RECEIPT = nsId(NS, 70) // an ADMIN-uploaded RECEIPT document bound to T_FP_XFER
const USERS = [SENIOR_A, JUNIOR_S, FORMER, JUNIOR_P]
const PROJECTS = [PROJ_A, PROJ_B, PROJ_A_ARCH]
const TXS = [
  T_A_INC,
  T_B_INC,
  T_REASSIGNED,
  T_A_OLD,
  T_A_ARCH,
  T_DIV,
  T_GEN,
  T_PEXP,
  T_DEPOSIT,
  T_MGR_PAY,
  T_IOU,
  T_IOU_OLD,
  C_INC,
  C_IOU,
  S_INC,
  S_IOU,
  T_MGR_PAY_OLD,
  T_SENT_OLD,
  R_INC,
  R_IOU,
  X_INC,
  X_IOU,
  P_INC,
  P_IOU,
  T_FP_XFER,
  T_FP_SAL,
  T_FP_IOU,
]
const A_SEES = [T_A_INC, T_REASSIGNED, T_PEXP, T_MGR_PAY, T_IOU, T_A_ARCH]

describe.skipIf(!hasDatabaseUrl())('MANAGER money read scope + IOU cascade (PR 7a)', () => {
  let app: ManagerDenyApp
  let mgrA: ManagerDenyApp['manager']
  let mgrB: ManagerDenyApp['manager']
  const former: ManagerDenyApp['manager'] = {
    id: FORMER,
    email: `${FORMER}@money.spec`,
    role: 'MANAGER',
  }

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const ids = (body: unknown) =>
    (body as { id: string }[]).map((t) => t.id).filter((id) => TXS.includes(id))

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM transaction_audit_log WHERE target_id = ANY($1::uuid[])`, [TXS])
    await q(`DELETE FROM pending_obligations WHERE source_transaction_id = ANY($1::uuid[])`, [TXS])
    await q(
      `UPDATE transactions SET source_income_transaction_id = NULL WHERE id = ANY($1::uuid[])`,
      [TXS],
    )
    await q(`DELETE FROM transactions WHERE id = ANY($1::uuid[])`, [TXS])
    await q(`DELETE FROM document_access_log WHERE target_id = $1`, [FP_RECEIPT])
    await q(`DELETE FROM documents WHERE id = $1`, [FP_RECEIPT])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    for (const [id, role] of [
      [SENIOR_A, 'SENIOR'],
      [JUNIOR_S, 'JUNIOR'],
      [JUNIOR_P, 'JUNIOR'],
    ]) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}@money.spec`,
        `Money spec ${role}`,
        role,
      ])
    }
    await q(
      `INSERT INTO users (id, email, display_name, role, admin_until)
       VALUES ($1, $2, 'Money spec former partner', 'MANAGER', '2026-11-30')`,
      [FORMER, former.email],
    )
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [FORMER],
    )
    const project = (id: string, managerId: string) =>
      q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'Money Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `Money spec ${id.slice(-2)}`, SENIOR_A, managerId],
      )
    await project(PROJ_A, mgrA.id)
    await project(PROJ_B, mgrB.id)
    await project(PROJ_A_ARCH, mgrA.id)
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJ_A_ARCH])
    for (const p of [PROJ_A, PROJ_B]) {
      await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [p, JUNIOR_S])
    }
    const tx = (
      id: string,
      type: string,
      o: {
        manager?: string | null
        project?: string | null
        month?: string
        status?: string
        sender?: string | null
        receiver?: string | null
        scope?: string | null
        source?: string | null
        funding?: string | null
      } = {},
    ) => {
      const month = o.month ?? '2026-12'
      return q(
        `INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by,
           project_id, sender_id, receiver_id, expense_scope, source_income_transaction_id,
           manager_id, manager_share_percent, manager_share_percent_source, funding_source)
         VALUES ($1, $2::transaction_type, $3::transaction_status, 100, 'USDT', $4::date, $5, $6,
           $7, $8, $9, $10::expense_scope, $11, $12, $13, $14, $15)`,
        [
          id,
          type,
          o.status ?? 'VALIDATED',
          `${month}-${month === '2026-11' ? '25' : '02'}`,
          month,
          app.admin.id,
          o.project === undefined ? PROJ_A : o.project,
          o.sender ?? null,
          o.receiver ?? null,
          o.scope ?? null,
          o.source ?? null,
          o.manager ?? null,
          o.manager ? 30 : null,
          o.manager ? 'PROJECT' : null,
          o.funding ?? null,
        ],
      )
    }
    await tx(T_A_INC, 'SENIOR_INCOME', { manager: mgrA.id, sender: JUNIOR_S })
    await tx(T_B_INC, 'SENIOR_INCOME', { manager: mgrB.id, project: PROJ_B, sender: JUNIOR_S })
    await tx(T_REASSIGNED, 'SENIOR_INCOME', { manager: mgrA.id, project: PROJ_B, sender: JUNIOR_S })
    await tx(T_A_OLD, 'SENIOR_INCOME', { manager: mgrA.id, month: '2026-11' })
    await tx(T_A_ARCH, 'SENIOR_INCOME', { manager: mgrA.id, project: PROJ_A_ARCH })
    await tx(T_DIV, 'DIVIDEND_TO_ADMIN', { manager: mgrA.id, project: null, receiver: mgrA.id })
    await tx(T_GEN, 'EXPENSE', { manager: mgrA.id, project: null, scope: 'GENERAL' })
    await tx(T_PEXP, 'EXPENSE', { manager: mgrA.id, scope: 'PROJECT' })
    await tx(T_DEPOSIT, 'COMPANY_DEPOSIT', { manager: mgrA.id, project: null })
    await tx(T_MGR_PAY, 'MANAGER_PAYOUT', { project: null, status: 'PAID', receiver: mgrA.id })
    await tx(T_IOU, 'SENIOR_PENDING_PAYOUT', { manager: mgrA.id, status: 'PENDING_PAYMENT' })
    await tx(T_IOU_OLD, 'SENIOR_PENDING_PAYOUT', {
      manager: mgrA.id,
      month: '2026-11',
      status: 'PENDING_PAYMENT',
    })
    // SPEC-L-1: party cash of his on the legacy side of the cutoff (no snapshot, read by party).
    await tx(T_MGR_PAY_OLD, 'MANAGER_PAYOUT', {
      project: null,
      status: 'PAID',
      month: '2026-11',
      receiver: mgrA.id,
    })
    await tx(T_SENT_OLD, 'ADMIN_TRANSFER', {
      project: null,
      status: 'PAID',
      month: '2026-11',
      sender: mgrA.id,
      receiver: SENIOR_A,
    })
    // The cascade pair and the refusal pair: legacy incomes (no snapshot) with one IOU each.
    await tx(C_INC, 'ADMIN_INCOME', { month: '2026-11' })
    await tx(C_IOU, 'SENIOR_PENDING_PAYOUT', {
      month: '2026-11',
      status: 'PENDING_PAYMENT',
      source: C_INC,
      receiver: SENIOR_A,
    })
    await tx(S_INC, 'ADMIN_INCOME', { month: '2026-11' })
    await tx(S_IOU, 'SENIOR_PENDING_PAYOUT', {
      month: '2026-11',
      status: 'PAID',
      source: S_INC,
      receiver: SENIOR_A,
    })
    // CR-M-2 / SO1-4: IOUs no money ever closed. A retained share is booked PAID / 'RETAINED'
    // with its obligation CANCELLED; the other is open with a cancelled obligation.
    await tx(R_INC, 'ADMIN_INCOME', { month: '2026-11' })
    await tx(R_IOU, 'SENIOR_PENDING_PAYOUT', {
      month: '2026-11',
      status: 'PAID',
      funding: 'RETAINED',
      source: R_INC,
      receiver: SENIOR_A,
    })
    await tx(X_INC, 'ADMIN_INCOME', { month: '2026-11' })
    await tx(X_IOU, 'SENIOR_PENDING_PAYOUT', {
      month: '2026-11',
      status: 'PENDING_PAYMENT',
      source: X_INC,
      receiver: SENIOR_A,
    })
    await q(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, source_transaction_id, amount, status)
       VALUES ($1, 'COMPANY', $2, 100, 'PENDING'), ($1, 'COMPANY', $3, 100, 'PAID'),
              ($1, 'COMPANY', $4, 100, 'CANCELLED'), ($1, 'COMPANY', $5, 100, 'CANCELLED')`,
      [SENIOR_A, C_IOU, S_IOU, R_IOU, X_IOU],
    )
    // SR-M-1 / SO2-1: a PAID income (cascade-eligible) with an open 40 % IOU, settled in the test.
    await tx(P_INC, 'ADMIN_INCOME', { month: '2026-11', status: 'PAID' })
    await tx(P_IOU, 'SENIOR_PENDING_PAYOUT', {
      month: '2026-11',
      status: 'PENDING_PAYMENT',
      source: P_INC,
      receiver: SENIOR_A,
    })
    await q(
      `UPDATE transactions SET amount = 40, senior_share_percent = 40, senior_share_percent_source = 'PROJECT'
        WHERE id = $1`,
      [P_IOU],
    )
    await q(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, source_transaction_id, amount, status)
       VALUES ($1, 'COMPANY', $2, 40, 'PENDING')`,
      [SENIOR_A, P_IOU],
    )
    // The former partner's ADMIN era: a transfer between the partners, a junior salary and an IOU.
    await tx(T_FP_XFER, 'ADMIN_TRANSFER', {
      project: null,
      status: 'PAID',
      month: '2026-11',
      sender: app.admin.id,
      receiver: FORMER,
    })
    await tx(T_FP_SAL, 'SALARY', {
      project: null,
      status: 'PENDING',
      month: '2026-11',
      receiver: JUNIOR_P,
    })
    await tx(T_FP_IOU, 'SENIOR_PENDING_PAYOUT', {
      month: '2026-11',
      status: 'PENDING_PAYMENT',
      receiver: SENIOR_A,
    })
    await q(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, source_transaction_id, amount, status)
       VALUES ($1, 'COMPANY', $2, 100, 'PENDING')`,
      [SENIOR_A, T_FP_IOU],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('AC 4: the list holds each manager to his own rows; legacy, dividend, deposit and general rows never; his archived project rows read-only', async () => {
    const a = await app.call(mgrA, 'GET', '/api/transactions')
    expect(a.status, JSON.stringify(a.body)).toBe(200)
    expect(ids(a.body).sort()).toEqual([...A_SEES].sort())
    const b = await app.call(mgrB, 'GET', '/api/transactions')
    expect(b.status).toBe(200)
    expect(ids(b.body)).toEqual([T_B_INC])
  })

  it('AC 4: the old manager keeps the row he earned after the project moved to another manager', async () => {
    expect((await app.call(mgrA, 'GET', `/api/transactions/${T_REASSIGNED}`)).status).toBe(200)
    expect((await app.call(mgrB, 'GET', `/api/transactions/${T_REASSIGNED}`)).status).toBe(403)
  })

  it('AC 4: the single read refuses every row outside his scope; the ADMIN control reads them', async () => {
    const hidden = [T_B_INC, T_A_OLD, T_DIV, T_GEN, T_DEPOSIT, T_IOU_OLD, T_MGR_PAY_OLD, T_SENT_OLD]
    for (const id of hidden) {
      expect((await app.call(mgrA, 'GET', `/api/transactions/${id}`)).status, id).toBe(403)
      expect((await app.call(app.admin, 'GET', `/api/transactions/${id}`)).status, id).toBe(200)
    }
    const mine = await app.call(mgrA, 'GET', `/api/transactions/${T_A_INC}`)
    expect(mine.status).toBe(200)
    // a counterparty stays stripped on his own row
    expect(mine.body).toMatchObject({ id: T_A_INC, senderId: null })
  })

  // SPEC-L-1: the cutoff binds his own party cash too (receiver and sender), not only the
  // snapshot rows. Out of scope answers 403 on the single read, like every row above.
  it('AC 1 / AC 5: his own party cash at 2026-11 never appears: list, detail, his user list', async () => {
    const list = await app.call(mgrA, 'GET', '/api/transactions')
    expect(list.status).toBe(200)
    expect(ids(list.body)).not.toContain(T_MGR_PAY_OLD)
    expect(ids(list.body)).not.toContain(T_SENT_OLD)
    for (const id of [T_MGR_PAY_OLD, T_SENT_OLD]) {
      expect((await app.call(mgrA, 'GET', `/api/transactions/${id}`)).status, id).toBe(403)
    }
    const own = await app.call(mgrA, 'GET', `/api/users/${mgrA.id}/transactions`)
    expect(own.status).toBe(200)
    expect(ids(own.body)).toEqual([T_MGR_PAY])
  })

  // Another user's list (owner A2 2026-12-06): `manager-profile-money.rbac.integration.spec.ts`.
  it('AC 5: /users/:id/transactions — himself: his own cash only; another manager answers no row', async () => {
    const own = await app.call(mgrA, 'GET', `/api/users/${mgrA.id}/transactions`)
    expect(own.status, JSON.stringify(own.body)).toBe(200)
    expect(ids(own.body)).toEqual([T_MGR_PAY])
    const other = await app.call(mgrA, 'GET', `/api/users/${mgrB.id}/transactions`)
    expect(other.status).toBe(200)
    expect(other.body).toEqual([])
    const admin = await app.call(app.admin, 'GET', `/api/users/${JUNIOR_S}/transactions`)
    expect(admin.status).toBe(200)
    expect(ids(admin.body).sort()).toEqual([T_A_INC, T_B_INC, T_REASSIGNED].sort())
  })

  it('role regression: a SENIOR and a JUNIOR still cannot read a user money list', async () => {
    for (const [id, role] of [
      [SENIOR_A, 'SENIOR'],
      [JUNIOR_S, 'JUNIOR'],
    ] as const) {
      const res = await app.call(
        { id, email: `${id}@money.spec`, role },
        'GET',
        `/api/users/${id}/transactions`,
      )
      expect(res.status, role).toBe(403)
    }
  })

  it('AC 6: an income moved across the cutoff re-snapshots its unsettled IOU in the same edit', async () => {
    const res = await app.call(app.admin, 'PATCH', `/api/transactions/${C_INC}/admin-edit`, {
      txDate: '2026-12-02',
      backdateReason: 'late statement',
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = await q(
      `SELECT id, period_month, manager_id FROM transactions WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[C_INC, C_IOU]],
    )
    const byId = Object.fromEntries(rows.rows.map((r: { id: string }) => [r.id, r]))
    expect(byId[C_INC]).toMatchObject({ period_month: '2026-12', manager_id: mgrA.id })
    // SO1-1: the IOU moves to the income's period with its snapshot ...
    expect(byId[C_IOU]).toMatchObject({ period_month: '2026-12', manager_id: mgrA.id })
    // ... so manager A now reads it through `managerMoneyScope`; manager B still does not.
    const list = await app.call(mgrA, 'GET', '/api/transactions')
    expect(ids(list.body)).toContain(C_IOU)
    expect((await app.call(mgrA, 'GET', `/api/transactions/${C_IOU}`)).status).toBe(200)
    expect((await app.call(mgrB, 'GET', `/api/transactions/${C_IOU}`)).status).toBe(403)
  })

  it('AC 6: IOUs no money closed (retained share, cancelled obligation) are rewritten, not refused', async () => {
    for (const [inc, iou] of [
      [R_INC, R_IOU],
      [X_INC, X_IOU],
    ] as const) {
      const res = await app.call(app.admin, 'PATCH', `/api/transactions/${inc}/admin-edit`, {
        txDate: '2026-12-02',
        backdateReason: 'late statement',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const row = await q(`SELECT period_month, manager_id FROM transactions WHERE id = $1`, [iou])
      expect(row.rows[0], iou).toMatchObject({ period_month: '2026-12', manager_id: mgrA.id })
      expect((await app.call(mgrA, 'GET', `/api/transactions/${iou}`)).status, iou).toBe(200)
    }
  })

  it('AC 6: a settled IOU refuses the edit (400) and nothing is written', async () => {
    const res = await app.call(app.admin, 'PATCH', `/api/transactions/${S_INC}/admin-edit`, {
      txDate: '2026-12-02',
      backdateReason: 'late statement',
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(JSON.stringify(res.body)).toContain('FINANCE_EDIT_INCOME_CASH_SETTLED')
    const rows = await q(
      `SELECT id, period_month, manager_id FROM transactions WHERE id = ANY($1::uuid[])`,
      [[S_INC, S_IOU]],
    )
    for (const r of rows.rows as { period_month: string; manager_id: string | null }[]) {
      expect(r).toMatchObject({ period_month: '2026-11', manager_id: null })
    }
  })

  it('AC 6 / SR-M-1: an IOU the cascade reopens keeps its settled_amount, so ONE PATCH raising the amount and moving the date refuses and rolls back', async () => {
    const settle = await app.call(
      app.admin,
      'POST',
      `/api/pending-settlements/by-source-transaction/${P_IOU}/settle-admin`,
      {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: app.admin.id,
        receiptExternalUrl:
          'https://etherscan.io/tx/0x1cc9a81b5fe56b314565b458ec4e2db771d58b768c78f1969b76df954b873c7c',
      },
    )
    expect(settle.status, JSON.stringify(settle.body)).toBe(201)
    const snapshot = async () =>
      (
        await q(
          `SELECT t.id, t.type, t.status, t.amount, t.tx_date::text, t.period_month, t.manager_id,
                  t.settled_amount, t.funding_source, o.status AS ob_status, o.amount AS ob_amount
             FROM transactions t LEFT JOIN pending_obligations o ON o.source_transaction_id = t.id
            WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
          [[P_INC, P_IOU]],
        )
      ).rows
    const before = await snapshot()
    expect(before.find((r: { id: string }) => r.id === P_IOU)).toMatchObject({
      status: 'PAID',
      ob_status: 'PAID',
      settled_amount: '40.000000',
    })
    const preview = await app.call(
      app.admin,
      'GET',
      `/api/transactions/${P_INC}/edit-preview?amount=300`,
    )
    expect(preview.status, JSON.stringify(preview.body)).toBe(200)
    const version = (preview.body as { version: string | null }).version
    expect(version).toBeTruthy()

    const res = await app.call(app.admin, 'PATCH', `/api/transactions/${P_INC}/admin-edit`, {
      amount: 300,
      txDate: '2026-12-02',
      backdateReason: 'late statement',
      cascadeVersion: version,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(JSON.stringify(res.body)).toContain('FINANCE_EDIT_INCOME_CASH_SETTLED')
    // The cascade's reopen ran first in the same transaction: all of it rolled back.
    expect(await snapshot()).toEqual(before)
  })

  // Former partner history (design 2026-12-12 §5.1): read-only, the write guards are unchanged.
  describe('former partner (MANAGER with admin_until)', () => {
    type Row = { id: string; adminPeriod?: boolean; senderName: string | null }
    const rowOf = (body: unknown, id: string) => (body as Row[]).find((t) => t.id === id)

    it('former partner lists and reads a pre-cutoff row with parties', async () => {
      const list = await app.call(former, 'GET', '/api/transactions')
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      expect(ids(list.body)).toEqual(expect.arrayContaining([T_FP_XFER, T_FP_SAL]))
      expect(rowOf(list.body, T_FP_XFER)).toMatchObject({
        adminPeriod: true,
        senderName: 'Deny spec ADMIN',
        receiverName: 'Money spec former partner',
      })
      expect(rowOf(list.body, T_FP_SAL)).toMatchObject({
        adminPeriod: true,
        receiverName: 'Money spec JUNIOR',
      })
      const one = await app.call(former, 'GET', `/api/transactions/${T_FP_XFER}`)
      expect(one.status, JSON.stringify(one.body)).toBe(200)
      expect(one.body).toMatchObject({
        id: T_FP_XFER,
        adminPeriod: true,
        senderName: 'Deny spec ADMIN',
        receiverName: 'Money spec former partner',
        canAttachReceipt: false,
        payKeepsReceipt: false,
        canConfirmPayout: false,
        canSettlePendingPayout: false,
        // F1: the history projection is an allowlist; audit data stays null
        createdBy: null,
        validatedBy: null,
        txFromAddress: null,
      })
    })

    // Fix round 1 (F4): the pre-cutoff IOU is his to read, another manager's post-cutoff row never.
    it('former partner reads his pre-cutoff IOU, never another manager post-cutoff row', async () => {
      const list = await app.call(former, 'GET', '/api/transactions')
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      expect(ids(list.body)).toContain(T_FP_IOU)
      expect(ids(list.body)).not.toContain(T_B_INC)
      const iou = await app.call(former, 'GET', `/api/transactions/${T_FP_IOU}`)
      expect(iou.status, JSON.stringify(iou.body)).toBe(200)
      expect(iou.body).toMatchObject({ id: T_FP_IOU, adminPeriod: true })
      expect((await app.call(former, 'GET', `/api/transactions/${T_B_INC}`)).status).toBe(403)
    })

    it('manager without admin_until gets 403 on a pre-cutoff row', async () => {
      const list = await app.call(mgrA, 'GET', '/api/transactions')
      expect(list.status).toBe(200)
      for (const id of [T_FP_XFER, T_FP_SAL, T_FP_IOU]) {
        expect(ids(list.body), id).not.toContain(id)
        expect((await app.call(mgrA, 'GET', `/api/transactions/${id}`)).status, id).toBe(403)
      }
    })

    // Final fix wave I1: `formerPartnerReadsReceipt` (documents `findActiveOrThrow`) over the real DB.
    // The ADMIN uploaded the receipt of a pre-cutoff row; the former partner opens it by id, a plain
    // manager gets the documents 404.
    it('former partner opens the RECEIPT of a pre-cutoff row; a plain manager gets 404', async () => {
      await q(
        `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
         VALUES ($1, $2, 'RECEIPT', 'receipt.pdf', $3, 10, 'application/pdf', $2)`,
        [FP_RECEIPT, app.admin.id, `money-spec/${FP_RECEIPT}.pdf`],
      )
      await q(`UPDATE transactions SET receipt_document_id = $1 WHERE id = $2`, [
        FP_RECEIPT,
        T_FP_XFER,
      ])
      for (const action of ['download', 'preview']) {
        const path = `/api/documents/${FP_RECEIPT}/${action}`
        const fp = await app.call(former, 'GET', path)
        expect(fp.status, `${path} ${JSON.stringify(fp.body)}`).toBe(200)
        expect((fp.body as { url?: string | null }).url, path).toBeTruthy()
        const plain = await app.call(mgrA, 'GET', path)
        expect(plain.status, path).toBe(404)
        expect(plain.body).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' })
      }
    })

    it('former partner cannot write a pre-cutoff row', async () => {
      const state = async () =>
        (
          await q(
            `SELECT t.id, t.status, t.amount, t.tx_date::text, t.sender_id, t.receipt_external_url,
                    t.deleted_at, o.status AS ob_status
               FROM transactions t LEFT JOIN pending_obligations o ON o.source_transaction_id = t.id
              WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
            [[T_FP_XFER, T_FP_SAL, T_FP_IOU]],
          )
        ).rows
      const before = await state()
      const writes: [string, () => Promise<{ status: number; body: unknown }>][] = [
        [
          'paySalary',
          () =>
            app.call(former, 'PATCH', `/api/transactions/${T_FP_SAL}/pay`, {
              fundingSource: 'ADMIN_PERSONAL',
              currency: 'USD',
              receiptExternalUrl: 'https://example.com/former-partner-receipt',
            }),
        ],
        [
          'edit',
          () =>
            app.call(former, 'PATCH', `/api/transactions/${T_FP_XFER}/admin-edit`, {
              txDate: '2026-11-20',
            }),
        ],
        [
          'delete',
          () =>
            app.call(former, 'DELETE', `/api/transactions/${T_FP_XFER}`, {
              reason: 'former partner spec',
            }),
        ],
        [
          'receipt attach',
          () =>
            app.call(former, 'PATCH', `/api/transactions/${T_FP_XFER}/receipt`, {
              receiptExternalUrl: 'https://example.com/former-partner-receipt',
            }),
        ],
        [
          'senior-payout settle',
          () =>
            app.call(
              former,
              'POST',
              `/api/pending-settlements/by-source-transaction/${T_FP_IOU}/settle-admin`,
              {
                fundingSource: 'ADMIN_PERSONAL',
                currency: 'USD',
                receiptExternalUrl: 'https://drive.google.com/file/former-partner-settle',
              },
            ),
        ],
      ]
      for (const [name, call] of writes) {
        const res = await call()
        expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(403)
      }
      expect(await state()).toEqual(before)
    })
  })
})
