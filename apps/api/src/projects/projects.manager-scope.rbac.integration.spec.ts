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
 * Projects: the MANAGER grants of manager-role plan PR 3 (design §5) over the real app.
 *
 * Two onboarded managers and the ADMIN. Manager A has a team (with an HR and himself in it) and
 * an ACTIVE project; manager B has an ACTIVE project; the owner has an ACTIVE project with no
 * manager. Each grant is proved twice: in scope it answers 2xx and writes the row, out of scope
 * it is refused and writes nothing.
 */

const NS = 'b2a10005-0005'
const SENIOR_A = nsId(NS, 10) // in team A, senior of project A
const HR_A = nsId(NS, 11) // HR in team A
const JUNIOR_NEW = nsId(NS, 12) // no ties, created by manager A
const SENIOR_B = nsId(NS, 13) // senior of project B, created by manager B
const JUNIOR_B = nsId(NS, 14) // active member of project B
const SENIOR_OWNER = nsId(NS, 15) // senior of the owner's project
const SENIOR_TWO = nsId(NS, 16) // in team A and in team B: two team managers
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const PROJ_OWNER = nsId(NS, 32)
const USERS = [SENIOR_A, HR_A, JUNIOR_NEW, SENIOR_B, JUNIOR_B, SENIOR_OWNER, SENIOR_TWO]
const TEAMS = [TEAM_A, TEAM_B]
const PROJECTS = [PROJ_A, PROJ_B, PROJ_OWNER]
const CREATED_NAME = 'Manager scope spec — created'

const createBody = (seniorId: string) => ({
  name: CREATED_NAME,
  companyName: 'Scope Co',
  domain: 'Other',
  startDate: '2026-11-01T00:00:00.000Z',
  seniorId,
  rate: 1000,
  currency: 'USD',
})

