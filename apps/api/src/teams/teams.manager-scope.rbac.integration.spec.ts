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
 * Teams: the MANAGER reads of manager-role plan PR 3 (design §5) over the real app. Manager A
 * manages team A (a senior, an HR and himself as members); manager B manages team B. The senior
 * of team A leads A's project (one junior) and the owner's project (another junior).
 */

const NS = 'b2a10006-0006'
const SENIOR_A = nsId(NS, 10)
const HR_A = nsId(NS, 11)
const JUNIOR_MINE = nsId(NS, 12)
const JUNIOR_OWNER = nsId(NS, 13)
const SENIOR_B = nsId(NS, 14)
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const TEAM_DROP_A = nsId(NS, 22) // a drop team manager A manages (rotate-senior is drop-only)
const PROJ_A = nsId(NS, 30)
const PROJ_OWNER = nsId(NS, 31)
const USERS = [SENIOR_A, HR_A, JUNIOR_MINE, JUNIOR_OWNER, SENIOR_B]
const TEAMS = [TEAM_A, TEAM_B, TEAM_DROP_A]
const TEAM_A_ARCHIVED = nsId(NS, 23) // an archived team manager A still manages (CR-M-3)
const ALL_TEAMS = [...TEAMS, TEAM_A_ARCHIVED]
const PROJECTS = [PROJ_A, PROJ_OWNER]

type TeamBody = { id: string; members: { userId: string; role: string }[] }

