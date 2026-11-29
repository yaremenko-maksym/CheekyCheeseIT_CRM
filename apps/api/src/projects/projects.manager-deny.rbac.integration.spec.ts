import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  reachedReason,
  nsId,
  sweepManagerDeny,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Projects, teams, legends and project credentials: MANAGER default deny over the real app
 * (manager-role plan PR 2).
 *
 * Every handler is called by the ONBOARDED MANAGER on REAL rows (a draft project, a team, a
 * credential the ADMIN created over HTTP) with bodies that pass the handler's Zod parse, so
 * neither a 404 on a missing row nor a 400 can stand in for the deny. The lists answer `[]`
 * while the ADMIN control sees the seeded rows.
 */

const NS = 'b2a10004-0004'
const SENIOR_ID = nsId(NS, 10)
const TEAM_ID = nsId(NS, 11)
const PROJECT_ID = nsId(NS, 12)
const DRAFT_APPROVAL_ID = nsId(NS, 13)
const SHARE_APPROVAL_ID = nsId(NS, 14)
// the projects module hides a project from a caller with no access (404, not 403)
const HIDING = ['PROJECT_NOT_FOUND', 'APPROVAL_NOT_FOUND_OR_CLOSED']

const PROJECT_BODIES = {
  'ProjectsController.create': {
    name: 'Deny project 2',
    companyName: 'Deny Co',
    domain: 'Other',
    startDate: '2026-11-01T00:00:00.000Z',
    seniorId: SENIOR_ID,
    rate: 1000,
    currency: 'USD',
  },
  'ProjectsController.update': { name: 'Manager renamed' },
  'ProjectsController.rejectDraft': { reason: 'manager deny spec' },
  'ProjectsController.addMember': { userId: SENIOR_ID },
}
const TEAM_BODIES = {
  'TeamsController.create': {
    name: 'Deny team 2',
    seniorId: SENIOR_ID,
    hrIds: [SENIOR_ID],
    accountantId: null,
  },
  'TeamsController.update': { name: 'Manager renamed' },
  'TeamsController.addMember': { userId: SENIOR_ID },
  'TeamsController.rotateSenior': { newSeniorId: SENIOR_ID },
}
const PROJECT_DATA_BODIES = {
  'CredentialsController.create': { label: 'Manager', password: 'manager-secret' },
  'CredentialsController.update': { label: 'Manager renamed' },
  'LegendsController.upsertLegend': { fullName: 'Manager legend' },
  'LegendsController.addEntry': { text: 'Manager entry' },
}

const LISTS = {
  'ProjectsController.findAll': 'list — empty for MANAGER, proved with the seeded project',
  'TeamsController.findAll': 'list — empty for MANAGER, proved with the seeded team',
}

