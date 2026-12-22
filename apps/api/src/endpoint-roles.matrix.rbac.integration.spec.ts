/**
 * Audit hardening §D (D4): every `@Roles` list is proven by a real refusal over HTTP.
 *
 * The compiled `AppModule` boots on a scratch DB with one onboarded user per role. For every handler
 * in the reviewed pin (`endpoint-roles.pin.json`, kept equal to the code by
 * `endpoint-access.decisions.unit.spec.ts`), each role calls each of its routes:
 *  - a role outside the pinned list must get 403 `FORBIDDEN_INSUFFICIENT_ROLE` (only `RolesGuard`
 *    can answer it here, see below);
 *  - a role inside the list must pass every guard.
 *
 * A global interceptor answers 418 `ROLES_MATRIX_PROBE_REACHED` the moment a request has passed
 * every guard, naming the handler it reached. Interceptors run after guards and before pipes and the
 * handler, so no handler runs: no writes, no outbound calls, no valid bodies needed, and a 403 with
 * that code cannot come from a service check. A widened `@Roles` turns the widened role's 403 into
 * the probe answer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ROLES, type Role } from '@crm/shared'
import { hasDatabaseUrl } from './test/require-real-db'
import { requireCompiled, requireFromApi } from './test/__test-helpers__/compiled-api'
import { collectHandlers, readRolesPin, roleLists } from './test/__test-helpers__/app-handlers'
import {
  ABSENT_ID,
  bootManagerDenyApp,
  ensureActiveTos,
  nsId,
  type HttpResult,
  type ManagerDenyApp,
  type RouteInfo,
  type Session,
} from './test/__test-helpers__/manager-deny-app'

const NS = 'e0d40001-0d04'
const PROBE_CODE = 'ROLES_MATRIX_PROBE_REACHED'
const PROBE_STATUS = 418
const DENIED_CODE = 'FORBIDDEN_INSUFFICIENT_ROLE'
// No @Roles (an ACCESS_EXCEPTIONS entry), and /api/notifications is not an OnboardingGuard bypass path,
// so reaching its probe means the session passed JwtAuthGuard, OnboardingGuard and RolesGuard.
const ONBOARDED_ANY_ROLE_HANDLER = 'NotificationsController.list'

// ADMIN and MANAGER come seeded by the harness; these are the other roles.
const EXTRA_ROLES = ['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const
const extra: Session[] = EXTRA_ROLES.map((role, i) => ({
  id: nsId(NS, 0x10 + i),
  email: `${role.toLowerCase()}-${NS}@roles-matrix.spec`,
  role,
}))
const EXTRA_IDS = extra.map((s) => s.id)

const pin = readRolesPin()

const body = (res: HttpResult) =>
  typeof res.body === 'object' && res.body !== null ? res.body : {}
const codeOf = (res: HttpResult) => String((body(res) as { code?: unknown }).code ?? '')
const reachedOf = (res: HttpResult) => String((body(res) as { handler?: unknown }).handler ?? '')
const show = (res: HttpResult) => `${res.status} ${JSON.stringify(res.body).slice(0, 200)}`

describe.skipIf(!hasDatabaseUrl())('endpoint role matrix over HTTP (audit §D4)', () => {
  let app: ManagerDenyApp
  let dropTos = async (): Promise<void> => {}
  const sessions = new Map<Role, Session>()

  const cleanup = async () => {
    await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [EXTRA_IDS])
    await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [
      EXTRA_IDS,
    ])
    await app.pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [EXTRA_IDS])
  }

  const urlOf = (r: RouteInfo) => r.path.replace(/:([A-Za-z]+)/g, ABSENT_ID)
  const call = (who: Session, r: RouteInfo) =>
    app.call(who, r.method, urlOf(r), r.method === 'GET' || r.method === 'DELETE' ? undefined : {})
  const routesOf = (key: string) => app.routes.filter((r) => `${r.controller}.${r.handler}` === key)

  beforeAll(async () => {
    // The global throttler would answer 429 long before the matrix ends (same switch as the
    // other HTTP RBAC specs); both are read when the compiled AppModule is first required.
    process.env['THROTTLE_RELAXED'] = 'true'
    process.env['THROTTLER_LIMIT'] = '100000'
    const { HttpException } = requireFromApi<{
      HttpException: new (response: object, status: number) => Error
    }>('@nestjs/common')
    type Ctx = { getClass(): { name: string }; getHandler(): { name: string } }
    app = await bootManagerDenyApp(NS, {
      beforeInit: (nest) =>
        nest.useGlobalInterceptors({
          intercept(ctx: Ctx) {
            const handler = `${ctx.getClass().name}.${ctx.getHandler().name}`
            throw new HttpException({ code: PROBE_CODE, handler }, PROBE_STATUS)
          },
        } as never),
    })
    await cleanup()
    for (const u of extra) {
      await app.pool.query(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`,
        [u.id, u.email, `Roles matrix ${u.role}`, u.role],
      )
    }
    // Onboarded, so OnboardingGuard never answers first: a SIGNED contract, and the active ToS.
    await app.signContracts(EXTRA_IDS)
    dropTos = await ensureActiveTos(app)
    await app.pool.query(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, v.id FROM unnest($1::uuid[]) AS u, tos_versions v WHERE v.is_active
       ON CONFLICT DO NOTHING`,
      [EXTRA_IDS],
    )
    sessions.set('ADMIN', app.admin)
    sessions.set('MANAGER', app.manager)
    for (const s of extra) sessions.set(s.role, s)
  }, 300_000)

  afterAll(async () => {
    if (app) {
      await cleanup()
      await dropTos()
      await app.close()
    }
    delete process.env['THROTTLE_RELAXED']
    delete process.env['THROTTLER_LIMIT']
  })

  it('the booted app serves every pinned handler, and the pin matches the compiled code', () => {
    const { AppModule } = requireCompiled<{ AppModule: unknown }>('app.module')
    const { RolesGuard } = requireCompiled<{ RolesGuard: unknown }>('common/guards/roles.guard')
    expect(roleLists(collectHandlers(AppModule), RolesGuard)).toEqual(pin)
    const unserved = Object.keys(pin).filter((key) => routesOf(key).length === 0)
    expect(unserved).toEqual([])
    expect(Object.keys(pin).length).toBeGreaterThan(0)
  })

  it('every role is onboarded and passes the guards on a route open to it', async () => {
    const failures: string[] = []
    for (const role of ROLES) {
      // A role that no @Roles list names (JUNIOR) is proven on a handler without @Roles instead.
      const key =
        Object.keys(pin).find((k) => pin[k]!.split(',').includes(role)) ??
        ONBOARDED_ANY_ROLE_HANDLER
      const route = routesOf(key)[0]
      if (!route) {
        failures.push(`${role}: ${key} is not served`)
        continue
      }
      const res = await call(sessions.get(role)!, route)
      if (res.status !== PROBE_STATUS || codeOf(res) !== PROBE_CODE)
        failures.push(`${role} on ${key}: ${show(res)}`)
    }
    expect(failures).toEqual([])
  })

  it.each(Object.keys(pin))('%s: RolesGuard admits exactly its pinned roles', async (key) => {
    const allowed = new Set(pin[key]!.split(','))
    const routes = routesOf(key)
    expect(routes.length).toBeGreaterThan(0)
    const failures: string[] = []
    for (const r of routes) {
      for (const role of ROLES) {
        const res = await call(sessions.get(role)!, r)
        const at = `${role} ${r.method} ${r.path}`
        if (allowed.has(role)) {
          if (res.status !== PROBE_STATUS || codeOf(res) !== PROBE_CODE)
            failures.push(`${at}: allowed role was stopped by a guard: ${show(res)}`)
          else if (reachedOf(res) !== key)
            failures.push(`${at}: routed to ${reachedOf(res)}, not ${key}`)
        } else if (res.status !== 403 || codeOf(res) !== DENIED_CODE) {
          failures.push(`${at}: expected 403 ${DENIED_CODE} from RolesGuard, got ${show(res)}`)
        }
      }
    }
    expect(failures).toEqual([])
  })
})
