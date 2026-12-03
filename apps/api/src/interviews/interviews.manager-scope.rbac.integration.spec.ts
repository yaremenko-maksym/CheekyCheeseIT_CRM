import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3b, part 1 over the real app: interview boards (design §5, owner Q-E). A
 * MANAGER reads the boards of the SENIOR users he reads (`getManagerScope().readableUserIds`) and
 * writes only the boards of seniors who are exclusively his (`isExclusivelyMine`). Another
 * manager's senior, or the owner's, is refused with 403 and nothing is written.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - SEN_A: member of A's team TEAM_A — readable and exclusively A's;
 * - SEN_B: member of B's team TEAM_B — B's only;
 * - SEN_SHARED: member of TEAM_B and senior of A's project PROJ_A — both read it, neither owns it;
 * - SEN_OWNER: no tie, not created by a manager — the owner's, nobody's scope.
 */

const NS = 'b3b10001-0001'
const SEN_A = nsId(NS, 10)
const SEN_B = nsId(NS, 11)
const SEN_SHARED = nsId(NS, 12)
const SEN_OWNER = nsId(NS, 13)
const SENIORS = [SEN_A, SEN_B, SEN_SHARED, SEN_OWNER]
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const PROJ_A = nsId(NS, 30)
const INT_A = nsId(NS, 40)
const INT_B = nsId(NS, 41)
const INT_SHARED = nsId(NS, 42)
const INT_OWNER = nsId(NS, 43)
const DOMAIN = '@minterviews.spec'

