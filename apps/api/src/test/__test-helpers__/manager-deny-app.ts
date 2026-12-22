import 'reflect-metadata'
import { Test } from '@nestjs/testing'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import { Pool } from 'pg'
import type { Role } from '@crm/shared'
import { assertNotLiveDb } from '../assert-not-live-db'
import { ensureCompiledApi, requireCompiled, requireFromApi } from './compiled-api'

/**
 * The real `@crm/api` over HTTP for MANAGER default-deny specs (manager-role plan PR 2).
 *
 * Boots the COMPILED `AppModule` (every real controller, all three `APP_GUARD`s, the real
 * services) on a scratch DB and seeds two sessions:
 *   - MANAGER, ONBOARDED: the active ToS accepted, if one exists. A MANAGER needs no employee
 *     contract (owner decision 2026-12-09), so none is seeded, as in production. Without the
 *     acceptance `OnboardingGuard` answers `ONBOARDING_REQUIRED` on every route and a 403 would
 *     prove nothing about the handler. `expectDenied` refuses that body for the same reason.
 *   - ADMIN, the control: the same request must not be refused for him.
 *
 * The onboarded state is a fixture only. The real path (ToS only, no contract) is proved
 * by `onboarding/manager-onboarding.integration.spec.ts`.
 *
 * Each spec passes its own id namespace (`<8 hex>-<4 hex>`) so parallel spec files never share
 * rows. Seeded rows are removed in `close()`.
 */

export interface Session {
  id: string
  email: string
  /** Any role: specs build extra sessions (an HR teammate) beside the seeded MANAGER and ADMIN. */
  role: Role
}

export interface HttpResult {
  status: number
  body: unknown
}

