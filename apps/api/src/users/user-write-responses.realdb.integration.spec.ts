/**
 * Audit hardening §K: write endpoints answer the shared schema — real app, real Postgres.
 *
 * Every `USER_WRITE_RESPONSES` entry (`test/__test-helpers__/user-write-responses.ts`, kept
 * complete by `user-write-responses.inventory.unit.spec.ts`) is called over HTTP by every role
 * allowed to call it, and the answer is checked three ways:
 *  - its keys are `userProfileSchema` keys (or `createDropResponseSchema` /
 *    `userWithPermissionsResponseSchema` keys), and every required schema key is there;
 *  - it equals what the same caller reads right after (`GET /users/:id`, or `GET /users/me` for a
 *    `me` route), without `updatedAt`, which the read sends and the schema does not declare.
 * The last case fails when an entry or an allowed role has no case here.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())` — SKIPPED without DATABASE_URL; a
 * set-but-unusable DATABASE_URL fails `beforeAll` loudly.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createDropResponseSchema,
  ROLES,
  userProfileSchema,
  userWithPermissionsResponseSchema,
  type Role,
} from '@crm/shared'
import { hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { readRolesPin } from '../test/__test-helpers__/app-handlers'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'
import {
  bootManagerDenyApp,
  ensureActiveTos,
  nsId,
  type HttpMethod,
  type HttpResult,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'
import { USER_WRITE_RESPONSES } from '../test/__test-helpers__/user-write-responses'

const NS = 'a0d1700c-000c'
const DOMAIN = '@k-write.spec'
const WALLET = '0x1234567890abcdef1234567890abcdef12345678'
const LEGAL = 'Тестенко Тест Тестович'

type Shape = Record<string, { safeParse(v: unknown): { success: boolean } }>
const keysOf = (shape: object) => Object.keys(shape).sort()
const requiredOf = (shape: Shape) =>
  Object.keys(shape)
    .filter((k) => !shape[k]!.safeParse(undefined).success)
    .sort()
const PROFILE_KEYS = keysOf(userProfileSchema.shape)
const PROFILE_REQUIRED = requiredOf(userProfileSchema.shape as unknown as Shape)
const VIEW_KEYS = keysOf(userWithPermissionsResponseSchema.shape)
const DROP_KEYS = keysOf(createDropResponseSchema.shape)

/**
 * Roles the service admits on the entries without a pinned `@Roles` list: `me` routes and the
 * senior-share trio. Approve and reject are the proposal's approver, its target, and only a SENIOR
 * gets a proposal (`SalaryService`); cancel admits an ADMIN and a MANAGER on a user exclusively his.
 */
const UNPINNED_ROLES: Record<string, readonly Role[]> = {
  'UsersController.updateMe': ROLES,
  'UsersController.updateMeRequisites': ROLES,
  'UsersController.approveSeniorShareChange': ['SENIOR'],
  'UsersController.rejectSeniorShareChange': ['SENIOR'],
  'UsersController.cancelSeniorShareChange': ['ADMIN', 'MANAGER'],
}

const EXTRA_ROLES = ROLES.filter((r) => r !== 'ADMIN' && r !== 'MANAGER')
const extra: Session[] = EXTRA_ROLES.map((role, i) => ({
  id: nsId(NS, 0x10 + i),
  email: `${role.toLowerCase()}${DOMAIN}`,
  role,
}))
const EXTRA_IDS = extra.map((s) => s.id)
/** A SENIOR the MANAGER created and who has no tie, so he is exclusively the MANAGER's. */
const MGR_SENIOR = nsId(NS, 0x20)

const obj = (v: unknown) => v as Record<string, unknown>
const show = (res: HttpResult) => `${res.status} ${JSON.stringify(res.body).slice(0, 300)}`
const withoutUpdatedAt = (u: unknown) => {
  const { updatedAt: _readOnlyDrift, ...rest } = obj(u)
  return rest
}

