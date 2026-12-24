/**
 * The registration address an ADMIN types in the create form — real app, real Postgres: the
 * `POST /users` body reaches the row and the variables of that person's contract.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())` — SKIPPED without DATABASE_URL; a
 * set-but-unusable DATABASE_URL fails `beforeAll` loudly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

const NS = 'add4e550-0000' // "address"
const TEMPLATE = nsId(NS, 40)
const EMAIL_DOMAIN = '@admin-address.spec'

describe.skipIf(!hasDatabaseUrl())('ADMIN create: the registration address (real app + DB)', () => {
  let t: ManagerDenyApp

  async function cleanup(): Promise<void> {
    await t.pool.query(
      `DELETE FROM employee_contracts WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`,
      [`%${EMAIL_DOMAIN}`],
    )
    await t.pool.query(`DELETE FROM contract_templates WHERE id = $1`, [TEMPLATE])
    await t.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%${EMAIL_DOMAIN}`])
  }

  beforeAll(async () => {
    t = await bootManagerDenyApp(NS)
    await cleanup()
    await t.pool.query(
      `INSERT INTO contract_templates (id, target_role, version, body_markdown, is_active, created_by_user_id)
       VALUES ($1, 'JUNIOR', 900000 + (random() * 99999)::int, 'address spec', false, $2)`,
      [TEMPLATE, t.admin.id],
    )
  }, 120_000)

  afterAll(async () => {
    if (!t) return
    await cleanup()
    await t.close()
  })

  it.each([
    ['given', { registrationAddress: 'м. Київ, вул. Тестова, 1' }, 'м. Київ, вул. Тестова, 1'],
    ['left-out', {}, null],
  ] as const)('address %s: the row and the contract variable agree', async (tag, extra, stored) => {
    const email = `${tag}${EMAIL_DOMAIN}`
    const res = await t.call(t.admin, 'POST', '/api/users', {
      email,
      displayName: `Address spec ${tag}`,
      role: 'JUNIOR',
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: '0x1234567890abcdef1234567890abcdef12345678',
      monthlySalary: 900,
      salaryCurrency: 'USD',
      legalFullName: 'Адресний Іван Іванович',
      locale: 'uk',
      ...extra,
    })
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)

    const { rows } = await t.pool.query<{ id: string; registration_address: string | null }>(
      `SELECT id, registration_address FROM users WHERE email = $1`,
      [email],
    )
    expect(rows.map((r) => r.registration_address)).toEqual([stored])

    await t.pool.query(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       VALUES ($1, $2, 'Address: {{registrationAddress}}', 'DRAFT', $3)`,
      [rows[0]!.id, TEMPLATE, t.admin.id],
    )
    const contract = await t.call(t.admin, 'GET', `/api/users/${rows[0]!.id}/contract/variables`)
    expect(contract.status, JSON.stringify(contract.body)).toBe(200)
    expect((contract.body as { variables: unknown[] }).variables).toEqual([
      expect.objectContaining({
        key: 'registrationAddress',
        value: stored ?? '',
        isEmpty: stored === null,
      }),
    ])
  })
})