export interface UploadFile {
  name: string
  mimeType: string
  content: Buffer
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface RouteInfo {
  controller: string
  handler: string
  method: HttpMethod
  /** Full path with the `/api` prefix and `:param` placeholders. */
  path: string
}

export interface ManagerDenyApp {
  manager: Session
  /** A second onboarded MANAGER: the PR 3 scope specs prove one never reaches the other's rows. */
  otherManager: Session
  admin: Session
  pool: Pool
  /** Every HTTP route the booted app serves (real controller metadata). */
  routes: RouteInfo[]
  call(who: Session, method: HttpMethod, url: string, body?: unknown): Promise<HttpResult>
  /** A multipart `POST` (an upload handler): the text fields, then one file part. */
  upload(
    who: Session,
    url: string,
    fields: Record<string, string>,
    file: UploadFile,
  ): Promise<HttpResult>
  /**
   * Onboards non-MANAGER users a spec creates (HR, SENIOR, JUNIOR...): a SIGNED employee contract
   * from a harness-owned inactive template. Their contracts are removed in `close()`.
   */
  signContracts(userIds: string[]): Promise<void>
  /** A provider of the booted app (e.g. to spy on what a route hands a service). */
  get<T>(type: abstract new (...args: never[]) => T): T
  close(): Promise<void>
}

/** `<namespace>-<suffix 12 hex>` — namespace is `xxxxxxxx-xxxx`. */
export const nsId = (ns: string, n: number) => `${ns}-4000-8000-${n.toString(16).padStart(12, '0')}`

export interface BootOptions {
  /** Runs on the app before `app.init()`, while global enhancers can still be bound. */
  beforeInit?: (app: NestFastifyApplication) => void
}

export async function bootManagerDenyApp(
  ns: string,
  options: BootOptions = {},
): Promise<ManagerDenyApp> {
  const url = process.env['DATABASE_URL']
  if (!url) throw new Error('bootManagerDenyApp needs DATABASE_URL (a scratch DB)')
  assertNotLiveDb(url, 'manager-deny-app')
  // ConfigModule validates on `require` of app.module — every var must exist first.
  process.env['GOOGLE_CLIENT_ID'] ||= 'test-google-client-id'
  process.env['GOOGLE_CLIENT_SECRET'] ||= 'test-google-client-secret'
  process.env['GOOGLE_CALLBACK_URL'] ||= 'http://localhost:3001/api/auth/google/callback'
  process.env['JWT_SECRET'] ||= 'manager-deny-app-jwt-secret-'.padEnd(40, 'x')
  process.env['SESSION_SECRET'] ||= 'manager-deny-app-session-secret'.padEnd(40, 'x')

  const pool = new Pool({ connectionString: url })
  const manager: Session = { id: nsId(ns, 1), email: `manager-${ns}@deny.spec`, role: 'MANAGER' }
  const admin: Session = { id: nsId(ns, 2), email: `admin-${ns}@deny.spec`, role: 'ADMIN' }
  const otherManager: Session = {
    id: nsId(ns, 0xfff0),
    email: `manager2-${ns}@deny.spec`,
    role: 'MANAGER',
  }
  const templateId = nsId(ns, 3)
  const sessionIds = [manager.id, otherManager.id, admin.id]
  await seedSessions(pool, [manager, otherManager], admin, templateId)

  await ensureCompiledApi()
  const { AppModule } = requireCompiled<{ AppModule: new () => object }>('app.module')
  const { ZodExceptionFilter } = requireCompiled<{ ZodExceptionFilter: new () => object }>(
    'zod-exception.filter',
  )
  const { JwtService } = requireFromApi<{
    JwtService: new (...a: never[]) => { sign(p: object): string }
  }>('@nestjs/jwt')

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter({ logger: false }),
  )
  await app.register(cookie, { secret: process.env['SESSION_SECRET'] })
  // same limits as main.ts: the upload handlers read the request as multipart
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } })
  app.useGlobalFilters(new ZodExceptionFilter() as never)
  app.setGlobalPrefix('api')
  options.beforeInit?.(app)
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  const jwt = app.get(JwtService, { strict: false })

  const { ModulesContainer } = requireFromApi<{ ModulesContainer: new () => object }>(
    '@nestjs/core',
  )
  const routes = collectRoutes(app.get(ModulesContainer) as Map<string, ModuleLike>)

  return {
    manager,
    otherManager,
    admin,
    pool,
    routes,
    async call(who, method, path, body) {
      const res = await app.inject({
        method,
        url: path,
        cookies: { jwt: jwt.sign({ id: who.id, email: who.email, role: who.role }) },
        ...(body === undefined ? {} : { payload: body as object }),
      })
      return toResult(res)
    },
    async upload(who, path, fields, file) {
      const boundary = `----manager-deny-${Date.now().toString(16)}`
      const part = (headers: string, value: Buffer | string) =>
        Buffer.concat([
          Buffer.from(`--${boundary}\r\n${headers}\r\n\r\n`),
          Buffer.from(value),
          Buffer.from('\r\n'),
        ])
      const payload = Buffer.concat([
        ...Object.entries(fields).map(([k, v]) =>
          part(`Content-Disposition: form-data; name="${k}"`, v),
        ),
        part(
          `Content-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mimeType}`,
          file.content,
        ),
        Buffer.from(`--${boundary}--\r\n`),
      ])
      const res = await app.inject({
        method: 'POST',
        url: path,
        cookies: { jwt: jwt.sign({ id: who.id, email: who.email, role: who.role }) },
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload,
      })
      return toResult(res)
    },
    async signContracts(userIds) {
      await pool.query(
        `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
         SELECT u, $2, 'deny spec', 'SIGNED', $3 FROM unnest($1::uuid[]) AS u`,
        [userIds, templateId, admin.id],
      )
    },
    get: (type) => app.get(type, { strict: false }),
    async close() {
      await app.close()
      await cleanupSessions(pool, sessionIds, templateId)
      await pool.end()
    },
  }
}