describe.skipIf(!hasDatabaseUrl())('write endpoints answer the shared schema (audit §K)', () => {
  let t: ManagerDenyApp
  let dropTos = async (): Promise<void> => {}
  const sessions = new Map<Role, Session>()
  const covered = new Map<string, Set<Role>>()
  const created: Record<string, string> = {}

  const who = (role: Role) => sessions.get(role)!
  const send = (role: Role, method: HttpMethod, url: string, body?: unknown) =>
    t.call(who(role), method, url, body)

  function expectProfile(res: HttpResult, readUser: unknown) {
    const keys = Object.keys(obj(res.body)).sort()
    expect(
      keys.filter((k) => !PROFILE_KEYS.includes(k)),
      'keys outside userProfileSchema',
    ).toEqual([])
    expect(
      PROFILE_REQUIRED.filter((k) => !keys.includes(k)),
      'required keys missing',
    ).toEqual([])
    expect(res.body).toEqual(withoutUpdatedAt(readUser))
  }

  /** Calls a profile write, then the same caller's read of the target, and compares. */
  async function expectProfileWrite(
    key: string,
    role: Role,
    method: HttpMethod,
    url: string,
    body: unknown,
    target: 'me' | ((res: HttpResult) => string),
  ): Promise<HttpResult> {
    const res = await send(role, method, url, body)
    expect(res.status, show(res)).toBeLessThan(300)
    const readUrl = target === 'me' ? '/api/users/me' : `/api/users/${target(res)}`
    const read = await send(role, 'GET', readUrl)
    expect(read.status, show(read)).toBe(200)
    expectProfile(res, obj(read.body)['user'])
    record(key, role)
    return res
  }

  function record(key: string, role: Role) {
    covered.set(key, new Set([...(covered.get(key) ?? []), role]))
  }

  const userBody = (tag: string, role: Role, more: Record<string, unknown> = {}) => ({
    email: `${tag}${DOMAIN}`,
    displayName: `K write ${tag}`,
    role,
    locale: 'uk',
    ...more,
  })
  const paidBody = { monthlySalary: 900, salaryCurrency: 'USD', legalFullName: LEGAL }
  const usdt = { paymentMethod: 'USDT_ERC20', walletUsdtErc20: WALLET }
  const idOf = (res: HttpResult) => String(obj(res.body)['id'])

  async function cleanup() {
    const domain = `%${DOMAIN}`
    const ours = `SELECT id FROM users WHERE email LIKE $1`
    await t.pool.query(
      `DELETE FROM teams WHERE id IN (SELECT team_id FROM team_members WHERE user_id IN (${ours}))`,
      [domain],
    )
    await t.pool.query(`DELETE FROM approvals WHERE subject_id IN (${ours})`, [domain])
    for (const table of ['tos_acceptances', 'employee_contracts']) {
      await t.pool.query(`DELETE FROM ${table} WHERE user_id IN (${ours})`, [domain])
    }
    await t.pool.query(`DELETE FROM users WHERE email LIKE $1`, [domain])
  }

  beforeAll(async () => {
    process.env['THROTTLE_RELAXED'] = 'true'
    process.env['THROTTLER_LIMIT'] = '100000'
    t = await bootManagerDenyApp(NS)
    await cleanup()
    for (const u of extra) {
      await t.pool.query(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`,
        [u.id, u.email, `K write ${u.role}`, u.role],
      )
    }
    await t.pool.query(
      `INSERT INTO users (id, email, display_name, role, created_by_id)
       VALUES ($1, $2, 'K write mgr senior', 'SENIOR'::role, $3)`,
      [MGR_SENIOR, `mgr-senior${DOMAIN}`, t.manager.id],
    )
    await t.signContracts(EXTRA_IDS)
    dropTos = await ensureActiveTos(t)
    await t.pool.query(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, v.id FROM unnest($1::uuid[]) AS u, tos_versions v WHERE v.is_active
       ON CONFLICT DO NOTHING`,
      [EXTRA_IDS],
    )
    sessions.set('ADMIN', t.admin)
    sessions.set('MANAGER', t.manager)
    for (const s of extra) sessions.set(s.role, s)
  }, 300_000)

  afterAll(async () => {
    if (t) {
      await cleanup()
      await dropTos()
      await t.close()
    }
    delete process.env['THROTTLE_RELAXED']
    delete process.env['THROTTLER_LIMIT']
  })

  it('POST /users: ADMIN, HR and MANAGER get their own read of the new user', async () => {
    const key = 'UsersController.createUser'
    const admin = await expectProfileWrite(
      key,
      'ADMIN',
      'POST',
      '/api/users',
      userBody('admin-junior', 'JUNIOR', { ...paidBody, ...usdt }),
      idOf,
    )
    created['adminJunior'] = idOf(admin)
    const hr = await expectProfileWrite(
      key,
      'HR',
      'POST',
      '/api/users',
      userBody('hr-senior', 'SENIOR', {
        teamMode: 'CREATE_NEW',
        hrIds: [who('HR').id],
        technicalRoles: SENIOR_TECHNICAL_ROLES,
      }),
      idOf,
    )
    created['hrSenior'] = idOf(hr)
    const mgrHr = await expectProfileWrite(
      key,
      'MANAGER',
      'POST',
      '/api/users',
      userBody('mgr-hr', 'HR', paidBody),
      idOf,
    )
    created['mgrHr'] = idOf(mgrHr)
    const mgrJunior = await expectProfileWrite(
      key,
      'MANAGER',
      'POST',
      '/api/users',
      userBody('mgr-junior', 'JUNIOR', paidBody),
      idOf,
    )
    created['mgrJunior'] = idOf(mgrJunior)
  })

  it('POST /users/drops: ADMIN and MANAGER get { user, teamId }, teamId is the new drop team', async () => {
    const cases: [Role, Record<string, unknown>][] = [
      ['ADMIN', { ...usdt, hrIds: [who('HR').id] }],
      ['MANAGER', { hrIds: [created['mgrHr']] }],
    ]
    for (const [role, more] of cases) {
      const res = await send(role, 'POST', '/api/users/drops', {
        email: `drop-${role.toLowerCase()}${DOMAIN}`,
        displayName: `K write drop ${role}`,
        legalFullName: LEGAL,
        ...more,
      })
      expect(res.status, show(res)).toBe(201)
      expect(keysOf(obj(res.body)), 'createDropResponseSchema keys').toEqual(DROP_KEYS)
      const { user, teamId } = obj(res.body) as { user: { id: string }; teamId: string }
      const { rows } = await t.pool.query<{ team_id: string }>(
        `SELECT tm.team_id FROM team_members tm JOIN teams tt ON tt.id = tm.team_id
         WHERE tm.user_id = $1 AND tt.type = 'DROP'`,
        [user.id],
      )
      expect(rows.map((r) => r.team_id)).toEqual([teamId])
      const read = await send(role, 'GET', `/api/users/${user.id}`)
      expect(read.status, show(read)).toBe(200)
      expectProfile({ status: res.status, body: user }, obj(read.body)['user'])
      record('UsersController.createDrop', role)
    }
  })

  it('PATCH /users/me and /users/me/requisites: every role gets its own read', async () => {
    for (const role of ROLES) {
      await expectProfileWrite(
        'UsersController.updateMe',
        role,
        'PATCH',
        '/api/users/me',
        { displayName: `K write me ${role}` },
        'me',
      )
      await expectProfileWrite(
        'UsersController.updateMeRequisites',
        role,
        'PATCH',
        '/api/users/me/requisites',
        usdt,
        'me',
      )
    }
  })

  it('PATCH /users/:id, role, salary and note: ADMIN and MANAGER get their own read', async () => {
    const targets: [Role, string][] = [
      ['ADMIN', created['adminJunior']!],
      ['MANAGER', created['mgrHr']!],
    ]
    for (const [role, id] of targets) {
      const at = () => id
      await expectProfileWrite(
        'UsersController.updateUser',
        role,
        'PATCH',
        `/api/users/${id}`,
        { displayName: `K write edited ${role}` },
        at,
      )
      await expectProfileWrite(
        'UsersController.changeSalary',
        role,
        'PATCH',
        `/api/users/${id}/salary`,
        { monthlySalary: 950 },
        at,
      )
      await expectProfileWrite(
        'UsersController.setNote',
        role,
        'PATCH',
        `/api/users/${id}/note`,
        { note: `K note ${role}` },
        at,
      )
    }
    await expectProfileWrite(
      'UsersController.changeRole',
      'ADMIN',
      'PATCH',
      `/api/users/${created['adminJunior']}/role`,
      { role: 'HR' },
      () => created['adminJunior']!,
    )
    await expectProfileWrite(
      'UsersController.changeRole',
      'MANAGER',
      'PATCH',
      `/api/users/${created['mgrJunior']}/role`,
      { role: 'HR' },
      () => created['mgrJunior']!,
    )
  })

  it('PATCH /users/:id/requisites, DELETE /users/:id and unarchive: ADMIN gets his read', async () => {
    const id = created['adminJunior']!
    await expectProfileWrite(
      'UsersController.changeRequisites',
      'ADMIN',
      'PATCH',
      `/api/users/${id}/requisites`,
      usdt,
      () => id,
    )
    await expectProfileWrite(
      'UsersController.archiveUser',
      'ADMIN',
      'DELETE',
      `/api/users/${id}`,
      undefined,
      () => id,
    )
    await expectProfileWrite(
      'UsersController.unarchiveUser',
      'ADMIN',
      'POST',
      `/api/users/${id}/unarchive`,
      undefined,
      () => id,
    )
  })

  it('DELETE /users/:id: a MANAGER gets the id and the archive date only', async () => {
    const id = created['mgrJunior']!
    const res = await send('MANAGER', 'DELETE', `/api/users/${id}`)
    expect(res.status, show(res)).toBe(200)
    expect(keysOf(obj(res.body))).toEqual(['archivedAt', 'id'])
    expect(obj(res.body)['id']).toBe(id)
    record('UsersController.archiveUser', 'MANAGER')
  })

  it('senior-share approve, reject (SENIOR) and cancel (ADMIN, MANAGER) answer the read view', async () => {
    const senior = who('SENIOR').id
    // [route, proposer, target, caller, action, body]
    const steps: [string, Role, string, Role, string, unknown][] = [
      ['UsersController.approveSeniorShareChange', 'ADMIN', senior, 'SENIOR', 'approve', undefined],
      [
        'UsersController.rejectSeniorShareChange',
        'ADMIN',
        senior,
        'SENIOR',
        'reject',
        { reason: 'K reject' },
      ],
      ['UsersController.cancelSeniorShareChange', 'ADMIN', senior, 'ADMIN', 'cancel', undefined],
      [
        'UsersController.cancelSeniorShareChange',
        'MANAGER',
        MGR_SENIOR,
        'MANAGER',
        'cancel',
        undefined,
      ],
    ]
    let percent = 31
    for (const [key, proposer, target, role, action, body] of steps) {
      const proposed = await send(proposer, 'PATCH', `/api/users/${target}/salary`, {
        seniorSharePercent: percent++,
      })
      expect(proposed.status, show(proposed)).toBe(200)
      const res = await send(role, 'POST', `/api/users/${target}/senior-share/${action}`, body)
      expect(res.status, show(res)).toBeLessThan(300)
      expect(keysOf(obj(res.body)), 'userWithPermissionsResponseSchema keys').toEqual(VIEW_KEYS)
      const userKeys = Object.keys(obj(obj(res.body)['user']))
      expect(
        userKeys.filter((k) => !PROFILE_KEYS.includes(k)),
        'keys outside userProfileSchema',
      ).toEqual([])
      expect(
        PROFILE_REQUIRED.filter((k) => !userKeys.includes(k)),
        'required keys missing',
      ).toEqual([])
      const read = await send(role, 'GET', `/api/users/${target}`)
      expect(read.status, show(read)).toBe(200)
      const readBody = obj(read.body)
      expect(res.body).toEqual({ ...readBody, user: withoutUpdatedAt(readBody['user']) })
      record(key, role)
    }
  })

  it('PATCH /users/:id/role: the save stands and its row is recorded when the follow-up read fails', async () => {
    // The app runs the compiled build, so the provider token is the compiled class.
    const { UsersService: ServiceToken } = requireCompiled<{
      UsersService: abstract new (...a: never[]) => object
    }>('users/users.service')
    const service = t.get(ServiceToken) as { buildProfileView: () => Promise<unknown> }
    const id = nsId(NS, 0x30)
    await t.pool.query(
      `INSERT INTO users (id, email, display_name, role, monthly_salary, salary_currency)
       VALUES ($1, $2, 'K write view', 'JUNIOR', 900, 'USD')`,
      [id, `view${DOMAIN}`],
    )

    const read = vi.spyOn(service, 'buildProfileView').mockRejectedValueOnce(new Error('read down'))
    const res = await send('ADMIN', 'PATCH', `/api/users/${id}/role`, { role: 'HR' })
    expect(res.status, show(res)).toBe(500)
    expect(read).toHaveBeenCalledTimes(1)
    read.mockRestore()

    expect(obj(res.body)['code']).toBe('USER_SAVED_VIEW_UNAVAILABLE')
    expect(JSON.stringify(res.body)).not.toContain(id)
    const user = await t.pool.query(`SELECT role FROM users WHERE id = $1`, [id])
    expect(user.rows).toEqual([{ role: 'HR' }])
    const audit = await t.pool.query(
      `SELECT actor_id, action, changes FROM user_audit_log WHERE target_id = $1`,
      [id],
    )
    expect(audit.rows).toEqual([
      {
        actor_id: who('ADMIN').id,
        action: 'role_change',
        changes: { role: { before: 'JUNIOR', after: 'HR' } },
      },
    ])
  })

  it('PATCH /users/:id/role: the answer stands and the row says so when the read of the new state fails', async () => {
    const { UsersService: ServiceToken } = requireCompiled<{
      UsersService: abstract new (...a: never[]) => object
    }>('users/users.service')
    const service = t.get(ServiceToken) as {
      buildProfileView: (...a: unknown[]) => Promise<unknown>
      findById: (id: string) => Promise<unknown>
    }
    const id = nsId(NS, 0x31)
    await t.pool.query(
      `INSERT INTO users (id, email, display_name, role, monthly_salary, salary_currency)
       VALUES ($1, $2, 'K write state', 'JUNIOR', 900, 'USD')`,
      [id, `state${DOMAIN}`],
    )

    // Once the answer is built, the next `findById` is the interceptor's read of the new state.
    const build = service.buildProfileView.bind(service)
    const find = vi.spyOn(service, 'findById')
    const view = vi.spyOn(service, 'buildProfileView').mockImplementationOnce(async (...args) => {
      const built = await build(...args)
      find.mockRejectedValueOnce(new Error('read down'))
      return built
    })
    const res = await send('ADMIN', 'PATCH', `/api/users/${id}/role`, { role: 'HR' })
    view.mockRestore()
    find.mockRestore()

    expect(res.status, show(res)).toBe(200)
    expect(obj(res.body)['role']).toBe('HR')
    const user = await t.pool.query(`SELECT role FROM users WHERE id = $1`, [id])
    expect(user.rows).toEqual([{ role: 'HR' }])
    const audit = await t.pool.query(
      `SELECT actor_id, action, changes FROM user_audit_log WHERE target_id = $1`,
      [id],
    )
    expect(audit.rows).toEqual([
      {
        actor_id: who('ADMIN').id,
        action: 'role_change',
        changes: { __afterUnread: { before: null, after: true } },
      },
    ])
  })

  it('every listed user write was driven by every role allowed to call it', () => {
    const pin = readRolesPin()
    const expected = Object.fromEntries(
      Object.keys(USER_WRITE_RESPONSES).map((key) => [
        key,
        [...(UNPINNED_ROLES[key] ?? pin[key]?.split(',') ?? [])].sort(),
      ]),
    )
    const actual = Object.fromEntries(
      Object.keys(USER_WRITE_RESPONSES).map((key) => [key, [...(covered.get(key) ?? [])].sort()]),
    )
    expect(Object.values(expected).every((roles) => roles.length > 0)).toBe(true)
    expect(actual).toEqual(expected)
  })
})
