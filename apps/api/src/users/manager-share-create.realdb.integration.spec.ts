/**
 * A MANAGER's share of net profit on create (task-manager-share-slider, AC 2 + AC 6) — real app,
 * real Postgres.
 *
 * A MANAGER has no salary; his create carries `managerSharePercent` (1-100) instead, written in the
 * same INSERT. The field belongs to a MANAGER only and is ADMIN-only: a non-ADMIN caller cannot set
 * it, neither on create (the share is stripped from his payload) nor through
 * `PATCH /users/:id/manager-share`. Each refusal reads the table
 * back: a 400 is only worth anything if no row was written. The read path is ADMIN-only too: the
 * MANAGER himself gets no share key in his own profile.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())` — SKIPPED without DATABASE_URL; a
 * set-but-unusable DATABASE_URL fails `beforeAll` loudly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import { bootManagerDenyApp, type ManagerDenyApp } from '../test/__test-helpers__/manager-deny-app'

const NS = '5a2e0000-0000' // "share"
const WALLET = '0x1234567890abcdef1234567890abcdef12345678'
const EMAIL_DOMAIN = '@mgr-share.spec'

let t: ManagerDenyApp

const email = (tag: string) => `mgrshare-${tag}${EMAIL_DOMAIN}`

function managerBody(tag: string, extra: Record<string, unknown>) {
  return {
    email: email(tag),
    displayName: `Share spec ${tag}`,
    role: 'MANAGER',
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: WALLET,
    legalFullName: `Share Spec Person ${tag}`,
    locale: 'uk',
    ...extra,
  }
}

async function storedShare(tag: string) {
  const { rows } = await t.pool.query<{ manager_share_percent: string | null }>(
    `SELECT manager_share_percent FROM users WHERE email = $1`,
    [email(tag)],
  )
  return rows
}

const code = (body: unknown) =>
  typeof body === 'object' && body !== null && 'code' in body ? String(body.code) : ''

/** Every code a 400 carries: the `apiError()` envelope's `code`, or one per Zod issue. */
const codes = (body: unknown): string[] => {
  const b = (body ?? {}) as { code?: unknown; errors?: Array<{ code?: unknown }> }
  return [
    ...(b.code === undefined ? [] : [String(b.code)]),
    ...(b.errors ?? []).map((e) => String(e.code)),
  ]
}

describe.skipIf(!hasDatabaseUrl())('MANAGER share on create (real app + DB)', () => {
  beforeAll(async () => {
    // eight admin creates in one minute pass `@AdminWriteThrottle()` only with the relaxed
    // non-production limits (the flag is ignored in production)
    process.env['THROTTLE_RELAXED'] ||= 'true'
    t = await bootManagerDenyApp(NS)
    await t.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%${EMAIL_DOMAIN}`])
  }, 120_000)

  afterAll(async () => {
    if (!t) return
    await t.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%${EMAIL_DOMAIN}`])
    await t.close()
  })

  it.each([
    ['missing', {}, 'MANAGER_SHARE_REQUIRED'],
    ['0', { managerSharePercent: 0 }, 'SHARE_PERCENT_RANGE_1_100'],
    ['101', { managerSharePercent: 101 }, 'SHARE_PERCENT_RANGE_1_100'],
  ] as const)(
    'ADMIN: a MANAGER with the share %s is refused with 400 %s, no row',
    async (tag, extra, expected) => {
      const res = await t.call(t.admin, 'POST', '/api/users', managerBody(`bad-${tag}`, extra))
      expect(res.status).toBe(400)
      expect(codes(res.body)).toEqual([expected])
      expect(await storedShare(`bad-${tag}`)).toEqual([])
    },
  )

  it('ADMIN: a MANAGER with a salary is refused with 400, no row', async () => {
    const res = await t.call(
      t.admin,
      'POST',
      '/api/users',
      managerBody('salary', { managerSharePercent: 40, monthlySalary: 900, salaryCurrency: 'USD' }),
    )
    expect(res.status).toBe(400)
    expect(codes(res.body)).toEqual(['MANAGER_NO_SALARY'])
    expect(await storedShare('salary')).toEqual([])
  })

  it('ADMIN: a MANAGER without a legal name is created with his share 40', async () => {
    const { legalFullName: _omit, ...body } = managerBody('no-legal', { managerSharePercent: 40 })
    const res = await t.call(t.admin, 'POST', '/api/users', body)
    expect(res.status).toBeGreaterThanOrEqual(200)
    expect(res.status).toBeLessThan(300)
    const rows = await storedShare('no-legal')
    expect(rows).toHaveLength(1)
    expect(Number(rows[0]!.manager_share_percent)).toBe(40)
  })

  it('ADMIN: the share on another role is refused with 400, no row', async () => {
    const res = await t.call(t.admin, 'POST', '/api/users', {
      ...managerBody('junior', { managerSharePercent: 40 }),
      role: 'JUNIOR',
      monthlySalary: 900,
      salaryCurrency: 'USD',
    })
    expect(res.status).toBe(400)
    expect(codes(res.body)).toEqual(['MANAGER_SHARE_MANAGER_ONLY'])
    expect(await storedShare('junior')).toEqual([])
  })

  // PR #1611 round 1 (SO-3): a non-ADMIN create goes through its own schema, which has no share
  // field; a share smuggled into a role he may create is stripped, never stored.
  it('a MANAGER creating a JUNIOR with a share: the row exists, its share is NULL', async () => {
    const res = await t.call(t.manager, 'POST', '/api/users', {
      email: email('by-manager'),
      displayName: 'Share spec by-manager',
      role: 'JUNIOR',
      monthlySalary: 900,
      salaryCurrency: 'USD',
      legalFullName: 'Share Spec Person by-manager',
      locale: 'uk',
      managerSharePercent: 40,
    })
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
    expect(await storedShare('by-manager')).toEqual([{ manager_share_percent: null }])
  })

  it('ADMIN: 40 is stored by the create itself; only ADMIN reads it back; only ADMIN changes it', async () => {
    const res = await t.call(
      t.admin,
      'POST',
      '/api/users',
      managerBody('ok', { managerSharePercent: 40 }),
    )
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
    const rows = await storedShare('ok')
    expect(rows).toHaveLength(1)
    expect(Number(rows[0]!.manager_share_percent)).toBe(40)

    const id = (res.body as { id?: string; user?: { id: string } }).id
    expect(id).toBeDefined()

    const asAdmin = await t.call(t.admin, 'GET', `/api/users/${id}`)
    expect(asAdmin.status).toBe(200)
    expect((asAdmin.body as { user: Record<string, unknown> }).user['managerSharePercent']).toBe(40)

    // a non-ADMIN caller cannot change it, and the stored value is untouched
    const byManager = await t.call(t.manager, 'PATCH', `/api/users/${id}/manager-share`, {
      managerSharePercent: 10,
    })
    expect(byManager.status).toBe(403)
    expect(Number((await storedShare('ok'))[0]!.manager_share_percent)).toBe(40)

    // the seeded MANAGER reading his own profile gets no share key
    const own = await t.call(t.manager, 'GET', `/api/users/${t.manager.id}`)
    expect(own.status).toBe(200)
    expect('managerSharePercent' in (own.body as { user: object }).user).toBe(false)
    expect(code(own.body)).toBe('')
  })
})