describe.skipIf(!hasDatabaseUrl())('projects / teams — MANAGER deny over HTTP', () => {
  let app: ManagerDenyApp
  let credentialId = ''

  async function cleanup(): Promise<void> {
    await app.pool.query(`DELETE FROM approvals WHERE id = ANY($1::uuid[])`, [
      [DRAFT_APPROVAL_ID, SHARE_APPROVAL_ID],
    ])
    await app.pool.query(`DELETE FROM project_credentials WHERE project_id = $1`, [PROJECT_ID])
    await app.pool.query(`DELETE FROM project_members WHERE project_id = $1`, [PROJECT_ID])
    await app.pool.query(`DELETE FROM projects WHERE id = $1`, [PROJECT_ID])
    await app.pool.query(`DELETE FROM team_members WHERE team_id = $1`, [TEAM_ID])
    await app.pool.query(`DELETE FROM teams WHERE id = $1`, [TEAM_ID])
    await app.pool.query(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await app.pool.query(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Deny spec SENIOR', 'SENIOR')`,
      [SENIOR_ID, `${SENIOR_ID}@deny.test`],
    )
    await app.pool.query(
      `INSERT INTO teams (id, name, type) VALUES ($1, 'Deny spec team', 'DROP')`,
      [TEAM_ID],
    )
    await app.pool.query(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [
      TEAM_ID,
      SENIOR_ID,
    ])
    await app.pool.query(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status)
       VALUES ($1, 'Deny spec project', 'Deny Co', 'Other', now(), $2, 1000, 'DRAFT')`,
      [PROJECT_ID, SENIOR_ID],
    )
    // live approvals the MANAGER is not the approver of: the draft (ADMIN) and a share change (SENIOR)
    await app.pool.query(
      `INSERT INTO approvals (id, subject_type, subject_id, approver_user_id, proposed_by_user_id)
       VALUES ($1, 'PROJECT', $3, $4, $5), ($2, 'PROJECT_SENIOR_SHARE', $3, $5, $4)`,
      [DRAFT_APPROVAL_ID, SHARE_APPROVAL_ID, PROJECT_ID, app.admin.id, SENIOR_ID],
    )
    const cred = await app.call(app.admin, 'POST', `/api/projects/${PROJECT_ID}/credentials`, {
      label: 'Admin',
      password: 'admin-secret',
    })
    if (cred.status !== 201) throw new Error(`ADMIN credential create: ${cred.status}`)
    credentialId = (cred.body as { id: string }).id
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('sweep: every projects handler refuses the MANAGER on a real draft project', async () => {
    const r = await sweepManagerDeny(app, ['ProjectsController'], {
      except: { 'ProjectsController.findAll': LISTS['ProjectsController.findAll'] },
      bodies: {
        ...PROJECT_BODIES,
        'ProjectsController.rejectSeniorShareChange': { reason: 'deny' },
      },
      params: { id: PROJECT_ID, userId: SENIOR_ID },
      hidingCodes: HIDING,
    })
    expect(r.unknownKeys).toEqual([])
    expect(r.failures).toEqual([])
    expect(r.swept.length).toBeGreaterThan(12)
  })

  it('sweep: every teams handler refuses the MANAGER on a real team', async () => {
    const r = await sweepManagerDeny(app, ['TeamsController'], {
      except: { 'TeamsController.findAll': LISTS['TeamsController.findAll'] },
      bodies: TEAM_BODIES,
      params: { id: TEAM_ID, userId: SENIOR_ID },
    })
    expect(r.unknownKeys).toEqual([])
    expect(r.failures).toEqual([])
    expect(r.swept.length).toBeGreaterThan(8)
  })

  it('sweep: every credentials / legend handler refuses the MANAGER on a real project row', async () => {
    const r = await sweepManagerDeny(app, ['CredentialsController', 'LegendsController'], {
      bodies: PROJECT_DATA_BODIES,
      params: { projectId: PROJECT_ID, id: credentialId },
      hidingCodes: HIDING,
    })
    expect(r.unknownKeys).toEqual([])
    expect(r.failures).toEqual([])
    expect(r.swept.length).toBe(8)
    const { rows } = await app.pool.query(
      `SELECT label FROM project_credentials WHERE project_id = $1`,
      [PROJECT_ID],
    )
    expect(rows).toEqual([{ label: 'Admin' }])
  })

  it('lists: ADMIN sees the seeded project and team, MANAGER gets []', async () => {
    for (const url of ['/api/projects', '/api/teams']) {
      const admin = await app.call(app.admin, 'GET', url)
      expect(admin.status).toBe(200)
      expect(JSON.stringify(admin.body)).toContain(url === '/api/teams' ? TEAM_ID : PROJECT_ID)
      const mgr = await app.call(app.manager, 'GET', url)
      expect(mgr).toEqual({ status: 200, body: [] })
    }
  })

  it('after the sweep: the live approvals and the project are untouched', async () => {
    const { rows } = await app.pool.query(
      `SELECT status::text AS status FROM approvals WHERE id = ANY($1::uuid[]) ORDER BY subject_type`,
      [[DRAFT_APPROVAL_ID, SHARE_APPROVAL_ID]],
    )
    expect(rows).toEqual([{ status: 'PENDING' }, { status: 'PENDING' }])
    const project = await app.pool.query(
      `SELECT name, status::text AS status FROM projects WHERE id = $1`,
      [PROJECT_ID],
    )
    expect(project.rows).toEqual([{ name: 'Deny spec project', status: 'DRAFT' }])
  })

  it('the hiding 404 is a refusal: the ADMIN control reaches the same project, legend and credentials', async () => {
    for (const url of [
      `/api/projects/${PROJECT_ID}`,
      `/api/projects/${PROJECT_ID}/credentials`,
      `/api/projects/${PROJECT_ID}/credentials/${credentialId}/reveal`,
    ]) {
      expect(reachedReason(await app.call(app.admin, 'GET', url))).toBeNull()
      expect((await app.call(app.admin, 'GET', url)).status).toBe(200)
      const mgr = await app.call(app.manager, 'GET', url)
      expect(mgr.status).toBe(404)
      expect(JSON.stringify(mgr.body)).toContain('PROJECT_NOT_FOUND')
    }
  })
})
