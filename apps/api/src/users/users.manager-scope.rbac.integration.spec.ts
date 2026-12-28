import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  sweepManagerDeny,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Users: the MANAGER create grant of manager-role plan PR 3 (design §5 "Create users") over the
 * real app. Manager A manages team A (senior A, HR A) and project A; manager B manages team B
 * (senior B, HR B), drop team B and project B. Every refusal leaves no user behind.
 */

const NS = 'b2a10007-0007'
const SENIOR_A = nsId(NS, 10)
const HR_A = nsId(NS, 11)
const SENIOR_B = nsId(NS, 12)
const HR_B = nsId(NS, 13)
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const TEAM_DROP_B = nsId(NS, 22)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const USERS = [SENIOR_A, HR_A, SENIOR_B, HR_B]
const TEAMS = [TEAM_A, TEAM_B, TEAM_DROP_B]
const PROJECTS = [PROJ_A, PROJ_B]
// SR-M-1 fixtures, created and removed inside their own test (they would widen manager A's scope)
const PROJ_A_ARCHIVED = nsId(NS, 32)
const PROJ_A_STAFFED = nsId(NS, 33)
const JUNIOR_ON = nsId(NS, 14) // the active junior of PROJ_A_STAFFED
const SR_M1_PROJECTS = [PROJ_A_ARCHIVED, PROJ_A_STAFFED]
const DOMAIN = '@mgr-create.spec'
const CREATED_PROJECT = 'Manager create spec project'

// PR 3 grants and the self / non-RBAC exceptions of `users.manager-deny.rbac.integration.spec.ts`
const IN_SCOPE_EXCEPT = {
  'UsersController.getMe': 'self endpoint',
  'UsersController.updateMe': 'self endpoint',
  'UsersController.updateMeRequisites': 'self endpoint',
  'UsersController.getSalaryMeta': 'self endpoint',
  'UsersController.getProfile': 'PR 3 grant: the overview card — proved above',
  'UsersController.findAll': 'PR 3 grant: people in scope — proved above',
  'UsersController.createUser': 'PR 3 grant: scoped create — proved above',
  'UsersController.updateUser': 'PR 3 p2a grant: users.manager-writes.rbac.integration.spec.ts',
  'UsersController.changeRole': 'PR 3 p2a grant: users.manager-writes.rbac.integration.spec.ts',
  'UsersController.changeSalary': 'PR 3 p2a grant: users.manager-writes.rbac.integration.spec.ts',
  'UsersController.cancelSeniorShareChange':
    'PR 3 p2a item 4: users.manager-writes.rbac.integration.spec.ts',
  'UsersController.setNote': 'PR 3 p2a grant: users.manager-writes.rbac.integration.spec.ts',
  'UsersController.archiveUser': 'PR 3 p2a grant: users.manager-writes.rbac.integration.spec.ts',
  'UsersController.createDrop': 'PR 3 p2a grant: users.manager-drops.rbac.integration.spec.ts',
  'UsersController.archiveDrop': 'PR 3 p2a grant: users.manager-drops.rbac.integration.spec.ts',
  'UsersController.archiveImpact':
    '#1615 g3 grant (owner 2026-12-10): projects/manager-archive.rbac.integration.spec.ts',
  'UsersController.getUserTransactions':
    'owner A2 2026-12-06: his snapshot rows only (200) — manager-profile-money.rbac.integration.spec.ts',
  'SeniorResumesController.getStagedPdf': 'hides the row with 404 (deny spec)',
  // PR #1580 grants: a MANAGER reads an in-scope senior's resume and writes an exclusively-his one.
  // `remove` is not granted (CR-H-1) and stays in the sweep.
  'SeniorResumesController.get':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "read" (in scope 200, foreign/owner 403)',
  'SeniorResumesController.getSource':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 getSource" (foreign/owner 403)',
  'SeniorResumesController.getPdf':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 getPdf" (foreign/owner 403)',
  'SeniorResumesController.update':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 update" (shared/foreign/owner 403, row untouched) + "CR-H-2" (shared under the lock -> 403)',
  'SeniorResumesController.ingestText':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 ingestText" (shared/foreign/owner 403, row untouched) + "CR-H-2" (shared under the lock -> 403)',
  'SeniorResumesController.updateLayout':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 updateLayout" (shared/foreign/owner 403, row untouched) + "CR-H-2" (shared under the lock -> 403)',
  'SeniorResumesController.updateFacts':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 updateFacts" (shared/foreign/owner 403, row untouched) + "CR-H-2" (shared under the lock -> 403)',
  'SeniorResumesController.updateHeader':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 updateHeader" (shared/foreign/owner 403, row untouched) + "CR-H-2" (shared under the lock -> 403)',
  'SeniorResumesController.updateTemplate':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "write" (his 200, shared/foreign/owner 403) + "CR-H-2" (shared under the lock -> 403)',
  'SeniorResumesController.submit':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 submit" (shared/foreign/owner 403, row untouched)',
  'SeniorResumesController.editStaged':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 editStaged" (shared/foreign/owner 403, row untouched)',
  'SeniorResumesController.regenerateStaged':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "S20-3 regenerateStaged" (shared/foreign/owner 403, row untouched)',
  'SeniorResumesController.uploadSource':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "upload" (shared/foreign/owner 403)',
  'SeniorResumesController.confirm':
    'PR 3b-1 grant: resumes.manager-scope.rbac.integration.spec.ts "confirm" (shared/foreign/owner 403)',
  'UsersController.approveSeniorShareChange': 'answered by the senior himself (deny spec)',
  'UsersController.rejectSeniorShareChange': 'answered by the senior himself (deny spec)',
  'SeniorAvailabilityController.get':
    '#1615 g2 grant: senior-availability.manager-scope.rbac.integration.spec.ts "read" (foreign/owner/archived 403)',
  'SeniorAvailabilityController.set':
    '#1615 g2 grant: senior-availability.manager-scope.rbac.integration.spec.ts "write" (shared/foreign/owner 403, row untouched)',
}

