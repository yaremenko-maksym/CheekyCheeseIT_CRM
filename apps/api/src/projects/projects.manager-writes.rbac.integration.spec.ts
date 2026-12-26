import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  sweepManagerDeny,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3, part 2a over the real app: the MANAGER project and team edits, and the
 * ADMIN-only `managerId` setter (SPEC-M-1, AC 4). Fixtures: two onboarded managers, the ADMIN, an
 * onboarded HR, a team holding both that HR and manager A. Every grant is proved twice: in scope it
 * answers 2xx and writes the row, out of scope it is refused and writes nothing.
 */

const NS = 'b2a1000d-000d'
const SENIOR_A = nsId(NS, 10)
const HR_A = nsId(NS, 11)
const SENIOR_B = nsId(NS, 12)
const SENIOR_OWNER = nsId(NS, 13)
const DROP_MINE = nsId(NS, 14) // created by manager A, no ties
const DROP_SHARED = nsId(NS, 15) // drop of manager B's project
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const TEAM_OWNER = nsId(NS, 22)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const PROJ_OWNER = nsId(NS, 32)
const PROJ_A_ARCHIVED = nsId(NS, 33)
const PROJ_A_DRAFT = nsId(NS, 34)
const PROJ_B_REJECTED = nsId(NS, 35)
const PROJ_A_SELF = nsId(NS, 36) // manager A is both its manager and its senior (manager-owned)
const PROJ_A_SENIOR = nsId(NS, 37) // manager A is its senior, manager B its manager (owner OQ-4)
const USERS = [SENIOR_A, HR_A, SENIOR_B, SENIOR_OWNER, DROP_MINE, DROP_SHARED]
const TEAMS = [TEAM_A, TEAM_B, TEAM_OWNER]
const PROJECTS = [
  PROJ_A,
  PROJ_B,
  PROJ_OWNER,
  PROJ_A_ARCHIVED,
  PROJ_A_DRAFT,
  PROJ_B_REJECTED,
  PROJ_A_SELF,
  PROJ_A_SENIOR,
]
const CREATED_NAME = 'Writes spec created by manager (OQ-3)'

const codeOf = (body: unknown) => (body as { code?: string } | null)?.code

