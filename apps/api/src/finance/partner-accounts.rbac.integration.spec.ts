import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 9a, the RBAC HTTP matrix over the real app, the real guard chain and a real
 * DB:
 *  - ADMIN reads every partner account (list and one);
 *  - a MANAGER reads his own account only; another manager's id and the list are 403;
 *  - SENIOR / JUNIOR / HR (onboarded, so the refusal is the handler's, not the OnboardingGuard's)
 *    are 403 on both routes;
 *  - `GET /api/finance/summary` for a MANAGER answers his partner account and nothing of the
 *    company figures; `GET /api/admin/summary` stays 403 for him.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm9a \
 *     pnpm --filter @crm/api exec vitest run src/finance/partner-accounts.rbac.integration.spec.ts
 */

const NS = '9a0c0f0f-9a10'
const LIST = '/api/finance/partner-accounts'
const one = (id: string) => `${LIST}/${id}`
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code

describe.skipIf(!hasDatabaseUrl())('PR 9a — partner accounts over HTTP', () => {
  let app: ManagerDenyApp
  const others: Session[] = (['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const).map((role, i) => ({
    id: nsId(NS, 0x40 + i),
    email: `${role.toLowerCase()}-${NS}@pm9a.spec`,
    role,
  }))
  // Former partner history §5.2: a MANAGER who was an ADMIN partner until the cutoff.
  const formerPartnerId = nsId(NS, 0x50)
  const otherIds = [...others.map((s) => s.id), formerPartnerId]

  const q = async (sql: string, params: unknown[] = []) => app.pool.query(sql, params)

  async function cleanup() {
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [otherIds])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [otherIds])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [otherIds])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const s of others) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        s.id,
        s.email,
        `PM9a ${s.role}`,
        s.role,
      ])
    }
    await q(
      `INSERT INTO users (id, email, display_name, role, admin_until)
       VALUES ($1, $2, 'PM9a former partner', 'MANAGER'::role, '2026-11-30')`,
      [formerPartnerId, `former-partner-${NS}@pm9a.spec`],
    )
    const sessionIds = others.map((s) => s.id)
    // onboarded: a signed contract (their roles need one) and the active ToS
    await app.signContracts(sessionIds)
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, id FROM tos_versions, unnest($1::uuid[]) AS u WHERE is_active
       ON CONFLICT DO NOTHING`,
      [sessionIds],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('ADMIN reads the list and any one account', async () => {
    const list = await app.call(app.admin, 'GET', LIST)
    expect(list.status).toBe(200)
    const ids = (list.body as { accounts: { userId: string }[] }).accounts.map((a) => a.userId)
    expect(ids).toEqual(expect.arrayContaining([app.manager.id, app.otherManager.id]))

    const res = await app.call(app.admin, 'GET', one(app.manager.id))
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ userId: app.manager.id, legacy: 0 })
  })

  it('a MANAGER reads his own account', async () => {
    const res = await app.call(app.manager, 'GET', one(app.manager.id))
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ userId: app.manager.id })
    // late legacy rows are an ADMIN-only view
    expect(res.body).not.toHaveProperty('lateLegacyRows')
  })

  it("a MANAGER is refused another manager's account and the list", async () => {
    const foreign = await app.call(app.manager, 'GET', one(app.otherManager.id))
    expect(deniedReason(foreign)).toBeNull()
    expect(codeOf(foreign)).toBe('FORBIDDEN_INSUFFICIENT_ROLE')

    const list = await app.call(app.manager, 'GET', LIST)
    expect(deniedReason(list)).toBeNull()
  })

  // Former partner history §5.2 (pinned): the legacy breakdown never reaches the 25 % manager.
  it("a MANAGER is refused the former partner's account (403)", async () => {
    const res = await app.call(app.manager, 'GET', one(formerPartnerId))
    expect(res.status).toBe(403)
    expect(codeOf(res)).toBe('FORBIDDEN_INSUFFICIENT_ROLE')
    expect(res.body).not.toHaveProperty('legacyBreakdown')
  })

  it('SENIOR, JUNIOR, HR and DROP are refused both routes', async () => {
    const refusals = []
    for (const who of others) {
      for (const url of [LIST, one(who.id), one(app.manager.id)]) {
        const res = await app.call(who, 'GET', url)
        refusals.push({ role: who.role, url, denied: deniedReason(res) })
      }
    }
    expect(refusals.filter((r) => r.denied !== null)).toEqual([])
    expect(refusals).toHaveLength(12)
  })

  // PR #1607 SR-M-1: ACCOUNTANT was retired (#1529): no user can hold it, and a token that still
  // carries it is refused by the JWT payload schema (401) before any role check, on every route.
  it('a retired ACCOUNTANT token is refused (401) on both routes and on GET /finance/summary', async () => {
    const accountant = {
      id: nsId(NS, 0x4f),
      email: `accountant-${NS}@pm9a.spec`,
      role: 'ACCOUNTANT',
    } as unknown as Session
    const statuses = []
    for (const url of [LIST, one(app.manager.id), '/api/finance/summary']) {
      statuses.push({ url, status: (await app.call(accountant, 'GET', url)).status })
    }
    expect(statuses).toEqual([
      { url: LIST, status: 401 },
      { url: one(app.manager.id), status: 401 },
      { url: '/api/finance/summary', status: 401 },
    ])
  })

  it('GET /api/finance/summary for a MANAGER answers his partner account only', async () => {
    const res = await app.call(app.manager, 'GET', '/api/finance/summary')
    expect(res.status).toBe(200)
    expect(Object.keys(res.body as object)).toEqual(['partnerAccount'])
    expect(res.body).toMatchObject({ partnerAccount: { userId: app.manager.id } })
  })

  // Company-account removal S2 deleted GET /api/company-account, so only the admin summary is probed.
  it('the admin summary stays ADMIN-only', async () => {
    for (const url of ['/api/admin/summary']) {
      const denied = await app.call(app.manager, 'GET', url)
      expect({ url, denied: deniedReason(denied) }).toEqual({ url, denied: null })
      const admin = await app.call(app.admin, 'GET', url)
      expect({ url, status: admin.status }).toEqual({ url, status: 200 })
    }
  })
})
