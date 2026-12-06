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
const T_A_ARCH = nsId(NS, 34) // A's income on his archived project: hidden (owner Q1)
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
const USERS = [SENIOR_A, JUNIOR_S]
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
]
const A_SEES = [T_A_INC, T_REASSIGNED, T_PEXP, T_MGR_PAY, T_IOU]

describe.skipIf(!hasDatabaseUrl())('MANAGER money read scope + IOU cascade (PR 7a)', () => {
  let app: ManagerDenyApp
  let mgrA: ManagerDenyApp['manager']
  let mgrB: ManagerDenyApp['manager']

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
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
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
    ]) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}@money.spec`,
        `Money spec ${role}`,
        role,
      ])
    }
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
      } = {},
    ) => {
      const month = o.month ?? '2026-12'
      return q(
        `INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by,
           project_id, sender_id, receiver_id, expense_scope, source_income_transaction_id,
           manager_id, manager_share_percent, manager_share_percent_source)
         VALUES ($1, $2::transaction_type, $3::transaction_status, 100, 'USDT', $4::date, $5, $6,
           $7, $8, $9, $10::expense_scope, $11, $12, $13, $14)`,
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
    await q(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, source_transaction_id, amount, status)
       VALUES ($1, 'COMPANY', $2, 100, 'PENDING'), ($1, 'COMPANY', $3, 100, 'PAID')`,
      [SENIOR_A, C_IOU, S_IOU],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('AC 4: the list holds each manager to his own rows; legacy, dividend, deposit, general and archived rows never', async () => {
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
    const hidden = [T_B_INC, T_A_OLD, T_A_ARCH, T_DIV, T_GEN, T_DEPOSIT, T_IOU_OLD]
    for (const id of hidden) {
      expect((await app.call(mgrA, 'GET', `/api/transactions/${id}`)).status, id).toBe(403)
      expect((await app.call(app.admin, 'GET', `/api/transactions/${id}`)).status, id).toBe(200)
    }
    const mine = await app.call(mgrA, 'GET', `/api/transactions/${T_A_INC}`)
    expect(mine.status).toBe(200)
    // a counterparty stays stripped on his own row
    expect(mine.body).toMatchObject({ id: T_A_INC, senderId: null })
  })

  it('AC 5: /users/:id/transactions — his own cash only; a user of his people scope is 403 (no counterparty oracle)', async () => {
    const own = await app.call(mgrA, 'GET', `/api/users/${mgrA.id}/transactions`)
    expect(own.status, JSON.stringify(own.body)).toBe(200)
    expect(ids(own.body)).toEqual([T_MGR_PAY])
    for (const who of [mgrA, mgrB]) {
      expect((await app.call(who, 'GET', `/api/users/${JUNIOR_S}/transactions`)).status).toBe(403)
    }
    expect((await app.call(mgrA, 'GET', `/api/users/${mgrB.id}/transactions`)).status).toBe(403)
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
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = await q(
      `SELECT id, period_month, manager_id FROM transactions WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[C_INC, C_IOU]],
    )
    const byId = Object.fromEntries(rows.rows.map((r: { id: string }) => [r.id, r]))
    expect(byId[C_INC]).toMatchObject({ period_month: '2026-12', manager_id: mgrA.id })
    expect(byId[C_IOU]).toMatchObject({ manager_id: mgrA.id })
  })

  it('AC 6: a settled IOU refuses the edit (400) and nothing is written', async () => {
    const res = await app.call(app.admin, 'PATCH', `/api/transactions/${S_INC}/admin-edit`, {
      txDate: '2026-12-02',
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
})
