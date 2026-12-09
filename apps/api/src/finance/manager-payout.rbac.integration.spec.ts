import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  ABSENT_ID,
  bootManagerDenyApp,
  deniedReason,
  nsId,
  reachedReason,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'
import { computeInHand, type HoldingRates } from './holding'
import type { ExchangeRateResult } from './nbu-currency.service'

/**
 * Manager-role plan PR 7b part 3 (item 3, AC 7) over the real app and a real DB: only an ADMIN
 * books a `MANAGER_PAYOUT` (`POST /transactions/manager-payout`), only to a MANAGER, and the row
 * moves the manager's `in hand` up once and the paying ADMIN's down once. Every other role is
 * refused by the route guard (onboarded, so the refusal is the guard, not the OnboardingGuard).
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:55473/crm_qa_pm7b3 \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-payout.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e08'
const URL = '/api/transactions/manager-payout'
const RECEIPT = { receiptExternalUrl: 'https://drive.google.com/file/pm7b3-manager-payout' }
const LIVE: ExchangeRateResult = {
  usdUah: '40',
  usdtUah: '40',
  eurUah: '44',
  date: 'live',
  stale: false,
}
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code

describe.skipIf(!hasDatabaseUrl())('PR 7b part 3 — MANAGER_PAYOUT over HTTP', () => {
  let app: ManagerDenyApp
  const others: Session[] = (['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const).map((role, i) => ({
    id: nsId(NS, 0x40 + i),
    email: `${role.toLowerCase()}-${NS}@pm7b3.spec`,
    role,
  }))
  const otherIds = others.map((s) => s.id)

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const parties = () => [app.manager.id, app.otherManager.id, app.admin.id, ...otherIds]

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE type = 'MANAGER_PAYOUT' AND (sender_id = ANY($1::uuid[]) OR receiver_id = ANY($1::uuid[]))`
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [parties()])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [parties()],
    )
    await q(
      `DELETE FROM transactions WHERE type = 'MANAGER_PAYOUT' AND (sender_id = ANY($1::uuid[]) OR receiver_id = ANY($1::uuid[]))`,
      [parties()],
    )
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
        `PM7b3 ${s.role}`,
        s.role,
      ])
    }
    // onboarded like the MANAGER: a signed contract and the active ToS
    await q(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       SELECT u, source_template_id, 'pm7b3 spec', 'SIGNED', $2
       FROM employee_contracts, unnest($1::uuid[]) AS u WHERE user_id = $3`,
      [otherIds, app.admin.id, app.manager.id],
    )
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, id FROM tos_versions, unnest($1::uuid[]) AS u WHERE is_active
       ON CONFLICT DO NOTHING`,
      [otherIds],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const payouts = async () =>
    Number(
      (
        await q<{ n: string }>(
          `SELECT count(*) AS n FROM transactions WHERE type = 'MANAGER_PAYOUT' AND sender_id = ANY($1::uuid[])`,
          [parties()],
        )
      )[0]!.n,
    )

  const inHand = (userId: string) => {
    const rates: HoldingRates = {
      nbu: {
        getRatesForDays: vi.fn((days: readonly string[], live: ExchangeRateResult) =>
          Promise.resolve(new Map(days.map((d) => [d, { ...live, date: d }]))),
        ),
      },
      live: LIVE,
    }
    return computeInHand(drizzle(app.pool, { schema }), userId, rates).then((m) => m.usd)
  }

  it('an ADMIN pays a MANAGER: one PAID row, his in hand up once, the ADMIN down once', async () => {
    const before = { manager: await inHand(app.manager.id), admin: await inHand(app.admin.id) }
    const res = await app.call(app.admin, 'POST', URL, {
      receiverId: app.manager.id,
      amount: 125.5,
      currency: 'USD',
      ...RECEIPT,
    })
    expect(reachedReason(res)).toBeNull()
    const id = (res.body as { id: string }).id
    const [row] = await q(
      `SELECT type, status, amount, currency, sender_id, receiver_id, created_by, funding_source, period_month
       FROM transactions WHERE id = $1`,
      [id],
    )
    expect(row).toMatchObject({
      type: 'MANAGER_PAYOUT',
      status: 'PAID',
      currency: 'USD',
      sender_id: app.admin.id,
      receiver_id: app.manager.id,
      created_by: app.admin.id,
      funding_source: null,
    })
    expect(Number(row!['amount'])).toBe(125.5)
    expect(String(row!['period_month']) > '2026-11').toBe(true)
    expect({
      manager: (await inHand(app.manager.id)) - before.manager,
      admin: (await inHand(app.admin.id)) - before.admin,
    }).toEqual({ manager: 125.5, admin: -125.5 })
  })

  it('refuses MANAGER, SENIOR, JUNIOR, HR and DROP at the role guard, booking nothing', async () => {
    const before = await payouts()
    const refusals = []
    for (const who of [app.manager, ...others]) {
      const res = await app.call(who, 'POST', URL, {
        receiverId: app.manager.id,
        amount: 10,
        currency: 'USD',
        ...RECEIPT,
      })
      refusals.push({ role: who.role, denied: deniedReason(res), code: codeOf(res) })
    }
    expect(refusals).toEqual(
      ['MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'DROP'].map((role) => ({
        role,
        denied: null,
        code: 'FORBIDDEN_INSUFFICIENT_ROLE',
      })),
    )
    expect(await payouts()).toBe(before)
  })

  it.each([
    ['a SENIOR recipient', () => others[0]!.id, '400 FINANCE_MANAGER_PAYOUT_RECIPIENT_NOT_MANAGER'],
    ['an ADMIN recipient', () => app.admin.id, '400 FINANCE_MANAGER_PAYOUT_RECIPIENT_NOT_MANAGER'],
    ['an unknown recipient', () => ABSENT_ID, '404 USER_NOT_FOUND'],
  ])('refuses %s and books nothing', async (_label, receiverId, answer) => {
    const before = await payouts()
    const res = await app.call(app.admin, 'POST', URL, {
      receiverId: receiverId(),
      amount: 10,
      currency: 'USD',
      ...RECEIPT,
    })
    expect(`${res.status} ${codeOf(res)}`).toBe(answer)
    expect(await payouts()).toBe(before)
  })

  it('refuses a payout dated in a legacy period (November 2026 and before)', async () => {
    const before = await payouts()
    const res = await app.call(app.admin, 'POST', URL, {
      receiverId: app.manager.id,
      amount: 10,
      currency: 'USD',
      txDate: '2026-11-30',
      ...RECEIPT,
    })
    expect(`${res.status} ${codeOf(res)}`).toBe('400 FINANCE_MANAGER_PAYOUT_LEGACY_PERIOD')
    expect(await payouts()).toBe(before)
  })
})