describe.skipIf(!hasDatabaseUrl())('interviews — MANAGER in scope over HTTP (PR 3b-1)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const companyOf = async (id: string) =>
    (await q(`SELECT company_name FROM interviews WHERE id = $1`, [id])).rows[0]?.company_name as
      string | undefined
  const interviewCount = async (seniorId: string) =>
    Number(
      (await q(`SELECT count(*)::int AS n FROM interviews WHERE senior_id = $1`, [seniorId]))
        .rows[0].n,
    )
  const codeOf = (body: unknown) => (body as { code?: string } | undefined)?.code

  async function cleanup(): Promise<void> {
    const created = (
      await q(
        `SELECT created_project_id AS id FROM interviews
         WHERE senior_id = ANY($1::uuid[]) AND created_project_id IS NOT NULL`,
        [SENIORS],
      )
    ).rows.map((r: { id: string }) => r.id)
    await q(`DELETE FROM interviews WHERE senior_id = ANY($1::uuid[])`, [SENIORS])
    // The HIRED project waits for its senior's approval (approver = the senior).
    await q(`DELETE FROM approvals WHERE approver_user_id = ANY($1::uuid[])`, [SENIORS])
    const projects = [PROJ_A, ...created]
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [projects])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[]) OR senior_id = ANY($2::uuid[])`, [
      projects,
      SENIORS,
    ])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [[TEAM_A, TEAM_B]])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [[TEAM_A, TEAM_B]])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [SENIORS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    for (const id of SENIORS) {
      await q(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Minterviews senior', 'SENIOR')`,
        [id, `${id}${DOMAIN}`],
      )
    }
    await q(
      `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Minterviews A', $2), ($3, 'Minterviews B', $4)`,
      [TEAM_A, mgrA.id, TEAM_B, mgrB.id],
    )
    for (const [teamId, userId] of [
      [TEAM_A, SEN_A],
      [TEAM_B, SEN_B],
      [TEAM_B, SEN_SHARED],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
    }
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Minterviews A', 'Minterviews Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJ_A, SEN_SHARED, mgrA.id],
    )
    for (const [id, seniorId] of [
      [INT_A, SEN_A],
      [INT_B, SEN_B],
      [INT_SHARED, SEN_SHARED],
      [INT_OWNER, SEN_OWNER],
    ]) {
      await q(`INSERT INTO interviews (id, senior_id, company_name) VALUES ($1, $2, 'Seed Co')`, [
        id,
        seniorId,
      ])
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('board seniors: each manager sees the seniors he reads, never the other manager’s or the owner’s', async () => {
    const ids = async (who: Session) => {
      const res = await app.call(who, 'GET', '/api/interviews/seniors')
      expect(res.status).toBe(200)
      return (res.body as { id: string }[]).map((s) => s.id).sort()
    }
    expect(await ids(mgrA)).toEqual([SEN_A, SEN_SHARED].sort())
    expect(await ids(mgrB)).toEqual([SEN_B, SEN_SHARED].sort())
  })

  it('board read: his seniors answer 200, another manager’s and the owner’s 403', async () => {
    const list = (who: Session, seniorId: string) =>
      app.call(who, 'GET', `/api/interviews?seniorId=${seniorId}`)

    const own = await list(mgrA, SEN_A)
    expect(own.status).toBe(200)
    expect((own.body as { id: string }[]).map((i) => i.id)).toEqual([INT_A])
    expect((await list(mgrA, SEN_SHARED)).status).toBe(200)
    for (const seniorId of [SEN_B, SEN_OWNER]) {
      expect((await list(mgrA, seniorId)).status).toBe(403)
    }
    expect((await list(mgrB, SEN_A)).status).toBe(403)
    // A missing senior id is a malformed request, refused before any scope lookup.
    expect((await list(mgrA, '')).status).toBe(400)
  })

  it('hr summary counts his seniors’ open cards and only his own projects', async () => {
    const res = await app.call(mgrA, 'GET', '/api/interviews/hr-summary')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ openInterviews: 2, activeProjects: 1 })
    const resB = await app.call(mgrB, 'GET', '/api/interviews/hr-summary')
    expect(resB.status).toBe(200)
    expect(resB.body).toMatchObject({ openInterviews: 2, activeProjects: 0 })
  })

  it('create: only on an exclusively-his senior; shared, foreign and owner seniors are 403, nothing written', async () => {
    const create = (who: Session, seniorId: string) =>
      app.call(who, 'POST', '/api/interviews', { seniorId, companyName: 'Created Co' })

    const ok = await create(mgrA, SEN_A)
    expect(ok.status).toBe(201)
    expect(await interviewCount(SEN_A)).toBe(2)

    const shared = await create(mgrA, SEN_SHARED)
    expect(shared.status).toBe(403)
    expect(codeOf(shared.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
    for (const seniorId of [SEN_B, SEN_OWNER]) {
      expect((await create(mgrA, seniorId)).status).toBe(403)
    }
    expect((await create(mgrB, SEN_A)).status).toBe(403)
    for (const seniorId of [SEN_B, SEN_SHARED, SEN_OWNER]) {
      expect(await interviewCount(seniorId)).toBe(1)
    }
  })

  it('update: his card is edited; shared, foreign and owner cards are 403 and unchanged', async () => {
    const patch = (who: Session, id: string) =>
      app.call(who, 'PATCH', `/api/interviews/${id}`, { companyName: 'Edited Co' })

    expect((await patch(mgrA, INT_A)).status).toBe(200)
    expect(await companyOf(INT_A)).toBe('Edited Co')

    const shared = await patch(mgrA, INT_SHARED)
    expect(shared.status).toBe(403)
    expect(codeOf(shared.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
    expect((await patch(mgrB, INT_SHARED)).status).toBe(403)
    for (const id of [INT_B, INT_OWNER]) {
      expect((await patch(mgrA, id)).status).toBe(403)
    }
    expect((await patch(mgrB, INT_A)).status).toBe(403)
    for (const id of [INT_B, INT_SHARED, INT_OWNER]) {
      expect(await companyOf(id)).toBe('Seed Co')
    }
  })

  it('move: foreign cards are 403 and stay put; his HIRED move seeds a project he manages', async () => {
    const move = (who: Session, id: string, stage: string) =>
      app.call(who, 'PATCH', `/api/interviews/${id}/move`, { stage, position: 0 })
    const stageOf = async (id: string) =>
      (await q(`SELECT stage FROM interviews WHERE id = $1`, [id])).rows[0].stage as string

    for (const id of [INT_B, INT_SHARED, INT_OWNER]) {
      expect((await move(mgrA, id, 'HIRED')).status).toBe(403)
      expect(await stageOf(id)).toBe('HR_SCREEN')
    }
    expect((await move(mgrB, INT_A, 'HIRED')).status).toBe(403)

    const hired = await move(mgrA, INT_A, 'HIRED')
    expect(hired.status).toBe(200)
    const projectId = (hired.body as { createdProjectId: string | null }).createdProjectId
    expect(projectId).toBeTruthy()
    const project = (await q(`SELECT manager_id FROM projects WHERE id = $1`, [projectId])).rows[0]
    expect(project.manager_id).toBe(mgrA.id)
  })

  it('remove: foreign cards are 403 and kept; his own card is deleted', async () => {
    const del = (who: Session, id: string) => app.call(who, 'DELETE', `/api/interviews/${id}`)

    for (const id of [INT_B, INT_SHARED, INT_OWNER]) {
      expect((await del(mgrA, id)).status).toBe(403)
      expect(await companyOf(id)).toBe('Seed Co')
    }
    expect((await del(mgrB, INT_A)).status).toBe(403)

    const mine = (
      await q(`SELECT id FROM interviews WHERE senior_id = $1 AND id <> $2`, [SEN_A, INT_A])
    ).rows[0].id as string
    expect([200, 204]).toContain((await del(mgrA, mine)).status)
    expect(await companyOf(mine)).toBeUndefined()
  })
})
