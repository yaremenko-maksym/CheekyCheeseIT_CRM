/**
 * Audit hardening §D (D4): every `@Roles` list is proven by a real refusal over HTTP.
 *
 * The compiled `AppModule` boots on a scratch DB with an onboarded session for every role in
 * `ROLES`. For every handler in the reviewed pin (`endpoint-roles.pin.json`, which must equal the
 * compiled code), each role calls each of its routes:
 *  - a role outside the pinned list must get 403 `FORBIDDEN_INSUFFICIENT_ROLE` (only `RolesGuard`
 *    can answer it here, see below);
 *  - a role inside the list must pass every guard.
 *
 * A global interceptor answers 418 `ROLES_MATRIX_PROBE_REACHED` the moment a request has passed
 * every guard, naming the handler it reached. Interceptors run after guards and before pipes and the
 * handler, so no handler runs: no writes, no outbound calls, no valid bodies needed, and a 403 with
 * that code cannot come from a service check. A widened `@Roles` turns the widened role's 403 into
 * the probe answer.
 *
 * The decisions spec and this matrix see only the handlers the metadata walker finds, so the first
 * case checks the walker against the route table Fastify really serves, in both directions.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ROLES, type Role } from '@crm/shared'
import { hasDatabaseUrl } from './test/require-real-db'
import { requireCompiled, requireFromApi } from './test/__test-helpers__/compiled-api'
import {
  collectHandlers,
  httpRoutesOf,
  readRolesPin,
  roleLists,
  ROLES_PIN_UPDATE_COMMAND,
} from './test/__test-helpers__/app-handlers'
import {
  bootManagerDenyApp,
  ensureActiveTos,
  errorCode,
  fillParams,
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

/**
 * Routes the app serves that no controller handler declares, `METHOD /path` -> why. A HEAD twin
 * of a served GET (Fastify's `exposeHeadRoutes`) belongs to that GET's handler and is not listed.
 */
const NON_HANDLER_ROUTES: Record<string, string> = {}

// ADMIN and MANAGER come seeded by the harness; these are the other roles.
const EXTRA_ROLES = ROLES.filter((r) => r !== 'ADMIN' && r !== 'MANAGER')
const extra: Session[] = EXTRA_ROLES.map((role, i) => ({
  id: nsId(NS, 0x10 + i),
  email: `${role.toLowerCase()}-${NS}@roles-matrix.spec`,
  role,
}))
const EXTRA_IDS = extra.map((s) => s.id)

const pin = readRolesPin()

const reachedOf = (res: HttpResult) =>
  typeof res.body === 'object' && res.body !== null && 'handler' in res.body
    ? String(res.body.handler)
    : ''
const show = (res: HttpResult) => `${res.status} ${JSON.stringify(res.body).slice(0, 200)}`
const isProbe = (res: HttpResult) =>
  res.status === PROBE_STATUS && errorCode(res.body) === PROBE_CODE

