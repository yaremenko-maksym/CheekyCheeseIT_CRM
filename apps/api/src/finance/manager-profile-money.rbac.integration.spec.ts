import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Owner decision A2 (2026-12-06), over the real app and a real database: a MANAGER on
 * `GET /users/:id/transactions` for another user reads that user's rows (sender or receiver)
 * whose manager snapshot is his (`managerSnapshotScope`), stripped of counterparties. Never his
 * own party cash with that user, another manager's rows, rows up to 2026-11 (his archived
 * projects' rows stay readable, #1615 g3), general expenses, dividends, company deposits or deleted rows; no query param widens it. An
 * ADMIN, another MANAGER or an unknown id answers an empty list.
 *
 * Two managers share a junior (a member of a project of each).
 */

const NS = 'b2a1007b-007b'
const SENIOR_A = nsId(NS, 10)
const JUNIOR_S = nsId(NS, 11) // member of PROJ_A and PROJ_B: in both managers' people scope
const JUNIOR_GONE = nsId(NS, 12) // in no project of A now; one row of A's snapshot from before
const JUNIOR_B_ONLY = nsId(NS, 13) // member of PROJ_B only; no row of A's snapshot
const HR_U = nsId(NS, 14)
const DROP_U = nsId(NS, 15)
const PROJ_A = nsId(NS, 20)
const PROJ_B = nsId(NS, 21)
const PROJ_A_ARCH = nsId(NS, 22)
const J_A_SAL = nsId(NS, 30) // A's snapshot, junior receives: shown to A
const J_A_INC = nsId(NS, 31) // A's snapshot, junior sends: shown to A
const J_B_SAL = nsId(NS, 32) // B's snapshot: shown to B only
const J_A_OLD = nsId(NS, 33) // A's snapshot at 2026-11: hidden
// #1615 g3 (owner 2026-12-10, supersedes owner Q1): his archived project's rows stay readable.
const J_A_ARCH = nsId(NS, 34) // A's snapshot on his archived project: visible, read-only
const J_GEN = nsId(NS, 35) // a GENERAL expense stamped A: hidden
const J_DIV = nsId(NS, 36) // a dividend stamped A: hidden
const J_DEP = nsId(NS, 37) // a company deposit stamped A: hidden
const J_PAY_SNAP_B = nsId(NS, 38) // A pays the junior, B's snapshot: hidden from A (party cash)
const J_PAY_NO_SNAP = nsId(NS, 39) // A pays the junior, no snapshot: hidden from A (party cash)
const J_A_DELETED = nsId(NS, 40) // A's snapshot, soft-deleted: hidden
const S_A_SAL = nsId(NS, 41) // A's snapshot, another user's row: not in the junior's list
const ADM_A_INC = nsId(NS, 42) // A's snapshot, an ADMIN receives
const G_A_SAL = nsId(NS, 43) // A's snapshot, JUNIOR_GONE receives
const B_ONLY_SAL = nsId(NS, 44) // B's snapshot, JUNIOR_B_ONLY receives
const S_B_INC = nsId(NS, 45) // B's snapshot, SENIOR_A receives
const HR_A_SAL = nsId(NS, 46) // A's snapshot, HR_U receives
const HR_B_SAL = nsId(NS, 47) // B's snapshot, HR_U receives
const DROP_B_INC = nsId(NS, 48) // B's snapshot, DROP_U receives; no row of A's snapshot
const USERS = [SENIOR_A, JUNIOR_S, JUNIOR_GONE, JUNIOR_B_ONLY, HR_U, DROP_U]
const PROJECTS = [PROJ_A, PROJ_B, PROJ_A_ARCH]
const TXS = [
  J_A_SAL,
  J_A_INC,
  J_B_SAL,
  J_A_OLD,
  J_A_ARCH,
  J_GEN,
  J_DIV,
  J_DEP,
  J_PAY_SNAP_B,
  J_PAY_NO_SNAP,
  J_A_DELETED,
  S_A_SAL,
  ADM_A_INC,
  G_A_SAL,
  B_ONLY_SAL,
  S_B_INC,
  HR_A_SAL,
  HR_B_SAL,
  DROP_B_INC,
]
const A_SEES_JUNIOR = [J_A_SAL, J_A_INC, J_A_ARCH]

