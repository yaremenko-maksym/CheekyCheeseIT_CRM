import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * G4 (design 2026-12-12 §5.3), widened by the owner on 2026-12-20: a MANAGER pays the PENDING
 * post-cutoff salary of any active JUNIOR or HR, whatever his projects and the row's snapshot (full
 * matrix: `manager-any-employee-salary.rbac.integration.spec.ts`). Every denial differs from the allowed row in exactly one fact, answers the scope 403,
 * leaves the whole row and its journal untouched, and the row stays out of his list and single read.
 * Pre-cutoff junior salaries stay ADMIN-paid, for a former partner too. Real guard chain, real DB.
 */

const NS = 'b4f40001-0e04'
const JUNIOR_MINE = nsId(NS, 0x10) // active member of PROJECT_MINE
const JUNIOR_LEFT = nsId(NS, 0x11) // member of PROJECT_MINE who has left
const JUNIOR_OTHER = nsId(NS, 0x12) // active member of PROJECT_OTHER (another manager's)
const JUNIOR_ARCH = nsId(NS, 0x13) // active member of PROJECT_ARCHIVED only
const SENIOR_MINE = nsId(NS, 0x14) // a SENIOR, active member of PROJECT_MINE
const JUNIOR_GONE = nsId(NS, 0x15) // an archived JUNIOR, still an active member of PROJECT_MINE
const PROJECT_MINE = nsId(NS, 0x20)
const PROJECT_OTHER = nsId(NS, 0x21)
const PROJECT_ARCHIVED = nsId(NS, 0x22)
const RECEIVERS = [JUNIOR_MINE, JUNIOR_LEFT, JUNIOR_OTHER, JUNIOR_ARCH, SENIOR_MINE, JUNIOR_GONE]
const PROJECTS = [PROJECT_MINE, PROJECT_OTHER, PROJECT_ARCHIVED]
const POST_CUTOFF = '2026-12'
const LEGACY = '2026-11'
const RECEIPT = 'https://example.com/g4-junior-salary-receipt'
const OUT_OF_SCOPE = 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'

const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code
type ListRow = { id: string; receiverName: string | null; status: string }

