import 'reflect-metadata'
import { Test } from '@nestjs/testing'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import cookie from '@fastify/cookie'
import { Pool } from 'pg'
import { assertNotLiveDb } from '../assert-not-live-db'
import { ensureCompiledApi, requireCompiled, requireFromApi } from './compiled-api'

/**
 * The real `@crm/api` over HTTP for MANAGER default-deny specs (manager-role plan PR 2).
 *
 * Boots the COMPILED `AppModule` (every real controller, all three `APP_GUARD`s, the real
 * services) on a scratch DB and seeds two sessions:
 *   - MANAGER, ONBOARDED: a SIGNED employee contract (and the active ToS accepted, if one
 *     exists). Without it `OnboardingGuard` answers `ONBOARDING_REQUIRED` on every route and a
 *     403 would prove nothing about the handler. `expectDenied` refuses that body for the
 *     same reason.
 *   - ADMIN, the control: the same request must not be refused for him.
 *
 * The onboarded state is a fixture only. In PR 2 a real MANAGER cannot sign (no MANAGER
 * contract template yet, owner decision 2026-11-29), so production keeps him blocked.
 *
 * Each spec passes its own id namespace (`<8 hex>-<4 hex>`) so parallel spec files never share
 * rows. Seeded rows are removed in `close()`.
 */

export interface Session {
  id: string
  email: string
  role: 'MANAGER' | 'ADMIN'
}

export interface HttpResult {
  status: number
  body: unknown
}

export interface ManagerDenyApp {
  manager: Session
  admin: Session
  pool: Pool
  call(
    who: Session,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
  ): Promise<HttpResult>
  close(): Promise<void>
}

/** `<namespace>-<suffix 12 hex>` — namespace is `xxxxxxxx-xxxx`. */
export const nsId = (ns: string, n: number) => `${ns}-4000-8000-${n.toString(16).padStart(12, '0')}`

export async function bootManagerDenyApp(ns: string): Promise<ManagerDenyApp> {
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
  const templateId = nsId(ns, 3)
  await seedSessions(pool, manager, admin, templateId)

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
  app.useGlobalFilters(new ZodExceptionFilter() as never)
  app.setGlobalPrefix('api')
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  const jwt = app.get(JwtService, { strict: false })

  return {
    manager,
    admin,
    pool,
    async call(who, method, path, body) {
      const res = await app.inject({
        method,
        url: path,
        cookies: { jwt: jwt.sign({ id: who.id, email: who.email, role: who.role }) },
        ...(body === undefined ? {} : { payload: body as object }),
      })
      let parsed: unknown = res.body
      try {
        parsed = JSON.parse(res.body)
      } catch {
        // non-JSON body (PDF, empty) — keep the raw string
      }
      return { status: res.statusCode, body: parsed }
    },
    async close() {
      await app.close()
      await cleanupSessions(pool, [manager.id, admin.id], templateId)
      await pool.end()
    },
  }
}

async function seedSessions(pool: Pool, manager: Session, admin: Session, templateId: string) {
  await cleanupSessions(pool, [manager.id, admin.id], templateId)
  for (const u of [admin, manager]) {
    await pool.query(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`,
      [u.id, u.email, `Deny spec ${u.role}`, u.role],
    )
  }
  // version far above any real one: (target_role, version) is unique
  await pool.query(
    `INSERT INTO contract_templates (id, target_role, version, body_markdown, is_active, created_by_user_id)
     VALUES ($1, 'MANAGER', 900000 + (random() * 99999)::int, 'deny spec', false, $2)`,
    [templateId, admin.id],
  )
  await pool.query(
    `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
     VALUES ($1, $2, 'deny spec', 'SIGNED', $3)`,
    [manager.id, templateId, admin.id],
  )
  await pool.query(
    `INSERT INTO tos_acceptances (user_id, tos_version_id)
     SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
    [manager.id],
  )
}

async function cleanupSessions(pool: Pool, ids: string[], templateId: string) {
  await pool.query(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [ids])
  await pool.query(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [ids])
  await pool.query(`DELETE FROM contract_templates WHERE id = $1`, [templateId])
  await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids])
}

const isOnboardingBlock = (body: unknown) =>
  JSON.stringify(body ?? '').includes('ONBOARDING_REQUIRED')

/** 403 from the handler's own gate — never the onboarding block. */
export function deniedReason(res: HttpResult): string | null {
  if (res.status !== 403) return `expected 403, got ${res.status}: ${JSON.stringify(res.body)}`
  if (isOnboardingBlock(res.body)) return 'refused by OnboardingGuard, not by the handler'
  return null
}

/** The ADMIN control reached the handler: not refused by any gate. */
export function reachedReason(res: HttpResult): string | null {
  if (res.status === 401 || res.status === 403)
    return `ADMIN refused with ${res.status}: ${JSON.stringify(res.body)}`
  if (res.status >= 500) return `ADMIN got ${res.status}: ${JSON.stringify(res.body)}`
  return null
}
