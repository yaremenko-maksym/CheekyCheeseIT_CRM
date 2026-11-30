import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type HttpResult,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * A MANAGER team member row grants and exposes nothing beyond the team card (manager-role plan
 * PR 2, review round 2 addendum 9; owner decision 2026-11-29: ADMIN may add a MANAGER to a team).
 *
 * One team holds an HR, a SENIOR and the MANAGER as ACTIVE members, every one with documents.
 * - The HR and SENIOR teammates do not reach the MANAGER's SCAN / RESUME (list, download,
 *   preview), while they still reach each other's: the refusal is the MANAGER's role, not a
 *   missing team. The ADMIN list is the control that the MANAGER's rows exist.
 * - The MANAGER gains no teammate access: not to their documents, not to their profiles.
 * - The profile team tab of the SENIOR (the team-members preview) does not list the MANAGER.
 */

const NS = 'b2a10009-0009'
const TEAM_ID = nsId(NS, 10)
const SENIOR_ID = nsId(NS, 11)
const HR_ID = nsId(NS, 12)
/** A second MANAGER member, archived by its own test (the shared `app.manager` stays active). */
const ARCHIVED_MANAGER_ID = nsId(NS, 13)
const MANAGER_SCAN = nsId(NS, 20)
const MANAGER_RESUME = nsId(NS, 21)
const SENIOR_SCAN = nsId(NS, 22)
const HR_SCAN = nsId(NS, 23)
const MANAGER_DOCS = [MANAGER_SCAN, MANAGER_RESUME]
const ALL_DOCS = [...MANAGER_DOCS, SENIOR_SCAN, HR_SCAN]
const PEERS = [SENIOR_ID, HR_ID]

/** Refused: 403 or 404, never the onboarding block, never the row's file name. */
function refusedReason(res: HttpResult, leaked: string): string | null {
  if (res.status !== 403 && res.status !== 404) return `expected 403/404, got ${res.status}`
  const body = JSON.stringify(res.body)
  if (body.includes('ONBOARDING_REQUIRED')) return 'refused by OnboardingGuard, not by the handler'
  if (body.includes(leaked)) return `leaked ${leaked}`
  return null
}