describe.skipIf(!hasDatabaseUrl())('G4 — MANAGER pays his junior’s salary over HTTP', () => {
  let app: ManagerDenyApp

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  /** The whole row, so a denial that touched any column (not only the status) is caught. */
  const fullRow = async (id: string) =>
    (
      await q<{ row: unknown }>(`SELECT row_to_json(t) AS row FROM transactions t WHERE id = $1`, [
        id,
      ])
    )[0]?.row
  const journalCount = async (id: string) =>
    Number(
      (
        await q<{ n: string }>(
          `SELECT count(*) AS n FROM transaction_audit_log WHERE target_id = $1`,
          [id],
        )
      )[0]?.n,
    )

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE receiver_id = ANY($1::uuid[])`
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${txs})`, [RECEIVERS])
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [RECEIVERS])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [RECEIVERS],
    )
    await q(`DELETE FROM transactions WHERE receiver_id = ANY($1::uuid[])`, [RECEIVERS])
    await q(`DELETE FROM salary_month_initializations WHERE receiver_id = ANY($1::uuid[])`, [
      RECEIVERS,
    ])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [RECEIVERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const id of RECEIVERS) {
      await q(
        `INSERT INTO users (id, email, display_name, role, monthly_salary)
         VALUES ($1, $2, 'G4 receiver', $3, 500)`,
        [id, `g4-${id.slice(-2)}-${NS}@g4.spec`, id === SENIOR_MINE ? 'SENIOR' : 'JUNIOR'],
      )
    }
    for (const [id, managerId] of [
      [PROJECT_MINE, app.manager.id],
      [PROJECT_OTHER, app.otherManager.id],
      [PROJECT_ARCHIVED, app.manager.id],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'G4 Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `G4 salary ${id.slice(-2)}`, app.admin.id, managerId],
      )
    }
    await q(
      `INSERT INTO project_members (project_id, user_id, joined_at, left_at) VALUES
         ($1, $2, '2026-01-01', NULL),
         ($1, $3, '2026-01-01', '2026-12-05'),
         ($4, $5, '2026-01-01', NULL),
         ($6, $7, '2026-01-01', NULL),
         ($1, $8, '2026-01-01', NULL),
         ($1, $9, '2026-01-01', NULL)`,
      [
        PROJECT_MINE,
        JUNIOR_MINE,
        JUNIOR_LEFT,
        PROJECT_OTHER,
        JUNIOR_OTHER,
        PROJECT_ARCHIVED,
        JUNIOR_ARCH,
        SENIOR_MINE,
        JUNIOR_GONE,
      ],
    )
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJECT_ARCHIVED])
    await q(`UPDATE users SET archived_at = now() WHERE id = $1`, [JUNIOR_GONE])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  /** A PENDING salary seeded straight in the DB; `managerId` null = no snapshot. */
  async function seedPending(
    receiverId: string,
    opts: { month?: string; managerId?: string | null; projectId?: string | null } = {},
  ) {
    const id = randomUUID()
    const month = opts.month ?? POST_CUTOFF
    const managerId = opts.managerId ?? null
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, salary_month, period_month,
         salary_origin, salary_creation_intent, idempotency_key, tx_date, created_by, manager_id,
         manager_share_percent, manager_share_percent_source, project_id)
       VALUES ($1, 'SALARY', 'PENDING', 500, 'USD', $2, $3, $3, 'MANUAL', '{}'::jsonb, $1, now(), $4, $5,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 10 END,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 'USER_DEFAULT' END, $6)`,
      [id, receiverId, month, app.admin.id, managerId, opts.projectId ?? null],
    )
    return id
  }

  const pay = (who: Session, id: string) =>
    app.call(who, 'PATCH', `/api/transactions/${id}/pay`, {
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'USD',
      receiptExternalUrl: RECEIPT,
    })

  const listOf = async (who: Session) =>
    (await app.call(who, 'GET', '/api/transactions')).body as ListRow[]

  /**
   * Refused with the scope 403; the whole row and its journal unchanged; absent from his list and,
   * unless `singleRead` is off (a deleted row's single read answers its own 404), 403 on his read.
   */
  async function expectDenied(
    id: string,
    opts: { hiddenFromReads?: boolean; singleRead?: boolean } = {},
  ) {
    const before = await fullRow(id)
    const journalBefore = await journalCount(id)
    expect(before).toBeDefined()
    const res = await pay(app.manager, id)
    expect(deniedReason(res)).toBeNull()
    expect(res.status, JSON.stringify(res.body)).toBe(403)
    expect(codeOf(res)).toBe(OUT_OF_SCOPE)
    expect(await fullRow(id)).toEqual(before)
    expect(await journalCount(id)).toBe(journalBefore)
    if (opts.hiddenFromReads !== false) {
      expect((await listOf(app.manager)).some((r) => r.id === id)).toBe(false)
      if (opts.singleRead !== false) {
        expect((await app.call(app.manager, 'GET', `/api/transactions/${id}`)).status).toBe(403)
      }
    }
  }

  it('allowed: pays his junior’s post-cutoff salary with no snapshot; read-back returns it', async () => {
    const id = await seedPending(JUNIOR_MINE)
    const listed = (await listOf(app.manager)).find((r) => r.id === id)
    expect(listed?.receiverName).toBe('G4 receiver')

    const res = await pay(app.manager, id)
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const [row] = await q<{
      status: string
      sender_id: string | null
      manager_id: string | null
      manager_share_percent: string | null
    }>(
      `SELECT status, sender_id, manager_id, manager_share_percent FROM transactions WHERE id = $1`,
      [id],
    )
    expect(row).toEqual({
      status: 'PAID',
      sender_id: app.manager.id,
      manager_id: null,
      manager_share_percent: null,
    })

    const read = await app.call(app.manager, 'GET', `/api/transactions/${id}`)
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect((read.body as ListRow).status).toBe('PAID')
    expect((await listOf(app.manager)).find((r) => r.id === id)?.status).toBe('PAID')
  })

  it('allowed: pays it on his live project row, keeping his own snapshot unchanged', async () => {
    const id = await seedPending(JUNIOR_MINE, {
      managerId: app.manager.id,
      projectId: PROJECT_MINE,
    })
    const res = await pay(app.manager, id)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const [row] = await q<{ manager_id: string; manager_share_percent: string }>(
      `SELECT manager_id, manager_share_percent FROM transactions WHERE id = $1`,
      [id],
    )
    expect(row?.manager_id).toBe(app.manager.id)
    expect(Number(row?.manager_share_percent)).toBe(10)
  })

  // Owner 2026-12-20 (D1): the junior's projects no longer decide whether the manager may pay him.
  it.each([
    ['on another manager’s project', JUNIOR_OTHER],
    ['who has left his project (left_at set)', JUNIOR_LEFT],
    ['whose only project of his is archived', JUNIOR_ARCH],
  ])('allowed: a junior %s', async (_label, receiverId) => {
    const id = await seedPending(receiverId)
    const res = await pay(app.manager, id)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(
      await q(`SELECT status, sender_id, manager_id FROM transactions WHERE id = $1`, [id]),
    ).toEqual([{ status: 'PAID', sender_id: app.manager.id, manager_id: null }])
  })

  it('denied: his junior’s salary on an archived row project', async () => {
    await expectDenied(await seedPending(JUNIOR_MINE, { projectId: PROJECT_ARCHIVED }))
  })

  it('denied: a pre-cutoff salary of his junior', async () => {
    await expectDenied(await seedPending(JUNIOR_MINE, { month: LEGACY }))
  })

  it('denied: a non-JUNIOR receiver who is an active member of his live project', async () => {
    await expectDenied(await seedPending(SENIOR_MINE))
  })

  it('his junior’s salary the ADMIN paid stays out of his list', async () => {
    const id = await seedPending(JUNIOR_MINE)
    const res = await pay(app.admin, id)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((await listOf(app.manager)).some((r) => r.id === id)).toBe(false)
    expect((await app.call(app.manager, 'GET', `/api/transactions/${id}`)).status).toBe(403)
  })

  // Fix round 1, SR-M-1: outside the junior salary scope the scope 403 comes first, never the
  // not-pending 400 or the receiver-archived error that would tell the row apart.
  it('denied: his junior’s salary the ADMIN already paid answers 403, not 400', async () => {
    const id = await seedPending(JUNIOR_MINE)
    expect((await pay(app.admin, id)).status).toBe(200)
    await expectDenied(id)
  })

  it('denied: a deleted no-snapshot salary of his junior', async () => {
    const id = await seedPending(JUNIOR_MINE)
    await q(`UPDATE transactions SET deleted_at = now() WHERE id = $1`, [id])
    await expectDenied(id, { singleRead: false })
  })

  it('denied: a no-snapshot salary whose junior receiver is archived', async () => {
    await expectDenied(await seedPending(JUNIOR_GONE))
  })

  it('denied: a pre-cutoff junior salary for a former partner too (read-only history)', async () => {
    const [prev] = await q<{ admin_until: Date | null }>(
      `SELECT admin_until FROM users WHERE id = $1`,
      [app.manager.id],
    )
    await q(`UPDATE users SET admin_until = '2026-12-01' WHERE id = $1`, [app.manager.id])
    try {
      const id = await seedPending(JUNIOR_MINE, { month: LEGACY })
      // A former partner reads the pre-cutoff row (history), but never pays it.
      expect((await app.call(app.manager, 'GET', `/api/transactions/${id}`)).status).toBe(200)
      await expectDenied(id, { hiddenFromReads: false })
    } finally {
      await q(`UPDATE users SET admin_until = $1 WHERE id = $2`, [
        prev?.admin_until ?? null,
        app.manager.id,
      ])
    }
  })
})