const body = (local: string, over: Record<string, unknown> = {}) => ({
  email: `${local}${DOMAIN}`,
  displayName: `Created ${local}`,
  role: 'JUNIOR',
  monthlySalary: 1000,
  legalFullName: 'Шевченко Тарас Григорович',
  ...over,
})
const seniorBody = (local: string, over: Record<string, unknown> = {}) =>
  body(local, { role: 'SENIOR', technicalRoles: SENIOR_TECHNICAL_ROLES, ...over })

describe.skipIf(!hasDatabaseUrl())('users — MANAGER create over HTTP (PR 3)', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const created = async () =>
    (
      await q(`SELECT id, email, created_by_id FROM users WHERE email LIKE $1 ORDER BY email`, [
        `%${DOMAIN}`,
      ])
    ).rows as { id: string; email: string; created_by_id: string | null }[]
  const userByEmail = async (local: string) =>
    (await created()).find((u) => u.email === `${local}${DOMAIN}`)

  async function cleanupCreated(): Promise<void> {
    const ids = (await created()).map((u) => u.id)
    const proj = (await q(`SELECT id FROM projects WHERE name = $1`, [CREATED_PROJECT])).rows.map(
      (r: { id: string }) => r.id,
    )
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [proj])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [proj])
    const ownTeams = (
      await q(
        `SELECT DISTINCT team_id FROM team_members WHERE user_id = ANY($1::uuid[]) AND NOT (team_id = ANY($2::uuid[]))`,
        [ids, TEAMS],
      )
    ).rows.map((r: { team_id: string }) => r.team_id)
    await q(`DELETE FROM user_emails WHERE user_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_members WHERE user_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM team_members WHERE user_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [ownTeams])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [ownTeams])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids])
  }

  async function cleanupSrM1(): Promise<void> {
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [SR_M1_PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [SR_M1_PROJECTS])
    await q(`DELETE FROM users WHERE id = $1`, [JUNIOR_ON])
  }

  async function cleanup(): Promise<void> {
    await cleanupCreated()
    await cleanupSrM1()
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM senior_resumes WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = $1`, [HR_A])
    await q(`DELETE FROM employee_contracts WHERE user_id = $1`, [HR_A])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  const relaxed = process.env.THROTTLE_RELAXED

  beforeAll(async () => {
    // `POST /users` is @AdminWriteThrottle (5/min); this spec sends more than that.
    process.env.THROTTLE_RELAXED = 'true'
    app = await bootManagerDenyApp(NS)
    await cleanup()
    const roles: [string, string][] = [
      [SENIOR_A, 'SENIOR'],
      [HR_A, 'HR'],
      [SENIOR_B, 'SENIOR'],
      [HR_B, 'HR'],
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
      `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Create team A', $2), ($3, 'Create team B', $4)`,
      [TEAM_A, app.manager.id, TEAM_B, app.otherManager.id],
    )
    await q(
      `INSERT INTO teams (id, name, type, manager_id) VALUES ($1, 'Create drop B', 'DROP', $2)`,
      [TEAM_DROP_B, app.otherManager.id],
    )
    for (const [teamId, userId] of [
      [TEAM_A, SENIOR_A],
      [TEAM_A, HR_A],
      [TEAM_B, SENIOR_B],
      [TEAM_B, HR_B],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
    }
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Create A', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $4),
              ($2, 'Create B', 'Scope Co', 'Other', now(), $5, 1000, 'ACTIVE', $6)`,
      [PROJ_A, PROJ_B, SENIOR_A, app.manager.id, SENIOR_B, app.otherManager.id],
    )
    // the HR session passes the onboarding guard the same way the managers do
    await q(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       VALUES ($1, $2, 'scope spec', 'SIGNED', $3)`,
      [HR_A, nsId(NS, 3), app.admin.id],
    )
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [HR_A],
    )
    // a resume with a staged PDF, so a resume handler cannot 404 on a missing row first
    await q(
      `INSERT INTO senior_resumes (user_id, staged_pdf_s3_key) VALUES ($1, 'scope-spec/none.pdf')`,
      [SENIOR_A],
    )
    // Takes about half a minute alone; 300 s was not enough in a full run beside other jobs.
  }, 600_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
    if (relaxed === undefined) delete process.env.THROTTLE_RELAXED
    else process.env.THROTTLE_RELAXED = relaxed
  })

  it('a junior on his project → 201: createdById = me, a member of the project', async () => {
    const res = await app.call(
      app.manager,
      'POST',
      '/api/users',
      body('junior-a', { projectId: PROJ_A }),
    )
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const user = await userByEmail('junior-a')
    expect(user?.created_by_id).toBe(app.manager.id)
    const members = await q(`SELECT project_id FROM project_members WHERE user_id = $1`, [user?.id])
    expect(members.rows).toEqual([{ project_id: PROJ_A }])
  })

  it('SR-M-1: a junior on HIS archived project → 400, on his project with an active junior → 400; nothing written', async () => {
    try {
      await q(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Scope spec JUNIOR', 'JUNIOR')`,
        [JUNIOR_ON, `${JUNIOR_ON}@scope.spec`],
      )
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, archived_at)
         VALUES ($1, 'Create A archived', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, now()),
                ($2, 'Create A staffed', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, NULL)`,
        [PROJ_A_ARCHIVED, PROJ_A_STAFFED, SENIOR_A, app.manager.id],
      )
      await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [
        PROJ_A_STAFFED,
        JUNIOR_ON,
      ])
      const cases: [string, string, string][] = [
        ['junior-on-archived', PROJ_A_ARCHIVED, 'PROJECT_ALREADY_ARCHIVED'],
        ['junior-on-staffed', PROJ_A_STAFFED, 'PROJECT_HAS_ACTIVE_JUNIOR'],
      ]
      for (const [local, projectId, code] of cases) {
        const res = await app.call(app.manager, 'POST', '/api/users', body(local, { projectId }))
        expect(res.status, JSON.stringify(res.body)).toBe(400)
        expect(JSON.stringify(res.body)).toContain(code)
        expect(await userByEmail(local)).toBeUndefined()
      }
      const members = await q(
        `SELECT user_id FROM project_members WHERE project_id = ANY($1::uuid[])`,
        [SR_M1_PROJECTS],
      )
      expect(members.rows).toEqual([{ user_id: JUNIOR_ON }])
    } finally {
      await cleanupSrM1()
    }
  })

  it('a junior on the other manager project → 403, no user; the 403 answers ahead of a 409', async () => {
    for (const local of ['junior-b', 'junior-a']) {
      const res = await app.call(
        app.manager,
        'POST',
        '/api/users',
        body(local, { projectId: PROJ_B }),
      )
      expect(deniedReason(res)).toBeNull()
      expect(JSON.stringify(res.body)).toContain('MANAGER_PROJECT_OUT_OF_SCOPE')
    }
    expect(await userByEmail('junior-b')).toBeUndefined()
  })

  it('a senior he creates gets a team he manages; then he creates a project with him → 201', async () => {
    const res = await app.call(app.manager, 'POST', '/api/users', seniorBody('senior-new'))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const senior = await userByEmail('senior-new')
    expect(senior?.created_by_id).toBe(app.manager.id)
    const team = await q(
      `SELECT t.manager_id FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1`,
      [senior?.id],
    )
    expect(team.rows).toEqual([{ manager_id: app.manager.id }])

    const proj = await app.call(app.manager, 'POST', '/api/projects', {
      name: CREATED_PROJECT,
      companyName: 'Scope Co',
      domain: 'Other',
      startDate: '2026-11-01T00:00:00.000Z',
      seniorId: senior?.id,
      rate: 1000,
      currency: 'USD',
    })
    expect(proj.status, JSON.stringify(proj.body)).toBe(201)
    const row = await q(`SELECT manager_id FROM projects WHERE id = $1`, [
      (proj.body as { id: string }).id,
    ])
    expect(row.rows).toEqual([{ manager_id: app.manager.id }])
  })

  it('a senior joining the other manager drop team → 403 MANAGER_TEAM_OUT_OF_SCOPE, no user', async () => {
    const res = await app.call(
      app.manager,
      'POST',
      '/api/users',
      seniorBody('senior-drop-b', { teamMode: 'JOIN_DROP_TEAM', dropTeamId: TEAM_DROP_B }),
    )
    expect(deniedReason(res)).toBeNull()
    expect(JSON.stringify(res.body)).toContain('MANAGER_TEAM_OUT_OF_SCOPE')
    expect(await userByEmail('senior-drop-b')).toBeUndefined()
  })

  it('SPEC-L-5: an HR sends managerId with JOIN_DROP_TEAM → 400 HR_MANAGER_ID_NEW_TEAM_ONLY, nothing written', async () => {
    const hr: Session = { id: HR_A, email: `${HR_A}@scope.spec`, role: 'HR' }
    const before = await q(`SELECT manager_id FROM teams WHERE id = $1`, [TEAM_DROP_B])
    const res = await app.call(
      hr,
      'POST',
      '/api/users',
      seniorBody('hr-mgr-drop', {
        teamMode: 'JOIN_DROP_TEAM',
        dropTeamId: TEAM_DROP_B,
        managerId: app.manager.id,
        hrIds: [HR_A],
      }),
    )
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect((res.body as { code?: string }).code).toBe('HR_MANAGER_ID_NEW_TEAM_ONLY')
    expect(await userByEmail('hr-mgr-drop')).toBeUndefined()
    expect((await q(`SELECT manager_id FROM teams WHERE id = $1`, [TEAM_DROP_B])).rows).toEqual(
      before.rows,
    )
    const members = await q(`SELECT 1 FROM team_members WHERE team_id = $1`, [TEAM_DROP_B])
    expect(members.rowCount).toBe(0)
  })

  it('a senior with an HR who is not exclusively his → 403, no user', async () => {
    const res = await app.call(
      app.manager,
      'POST',
      '/api/users',
      seniorBody('senior-hr-b', { hrIds: [HR_A, HR_B] }),
    )
    expect(deniedReason(res)).toBeNull()
    expect(JSON.stringify(res.body)).toContain('MANAGER_USER_NOT_EXCLUSIVE')
    expect(await userByEmail('senior-hr-b')).toBeUndefined()
  })

  it.each(['ADMIN', 'MANAGER', 'DROP', 'ACCOUNTANT'])('role %s → 403, no user', async (role) => {
    const local = `role-${role.toLowerCase()}`
    const res = await app.call(app.manager, 'POST', '/api/users', body(local, { role }))
    expect(deniedReason(res)).toBeNull()
    expect(JSON.stringify(res.body)).toContain('MANAGER_CREATE_ROLE_FORBIDDEN')
    expect(await userByEmail(local)).toBeUndefined()
  })

  it('no legal full name → 400, as on the ADMIN path, no user', async () => {
    const res = await app.call(app.manager, 'POST', '/api/users', {
      ...body('no-legal'),
      legalFullName: undefined,
    })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).toContain('LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT')
    expect(await userByEmail('no-legal')).toBeUndefined()
  })

  it('payout requisites and the personal address in the body are not stored', async () => {
    const res = await app.call(
      app.manager,
      'POST',
      '/api/users',
      body('hr-new', {
        role: 'HR',
        legalFullName: 'Шевченко Тарас Григорович',
        personalEmail: `home-hr-new${DOMAIN}`,
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: `0x${'a'.repeat(40)}`,
        bankUahIban: `UA${'1'.repeat(27)}`,
      }),
    )
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const row = await q(
      `SELECT id, wallet_usdt_erc20, bank_uah_iban, created_by_id FROM users WHERE email = $1`,
      [`hr-new${DOMAIN}`],
    )
    const { id, ...stored } = row.rows[0] as Record<string, unknown>
    expect(stored).toEqual({
      wallet_usdt_erc20: null,
      bank_uah_iban: null,
      created_by_id: app.manager.id,
    })
    const personal = await q(
      `SELECT email FROM user_emails WHERE user_id = $1 AND kind = 'PERSONAL'`,
      [id],
    )
    expect(personal.rows).toEqual([])
  })

  it('the ADMIN create: createdById = the ADMIN, the new team has no manager', async () => {
    const res = await app.call(app.admin, 'POST', '/api/users', {
      ...seniorBody('senior-admin'),
      legalFullName: 'Шевченко Тарас Григорович',
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: `0x${'b'.repeat(40)}`,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const senior = await userByEmail('senior-admin')
    expect(senior?.created_by_id).toBe(app.admin.id)
    const team = await q(
      `SELECT t.manager_id FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1`,
      [senior?.id],
    )
    expect(team.rows).toEqual([{ manager_id: null }])
  })

  // design §5 "See users": the people in scope (read). Runs after the creates above.
  const SPEC_IDS = async () => new Set([...USERS, ...(await created()).map((u) => u.id)])
  const listed = async (who: ManagerDenyApp['manager']) => {
    const res = await app.call(who, 'GET', '/api/users')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const ids = await SPEC_IDS()
    return (res.body as { id: string }[])
      .map((u) => u.id)
      .filter((id) => ids.has(id))
      .sort()
  }

  it('list: each manager sees the people in his scope only', async () => {
    const juniorA = (await userByEmail('junior-a'))!.id
    const seniorNew = (await userByEmail('senior-new'))!.id
    const hrNew = (await userByEmail('hr-new'))!.id // owner Q7: tie-less, created by him
    expect(await listed(app.manager)).toEqual([SENIOR_A, HR_A, juniorA, seniorNew, hrNew].sort())
    expect(await listed(app.otherManager)).toEqual([SENIOR_B, HR_B].sort())
    const res = await app.call(app.manager, 'GET', '/api/users')
    const row = (res.body as Record<string, unknown>[]).find((u) => u.id === SENIOR_A)
    expect(row).toBeDefined()
    for (const k of ['seniorSharePercent', 'dropSharePercent', 'salaryCurrency']) {
      expect(row).not.toHaveProperty(k)
    }
  })

  it('profile: a person in his scope opens the overview, contract and resume tabs with his note, address and legal name; no team tab', async () => {
    // owner 2026-12-01 (review round 1 on PR #1559, SR-M-1 + the shared note): the legal name, the
    // registration address and the admin note are open; salary, requisites and googleId are not.
    await q(
      `UPDATE users SET legal_full_name = 'Zqxlegal Sentinel', admin_note = 'zqx-note-sentinel', registration_address = 'zqx-addr-sentinel', monthly_salary = 98765.43, wallet_usdt_erc20 = '0x00000000000000000000000000000000000abcde', bank_uah_iban = 'UA903052992990004149123456789', bank_uah_rnokpp = '5550001112', google_id = 'zqx-google-sentinel' WHERE id = $1`,
      [SENIOR_A],
    )
    const res = await app.call(app.manager, 'GET', `/api/users/${SENIOR_A}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const raw = JSON.stringify(res.body)
    for (const secret of ['98765', 'abcde', '4149123456789', '5550001112', 'zqx-google-sentinel'])
      expect(raw).not.toContain(secret)
    const view = res.body as {
      user: { id: string; legalFullName?: unknown; registrationAddress?: unknown }
      permissions: { tabs: string[]; actions: string[] }
      data: { overview: { adminNote: unknown } }
    }
    expect(view.user.id).toBe(SENIOR_A)
    // PR 3b part 4: the contract tab (#1581 read grant) and the resume tab (#1580) on a senior.
    expect(view.permissions.tabs).toEqual([
      'overview',
      'finance',
      'documents',
      'contract',
      'resume',
    ])
    // #1615 g3: SENIOR_A is exclusively his, so the archive action (impact preview + archive).
    expect(view.permissions.actions).toEqual(['archive'])
    expect(view.user.legalFullName).toBe('Zqxlegal Sentinel')
    expect(view.user.registrationAddress).toBe('zqx-addr-sentinel')
    expect(view.data.overview.adminNote).toBe('zqx-note-sentinel')
    const team = await app.call(app.manager, 'GET', `/api/users/${SENIOR_A}/team`)
    expect(deniedReason(team)).toBeNull()
  })

  it('profile: contractWrite is true on a senior exclusively his, false once the other manager team shares him', async () => {
    const fieldsOf = async () => {
      const res = await app.call(app.manager, 'GET', `/api/users/${SENIOR_A}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      return (res.body as { permissions: { tabs: string[]; fields: Record<string, unknown> } })
        .permissions
    }
    expect((await fieldsOf()).fields.contractWrite).toBe(true)
    await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [TEAM_B, SENIOR_A])
    try {
      const shared = await fieldsOf()
      // Still readable through TEAM_A, so the contract tab stays; the editor does not.
      expect(shared.tabs).toContain('contract')
      expect(shared.fields.contractWrite).toBe(false)
    } finally {
      await q(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [TEAM_B, SENIOR_A])
    }
  })

  it('profile: the other manager people are refused; a tie-less user he created opens (owner Q7)', async () => {
    for (const id of [SENIOR_B, HR_B]) {
      const res = await app.call(app.manager, 'GET', `/api/users/${id}`)
      expect(deniedReason(res), id).toBeNull()
    }
    const tieless = (await userByEmail('hr-new'))!.id
    const res = await app.call(app.manager, 'GET', `/api/users/${tieless}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const other = await app.call(app.otherManager, 'GET', `/api/users/${tieless}`)
    expect(deniedReason(other)).toBeNull()
  })

  it('sweep on a senior IN his scope: every other users / credentials / resume handler refuses', async () => {
    const { swept, failures, unknownKeys } = await sweepManagerDeny(
      app,
      [
        'UsersController',
        'UserCredentialsController',
        'SeniorResumesController',
        'SeniorAvailabilityController',
      ],
      {
        except: IN_SCOPE_EXCEPT,
        params: { id: SENIOR_A, userId: SENIOR_A },
      },
    )
    expect(unknownKeys).toEqual([])
    expect(failures).toEqual([])
    // 37 before the eight PR 3 p2a grants, 29 before the fourteen PR #1580 resume grants,
    // 15 before the owner A2 profile money grant, 14 before the two #1615 g2 availability grants,
    // 12 before the #1615 g3 archive-impact grant.
    expect(swept.length).toBe(11)
    const { rows } = await q(`SELECT role::text AS role, archived_at FROM users WHERE id = $1`, [
      SENIOR_A,
    ])
    expect(rows).toEqual([{ role: 'SENIOR', archived_at: null }])
  })
})
