/**
 * A MANAGER's share of net profit on create (task-manager-share-slider, AC 2 + AC 6) — real app,
 * real Postgres.
 *
 * A MANAGER has no salary; his create carries `managerSharePercent` (1-100) instead, written in the
 * same INSERT. The field belongs to a MANAGER only and is ADMIN-only: a non-ADMIN caller cannot set
 * it, neither on create nor through `PATCH /users/:id/manager-share`. Each refusal reads the table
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

describe.skipIf(!hasDatabaseUrl())('MANAGER share on create (real app + DB)', () => {
  beforeAll(async () => {
    // seven admin creates in one minute pass `@AdminWriteThrottle()` only with the relaxed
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
    ['missing', {}],
    ['0', { managerSharePercent: 0 }],
    ['101', { managerSharePercent: 101 }],
  ] as const)(
    'ADMIN: a MANAGER with the share %s is refused with 400, no row',
    async (tag, extra) => {
      const res = await t.call(t.admin, 'POST', '/api/users', managerBody(`bad-${tag}`, extra))
      expect(res.status).toBe(400)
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
    expect(await storedShare('salary')).toEqual([])
  })

  it('ADMIN: the share on another role is refused with 400, no row', async () => {
    const res = await t.call(t.admin, 'POST', '/api/users', {
      ...managerBody('junior', { managerSharePercent: 40 }),
      role: 'JUNIOR',
      monthlySalary: 900,
      salaryCurrency: 'USD',
    })
    expect(res.status).toBe(400)
    expect(await storedShare('junior')).toEqual([])
  })

  it('a non-ADMIN caller cannot create a MANAGER with a share, no row', async () => {
    const res = await t.call(
      t.manager,
      'POST',
      '/api/users',
      managerBody('by-manager', { managerSharePercent: 40 }),
    )
    expect(res.status).toBe(403)
    expect(await storedShare('by-manager')).toEqual([])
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
