import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role } from '@crm/shared'
import { hasDatabaseUrl } from '../test/require-real-db'
import { requireFromApi } from '../test/__test-helpers__/compiled-api'
import {
  bootManagerDenyApp,
  ensureActiveTos,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * `GET|PUT /api/company-details` over the real app and a real database: ADMIN only, audited without
 * values, no lost updates.
 *
 * `company_details` is one row shared by every spec in the same database, so the row found at the
 * start is put back at the end: another spec must not render contracts with the values used here.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch> \
 *     pnpm --filter @crm/api test -- company-details.rbac.integration
 */

const NS = 'c0de0001-0001'
const ROUTE = '/api/company-details'
const DENIED_ROLES = ['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const
const denied: Session[] = DENIED_ROLES.map((role, i) => ({
  id: nsId(NS, 10 + i),
  email: `${role.toLowerCase()}-${NS}@company.spec`,
  role,
}))
const DENIED_IDS = denied.map((s) => s.id)

/** The stored row at the start of every case. No value occurs in a key name or in another value. */
const STORED = {
  companyName: 'Stored Name',
  companyLegalName: 'Stored Legal',
  companyAddress: 'Stored Street 1',
  companyCountry: 'Storedland',
  companyContactEmail: 'stored@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: 'TEST-VAT-000',
  companyBank: 'Stored Test Bank',
  companyAuthorityBasis: 'Stored basis',
}
const VERSION = 3
/** The values a missing row reads as (`company-details.store.ts`), written out on purpose. */
const DEFAULTS = {
  companyName: 'Cheeky Cheese IT',
  companyLegalName: 'VolkerWessels Nederland IE B.V.',
  companyAddress: 'Reggesingel 4, NL-7461 BA Rijssen',
  companyCountry: 'Netherlands',
  companyContactEmail: '',
  companyRegNumber: '',
  companyVat: '',
  companyBank: '',
  companyAuthorityBasis: '',
}
const EDITED = {
  ...STORED,
  companyBank: 'Edited Test Bank\nSecond line',
  companyContactEmail: 'edited@example.com',
}
const REDACTED = { before: '[redacted]', after: '[redacted]' }

type Inject = (options: object) => Promise<{ statusCode: number; body: string }>

const codeOf = (body: unknown) => (body as { code?: string } | null)?.code

describe.skipIf(!hasDatabaseUrl())('company details — ADMIN only over HTTP', () => {
  let app: ManagerDenyApp
  let inject: Inject
  let signToken: (payload: object) => string
  let dropTos = async (): Promise<void> => {}
  let found: unknown

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const row = async () =>
    (await q(`SELECT * FROM company_details`)).rows as Record<string, unknown>[]
  const audits = async () =>
    (
      await q(
        `SELECT actor_id, target_id, changes FROM user_audit_log
         WHERE action = 'company_details_update' AND (actor_id = ANY($1::uuid[]) OR target_id = ANY($1::uuid[]))`,
        [[...DENIED_IDS, app.manager.id, app.admin.id]],
      )
    ).rows as { actor_id: string; target_id: string; changes: Record<string, unknown> }[]
  const put = (who: Session, body: object) => app.call(who, 'PUT', ROUTE, body)

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [DENIED_IDS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [DENIED_IDS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [DENIED_IDS])
  }

  beforeAll(async () => {
    // One ADMIN saves more often here than `@AdminWriteThrottle` allows in a minute.
    vi.stubEnv('THROTTLE_RELAXED', 'true')
    app = await bootManagerDenyApp(NS)
    found = (await q(`SELECT to_jsonb(c) AS row FROM company_details c`)).rows[0]?.row
    await cleanup()
    for (const s of denied) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        s.id,
        s.email,
        `Company spec ${s.role}`,
        s.role,
      ])
    }
    // Onboarded, so a 403 can only come from the role guard.
    await app.signContracts(DENIED_IDS)
    dropTos = await ensureActiveTos(app)
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, t.id FROM unnest($1::uuid[]) AS u, tos_versions t WHERE t.is_active
       ON CONFLICT DO NOTHING`,
      [DENIED_IDS],
    )
    // `app.call` always sends a plain session: a missing or impersonated one needs the raw server.
    const { HttpAdapterHost } = requireFromApi<{
      HttpAdapterHost: new () => { httpAdapter: { getInstance(): { inject: Inject } } }
    }>('@nestjs/core')
    const { JwtService } = requireFromApi<{
      JwtService: new () => { sign(payload: object): string }
    }>('@nestjs/jwt')
    const server = app.get(HttpAdapterHost).httpAdapter.getInstance()
    inject = (options) => server.inject(options)
    const jwt = app.get(JwtService)
    signToken = (payload) => jwt.sign(payload)
  }, 300_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (!app) return
    await q(`DELETE FROM company_details`)
    if (found) {
      await q(
        `INSERT INTO company_details SELECT * FROM jsonb_populate_record(NULL::company_details, $1)`,
        [JSON.stringify(found)],
      )
    }
    await cleanup()
    await dropTos()
    await app.close()
  })

  beforeEach(async () => {
    // Every actor of this spec: a save that wrongly got through must fail its own case only.
    await q(
      `DELETE FROM user_audit_log WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($1::uuid[])`,
      [[...DENIED_IDS, app.manager.id, app.admin.id]],
    )
    await q(`DELETE FROM company_details`)
    await q(
      `INSERT INTO company_details (company_name, company_legal_name, company_address, company_country,
         company_contact_email, company_reg_number, company_vat, company_bank, company_authority_basis, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [...Object.values(STORED), VERSION],
    )
  })

  const sessionOf = (role: Role): Session =>
    role === 'MANAGER' ? app.manager : denied.find((s) => s.role === role)!

  it.each([...DENIED_ROLES, 'MANAGER'] as const)(
    '%s is refused by the role guard on GET',
    async (role) => {
      const res = await app.call(sessionOf(role), 'GET', ROUTE)
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('FORBIDDEN_INSUFFICIENT_ROLE')
      expect(JSON.stringify(res.body)).not.toContain('Stored')
    },
  )

  it.each([...DENIED_ROLES, 'MANAGER'] as const)(
    '%s is refused by the role guard on PUT and the row stays as it was',
    async (role) => {
      const before = await row()
      const res = await put(sessionOf(role), { ...EDITED, expectedVersion: VERSION })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('FORBIDDEN_INSUFFICIENT_ROLE')
      expect(await row()).toEqual(before)
      expect(await audits()).toEqual([])
    },
  )

  it.each(['GET', 'PUT'] as const)(
    '%s without a token is 401 and writes nothing',
    async (method) => {
      const before = await row()
      const res = await inject({
        method,
        url: ROUTE,
        ...(method === 'PUT' ? { payload: { ...EDITED, expectedVersion: VERSION } } : {}),
      })
      expect(res.statusCode).toBe(401)
      expect(await row()).toEqual(before)
    },
  )

  // The guard reads the role of the impersonated user from the database, so even a token that
  // claims ADMIN for them does not open the route.
  it.each(['JUNIOR', 'ADMIN'] as const)(
    'an ADMIN acting as a JUNIOR (token role %s) is refused on GET and PUT',
    async (role) => {
      const junior = sessionOf('JUNIOR')
      const jwt = signToken({
        id: junior.id,
        email: junior.email,
        role,
        impersonatorId: app.admin.id,
      })
      const before = await row()
      for (const request of [
        { method: 'GET' },
        { method: 'PUT', payload: { ...EDITED, expectedVersion: VERSION } },
      ]) {
        const res = await inject({ ...request, url: ROUTE, cookies: { jwt } })
        expect(res.statusCode, request.method).toBe(403)
        expect(codeOf(JSON.parse(res.body)), request.method).toBe('FORBIDDEN_INSUFFICIENT_ROLE')
      }
      expect(await row()).toEqual(before)
    },
  )

  it('ADMIN reads the nine values, the version and the time of the last save', async () => {
    const res = await app.call(app.admin, 'GET', ROUTE)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ...STORED, version: VERSION, updatedAt: expect.any(String) })
  })

  it('ADMIN saves: the row changes, the version grows and one audit row names the changed keys only', async () => {
    const res = await put(app.admin, { ...EDITED, expectedVersion: VERSION })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ...EDITED, version: VERSION + 1, updatedAt: expect.any(String) })
    expect(await row()).toEqual([
      expect.objectContaining({
        company_name: STORED.companyName,
        company_bank: EDITED.companyBank,
        company_contact_email: EDITED.companyContactEmail,
        version: VERSION + 1,
        updated_by: app.admin.id,
      }),
    ])

    const rows = await audits()
    expect(rows).toEqual([
      {
        actor_id: app.admin.id,
        target_id: app.admin.id,
        changes: { companyBank: REDACTED, companyContactEmail: REDACTED },
      },
    ])
    const stored = JSON.stringify(rows)
    for (const value of [...Object.values(STORED), 'Edited Test Bank', 'edited@example.com']) {
      expect(stored).not.toContain(value)
    }
  })

  it('a second save with the old version is 409 and changes nothing', async () => {
    expect((await put(app.admin, { ...EDITED, expectedVersion: VERSION })).status).toBe(200)
    const before = await row()
    const res = await put(app.admin, {
      ...STORED,
      companyName: 'Late Name',
      expectedVersion: VERSION,
    })
    expect(res.status).toBe(409)
    expect(codeOf(res.body)).toBe('COMPANY_DETAILS_STALE')
    expect(await row()).toEqual(before)
    expect(await audits()).toHaveLength(1)
  })

  it('of two saves at the same time with the same version exactly one wins', async () => {
    // Both saves are held at the locked row, so they really overlap.
    const holder = await app.pool.connect()
    let results: Awaited<ReturnType<typeof put>>[]
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM company_details FOR UPDATE')
      const saves = Promise.all(
        ['First Name', 'Second Name'].map((companyName) =>
          put(app.admin, { ...STORED, companyName, expectedVersion: VERSION }),
        ),
      )
      await vi.waitFor(
        async () => {
          const waiting = await q(
            `SELECT 1 FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%company_details%'`,
          )
          expect(waiting.rowCount).toBe(2)
        },
        { timeout: 10_000, interval: 50 },
      )
      await holder.query('COMMIT')
      results = await saves
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
    }
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    const winner = results.find((r) => r.status === 200)!.body as { companyName: string }
    expect(await row()).toEqual([
      expect.objectContaining({ company_name: winner.companyName, version: VERSION + 1 }),
    ])
    expect(await audits()).toHaveLength(1)
  })

  it('a save that changes nothing writes no version and no audit row', async () => {
    const before = await row()
    const res = await put(app.admin, { ...STORED, expectedVersion: VERSION })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ...STORED, version: VERSION })
    expect(await row()).toEqual(before)
    expect(await audits()).toEqual([])
  })

  it.each([
    ['a token in the bank details', { companyBank: 'Bank {{x}}' }],
    ['a blank country', { companyCountry: '   ' }],
    ['a bad email', { companyContactEmail: 'not-an-email' }],
    ['no expectedVersion', { expectedVersion: undefined }],
  ])('%s is 400 and writes nothing', async (_name, invalid) => {
    const before = await row()
    const res = await put(app.admin, { ...EDITED, expectedVersion: VERSION, ...invalid })
    expect(res.status).toBe(400)
    expect(await row()).toEqual(before)
    expect(await audits()).toEqual([])
  })

  it('a missing row reads as the defaults with version 0, and a save with version 0 creates it', async () => {
    await q(`DELETE FROM company_details`)
    const read = await app.call(app.admin, 'GET', ROUTE)
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ ...DEFAULTS, version: 0, updatedAt: null })

    const res = await put(app.admin, {
      ...DEFAULTS,
      companyRegNumber: 'TEST-REG-000',
      expectedVersion: 0,
    })
    expect(res.status).toBe(200)
    expect(await row()).toEqual([
      expect.objectContaining({
        id: 1,
        company_reg_number: 'TEST-REG-000',
        version: 1,
        updated_by: app.admin.id,
      }),
    ])
    expect((await audits()).map((a) => a.changes)).toEqual([{ companyRegNumber: REDACTED }])
  })

  it('of two first saves at the same time exactly one creates the row', async () => {
    await q(`DELETE FROM company_details`)
    const results = await Promise.all(
      ['First Name', 'Second Name'].map((companyName) =>
        put(app.admin, { ...DEFAULTS, companyName, expectedVersion: 0 }),
      ),
    )
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await row()).toEqual([expect.objectContaining({ version: 1 })])
    expect(await audits()).toHaveLength(1)
  })
})