describe.skipIf(!hasDatabaseUrl())('team — a MANAGER member row grants nothing', () => {
  let app: ManagerDenyApp
  const hr: Session = { id: HR_ID, email: `${HR_ID}@deny.test`, role: 'HR' }
  const senior: Session = { id: SENIOR_ID, email: `${SENIOR_ID}@deny.test`, role: 'SENIOR' }

  async function cleanup(): Promise<void> {
    await app.pool.query(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [ALL_DOCS])
    await app.pool.query(`DELETE FROM team_members WHERE team_id = $1`, [TEAM_ID])
    await app.pool.query(`DELETE FROM teams WHERE id = $1`, [TEAM_ID])
    await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [PEERS])
    await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [PEERS])
    await app.pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [...PEERS, ARCHIVED_MANAGER_ID],
    ])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await app.pool.query(
      `INSERT INTO users (id, email, display_name, role)
       VALUES ($1, $2, 'Member spec SENIOR', 'SENIOR'), ($3, $4, 'Member spec HR', 'HR')`,
      [SENIOR_ID, senior.email, HR_ID, hr.email],
    )
    // onboarded like the MANAGER: a signed contract and the active ToS each
    for (const id of PEERS) {
      await app.pool.query(
        `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
         SELECT $1, source_template_id, 'member spec', 'SIGNED', $2 FROM employee_contracts WHERE user_id = $3`,
        [id, app.admin.id, app.manager.id],
      )
      await app.pool.query(
        `INSERT INTO tos_acceptances (user_id, tos_version_id)
         SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
        [id],
      )
    }
    await app.pool.query(`INSERT INTO teams (id, name) VALUES ($1, 'Member spec team')`, [TEAM_ID])
    await app.pool.query(
      `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
      [TEAM_ID, HR_ID, SENIOR_ID, app.manager.id],
    )
    await app.pool.query(
      `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
       VALUES ($1, $5, 'SCAN', 'manager-scan.pdf', 'member-spec/m-scan.pdf', 10, 'application/pdf', $5),
              ($2, $5, 'RESUME', 'manager-resume.pdf', 'member-spec/m-resume.pdf', 10, 'application/pdf', $5),
              ($3, $6, 'SCAN', 'senior-scan.pdf', 'member-spec/s-scan.pdf', 10, 'application/pdf', $6),
              ($4, $7, 'SCAN', 'hr-scan.pdf', 'member-spec/h-scan.pdf', 10, 'application/pdf', $7)`,
      [MANAGER_SCAN, MANAGER_RESUME, SENIOR_SCAN, HR_SCAN, app.manager.id, SENIOR_ID, HR_ID],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('control: the ADMIN list holds every seeded document', async () => {
    const list = await app.call(app.admin, 'GET', '/api/documents')
    expect(list.status).toBe(200)
    const body = JSON.stringify(list.body)
    for (const id of ALL_DOCS) expect(body).toContain(id)
  })

  it.each([
    ['HR', () => hr, SENIOR_SCAN],
    ['SENIOR', () => senior, HR_SCAN],
  ] as const)(
    'the %s teammate lists the other teammate’s scan, never the MANAGER’s SCAN / RESUME',
    async (_role, who, peerDoc) => {
      const list = await app.call(who(), 'GET', '/api/documents')
      expect(list.status).toBe(200)
      const body = JSON.stringify(list.body)
      expect(body).toContain(peerDoc)
      for (const id of MANAGER_DOCS) expect(body).not.toContain(id)
    },
  )

  it.each([
    ['HR', () => hr],
    ['SENIOR', () => senior],
  ] as const)(
    'the %s teammate is refused download / preview of the MANAGER’s documents',
    async (_role, who) => {
      for (const [id, name] of [
        [MANAGER_SCAN, 'manager-scan.pdf'],
        [MANAGER_RESUME, 'manager-resume.pdf'],
      ] as const) {
        for (const action of ['download', 'preview']) {
          const res = await app.call(who(), 'GET', `/api/documents/${id}/${action}`)
          expect(refusedReason(res, name), `${action} ${name}`).toBeNull()
        }
      }
    },
  )

  it('the MANAGER lists none of his teammates’ documents and is refused their files', async () => {
    const list = await app.call(app.manager, 'GET', '/api/documents')
    expect(list.status).toBe(200)
    const body = JSON.stringify(list.body)
    expect(body).not.toContain(SENIOR_SCAN)
    expect(body).not.toContain(HR_SCAN)
    for (const [id, name] of [
      [SENIOR_SCAN, 'senior-scan.pdf'],
      [HR_SCAN, 'hr-scan.pdf'],
    ] as const) {
      for (const action of ['download', 'preview']) {
        const res = await app.call(app.manager, 'GET', `/api/documents/${id}/${action}`)
        expect(refusedReason(res, name), `${action} ${name}`).toBeNull()
      }
    }
  })

  it('the MANAGER is refused his teammates’ profiles and team tabs', async () => {
    for (const peer of [senior, hr]) {
      for (const url of [`/api/users/${peer.id}`, `/api/users/${peer.id}/team`]) {
        const res = await app.call(app.manager, 'GET', url)
        expect(refusedReason(res, peer.email), url).toBeNull()
      }
    }
  })

  it('the SENIOR’s team tab lists his HR teammate, not the MANAGER member', async () => {
    for (const who of [hr, senior]) {
      const res = await app.call(who, 'GET', `/api/users/${SENIOR_ID}/team`)
      expect(res.status, who.role).toBe(200)
      const ids = (res.body as Array<{ id: string }>).map((m) => m.id)
      expect(ids, who.role).not.toContain(app.manager.id)
      expect(ids, who.role).toContain(HR_ID)
    }
  })

  // Review round 4 (security LOW): archiving a MANAGER ends his team row in the archive transaction,
  // the same way it does for an HR, so the roster stops listing him.
  it('archiving a MANAGER member ends his team row and drops him from the roster', async () => {
    await app.pool.query(
      `INSERT INTO users (id, email, display_name, role)
       VALUES ($1, $2, 'Member spec archived MANAGER', 'MANAGER')`,
      [ARCHIVED_MANAGER_ID, `${ARCHIVED_MANAGER_ID}@deny.test`],
    )
    await app.pool.query(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [
      TEAM_ID,
      ARCHIVED_MANAGER_ID,
    ])
    const rosterIds = async () => {
      const res = await app.call(app.admin, 'GET', `/api/teams/${TEAM_ID}`)
      expect(res.status).toBe(200)
      return (res.body as { members: Array<{ userId: string }> }).members.map((m) => m.userId)
    }
    expect(await rosterIds()).toContain(ARCHIVED_MANAGER_ID)

    const archived = await app.call(app.admin, 'DELETE', `/api/users/${ARCHIVED_MANAGER_ID}`)
    expect(archived.status).toBe(200)

    const rows = (
      await app.pool.query(`SELECT left_at FROM team_members WHERE team_id = $1 AND user_id = $2`, [
        TEAM_ID,
        ARCHIVED_MANAGER_ID,
      ])
    ).rows as Array<{ left_at: Date | null }>
    expect(rows).toHaveLength(1)
    expect(rows[0]!.left_at).toBeInstanceOf(Date)
    const roster = await rosterIds()
    expect(roster).not.toContain(ARCHIVED_MANAGER_ID)
    expect(roster).toContain(HR_ID)
  })

  // Owner decision 2026-11-29 (SR-M-1 / CR3-M-2): removing a MANAGER member is ADMIN-only. Last in
  // the file: the ADMIN removal ends his membership for the tests above.
  it('the team HR is refused removing the MANAGER (row stays active); ADMIN removes him', async () => {
    const url = `/api/teams/${TEAM_ID}/members/${app.manager.id}`
    const activeRow = async () =>
      (
        await app.pool.query(
          `SELECT left_at FROM team_members WHERE team_id = $1 AND user_id = $2`,
          [TEAM_ID, app.manager.id],
        )
      ).rows as Array<{ left_at: Date | null }>

    const byHr = await app.call(hr, 'DELETE', url)
    expect(byHr.status).toBe(403)
    expect(byHr.body).toMatchObject({ code: 'TEAM_REMOVE_MANAGER_ADMIN_ONLY' })
    expect(await activeRow()).toEqual([{ left_at: null }])

    const byAdmin = await app.call(app.admin, 'DELETE', url)
    expect(byAdmin.status).toBeGreaterThanOrEqual(200)
    expect(byAdmin.status).toBeLessThan(300)
    const after = await activeRow()
    expect(after).toHaveLength(1)
    expect(after[0]!.left_at).toBeInstanceOf(Date)
  })
})
