import {
  DEFAULT_RESUME_LAYOUT,
  EMPTY_RESUME_CONTENT,
  EMPTY_RESUME_FACTS,
  EMPTY_RESUME_HEADER,
  RESUME_TEMPLATE_NAMES,
} from '@crm/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  ensureActiveTos,
  deniedReason,
  nsId,
  sweepManagerDeny,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Users module: MANAGER default deny over the real app (manager-role plan PR 2).
 *
 * 1. Sweep: every handler of the users, credentials and senior-resume controllers answers the
 *    ONBOARDED MANAGER with the handler's own 403 on a REAL senior's id, with bodies that pass
 *    the handler's Zod parse (so a 400 cannot stand in for the deny).
 * 2. The self endpoints keep their guard-less own-row grant (task item 4): 2xx on his own row,
 *    another user's id refused, another user's row untouched.
 */

const USERS_CONTROLLERS = [
  'UsersController',
  'UserCredentialsController',
  'SeniorResumesController',
  'SeniorAvailabilityController',
] as const

const EXCEPT = {
  'UsersController.getMe': 'self endpoint — own row only, proved below',
  'UsersController.updateMe': 'self endpoint — own row only, proved below',
  'UsersController.updateMeRequisites': 'self endpoint — own row only, proved below',
  'UsersController.getSalaryMeta': 'self endpoint — own row only, proved below',
  'UsersController.getProfile': 'self 200, another user refused — proved below',
  'UsersController.findAll': 'PR 3 grant: people in scope — users.manager-scope spec',
  'UsersController.createUser': 'PR 3 grant: scoped create — users.manager-scope spec',
  'UsersController.createDrop': 'PR 3 p2a grant: scoped drop create — users.manager-drops spec',
  'SeniorResumesController.getStagedPdf':
    'hides the row with 404 — proved on a real staged row below',
  'UsersController.approveSeniorShareChange': 'needs a live approval row — proved below',
  'UsersController.rejectSeniorShareChange': 'needs a live approval row — proved below',
  'UsersController.getUserTransactions':
    'owner A2 2026-12-06: 200 with his snapshot rows only — manager-profile-money.rbac.integration.spec.ts',
  'SeniorAvailabilityController.get':
    '#1615 g2 grant: a senior he reads — senior-availability.manager-scope.rbac.integration.spec.ts',
  'SeniorAvailabilityController.set':
    '#1615 g2 grant: a senior exclusively his — senior-availability.manager-scope.rbac.integration.spec.ts',
}

const RUN_ID = '00000000-0000-4000-8000-0000000000a1'
const BODIES = {
  'SeniorResumesController.update': { content: EMPTY_RESUME_CONTENT },
  'SeniorResumesController.ingestText': {
    text: 'Senior engineer, ten years of TypeScript. '.repeat(3),
  },
  'SeniorResumesController.updateLayout': { layout: DEFAULT_RESUME_LAYOUT },
  'SeniorResumesController.updateFacts': { facts: EMPTY_RESUME_FACTS },
  'SeniorResumesController.updateHeader': { header: EMPTY_RESUME_HEADER },
  'SeniorResumesController.confirm': { runId: RUN_ID, version: 0 },
  'SeniorResumesController.editStaged': { runId: RUN_ID, path: 'summary', text: 'Edited text' },
  'SeniorResumesController.regenerateStaged': { runId: RUN_ID, path: 'summary' },
  'SeniorResumesController.updateTemplate': { templateName: RESUME_TEMPLATE_NAMES[0] },
}

const NS = 'b2a10003-0003'
const SENIOR_ID = nsId(NS, 10)
const APPROVAL_ID = nsId(NS, 11)
const WALLET = '0x1111111111111111111111111111111111111111'