describe.skipIf(!hasDatabaseUrl())('MANAGER money on a user profile (owner A2 2026-12-06)', () => {
  let app: ManagerDenyApp
  let mgrA: ManagerDenyApp['manager']
  let mgrB: ManagerDenyApp['manager']

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const ids = (body: unknown) =>
    (body as { id: string }[])
      .map((t) => t.id)
      .filter((id) => TXS.includes(id))
      .sort()
  const list = (who: ManagerDenyApp['manager'], userId: string, query = '') =>
    app.call(who, 'GET', `/api/users/${userId}/transactions${query}`)

  async function cleanup(): Promise<void> {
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
      [JUNIOR_GONE, 'JUNIOR'],
      [JUNIOR_B_ONLY, 'JUNIOR'],
      [HR_U, 'HR'],
      [DROP_U, 'DROP'],
    ]) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}@profile-money.spec`,
        `Profile money ${role}`,
        role,
      ])
    }
    const project = (id: string, managerId: string) =>
      q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'Profile Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `Profile money ${id.slice(-2)}`, SENIOR_A, managerId],
      )
    await project(PROJ_A, mgrA.id)
    await project(PROJ_B, mgrB.id)
    await project(PROJ_A_ARCH, mgrA.id)
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJ_A_ARCH])
    for (const [p, u] of [
      [PROJ_A, JUNIOR_S],
      [PROJ_B, JUNIOR_S],
      [PROJ_B, JUNIOR_B_ONLY],
    ]) {
      await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [p, u])
    }
    const tx = (
      id: string,
      type: string,
      o: {
        manager?: string | null
        project?: string | null
        month?: string
        sender?: string | null
        receiver?: string | null
        scope?: string | null
        deleted?: boolean
      } = {},
    ) => {
      const month = o.month ?? '2026-12'
      return q(
        `INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by,
           project_id, sender_id, receiver_id, expense_scope, manager_id, manager_share_percent,
           manager_share_percent_source, deleted_at)
         VALUES ($1, $2::transaction_type, 'VALIDATED', 100, 'USDT', $3::date, $4, $5,
           $6, $7, $8, $9::expense_scope, $10, $11, $12, $13)`,
        [
          id,
          type,
          `${month}-${month === '2026-11' ? '25' : '02'}`,
          month,
          app.admin.id,
          o.project === undefined ? PROJ_A : o.project,
          o.sender ?? null,
          o.receiver ?? null,
          o.scope ?? null,
          o.manager ?? null,
          o.manager ? 30 : null,
          o.manager ? 'PROJECT' : null,
          o.deleted ? new Date() : null,
        ],
      )
    }
    await tx(J_A_SAL, 'SALARY', { manager: mgrA.id, receiver: JUNIOR_S })
    await tx(J_A_INC, 'SENIOR_INCOME', { manager: mgrA.id, sender: JUNIOR_S })
    await tx(J_B_SAL, 'SALARY', { manager: mgrB.id, project: PROJ_B, receiver: JUNIOR_S })
    await tx(J_A_OLD, 'SALARY', { manager: mgrA.id, month: '2026-11', receiver: JUNIOR_S })
    await tx(J_A_ARCH, 'SALARY', { manager: mgrA.id, project: PROJ_A_ARCH, receiver: JUNIOR_S })
    await tx(J_GEN, 'EXPENSE', {
      manager: mgrA.id,
      project: null,
      scope: 'GENERAL',
      receiver: JUNIOR_S,
    })
    await tx(J_DIV, 'DIVIDEND_TO_ADMIN', { manager: mgrA.id, project: null, receiver: JUNIOR_S })
    await tx(J_DEP, 'COMPANY_DEPOSIT', { manager: mgrA.id, project: null, sender: JUNIOR_S })
    await tx(J_PAY_SNAP_B, 'PAYOUT', {
      manager: mgrB.id,
      project: PROJ_B,
      sender: mgrA.id,
      receiver: JUNIOR_S,
    })
    await tx(J_PAY_NO_SNAP, 'MANAGER_PAYOUT', {
      project: null,
      sender: mgrA.id,
      receiver: JUNIOR_S,
    })
    await tx(J_A_DELETED, 'SALARY', { manager: mgrA.id, receiver: JUNIOR_S, deleted: true })
    await tx(S_A_SAL, 'SENIOR_INCOME', { manager: mgrA.id, receiver: SENIOR_A })
    await tx(ADM_A_INC, 'ADMIN_INCOME', { manager: mgrA.id, receiver: app.admin.id })
    await tx(G_A_SAL, 'SALARY', { manager: mgrA.id, receiver: JUNIOR_GONE })
    await tx(B_ONLY_SAL, 'SALARY', { manager: mgrB.id, project: PROJ_B, receiver: JUNIOR_B_ONLY })
    await tx(S_B_INC, 'SENIOR_INCOME', { manager: mgrB.id, project: PROJ_B, receiver: SENIOR_A })
    await tx(HR_A_SAL, 'SALARY', { manager: mgrA.id, receiver: HR_U })
    await tx(HR_B_SAL, 'SALARY', { manager: mgrB.id, project: PROJ_B, receiver: HR_U })
    await tx(DROP_B_INC, 'DROP_INCOME', { manager: mgrB.id, project: PROJ_B, receiver: DROP_U })
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('two managers sharing a junior: each reads only the rows of his own snapshot', async () => {
    const a = await list(mgrA, JUNIOR_S)
    expect(a.status, JSON.stringify(a.body)).toBe(200)
    expect(ids(a.body)).toEqual([...A_SEES_JUNIOR].sort())
    const b = await list(mgrB, JUNIOR_S)
    expect(b.status).toBe(200)
    expect(ids(b.body)).toEqual([J_B_SAL, J_PAY_SNAP_B].sort())
  })

  it('never a legacy, general, dividend, deposit, deleted or other-snapshot row; never his own party cash with that user', async () => {
    const a = await list(mgrA, JUNIOR_S)
    for (const hidden of [
      J_B_SAL,
      J_A_OLD,
      J_GEN,
      J_DIV,
      J_DEP,
      J_PAY_SNAP_B,
      J_PAY_NO_SNAP,
      J_A_DELETED,
      S_A_SAL,
    ]) {
      expect(ids(a.body), hidden).not.toContain(hidden)
    }
  })

  it('every row reaches him stripped of counterparties', async () => {
    const a = await list(mgrA, JUNIOR_S)
    const rows = (a.body as Record<string, unknown>[]).filter((t) => TXS.includes(t.id as string))
    expect(rows).toHaveLength(A_SEES_JUNIOR.length)
    for (const row of rows) {
      expect(row).toMatchObject({ senderId: null, receiverId: null, senderName: null })
    }
  })

  it('no query param widens the list, and the answer is a bare array (no totals)', async () => {
    const widen =
      `?includeDeleted=true&seniorId=${SENIOR_A}&partyUserId=${mgrA.id}` +
      `&projectId=${PROJ_B}&type=DIVIDEND_TO_ADMIN&status=PAID&month=2026-11&page=2&limit=1`
    const a = await list(mgrA, JUNIOR_S, widen)
    expect(a.status).toBe(200)
    expect(Array.isArray(a.body)).toBe(true)
    expect(ids(a.body)).toEqual([...A_SEES_JUNIOR].sort())
  })

  it('the snapshot decides, not the current scope: a junior who left his projects keeps his rows', async () => {
    const gone = await list(mgrA, JUNIOR_GONE)
    expect(gone.status).toBe(200)
    expect(ids(gone.body)).toEqual([G_A_SAL])
  })

  it('a user with no row of his snapshot: an empty list (200), not 403', async () => {
    const res = await list(mgrA, JUNIOR_B_ONLY)
    expect(res.status).toBe(200)
    expect(ids(res.body)).toEqual([])
    const b = await list(mgrB, JUNIOR_B_ONLY)
    expect(ids(b.body)).toEqual([B_ONLY_SAL])
  })

  it('a SENIOR, an HR and a DROP target: only the rows of his own snapshot, same as a JUNIOR', async () => {
    for (const [userId, aSees, bSees] of [
      [SENIOR_A, [S_A_SAL], [S_B_INC]],
      [HR_U, [HR_A_SAL], [HR_B_SAL]],
      [DROP_U, [], [DROP_B_INC]],
    ] as const) {
      const a = await list(mgrA, userId)
      expect(a.status, userId).toBe(200)
      expect(ids(a.body), userId).toEqual([...aSees])
      const b = await list(mgrB, userId)
      expect(b.status, userId).toBe(200)
      expect(ids(b.body), userId).toEqual([...bSees])
    }
  })

  it('an ADMIN, another MANAGER or an unknown id: an empty list, even with a row of his snapshot', async () => {
    for (const id of [app.admin.id, mgrB.id, '00000000-0000-4000-8000-00000000beef']) {
      const res = await list(mgrA, id)
      expect(res.status, id).toBe(200)
      expect(res.body, id).toEqual([])
    }
  })

  it('the profile opens the finance tab; total-earned stays ADMIN only', async () => {
    const view = await app.call(mgrA, 'GET', `/api/users/${JUNIOR_S}`)
    expect(view.status).toBe(200)
    expect((view.body as { permissions: { tabs: string[] } }).permissions.tabs).toContain('finance')
    const earned = await app.call(mgrA, 'GET', `/api/balances/total-earned/${JUNIOR_S}`)
    expect(earned.status).toBe(403)
  })

  it('regression: ADMIN still reads every non-deleted row of the user', async () => {
    const admin = await list(app.admin, JUNIOR_S)
    expect(admin.status).toBe(200)
    expect(ids(admin.body)).toEqual(
      [
        J_A_SAL,
        J_A_INC,
        J_B_SAL,
        J_A_OLD,
        J_A_ARCH,
        J_GEN,
        J_DIV,
        J_DEP,
        J_PAY_SNAP_B,
        J_PAY_NO_SNAP,
      ].sort(),
    )
  })

  it('regression: SENIOR, JUNIOR and HR still cannot read a user money list', async () => {
    for (const [id, role] of [
      [SENIOR_A, 'SENIOR'],
      [JUNIOR_S, 'JUNIOR'],
      [HR_U, 'HR'],
    ] as const) {
      const res = await app.call(
        { id, email: `${id}@profile-money.spec`, role },
        'GET',
        `/api/users/${JUNIOR_S}/transactions`,
      )
      expect(res.status, role).toBe(403)
    }
  })
})
