import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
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
})