describe.skipIf(!hasDatabaseUrl())('users — MANAGER deny over HTTP', () => {
  let app: ManagerDenyApp
  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await app.pool.query(`DELETE FROM senior_resumes WHERE user_id = $1`, [SENIOR_ID])
    await app.pool.query(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
    await app.pool.query(
      `INSERT INTO users (id, email, display_name, role, pending_senior_share_percent)
       VALUES ($1, $2, 'Deny spec SENIOR', 'SENIOR', 45)`,
      [SENIOR_ID, `${SENIOR_ID}@deny.test`],
    )
    // a resume with a staged PDF, so a resume handler cannot 404 on a missing row first
    await app.pool.query(
      `INSERT INTO senior_resumes (user_id, staged_pdf_s3_key) VALUES ($1, 'deny-spec/none.pdf')`,
      [SENIOR_ID],
    )
    // a live base-share proposal the SENIOR must answer (proposed by the ADMIN)
    await app.pool.query(
      `INSERT INTO approvals (id, subject_type, subject_id, approver_user_id, proposed_by_user_id)
       VALUES ($1, 'USER_SENIOR_SHARE', $2, $2, $3)`,
      [APPROVAL_ID, SENIOR_ID, app.admin.id],
    )
  }, 300_000)
  afterAll(async () => {
    await app?.pool.query(`DELETE FROM approvals WHERE id = $1`, [APPROVAL_ID])
    await app?.pool.query(`DELETE FROM senior_resumes WHERE user_id = $1`, [SENIOR_ID])
    await app?.pool.query(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
    await app?.close()
  })

  it('sweep: every other users / credentials / resume handler refuses the MANAGER with its own 403', async () => {
    const { swept, failures, unknownKeys } = await sweepManagerDeny(app, USERS_CONTROLLERS, {
      except: EXCEPT,
      bodies: BODIES,
      params: { id: SENIOR_ID, userId: SENIOR_ID },
    })
    expect(unknownKeys).toEqual([])
    expect(swept.length).toBeGreaterThan(32)
    expect(failures).toEqual([])
    const { rows } = await app.pool.query(
      `SELECT role::text AS role, pending_senior_share_percent AS p FROM users WHERE id = $1`,
      [SENIOR_ID],
    )
    expect(rows).toEqual([{ role: 'SENIOR', p: 45 }])
  })

  it('senior-share approve / reject of a live proposal: MANAGER refused, proposal untouched', async () => {
    const approve = await app.call(
      app.manager,
      'POST',
      `/api/users/${SENIOR_ID}/senior-share/approve`,
    )
    const reject = await app.call(
      app.manager,
      'POST',
      `/api/users/${SENIOR_ID}/senior-share/reject`,
      {
        reason: 'manager deny spec',
      },
    )
    // the codebase answers a non-approver with 404 (no live row FOR HIM), never a 2xx
    for (const res of [approve, reject]) {
      expect(res.status).toBe(404)
      expect(JSON.stringify(res.body)).toContain('APPROVAL_NOT_FOUND_OR_CLOSED')
    }
    const { rows } = await app.pool.query(
      `SELECT a.status::text AS status, u.pending_senior_share_percent AS p, u.senior_share_percent AS s
       FROM approvals a JOIN users u ON u.id = a.subject_id WHERE a.id = $1`,
      [APPROVAL_ID],
    )
    expect(rows).toEqual([{ status: 'PENDING', p: 45, s: 26 }])
  })

  it('staged resume PDF of a real staged row: MANAGER gets the hiding 404, ADMIN gets past it', async () => {
    const url = `/api/users/${SENIOR_ID}/resume/staged-pdf`
    const mgr = await app.call(app.manager, 'GET', url)
    expect(mgr.status).toBe(404)
    expect(JSON.stringify(mgr.body)).toContain('RESUME_NOT_CREATED')
    // the ADMIN reaches the S3 read (the key holds no object here): not the hiding 404
    const admin = await app.call(app.admin, 'GET', url)
    expect(JSON.stringify(admin.body)).not.toContain('RESUME_NOT_CREATED')
  })

  it('getProfile: his own profile 200, a real senior refused', async () => {
    const self = await app.call(app.manager, 'GET', `/api/users/${app.manager.id}`)
    expect(self.status).toBe(200)
    expect((self.body as { user: { id: string } }).user.id).toBe(app.manager.id)
    const other = await app.call(app.manager, 'GET', `/api/users/${SENIOR_ID}`)
    expect([403, 404]).toContain(other.status)
    expect(JSON.stringify(other.body)).not.toContain('ONBOARDING_REQUIRED')
    expect(JSON.stringify(other.body)).not.toContain(`${SENIOR_ID}@deny.test`)
  })

  it('getMe / getSalaryMeta answer about himself only', async () => {
    const me = await app.call(app.manager, 'GET', '/api/users/me')
    expect(me.status).toBe(200)
    expect((me.body as { user: { id: string } }).user.id).toBe(app.manager.id)
    const meta = await app.call(app.manager, 'GET', '/api/users/me/salary-meta')
    expect(meta.status).toBe(200)
    expect(JSON.stringify(meta.body)).not.toContain(SENIOR_ID)
  })

  it('updateMe: writes his own row; an injected other id is ignored', async () => {
    const res = await app.call(app.manager, 'PATCH', '/api/users/me', {
      id: SENIOR_ID,
      displayName: 'Manager renamed',
    })
    expect(res.status).toBe(200)
    const { rows } = await app.pool.query(
      `SELECT id, display_name AS name FROM users WHERE id = ANY($1::uuid[]) ORDER BY display_name`,
      [[app.manager.id, SENIOR_ID]],
    )
    expect(rows).toEqual([
      { id: SENIOR_ID, name: 'Deny spec SENIOR' },
      { id: app.manager.id, name: 'Manager renamed' },
    ])
  })

  it('updateMeRequisites: writes his own row; an injected other id is ignored', async () => {
    const res = await app.call(app.manager, 'PATCH', '/api/users/me/requisites', {
      id: SENIOR_ID,
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: WALLET,
    })
    expect(res.status).toBe(200)
    const { rows } = await app.pool.query(
      `SELECT id, wallet_usdt_erc20 AS w FROM users WHERE id = ANY($1::uuid[]) ORDER BY w NULLS FIRST`,
      [[app.manager.id, SENIOR_ID]],
    )
    expect(rows).toEqual([
      { id: SENIOR_ID, w: null },
      { id: app.manager.id, w: WALLET },
    ])
  })

  // A MANAGER needs no contract (owner decision 2026-12-09): the ToS is his only onboarding step.
  it('a self read by a NON-onboarded MANAGER is the onboarding block, not a 2xx', async () => {
    const dropTos = await ensureActiveTos(app)
    const saved = await app.pool.query(`SELECT * FROM tos_acceptances WHERE user_id = $1`, [
      app.manager.id,
    ])
    try {
      // SO-1: with no acceptance to delete the case could pass or fail for the wrong reason.
      expect(saved.rowCount).toBeGreaterThan(0)
      await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = $1`, [app.manager.id])
      const res = await app.call(app.manager, 'GET', '/api/users/me/salary-meta')
      expect(res.status).toBe(403)
      expect(JSON.stringify(res.body)).toContain('ONBOARDING_REQUIRED')
      expect(deniedReason(res)).not.toBeNull()
    } finally {
      await app.pool.query(
        `INSERT INTO tos_acceptances SELECT * FROM json_populate_recordset(null::tos_acceptances, $1)`,
        [JSON.stringify(saved.rows)],
      )
      await dropTos()
    }
  })

  // SR-L-2: an HR who shares an ACTIVE team with the MANAGER is refused his card. The HR
  // teammate path (`isHrInTargetTeam`) opens SENIOR / DROP / HR / JUNIOR targets only, so a
  // MANAGER target falls to its `return false`. The SENIOR teammate in the same team is the
  // control: it opens, so the refusal is the target's role, not a missing team.
  it('an HR teammate is refused the MANAGER profile (SENIOR control opens); the team card shows HR / SENIOR his contacts, a JUNIOR the mask', async () => {
    const hr = { id: nsId(NS, 20), email: `${nsId(NS, 20)}@deny.test`, role: 'HR' as const }
    const junior = {
      id: nsId(NS, 22),
      email: `${nsId(NS, 22)}@deny.test`,
      role: 'JUNIOR' as const,
    }
    const seniorSession = {
      id: SENIOR_ID,
      email: `${SENIOR_ID}@deny.test`,
      role: 'SENIOR' as const,
    }
    const teamId = nsId(NS, 21)
    const projectId = nsId(NS, 23)
    const created = [hr.id, junior.id]
    const onboarded = [...created, SENIOR_ID]
    const cleanup = async () => {
      await app.pool.query(`DELETE FROM project_members WHERE project_id = $1`, [projectId])
      await app.pool.query(`DELETE FROM projects WHERE id = $1`, [projectId])
      await app.pool.query(`DELETE FROM team_members WHERE team_id = $1`, [teamId])
      await app.pool.query(`DELETE FROM teams WHERE id = $1`, [teamId])
      await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [
        onboarded,
      ])
      await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [
        onboarded,
      ])
      await app.pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [created])
      await app.pool.query(
        `UPDATE users SET phone = NULL, telegram = NULL, tech_stack = NULL WHERE id = $1`,
        [app.manager.id],
      )
    }
    await cleanup()
    try {
      await app.pool.query(
        `INSERT INTO users (id, email, display_name, role)
         VALUES ($1, $2, 'Deny spec HR', 'HR'), ($3, $4, 'Deny spec JUNIOR', 'JUNIOR')`,
        [hr.id, hr.email, junior.id, junior.email],
      )
      // contacts on the MANAGER, so the card shows whether each viewer gets them or the mask
      await app.pool.query(
        `UPDATE users SET display_name = 'Deny spec MANAGER card', phone = '+380000000001',
           telegram = '@deny_mgr', tech_stack = '{}'
         WHERE id = $1`,
        [app.manager.id],
      )
      // onboarded: a signed contract (their roles need one) and the active ToS
      await app.signContracts(onboarded)
      await app.pool.query(
        `INSERT INTO tos_acceptances (user_id, tos_version_id)
         SELECT u, id FROM tos_versions, unnest($1::uuid[]) AS u WHERE is_active
         ON CONFLICT DO NOTHING`,
        [onboarded],
      )
      await app.pool.query(`INSERT INTO teams (id, name) VALUES ($1, 'Deny spec HR team')`, [
        teamId,
      ])
      await app.pool.query(
        `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
        [teamId, hr.id, app.manager.id, SENIOR_ID],
      )
      // the JUNIOR reaches the card through an active project of the team's SENIOR
      await app.pool.query(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status)
         VALUES ($1, 'Deny spec card project', 'Deny Co', 'Other', now(), $2, 1000, 'DRAFT')`,
        [projectId, SENIOR_ID],
      )
      await app.pool.query(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [
        projectId,
        junior.id,
      ])

      const senior = await app.call(hr, 'GET', `/api/users/${SENIOR_ID}`)
      expect(senior.status).toBe(200)
      expect((senior.body as { user: { id: string } }).user.id).toBe(SENIOR_ID)

      const mgr = await app.call(hr, 'GET', `/api/users/${app.manager.id}`)
      expect(mgr.status).toBe(403)
      expect(JSON.stringify(mgr.body)).not.toContain('ONBOARDING_REQUIRED')
      expect(JSON.stringify(mgr.body)).not.toContain(app.manager.email)

      // Review round 2 (SPEC-H-5, owner decision 2026-11-29): the team card lists a MANAGER member
      // row like any teammate; his profile stays refused (above). Round 3: pin exactly which of his
      // fields each viewer gets on that card — HR and SENIOR the real contacts, JUNIOR the mask.
      const managerOnCard = async (viewer: typeof hr | typeof junior | typeof seniorSession) => {
        const card = await app.call(viewer, 'GET', `/api/teams/${teamId}`)
        expect(card.status, viewer.role).toBe(200)
        const members = (card.body as { members: Array<Record<string, unknown>> }).members
        expect(members.map((m) => m.userId)).toContain(SENIOR_ID)
        return members.filter((m) => m.userId === app.manager.id)
      }
      const unmasked = {
        id: expect.any(String),
        userId: app.manager.id,
        displayName: 'Deny spec MANAGER card',
        email: app.manager.email,
        avatarUrl: null,
        avatarDocumentId: null,
        techStack: [],
        technicalRoles: [],
        phone: '+380000000001',
        telegram: '@deny_mgr',
        role: 'MANAGER',
        joinedAt: expect.any(String),
        leftAt: null,
      }
      expect(await managerOnCard(hr)).toEqual([unmasked])
      expect(await managerOnCard(seniorSession)).toEqual([unmasked])
      expect(await managerOnCard(junior)).toEqual([
        { ...unmasked, email: null, phone: null, telegram: null },
      ])
    } finally {
      await cleanup()
    }
  })
})