describe.skipIf(!hasDatabaseUrl())('endpoint role matrix over HTTP (audit §D4)', () => {
  let app: ManagerDenyApp
  let dropTos = async (): Promise<void> => {}
  const sessions = new Map<Role, Session>()
  /** `METHOD /path` of every route Fastify registered, read by its own `onRoute` hook. */
  const served: string[] = []
  const routesByKey = new Map<string, RouteInfo[]>()

  const cleanup = async () => {
    await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [EXTRA_IDS])
    await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [
      EXTRA_IDS,
    ])
    await app.pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [EXTRA_IDS])
  }
  const call = (role: Role, r: RouteInfo) =>
    app.call(
      sessions.get(role)!,
      r.method,
      fillParams(r.path),
      r.method === 'GET' || r.method === 'DELETE' ? undefined : {},
    )
  const routesOf = (key: string) => routesByKey.get(key) ?? []

  beforeAll(async () => {
    // The global throttler would answer 429 long before the matrix ends (same switch as the
    // other HTTP RBAC specs); both are read when the compiled AppModule is first required.
    process.env['THROTTLE_RELAXED'] = 'true'
    process.env['THROTTLER_LIMIT'] = '100000'
    const { HttpException } = requireFromApi<{
      HttpException: new (response: object, status: number) => Error
    }>('@nestjs/common')
    type Ctx = { getClass(): { name: string }; getHandler(): { name: string } }
    type RouteOptions = { method: string | string[]; url: string }
    app = await bootManagerDenyApp(NS, {
      beforeInit: (nest) => {
        // Routes are registered during `init()`, after this hook is in place.
        nest
          .getHttpAdapter()
          .getInstance()
          .addHook('onRoute', (r: RouteOptions) => {
            for (const m of [r.method].flat()) served.push(`${m} ${r.url}`)
          })
        nest.useGlobalInterceptors({
          intercept(ctx: Ctx) {
            const handler = `${ctx.getClass().name}.${ctx.getHandler().name}`
            throw new HttpException({ code: PROBE_CODE, handler }, PROBE_STATUS)
          },
        } as never)
      },
    })
    for (const r of app.routes) {
      const key = `${r.controller}.${r.handler}`
      routesByKey.set(key, [...routesOf(key), r])
    }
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

  it('the metadata walker sees exactly the routes the booted app serves', () => {
    const { AppModule } = requireCompiled<{ AppModule: unknown }>('app.module')
    const walked = new Set(
      collectHandlers(AppModule).flatMap((h) =>
        httpRoutesOf(h).map((r) => `${r.method} ${r.path}`),
      ),
    )
    const servedSet = new Set(served)
    const isHeadTwin = (k: string) => k.startsWith('HEAD ') && servedSet.has(`GET ${k.slice(5)}`)
    const actual = [...servedSet].filter((k) => !isHeadTwin(k))
    expect(
      actual.length,
      'the onRoute hook saw no routes: the served table was not read',
    ).toBeGreaterThan(250)
    expect(
      actual.filter((k) => !walked.has(k) && !(k in NON_HANDLER_ROUTES)).sort(),
      'served by the app but invisible to collectHandlers, so neither the decisions spec nor this ' +
        'matrix covers it: make the walker find it, or add it to NON_HANDLER_ROUTES with a reason',
    ).toEqual([])
    expect(
      [...walked].filter((k) => !servedSet.has(k)).sort(),
      'walked from the module graph but not served by the booted app',
    ).toEqual([])
    expect(
      Object.keys(NON_HANDLER_ROUTES).filter((k) => !servedSet.has(k) || walked.has(k)),
      'stale NON_HANDLER_ROUTES entries: no longer served, or now a walked handler',
    ).toEqual([])
  })

  it('the booted app serves every pinned handler, and the pin matches the compiled code', () => {
    const { AppModule } = requireCompiled<{ AppModule: unknown }>('app.module')
    const { RolesGuard } = requireCompiled<{ RolesGuard: unknown }>('common/guards/roles.guard')
    expect(
      roleLists(collectHandlers(AppModule), RolesGuard),
      `the pin differs from the compiled code; rerun \`${ROLES_PIN_UPDATE_COMMAND}\``,
    ).toEqual(pin)
    expect(
      Object.keys(pin).filter((key) => routesOf(key).length === 0),
      'pinned handlers with no served route',
    ).toEqual([])
    expect(Object.keys(pin).length).toBeGreaterThan(0)
  })

  it('every role in ROLES has an onboarded session that passes the guards on a route open to it', async () => {
    expect(
      [...sessions.keys()].sort(),
      'seed a session for every role in ROLES (EXTRA_ROLES covers the ones the harness does not)',
    ).toEqual([...ROLES].sort())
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
      const res = await call(role, route)
      if (!isProbe(res))
        failures.push(`${role} on ${key}: expected the ${PROBE_STATUS} probe, got ${show(res)}`)
    }
    expect(failures, 'a role was stopped before the handler (auth or onboarding)').toEqual([])
  })

  it.each(Object.keys(pin))('%s: RolesGuard admits exactly its pinned roles', async (key) => {
    const allowed = new Set(pin[key]!.split(','))
    const routes = routesOf(key)
    expect(routes.length, `${key} has no served route`).toBeGreaterThan(0)
    const failures: string[] = []
    for (const r of routes) {
      for (const role of ROLES) {
        const res = await call(role, r)
        const at = `${role} ${r.method} ${r.path}`
        if (allowed.has(role)) {
          if (!isProbe(res))
            failures.push(`${at}: pinned role was stopped by a guard: ${show(res)}`)
          else if (reachedOf(res) !== key)
            failures.push(`${at}: routed to ${reachedOf(res)}, not ${key}`)
        } else if (res.status !== 403 || errorCode(res.body) !== DENIED_CODE) {
          failures.push(
            `${at}: role outside the pin must get 403 ${DENIED_CODE} from RolesGuard, got ${show(res)}`,
          )
        }
      }
    }
    expect(failures).toEqual([])
  })
})