describe.skipIf(!hasDatabaseUrl())('projects — MANAGER scope over HTTP (PR 3)', () => {
  let app: ManagerDenyApp
  let mgrA: ManagerDenyApp['manager']
  let mgrB: ManagerDenyApp['manager']

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const createdIds = async () =>
    (await q(`SELECT id FROM projects WHERE name = $1`, [CREATED_NAME])).rows.map(
      (r: { id: string }) => r.id,
    )

  async function cleanup(): Promise<void> {
    const ids = [...PROJECTS, ...(await createdIds())]
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    const user = (id: string, role: string, createdById: string | null) =>
      q(
        `INSERT INTO users (id, email, display_name, role, created_by_id)
         VALUES ($1, $2, $3, $4::role, $5)`,
        [id, `${id}@scope.spec`, `Scope spec ${role}`, role, createdById],
      )
    await user(SENIOR_A, 'SENIOR', null)
    await user(HR_A, 'HR', null)
    await user(JUNIOR_NEW, 'JUNIOR', mgrA.id)
    await user(SENIOR_B, 'SENIOR', mgrB.id)
    await user(JUNIOR_B, 'JUNIOR', mgrB.id)
    await user(SENIOR_OWNER, 'SENIOR', null)
    await user(SENIOR_TWO, 'SENIOR', null)
    await q(
      `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Scope spec team A', $2), ($3, 'Scope spec team B', $4)`,
      [TEAM_A, mgrA.id, TEAM_B, mgrB.id],
    )
    for (const [team, u] of [
      [TEAM_A, SENIOR_A],
      [TEAM_A, HR_A],
      [TEAM_A, mgrA.id],
      [TEAM_A, SENIOR_TWO],
      [TEAM_B, SENIOR_TWO],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
    }
    const project = (id: string, seniorId: string, managerId: string | null) =>
      q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `Scope spec ${id.slice(-2)}`, seniorId, managerId],
      )
    await project(PROJ_A, SENIOR_A, mgrA.id)
    await project(PROJ_B, SENIOR_B, mgrB.id)
    await project(PROJ_OWNER, SENIOR_OWNER, null)
    await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [PROJ_B, JUNIOR_B])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const listIds = async (who: ManagerDenyApp['manager']) => {
    const res = await app.call(who, 'GET', '/api/projects')
    expect(res.status).toBe(200)
    return (res.body as { id: string }[]).map((p) => p.id).filter((id) => PROJECTS.includes(id))
  }

  it('list: each manager sees his own project only; the ADMIN sees all three', async () => {
    expect(await listIds(mgrA)).toEqual([PROJ_A])
    expect(await listIds(mgrB)).toEqual([PROJ_B])
    expect((await listIds(app.admin)).sort()).toEqual([...PROJECTS].sort())
  })

  it('read: his project 200; the other manager project and the owner project → 403', async () => {
    expect((await app.call(mgrA, 'GET', `/api/projects/${PROJ_A}`)).status).toBe(200)
    for (const id of [PROJ_B, PROJ_OWNER]) {
      expect(deniedReason(await app.call(mgrA, 'GET', `/api/projects/${id}`))).toBeNull()
      expect((await app.call(app.admin, 'GET', `/api/projects/${id}`)).status).toBe(200)
    }
  })

  it('add member: an exclusively-mine junior onto my project 2xx; then removed 2xx', async () => {
    const add = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/members`, {
      userId: JUNIOR_NEW,
    })
    expect(add.status, JSON.stringify(add.body)).toBeLessThan(300)
    const live = `SELECT count(*)::int AS n FROM project_members WHERE project_id = $1 AND user_id = $2 AND left_at IS NULL`
    expect((await q(live, [PROJ_A, JUNIOR_NEW])).rows[0].n).toBe(1)

    const remove = await app.call(mgrA, 'DELETE', `/api/projects/${PROJ_A}/members/${JUNIOR_NEW}`)
    expect(remove.status, JSON.stringify(remove.body)).toBeLessThan(300)
    expect((await q(live, [PROJ_A, JUNIOR_NEW])).rows[0].n).toBe(0)
  })

  it('add member: onto the other manager project → 403, nothing written', async () => {
    const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_B}/members`, {
      userId: JUNIOR_NEW,
    })
    expect(deniedReason(res)).toBeNull()
    expect(JSON.stringify(res.body)).toContain('MANAGER_PROJECT_OUT_OF_SCOPE')
    const rows = await q(`SELECT 1 FROM project_members WHERE user_id = $1 AND left_at IS NULL`, [
      JUNIOR_NEW,
    ])
    expect(rows.rowCount).toBe(0)
  })

  it('add member: a user who is not exclusively mine onto my project → 403', async () => {
    for (const userId of [JUNIOR_B, SENIOR_OWNER]) {
      const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/members`, { userId })
      expect(deniedReason(res)).toBeNull()
      expect(JSON.stringify(res.body)).toContain('MANAGER_USER_NOT_EXCLUSIVE')
    }
    const rows = await q(
      `SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = ANY($2::uuid[])`,
      [PROJ_A, [JUNIOR_B, SENIOR_OWNER]],
    )
    expect(rows.rowCount).toBe(0)
  })

  it('remove member: from the other manager project → 403, the member stays', async () => {
    const res = await app.call(mgrA, 'DELETE', `/api/projects/${PROJ_B}/members/${JUNIOR_B}`)
    expect(deniedReason(res)).toBeNull()
    expect(JSON.stringify(res.body)).toContain('MANAGER_PROJECT_OUT_OF_SCOPE')
    const rows = await q(
      `SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [PROJ_B, JUNIOR_B],
    )
    expect(rows.rowCount).toBe(1)
  })

  it('create: with my senior → 201 and managerId = me', async () => {
    const res = await app.call(mgrA, 'POST', '/api/projects', createBody(SENIOR_A))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = (res.body as { id: string }).id
    const row = await q(`SELECT manager_id FROM projects WHERE id = $1`, [id])
    expect(row.rows).toEqual([{ manager_id: mgrA.id }])
    await q(`DELETE FROM approvals WHERE subject_id = $1`, [id])
    await q(`DELETE FROM projects WHERE id = $1`, [id])
  })

  it('create: with a senior who is not exclusively mine → 403, no project', async () => {
    for (const seniorId of [SENIOR_B, SENIOR_OWNER]) {
      const res = await app.call(mgrA, 'POST', '/api/projects', createBody(seniorId))
      expect(deniedReason(res)).toBeNull()
      expect(JSON.stringify(res.body)).toContain('MANAGER_USER_NOT_EXCLUSIVE')
    }
    expect(await createdIds()).toEqual([])
  })

  it('create by the ADMIN: a new project of a team senior gets that team manager', async () => {
    const res = await app.call(app.admin, 'POST', '/api/projects', createBody(SENIOR_A))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = (res.body as { id: string }).id
    const row = await q(`SELECT manager_id FROM projects WHERE id = $1`, [id])
    expect(row.rows).toEqual([{ manager_id: mgrA.id }])
    await q(`DELETE FROM approvals WHERE subject_id = $1`, [id])
    await q(`DELETE FROM projects WHERE id = $1`, [id])
  })

  it.each([
    ['in no managed team', SENIOR_OWNER],
    ['in the teams of two different managers', SENIOR_TWO],
  ])('create by the ADMIN: a senior %s gets no manager', async (_l, seniorId) => {
    const res = await app.call(app.admin, 'POST', '/api/projects', createBody(seniorId))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = (res.body as { id: string }).id
    const row = await q(`SELECT manager_id FROM projects WHERE id = $1`, [id])
    expect(row.rows).toEqual([{ manager_id: null }])
    await q(`DELETE FROM approvals WHERE subject_id = $1`, [id])
    await q(`DELETE FROM projects WHERE id = $1`, [id])
  })

  it('sweep on HIS OWN active project: every handler outside the PR 3 grants still refuses', async () => {
    const r = await sweepManagerDeny(
      app,
      ['ProjectsController', 'CredentialsController', 'LegendsController'],
      {
        except: GRANTED,
        bodies: {
          'ProjectsController.update': { name: 'Manager renamed' },
          'CredentialsController.create': { label: 'Manager', password: 'manager-secret' },
          'CredentialsController.update': { label: 'Manager renamed' },
          'LegendsController.upsertLegend': { fullName: 'Manager legend' },
          'LegendsController.addEntry': { text: 'Manager entry' },
        },
        params: { id: PROJ_A, projectId: PROJ_A, userId: SENIOR_A },
        afterManager: async () => {
          const row = await q(`SELECT name, archived_at FROM projects WHERE id = $1`, [PROJ_A])
          expect(row.rows).toEqual([{ name: `Scope spec ${PROJ_A.slice(-2)}`, archived_at: null }])
        },
      },
    )
    expect(r.unknownKeys).toEqual([])
    expect(r.failures).toEqual([])
    expect(r.swept.length).toBeGreaterThan(15)
  })

  it('approvals on HIS OWN project stay with their approver: live ADMIN approvals → 404, still PENDING', async () => {
    const DRAFT_APPROVAL = nsId(NS, 40)
    const SHARE_APPROVAL = nsId(NS, 41)
    await q(
      `INSERT INTO approvals (id, subject_type, subject_id, approver_user_id, proposed_by_user_id)
       VALUES ($1, 'PROJECT', $3, $4, $5), ($2, 'PROJECT_SENIOR_SHARE', $3, $4, $5)`,
      [DRAFT_APPROVAL, SHARE_APPROVAL, PROJ_A, app.admin.id, SENIOR_A],
    )
    for (const [path, body] of APPROVER_ROUTES) {
      const res = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/${path}`, body)
      expect(res.status, path).toBe(404)
      expect(JSON.stringify(res.body), path).toContain('APPROVAL_NOT_FOUND_OR_CLOSED')
    }
    const live = await q(
      `SELECT status::text AS status FROM approvals WHERE id = ANY($1::uuid[])`,
      [[DRAFT_APPROVAL, SHARE_APPROVAL]],
    )
    expect(live.rows).toEqual([{ status: 'PENDING' }, { status: 'PENDING' }])
  })
})

/** Approver-only routes: the refusal is "not your approval", independent of the project scope. */
const APPROVER_ROUTES: [string, unknown][] = [
  ['approve', {}],
  ['reject', { reason: 'scope spec' }],
  ['senior-share/approve', {}],
  ['senior-share/reject', { reason: 'scope spec' }],
]

/** The project handlers PR 3 grants a MANAGER; each is proved in scope and out of scope above. */
const GRANTED = {
  'ProjectsController.findAll': 'list — scoped to his projects (test "list")',
  'ProjectsController.findOne': 'read — his project 200, others refused (test "read")',
  'ProjectsController.create': 'create — managerId = me (tests "create")',
  'ProjectsController.addMember': 'staffing — in scope 201, out of scope 403',
  'ProjectsController.removeMember': 'staffing — in scope 200, out of scope 403',
  'ProjectsController.approveDraft': 'approver-only — test "approvals on HIS OWN project"',
  'ProjectsController.rejectDraft': 'approver-only — test "approvals on HIS OWN project"',
  'ProjectsController.approveSeniorShareChange':
    'approver-only — test "approvals on HIS OWN project"',
  'ProjectsController.rejectSeniorShareChange':
    'approver-only — test "approvals on HIS OWN project"',
}