describe.skipIf(!hasDatabaseUrl())('teams — MANAGER scope over HTTP (PR 3)', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [ALL_TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [ALL_TEAMS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    const roles: [string, string][] = [
      [SENIOR_A, 'SENIOR'],
      [HR_A, 'HR'],
      [JUNIOR_MINE, 'JUNIOR'],
      [JUNIOR_OWNER, 'JUNIOR'],
      [SENIOR_B, 'SENIOR'],
    ]
    for (const [id, role] of roles) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}@scope.spec`,
        `Scope spec ${role}`,
        role,
      ])
    }
    await q(
      `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Scope team A', $2), ($3, 'Scope team B', $4)`,
      [TEAM_A, app.manager.id, TEAM_B, app.otherManager.id],
    )
    await q(
      `INSERT INTO teams (id, name, type, manager_id) VALUES ($1, 'Scope drop A', 'DROP', $2)`,
      [TEAM_DROP_A, app.manager.id],
    )
    await q(
      `INSERT INTO teams (id, name, manager_id, archived_at) VALUES ($1, 'Scope archived A', $2, now())`,
      [TEAM_A_ARCHIVED, app.manager.id],
    )
    for (const [teamId, userId] of [
      [TEAM_A, SENIOR_A],
      [TEAM_A, HR_A],
      [TEAM_A, app.manager.id],
      [TEAM_B, SENIOR_B],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
    }
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Scope A', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $4),
              ($2, 'Scope owner', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', NULL)`,
      [PROJ_A, PROJ_OWNER, SENIOR_A, app.manager.id],
    )
    await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2), ($3, $4)`, [
      PROJ_A,
      JUNIOR_MINE,
      PROJ_OWNER,
      JUNIOR_OWNER,
    ])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const listIds = async (who: ManagerDenyApp['manager']) => {
    const res = await app.call(who, 'GET', '/api/teams')
    expect(res.status).toBe(200)
    return (res.body as TeamBody[]).map((t) => t.id).filter((id) => TEAMS.includes(id))
  }

  it('list: each manager sees the teams he manages only; the ADMIN sees all', async () => {
    expect((await listIds(app.manager)).sort()).toEqual([TEAM_A, TEAM_DROP_A].sort())
    expect(await listIds(app.otherManager)).toEqual([TEAM_B])
    expect((await listIds(app.admin)).sort()).toEqual([...TEAMS].sort())
  })

  it('read: his team 200; the other manager team → 403 (ADMIN control 200)', async () => {
    expect((await app.call(app.manager, 'GET', `/api/teams/${TEAM_A}`)).status).toBe(200)
    expect(deniedReason(await app.call(app.manager, 'GET', `/api/teams/${TEAM_B}`))).toBeNull()
    expect((await app.call(app.admin, 'GET', `/api/teams/${TEAM_B}`)).status).toBe(200)
  })

  it('#1615 g3 (owner 2026-12-10, supersedes CR-M-3): his ARCHIVED team opens read-only, listed under the archived filter', async () => {
    const res = await app.call(app.manager, 'GET', `/api/teams/${TEAM_A_ARCHIVED}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    for (const archived of ['true', 'all']) {
      const list = await app.call(app.manager, 'GET', `/api/teams?archived=${archived}`)
      expect(list.status).toBe(200)
      expect((list.body as TeamBody[]).map((t) => t.id)).toContain(TEAM_A_ARCHIVED)
    }
    const active = await app.call(app.manager, 'GET', '/api/teams')
    expect((active.body as TeamBody[]).map((t) => t.id)).not.toContain(TEAM_A_ARCHIVED)
    // read-only: an edit is refused, nothing written
    const edit = await app.call(app.manager, 'PATCH', `/api/teams/${TEAM_A_ARCHIVED}`, {
      name: 'x',
    })
    expect(deniedReason(edit)).toBeNull()
    const row = await q(`SELECT name FROM teams WHERE id = $1`, [TEAM_A_ARCHIVED])
    expect(row.rows).toEqual([{ name: 'Scope archived A' }])
    // the other manager never sees it
    const other = await app.call(app.otherManager, 'GET', `/api/teams/${TEAM_A_ARCHIVED}`)
    expect(deniedReason(other)).toBeNull()
    const otherList = await app.call(app.otherManager, 'GET', '/api/teams?archived=all')
    expect((otherList.body as TeamBody[]).map((t) => t.id)).not.toContain(TEAM_A_ARCHIVED)
    expect((await app.call(app.admin, 'GET', `/api/teams/${TEAM_A_ARCHIVED}`)).status).toBe(200)
  })

  it('roster: the members of his team, and only the juniors of his own project', async () => {
    const res = await app.call(app.manager, 'GET', `/api/teams/${TEAM_A}`)
    const ids = (res.body as TeamBody).members.map((m) => m.userId)
    expect(ids).toEqual(expect.arrayContaining([SENIOR_A, HR_A, JUNIOR_MINE]))
    expect(ids).not.toContain(JUNIOR_OWNER)
    const admin = await app.call(app.admin, 'GET', `/api/teams/${TEAM_A}`)
    expect((admin.body as TeamBody).members.map((m) => m.userId)).toContain(JUNIOR_OWNER)
  })

  it('sweep on HIS OWN team: every teams handler outside the PR 3 reads still refuses', async () => {
    const r = await sweepManagerDeny(app, ['TeamsController'], {
      except: {
        'TeamsController.findAll': 'list — scoped to his teams (test "list")',
        'TeamsController.findOne': 'read — his team 200, others refused (test "read")',
        'TeamsController.rotateSenior': 'drop teams only — asserted on his drop team below',
        'TeamsController.update':
          'edit — PR 3 p2a, projects.manager-writes.rbac.integration.spec.ts "MANAGER team edit"',
        'TeamsController.addMember': 'PR 3 p2a — teams.manager-writes.rbac.integration.spec.ts',
        'TeamsController.removeMember': 'PR 3 p2a — teams.manager-writes.rbac.integration.spec.ts',
        'TeamsController.archive': '#1615 g3 — projects/manager-archive.rbac.integration.spec.ts',
        'TeamsController.unarchive': '#1615 g3 — projects/manager-archive.rbac.integration.spec.ts',
        'TeamsController.archiveImpact':
          '#1615 g3 — projects/manager-archive.rbac.integration.spec.ts',
      },
      bodies: {
        'TeamsController.create': {
          name: 'Scope team C',
          seniorId: SENIOR_B,
          hrIds: [HR_A],
          accountantId: null,
        },
        'TeamsController.update': { name: 'Manager renamed' },
      },
      params: { id: TEAM_A, userId: HR_A },
      afterManager: async () => {
        const team = await q(`SELECT name, archived_at FROM teams WHERE id = $1`, [TEAM_A])
        expect(team.rows).toEqual([{ name: 'Scope team A', archived_at: null }])
        const members = await q(
          `SELECT user_id FROM team_members WHERE team_id = $1 AND left_at IS NULL ORDER BY user_id`,
          [TEAM_A],
        )
        expect(members.rows.map((m: { user_id: string }) => m.user_id)).toEqual(
          [SENIOR_A, HR_A, app.manager.id].sort(),
        )
      },
    })
    expect(r.hidden).toEqual([])
    expect(r.unknownKeys).toEqual([])
    expect(r.failures).toEqual([])
    expect(r.swept.sort()).toEqual([
      'GET /api/teams/:id/audit-log',
      'GET /api/teams/hr-options',
      'GET /api/teams/rejoin-options',
      'POST /api/teams',
    ])
    // rotate-senior answers 400 on a senior team before its role gate; on his drop team → 403
    const rotate = await app.call(app.manager, 'POST', `/api/teams/${TEAM_DROP_A}/rotate-senior`, {
      newSeniorId: SENIOR_B,
    })
    expect(deniedReason(rotate)).toBeNull()
    const dropMembers = await q(`SELECT 1 FROM team_members WHERE team_id = $1`, [TEAM_DROP_A])
    expect(dropMembers.rows).toEqual([])
  })
})