describe.skipIf(!hasDatabaseUrl())('projects + teams — MANAGER writes over HTTP (PR 3 p2a)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session
  const hr: Session = { id: HR_A, email: `${HR_A}@writes.spec`, role: 'HR' }

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const col = async (table: 'projects' | 'teams', id: string, column: string) =>
    (await q(`SELECT ${column} AS v FROM ${table} WHERE id = $1`, [id])).rows[0]?.v as unknown

  const createdIds = async () =>
    (await q(`SELECT id FROM projects WHERE name = $1`, [CREATED_NAME])).rows.map(
      (r: { id: string }) => r.id,
    )

  async function cleanupCreated(): Promise<void> {
    const ids = await createdIds()
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [ids])
  }

  async function cleanup(): Promise<void> {
    await cleanupCreated()
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = $1`, [HR_A])
    await q(`DELETE FROM employee_contracts WHERE user_id = $1`, [HR_A])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    const user = (id: string, role: string, email = `${id}@writes.spec`) =>
      q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        email,
        `Writes spec ${role}`,
        role,
      ])
    await user(SENIOR_A, 'SENIOR')
    await user(HR_A, 'HR', hr.email)
    await user(SENIOR_B, 'SENIOR')
    await user(SENIOR_OWNER, 'SENIOR')
    await user(DROP_MINE, 'DROP')
    await user(DROP_SHARED, 'DROP')
    await q(`UPDATE users SET created_by_id = $1 WHERE id = $2`, [mgrA.id, DROP_MINE])
    // the HR session passes the onboarding guard the same way the managers do
    await q(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       VALUES ($1, $2, 'writes spec', 'SIGNED', $3)`,
      [HR_A, nsId(NS, 3), app.admin.id],
    )
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [HR_A],
    )
    await q(
      `INSERT INTO teams (id, name, manager_id) VALUES
         ($1, 'Writes spec team A', $2), ($3, 'Writes spec team B', $4), ($5, 'Writes spec team O', NULL)`,
      [TEAM_A, mgrA.id, TEAM_B, mgrB.id, TEAM_OWNER],
    )
    for (const [team, u] of [
      [TEAM_A, SENIOR_A],
      [TEAM_A, HR_A],
      [TEAM_A, mgrA.id],
      [TEAM_B, SENIOR_B],
      [TEAM_OWNER, SENIOR_OWNER],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
    }
    const project = (id: string, seniorId: string, managerId: string | null) =>
      q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'Writes Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `Writes spec ${id.slice(-2)}`, seniorId, managerId],
      )
    await project(PROJ_A, SENIOR_A, mgrA.id)
    await project(PROJ_B, SENIOR_B, mgrB.id)
    await q(`UPDATE projects SET drop_id = $1 WHERE id = $2`, [DROP_SHARED, PROJ_B])
    await project(PROJ_OWNER, SENIOR_OWNER, null)
    await project(PROJ_A_ARCHIVED, SENIOR_A, mgrA.id)
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJ_A_ARCHIVED])
    await project(PROJ_A_DRAFT, SENIOR_A, mgrA.id)
    await project(PROJ_B_REJECTED, SENIOR_B, mgrB.id)
    await project(PROJ_A_SELF, mgrA.id, mgrA.id)
    await project(PROJ_A_SENIOR, mgrA.id, mgrB.id)
    await q(`UPDATE projects SET status = 'DRAFT' WHERE id = $1`, [PROJ_A_DRAFT])
    await q(`UPDATE projects SET status = 'REJECTED' WHERE id = $1`, [PROJ_B_REJECTED])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  describe('ADMIN-only managerId setter (SPEC-M-1, AC 4)', () => {
    it('ADMIN assigns and clears a project manager', async () => {
      const set = await app.call(app.admin, 'PATCH', `/api/projects/${PROJ_OWNER}`, {
        managerId: mgrA.id,
      })
      expect(set.status).toBe(200)
      expect(await col('projects', PROJ_OWNER, 'manager_id')).toBe(mgrA.id)
      const audit = await q(
        `SELECT changes FROM project_audit_log WHERE target_id = $1 AND action = 'project_edited'`,
        [PROJ_OWNER],
      )
      expect(audit.rows.map((r: { changes: unknown }) => r.changes)).toContainEqual({
        managerId: { before: null, after: mgrA.id },
      })
      const clear = await app.call(app.admin, 'PATCH', `/api/projects/${PROJ_OWNER}`, {
        managerId: null,
      })
      expect(clear.status).toBe(200)
      expect(await col('projects', PROJ_OWNER, 'manager_id')).toBeNull()
    })

    it('ADMIN naming a non-manager is 400 and writes nothing', async () => {
      const res = await app.call(app.admin, 'PATCH', `/api/projects/${PROJ_OWNER}`, {
        managerId: HR_A,
      })
      expect(res.status).toBe(400)
      expect(codeOf(res.body)).toBe('MANAGER_ASSIGN_NOT_A_MANAGER')
      expect(await col('projects', PROJ_OWNER, 'manager_id')).toBeNull()
    })

    it('a MANAGER and an HR are refused 403, even on the manager own project', async () => {
      for (const who of [mgrA, hr]) {
        const res = await app.call(who, 'PATCH', `/api/projects/${PROJ_A}`, { managerId: mgrB.id })
        expect(res.status).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_ASSIGN_ADMIN_ONLY')
      }
      expect(await col('projects', PROJ_A, 'manager_id')).toBe(mgrA.id)
    })

    it('ADMIN assigns and clears a team manager; a MANAGER and an HR are refused', async () => {
      const set = await app.call(app.admin, 'PATCH', `/api/teams/${TEAM_OWNER}`, {
        name: 'Writes spec team O',
        managerId: mgrB.id,
      })
      expect(set.status).toBe(200)
      expect(await col('teams', TEAM_OWNER, 'manager_id')).toBe(mgrB.id)
      for (const who of [mgrA, hr]) {
        const res = await app.call(who, 'PATCH', `/api/teams/${TEAM_A}`, {
          name: 'Writes spec team A',
          managerId: mgrB.id,
        })
        expect(res.status).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_ASSIGN_ADMIN_ONLY')
      }
      expect(await col('teams', TEAM_A, 'manager_id')).toBe(mgrA.id)
      const clear = await app.call(app.admin, 'PATCH', `/api/teams/${TEAM_OWNER}`, {
        name: 'Writes spec team O',
        managerId: null,
      })
      expect(clear.status).toBe(200)
      expect(await col('teams', TEAM_OWNER, 'manager_id')).toBeNull()
    })
  })

  describe('MANAGER project edit (item 3)', () => {
    it('his live project: 200 and the row changes', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, { name: 'Renamed A' })
      expect(res.status).toBe(200)
      expect(await col('projects', PROJ_A, 'name')).toBe('Renamed A')
    })

    it('a foreign or unmanaged project: 403, nothing written', async () => {
      for (const id of [PROJ_B, PROJ_OWNER]) {
        const before = await col('projects', id, 'name')
        const res = await app.call(mgrA, 'PATCH', `/api/projects/${id}`, { name: 'Hijacked' })
        expect(res.status).toBe(403)
        expect(await col('projects', id, 'name')).toBe(before)
      }
    })

    it('his archived project: 400 PROJECT_ALREADY_ARCHIVED', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A_ARCHIVED}`, { name: 'X' })
      expect(res.status).toBe(400)
      expect(codeOf(res.body)).toBe('PROJECT_ALREADY_ARCHIVED')
    })

    it('a drop that is not exclusively his: 403 MANAGER_USER_NOT_EXCLUSIVE, nothing written', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, { dropId: DROP_SHARED })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect(await col('projects', PROJ_A, 'drop_id')).toBeNull()
    })

    // Review round 3 on PR #1559 (SO-R2-7): the scope 403 comes before the drop lookup's 404 / 400.
    it('a drop id that does not exist: 403 MANAGER_USER_NOT_EXCLUSIVE, never 404, nothing written', async () => {
      const unknown = '00000000-0000-4000-8000-0000000fffff'
      const res = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, { dropId: unknown })
      expect(res.status, JSON.stringify(res.body)).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect(await col('projects', PROJ_A, 'drop_id')).toBeNull()
    })

    it('a drop he created, then the drop share: both written, the share change audited', async () => {
      const drop = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, { dropId: DROP_MINE })
      expect(drop.status).toBe(200)
      expect(await col('projects', PROJ_A, 'drop_id')).toBe(DROP_MINE)
      const share = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, {
        dropSharePercentOverride: 7,
      })
      expect(share.status).toBe(200)
      expect(await col('projects', PROJ_A, 'drop_share_percent_override')).toBe(7)
      const audit = await q(
        `SELECT actor_id, changes FROM project_audit_log WHERE target_id = $1 AND action = 'project_edited'`,
        [PROJ_A],
      )
      expect(audit.rows).toContainEqual({
        actor_id: mgrA.id,
        changes: { dropSharePercentOverride: { before: null, after: 7 } },
      })
    })

    it('paymentType stays ADMIN only', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, { paymentType: 'USDT' })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('PAYMENT_TYPE_CHANGE_FORBIDDEN')
    })

    it('a senior share change on his project opens the senior approval, the value is unchanged', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, {
        seniorSharePercentOverride: 33,
      })
      expect(res.status).toBe(200)
      expect(await col('projects', PROJ_A, 'senior_share_percent_override')).toBeNull()
      expect(await col('projects', PROJ_A, 'pending_senior_share_percent_override')).toBe(33)
      const live = await q(
        `SELECT approver_user_id FROM approvals WHERE subject_id = $1 AND subject_type = 'PROJECT_SENIOR_SHARE' AND decided_at IS NULL AND superseded_at IS NULL`,
        [PROJ_A],
      )
      expect(live.rows.map((r: { approver_user_id: string }) => r.approver_user_id)).toEqual([
        SENIOR_A,
      ])
    })
  })

  describe('item 4: senior-share cancel and finance settings on his project', () => {
    const pending = (id: string) => col('projects', id, 'pending_senior_share_percent_override')

    it('cancel: his live project 201, proposal gone; foreign 403 and his archived 400, kept', async () => {
      const own = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}`, {
        seniorSharePercentOverride: 34,
      })
      expect(own.status, JSON.stringify(own.body)).toBe(200)
      expect(await pending(PROJ_A)).toBe(34)
      const foreign = await app.call(mgrB, 'POST', `/api/projects/${PROJ_A}/senior-share/cancel`)
      expect(foreign.status).toBe(403)
      expect(codeOf(foreign.body)).toBe('MANAGER_PROJECT_OUT_OF_SCOPE')
      const owner = await app.call(mgrA, 'POST', `/api/projects/${PROJ_OWNER}/senior-share/cancel`)
      expect(owner.status).toBe(403)
      expect(codeOf(owner.body)).toBe('MANAGER_PROJECT_OUT_OF_SCOPE')
      const archived = await app.call(
        mgrA,
        'POST',
        `/api/projects/${PROJ_A_ARCHIVED}/senior-share/cancel`,
      )
      expect(archived.status).toBe(400)
      expect(codeOf(archived.body)).toBe('PROJECT_ALREADY_ARCHIVED')
      expect(await pending(PROJ_A)).toBe(34)
      const ok = await app.call(mgrA, 'POST', `/api/projects/${PROJ_A}/senior-share/cancel`)
      expect(ok.status, JSON.stringify(ok.body)).toBe(201)
      expect(await pending(PROJ_A)).toBeNull()
    })

    it('finance settings: read on his live project 200; foreign or archived 403; the upsert stays ADMIN only', async () => {
      const mine = await app.call(mgrA, 'GET', `/api/projects/${PROJ_A}/finance-settings`)
      expect(mine.status, JSON.stringify(mine.body)).toBe(200)
      for (const id of [PROJ_B, PROJ_OWNER, PROJ_A_ARCHIVED]) {
        const res = await app.call(mgrA, 'GET', `/api/projects/${id}/finance-settings`)
        expect(res.status, id).toBe(403)
      }
      const upsert = await app.call(mgrA, 'PATCH', `/api/projects/${PROJ_A}/finance-settings`, {
        seniorSharePercentOverride: 40,
      })
      expect(upsert.status).toBe(403)
    })
  })

  describe('MANAGER team edit (item 2)', () => {
    it('his team: 200 and the row changes; a foreign team: 403 MANAGER_TEAM_OUT_OF_SCOPE', async () => {
      const ok = await app.call(mgrA, 'PATCH', `/api/teams/${TEAM_A}`, { name: 'Team A renamed' })
      expect(ok.status).toBe(200)
      expect(await col('teams', TEAM_A, 'name')).toBe('Team A renamed')
      for (const id of [TEAM_B, TEAM_OWNER]) {
        const before = await col('teams', id, 'name')
        const res = await app.call(mgrA, 'PATCH', `/api/teams/${id}`, { name: 'Hijacked' })
        expect(res.status).toBe(403)
        expect(await col('teams', id, 'name')).toBe(before)
      }
    })
  })

  describe('owner OQ-3: a MANAGER create sets the shares as the ADMIN create does', () => {
    const body = (seniorId: string, extra: Record<string, unknown>) => ({
      name: CREATED_NAME,
      companyName: 'Writes Co',
      domain: 'Other',
      startDate: '2026-11-01T00:00:00.000Z',
      seniorId,
      rate: 1000,
      currency: 'USD',
      ...extra,
    })

    it('his senior with both shares: 201, the column and the finance mirror written', async () => {
      const res = await app.call(
        mgrA,
        'POST',
        '/api/projects',
        body(SENIOR_A, { seniorSharePercentOverride: 35, dropSharePercentOverride: 7 }),
      )
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      const id = (await createdIds())[0]!
      expect(await col('projects', id, 'senior_share_percent_override')).toBe(35)
      expect(await col('projects', id, 'drop_share_percent_override')).toBe(7)
      expect(await col('projects', id, 'manager_id')).toBe(mgrA.id)
      const mirror = await q(
        `SELECT senior_share_percent_override AS v FROM project_finance_settings WHERE project_id = $1`,
        [id],
      )
      expect(mirror.rows).toEqual([{ v: 35 }])
      await cleanupCreated()
    })

    it('paymentType (OQ-2), a senior not exclusively his, an HR with a share: 403, no project', async () => {
      const cases = [
        [mgrA, body(SENIOR_A, { paymentType: 'USDT' }), 'PAYMENT_TYPE_CHANGE_FORBIDDEN'],
        [mgrA, body(SENIOR_B, { seniorSharePercentOverride: 35 }), 'MANAGER_USER_NOT_EXCLUSIVE'],
        [hr, body(SENIOR_A, { seniorSharePercentOverride: 35 }), 'SENIOR_SHARE_OVERRIDE_FORBIDDEN'],
      ] as const
      for (const [who, payload, code] of cases) {
        const res = await app.call(who, 'POST', '/api/projects', payload)
        expect(res.status, code).toBe(403)
        expect(codeOf(res.body)).toBe(code)
      }
      expect(await createdIds()).toEqual([])
    })
  })

  // Owner OQ-4 on a project that is NOT manager-owned: manager A is its senior, manager B manages
  // it. Manager A's own PATCH of its share is unreachable over HTTP: a MANAGER writes only the
  // projects he manages, and a project he manages and is the senior of is manager-owned (below).
  describe('owner OQ-4: a MANAGER never acts on a senior-share proposal for himself', () => {
    const pending = () => col('projects', PROJ_A_SENIOR, 'pending_senior_share_percent_override')
    const liveApprovers = async () =>
      (
        await q(
          `SELECT approver_user_id FROM approvals WHERE subject_id = $1 AND subject_type = 'PROJECT_SENIOR_SHARE' AND decided_at IS NULL AND superseded_at IS NULL`,
          [PROJ_A_SENIOR],
        )
      ).rows.map((r: { approver_user_id: string }) => r.approver_user_id)

    it('ADMIN proposing to him: 400 USER_NOT_SENIOR_OR_ADMIN, nothing written', async () => {
      const res = await app.call(app.admin, 'PATCH', `/api/projects/${PROJ_A_SENIOR}`, {
        seniorSharePercentOverride: 30,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(codeOf(res.body)).toBe('USER_NOT_SENIOR_OR_ADMIN')
      expect(await pending()).toBeNull()
      expect(await col('projects', PROJ_A_SENIOR, 'senior_share_percent_override')).toBeNull()
      for (const [table, key] of [
        ['approvals', 'subject_id'],
        ['notifications', 'subject_id'],
        ['project_audit_log', 'target_id'],
      ]) {
        const rows = await q(`SELECT id FROM ${table} WHERE ${key} = $1`, [PROJ_A_SENIOR])
        expect(rows.rows, table).toEqual([])
      }
    })

    it.each([
      ['left out', {}],
      ['unchanged', { seniorSharePercentOverride: null }],
    ])('ADMIN editing another field, the share %s: 200', async (label, share) => {
      const companyName = `Writes Co, share ${label}`
      const res = await app.call(app.admin, 'PATCH', `/api/projects/${PROJ_A_SENIOR}`, {
        companyName,
        ...share,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await col('projects', PROJ_A_SENIOR, 'company_name')).toBe(companyName)
      expect(await liveApprovers()).toEqual([])
    })

    it('an open proposal: he may not approve, reject or withdraw it; ADMIN withdraws it', async () => {
      // Seeded: a person who is no SENIOR or ADMIN is not asked any more (the case above).
      await q(`UPDATE projects SET pending_senior_share_percent_override = 30 WHERE id = $1`, [
        PROJ_A_SENIOR,
      ])
      await q(
        `INSERT INTO approvals (subject_type, subject_id, approver_user_id, proposed_by_user_id)
         VALUES ('PROJECT_SENIOR_SHARE', $1, $2, $3)`,
        [PROJ_A_SENIOR, mgrA.id, app.admin.id],
      )
      expect(await liveApprovers()).toEqual([mgrA.id])
      for (const [action, payload, code] of [
        ['approve', undefined, 'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN'],
        ['reject', { reason: 'Not for me to decide' }, 'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN'],
        // withdrawing needs the project in his manager scope first
        ['cancel', undefined, 'MANAGER_PROJECT_OUT_OF_SCOPE'],
      ] as const) {
        const res = await app.call(
          mgrA,
          'POST',
          `/api/projects/${PROJ_A_SENIOR}/senior-share/${action}`,
          payload,
        )
        expect(res.status, action).toBe(403)
        expect(codeOf(res.body), action).toBe(code)
        expect(await pending(), action).toBe(30)
        expect(await liveApprovers(), action).toEqual([mgrA.id])
      }
      expect(await col('projects', PROJ_A_SENIOR, 'senior_share_percent_override')).toBeNull()
      const withdrawn = await app.call(
        app.admin,
        'POST',
        `/api/projects/${PROJ_A_SENIOR}/senior-share/cancel`,
      )
      expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(201)
      expect(await pending()).toBeNull()
      expect(await liveApprovers()).toEqual([])
    })
  })

  describe('owner decision 2026-12-03: no senior share on a manager-owned project', () => {
    it.each([
      ['the MANAGER', () => mgrA],
      ['an ADMIN', () => app.admin],
    ])('%s setting a senior override: 400, nothing written', async (_, who) => {
      const name = await col('projects', PROJ_A_SELF, 'name')
      const res = await app.call(who(), 'PATCH', `/api/projects/${PROJ_A_SELF}`, {
        name: 'Self renamed',
        seniorSharePercentOverride: 30,
      })
      expect(res.status).toBe(400)
      expect(codeOf(res.body)).toBe('PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN')
      expect(await col('projects', PROJ_A_SELF, 'name')).toBe(name)
      expect(await col('projects', PROJ_A_SELF, 'pending_senior_share_percent_override')).toBeNull()
      expect(await col('projects', PROJ_A_SELF, 'senior_share_percent_override')).toBeNull()
    })
  })

  describe('owner Q2: his own DRAFT / REJECTED project joins his read scope', () => {
    it('list and read: his draft yes; the other manager rejected project no (404)', async () => {
      const list = await app.call(mgrA, 'GET', '/api/projects')
      expect(list.status).toBe(200)
      const ids = (list.body as { id: string }[]).map((p) => p.id)
      expect(ids).toContain(PROJ_A_DRAFT)
      expect(ids).not.toContain(PROJ_B_REJECTED)
      expect((await app.call(mgrA, 'GET', `/api/projects/${PROJ_A_DRAFT}`)).status).toBe(200)
      const foreign = await app.call(mgrA, 'GET', `/api/projects/${PROJ_B_REJECTED}`)
      expect(foreign.status).toBe(404)
      expect(codeOf(foreign.body)).toBe('PROJECT_NOT_FOUND')
      // the owning manager reads his own rejected project
      expect((await app.call(mgrB, 'GET', `/api/projects/${PROJ_B_REJECTED}`)).status).toBe(200)
    })

    it('edit: his own draft and his own rejected project 200, the status unchanged', async () => {
      for (const [who, id, status] of [
        [mgrA, PROJ_A_DRAFT, 'DRAFT'],
        [mgrB, PROJ_B_REJECTED, 'REJECTED'],
      ] as const) {
        const before = await col('projects', id, 'name')
        const res = await app.call(who, 'PATCH', `/api/projects/${id}`, {
          companyName: 'Edited Co',
        })
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await col('projects', id, 'company_name')).toBe('Edited Co')
        expect(await col('projects', id, 'name')).toBe(before)
        expect(await col('projects', id, 'status')).toBe(status)
      }
    })

    it('edit: the other manager draft answers what the read answers (404), nothing written', async () => {
      const read = await app.call(mgrB, 'GET', `/api/projects/${PROJ_A_DRAFT}`)
      const before = await col('projects', PROJ_A_DRAFT, 'company_name')
      const res = await app.call(mgrB, 'PATCH', `/api/projects/${PROJ_A_DRAFT}`, {
        companyName: 'Hijacked Co',
      })
      expect(read.status).toBe(404)
      expect(res.status).toBe(read.status)
      expect(codeOf(res.body)).toBe(codeOf(read.body))
      expect(await col('projects', PROJ_A_DRAFT, 'company_name')).toBe(before)
      expect(await col('projects', PROJ_A_DRAFT, 'status')).toBe('DRAFT')
    })

    it('Q2 blast radius: on his own draft only list, read and edit open; every other handler refuses', async () => {
      const r = await sweepManagerDeny(app, ['ProjectsController'], {
        except: {
          'ProjectsController.findAll': 'list — test above',
          'ProjectsController.findOne': 'read — test above',
          'ProjectsController.update': 'edit of his own draft — assumption A1 (Q2 reaches update)',
          'ProjectsController.create': 'create — projects.manager-scope.rbac.integration.spec.ts',
          'ProjectsController.addMember': 'staffing — PR 3 p1 grant, does not read the status',
          'ProjectsController.removeMember': 'staffing — PR 3 p1 grant, does not read the status',
          'ProjectsController.approveDraft': 'approver-only — projects.manager-scope spec',
          'ProjectsController.rejectDraft': 'approver-only — projects.manager-scope spec',
          'ProjectsController.approveSeniorShareChange':
            'approver-only — projects.manager-scope spec',
          'ProjectsController.rejectSeniorShareChange':
            'approver-only — projects.manager-scope spec',
          'ProjectsController.cancelSeniorShareChange':
            'withdraw — PR 3 p2a item 4, test "senior-share cancel" above',
          // #1615 g3 (owner 2026-12-10): archive / unarchive / impact of a project he manages,
          // whatever its status — projects/manager-archive.rbac.integration.spec.ts.
          'ProjectsController.archive': '#1615 g3 grant — manager-archive spec',
          'ProjectsController.unarchive': '#1615 g3 grant — manager-archive spec',
          'ProjectsController.archiveImpact': '#1615 g3 grant — manager-archive spec',
        },
        params: { id: PROJ_A_DRAFT, projectId: PROJ_A_DRAFT, userId: SENIOR_A },
        hidingCodes: ['PROJECT_NOT_FOUND'],
        afterManager: async () => {
          const row = await q(
            `SELECT status::text AS status, archived_at FROM projects WHERE id = $1`,
            [PROJ_A_DRAFT],
          )
          expect(row.rows).toEqual([{ status: 'DRAFT', archived_at: null }])
        },
        reseed: async () => {
          await q(`UPDATE projects SET status = 'DRAFT', archived_at = NULL WHERE id = $1`, [
            PROJ_A_DRAFT,
          ])
          await q(`DELETE FROM project_members WHERE project_id = $1`, [PROJ_A_DRAFT])
        },
      })
      expect(r.unknownKeys).toEqual([])
      expect(r.failures).toEqual([])
      expect(r.swept.sort()).toEqual([
        'GET /api/projects/:id/audit-log',
        'GET /api/projects/:id/hr-contact',
        'GET /api/projects/drop/me',
      ])
    })
  })
})