async function seedSessions(pool: Pool, managers: Session[], admin: Session, templateId: string) {
  await cleanupSessions(pool, [...managers.map((m) => m.id), admin.id], templateId)
  for (const u of [admin, ...managers]) {
    await pool.query(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`,
      [u.id, u.email, `Deny spec ${u.role}`, u.role],
    )
  }
  // Source of `signContracts` rows, never of a MANAGER's. Version far above any real one:
  // (target_role, version) is unique.
  await pool.query(
    `INSERT INTO contract_templates (id, target_role, version, body_markdown, is_active, created_by_user_id)
     VALUES ($1, 'SENIOR', 900000 + (random() * 99999)::int, 'deny spec', false, $2)`,
    [templateId, admin.id],
  )
  for (const manager of managers) {
    await pool.query(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [manager.id],
    )
  }
}

async function cleanupSessions(pool: Pool, ids: string[], templateId: string) {
  await pool.query(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [ids])
  await pool.query(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [ids])
  await pool.query(`DELETE FROM employee_contracts WHERE source_template_id = $1`, [templateId])
  await pool.query(`DELETE FROM contract_templates WHERE id = $1`, [templateId])
  await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids])
}

/**
 * A case that un-onboards a MANAGER by deleting his ToS acceptance only proves something when an
 * active ToS exists and he had accepted it. Makes both true: inserts a spec-owned active ToS when
 * the DB has none and has both seeded MANAGERs accept it. Returns the undo for that insert.
 */
export async function ensureActiveTos(app: ManagerDenyApp): Promise<() => Promise<void>> {
  const active = await app.pool.query(`SELECT 1 FROM tos_versions WHERE is_active`)
  if (active.rowCount !== 0) return async () => {}
  const inserted = await app.pool.query<{ id: string }>(
    `INSERT INTO tos_versions (version, body_markdown, is_active, created_by_user_id)
     VALUES (900000 + (random() * 99999)::int, 'manager deny spec ToS', true, $1)
     RETURNING id`,
    [app.admin.id],
  )
  const tosId = inserted.rows[0]!.id
  await app.pool.query(
    `INSERT INTO tos_acceptances (user_id, tos_version_id)
     SELECT u, $2 FROM unnest($1::uuid[]) AS u ON CONFLICT DO NOTHING`,
    [[app.manager.id, app.otherManager.id], tosId],
  )
  return async () => {
    await app.pool.query(`DELETE FROM tos_acceptances WHERE tos_version_id = $1`, [tosId])
    await app.pool.query(`DELETE FROM tos_versions WHERE id = $1`, [tosId])
  }
}

const isOnboardingBlock = (body: unknown) =>
  JSON.stringify(body ?? '').includes('ONBOARDING_REQUIRED')

const errorCode = (body: unknown): string =>
  typeof body === 'object' && body !== null && 'code' in body ? String(body.code) : ''

function toResult(res: { statusCode: number; body: string }): HttpResult {
  let parsed: unknown = res.body
  try {
    parsed = JSON.parse(res.body)
  } catch {
    // non-JSON body (PDF, empty) — keep the raw string
  }
  return { status: res.statusCode, body: parsed }
}

/** 403 from the handler's own gate — never the onboarding block. */
export function deniedReason(res: HttpResult): string | null {
  if (res.status !== 403) return `expected 403, got ${res.status}: ${JSON.stringify(res.body)}`
  if (isOnboardingBlock(res.body)) return 'refused by OnboardingGuard, not by the handler'
  return null
}

/**
 * The ADMIN control reached the handler AND the row exists: a 2xx, or exactly `expected` when the
 * route answers ADMIN with another code on purpose. Accepting any status but 401 / 403 / 5xx proved
 * nothing: an ADMIN 404 or 400 does not show that the row the MANAGER was refused is there.
 */
export function reachedReason(res: HttpResult, expected?: number): string | null {
  const ok =
    expected === undefined ? res.status >= 200 && res.status < 300 : res.status === expected
  if (ok) return null
  return `ADMIN control expected ${expected ?? '2xx'}, got ${res.status}: ${JSON.stringify(res.body)}`
}

interface ModuleLike {
  controllers: Map<unknown, { metatype: unknown }>
}

// @nestjs/common RequestMethod enum order
const METHODS: Record<number, HttpMethod | undefined> = {
  0: 'GET',
  1: 'POST',
  2: 'PUT',
  3: 'DELETE',
  4: 'PATCH',
}

const joinPath = (...parts: string[]) =>
  '/' +
  parts
    .flatMap((p) => p.split('/'))
    .filter((p) => p !== '')
    .join('/')

function collectRoutes(modules: Map<string, ModuleLike>): RouteInfo[] {
  const out: RouteInfo[] = []
  const seen = new Set<unknown>()
  for (const mod of modules.values()) {
    for (const { metatype } of mod.controllers.values()) {
      if (typeof metatype !== 'function' || seen.has(metatype)) continue
      seen.add(metatype)
      const ctrl = metatype as { name: string; prototype: Record<string, unknown> }
      const base = Reflect.getMetadata('path', ctrl) as string | string[] | undefined
      for (const handler of Object.getOwnPropertyNames(ctrl.prototype)) {
        const fn = ctrl.prototype[handler]
        if (handler === 'constructor' || typeof fn !== 'function') continue
        const sub = Reflect.getMetadata('path', fn) as string | string[] | undefined
        const method = METHODS[Reflect.getMetadata('method', fn) as number]
        if (sub === undefined || method === undefined) continue
        for (const b of [base ?? ''].flat())
          for (const s of [sub].flat())
            out.push({ controller: ctrl.name, handler, method, path: joinPath('api', b, s) })
      }
    }
  }
  return out
}

/** A fixed id no row holds — fills every `:param` in a swept route. */
export const ABSENT_ID = '00000000-0000-4000-8000-00000000dead'

export interface SweepOptions {
  /** `Controller.handler` -> why the spec proves it separately (seeded rows, self grant). */
  except?: Readonly<Record<string, string>>
  /** `Controller.handler` -> a body that passes the handler's Zod parse (default `{}`). */
  bodies?: Readonly<Record<string, unknown>>
  /** `:param` name -> a seeded id (default `ABSENT_ID`), so a row lookup cannot 404 first. */
  params?: Readonly<Record<string, string>>
  /**
   * 404 codes the module answers a caller with no access to an EXISTING row (it hides the row
   * instead of a 403). Such a 404 counts as a refusal only if the ADMIN control, replaying the
   * SAME request (method, url, body), does not get the same 404 and is not refused by a gate.
   */
  hidingCodes?: readonly string[]
  /** `Controller.handler` -> the status its ADMIN replay must get when it is not a 2xx. */
  adminExpect?: Readonly<Record<string, number>>
  /**
   * Called once after every MANAGER call and before any ADMIN replay: the spec asserts here that
   * the MANAGER changed nothing (the replays may write, so a later check would prove nothing).
   */
  afterManager?: () => Promise<void>
  /** Restores the seeded rows before each ADMIN replay and once after the last. Required when a
   * hiding 404 is seen. */
  reseed?: () => Promise<void>
}

/**
 * Calls every route of `controllers` as the MANAGER and expects the handler's own 403 —
 * except the handlers in `except`, which the spec proves with seeded rows instead. Returns the
 * swept routes and the failures, so a new handler on a swept controller is covered (and must
 * pass) without editing the spec.
 */
export async function sweepManagerDeny(
  app: ManagerDenyApp,
  controllers: readonly string[],
  {
    except = {},
    bodies = {},
    params = {},
    hidingCodes = [],
    adminExpect = {},
    afterManager,
    reseed,
  }: SweepOptions = {},
): Promise<{ swept: string[]; failures: string[]; unknownKeys: string[]; hidden: string[] }> {
  const routes = app.routes.filter((r) => controllers.includes(r.controller))
  const keys = new Set(routes.map((r) => `${r.controller}.${r.handler}`))
  const swept: string[] = []
  const failures: string[] = []
  const hidden: Array<{
    key: string
    method: HttpMethod
    url: string
    body: unknown
    code: string
  }> = []
  for (const r of routes) {
    const key = `${r.controller}.${r.handler}`
    if (key in except) continue
    const url = r.path.replace(/:([A-Za-z]+)/g, (_, name: string) => params[name] ?? ABSENT_ID)
    const body = r.method === 'GET' ? undefined : key in bodies ? bodies[key] : {}
    const res = await app.call(app.manager, r.method, url, body)
    swept.push(`${r.method} ${r.path}`)
    const code = errorCode(res.body)
    const isHidden = res.status === 404 && hidingCodes.includes(code)
    if (isHidden) hidden.push({ key, method: r.method, url, body, code })
    const why = isHidden ? null : deniedReason(res)
    if (why) failures.push(`${key} ${r.method} ${r.path}: ${why}`)
  }
  await afterManager?.()
  if (hidden.length > 0 && reseed === undefined)
    failures.push(`hiding 404 on ${hidden.length} route(s) but no reseed for the ADMIN control`)
  if (reseed !== undefined && hidden.length > 0) {
    for (const h of hidden) {
      await reseed()
      const res = await app.call(app.admin, h.method, h.url, h.body)
      const why =
        res.status === 404 && errorCode(res.body) === h.code
          ? `ADMIN got the same 404 ${h.code}: the row is missing, not hidden`
          : reachedReason(res, adminExpect[h.key])
      if (why) failures.push(`${h.key} ${h.method} ${h.url} (ADMIN control): ${why}`)
    }
    await reseed()
  }
  const unknownKeys = [
    ...Object.keys(except),
    ...Object.keys(bodies),
    ...Object.keys(adminExpect),
  ].filter((k) => !keys.has(k))
  return { swept, failures, unknownKeys, hidden: hidden.map((h) => h.key) }
}
