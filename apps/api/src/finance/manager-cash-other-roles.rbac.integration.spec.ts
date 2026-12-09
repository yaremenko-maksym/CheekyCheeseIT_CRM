import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  ABSENT_ID,
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type HttpMethod,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 7b, review round 1 (SPEC-L-2, SPEC-H-5 / item 6b) over the real app and a
 * real DB:
 *  - every cash write family opened to a MANAGER in this PR stays closed to HR / JUNIOR / SENIOR
 *    (onboarded, so the refusal is the role guard, not the OnboardingGuard);
 *  - no create route lets a MANAGER book a MANAGER_PAYOUT row: there is no generic create endpoint
 *    taking a `type`, so a body naming that type either is refused or books the route's own type.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-other-roles.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e07'
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code

const CASH_ROUTES: [family: string, method: HttpMethod, path: string][] = [
  ['income', 'POST', '/api/transactions/admin-income'],
  ['expense', 'POST', '/api/transactions/expense'],
  ['salary record', 'POST', '/api/transactions/salary'],
  ['salary pay', 'PATCH', `/api/transactions/${ABSENT_ID}/pay`],
  ['handover', 'POST', '/api/transactions/admin-transfer'],
  ['payout confirm', 'POST', `/api/transactions/${ABSENT_ID}/confirm-payout`],
  [
    'IOU settle',
    'POST',
    `/api/pending-settlements/by-source-transaction/${ABSENT_ID}/settle-company`,
  ],
  // QA-MED-1 opened this read to a MANAGER; the other roles stay where they were
  ['salary parts read', 'GET', `/api/finance/salary-parts?receiverId=${ABSENT_ID}&month=2026-12`],
]

describe.skipIf(!hasDatabaseUrl())('PR 7b — cash writes over HTTP, other roles', () => {
  let app: ManagerDenyApp
  const others: Session[] = (['HR', 'JUNIOR', 'SENIOR'] as const).map((role, i) => ({
    id: nsId(NS, 0x40 + i),
    email: `${role.toLowerCase()}-${NS}@pm7b.spec`,
    role,
  }))
  const otherIds = others.map((s) => s.id)

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  async function cleanup() {
    // whatever a MANAGER-sent create body of the item 6b sweep may have booked
    const txs = `SELECT id FROM transactions WHERE created_by = $1`
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [app.manager.id])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [app.manager.id],
    )
    await q(`DELETE FROM transactions WHERE created_by = $1`, [app.manager.id])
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
        `PM7b ${s.role}`,
        s.role,
      ])
    }
    // onboarded like the MANAGER: a signed contract and the active ToS
    await q(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       SELECT u, source_template_id, 'pm7b spec', 'SIGNED', $2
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

  const writesBy = async (ids: string[]) =>
    Number(
      (
        await q<{ n: string }>(
          `SELECT count(*) AS n FROM transactions WHERE created_by = ANY($1::uuid[])`,
          [ids],
        )
      )[0]!.n,
    )

  it.each(CASH_ROUTES)(
    'SPEC-L-2: the %s route refuses HR, JUNIOR and SENIOR at the role guard',
    async (_family, method, path) => {
      const body =
        method === 'GET' ? undefined : { amount: 100, currency: 'USD', receiverId: app.manager.id }
      const refusals = []
      for (const who of others) {
        const res = await app.call(who, method, path, body)
        refusals.push({ role: who.role, denied: deniedReason(res), code: codeOf(res) })
      }
      expect(refusals).toEqual(
        others.map((s) => ({
          role: s.role,
          denied: null,
          code: 'FORBIDDEN_INSUFFICIENT_ROLE',
        })),
      )
      expect(await writesBy(otherIds)).toBe(0)
    },
  )

  it('item 6b: no create route lets a MANAGER book a MANAGER_PAYOUT row', async () => {
    const createRoutes = app.routes.filter(
      (r) =>
        r.method === 'POST' &&
        !r.path.includes(':') &&
        /^\/api\/(transactions|payout-requests|finance|pending-settlements)\//.test(r.path),
    )
    // the route table is real: the create routes this PR touches are in it
    expect(createRoutes.map((r) => r.path)).toEqual(
      expect.arrayContaining([
        '/api/transactions/admin-income',
        '/api/transactions/expense',
        '/api/transactions/salary',
        '/api/transactions/admin-transfer',
      ]),
    )
    const payouts = async () =>
      Number(
        (
          await q<{ n: string }>(
            `SELECT count(*) AS n FROM transactions
             WHERE type = 'MANAGER_PAYOUT'
               AND (created_by = $1 OR sender_id = $1 OR receiver_id = $1 OR manager_id = $1)`,
            [app.manager.id],
          )
        )[0]!.n,
      )
    const before = await payouts()
    const body = {
      type: 'MANAGER_PAYOUT',
      amount: 100,
      currency: 'USD',
      receiverId: app.manager.id,
      managerId: app.manager.id,
      receiptExternalUrl: 'https://drive.google.com/file/pm7b-manager-payout',
    }
    const answers: Record<string, string> = {}
    for (const route of createRoutes) {
      const res = await app.call(app.manager, 'POST', route.path, body)
      answers[route.path] = `${res.status} ${codeOf(res) ?? ''}`
    }
    // SPEC-L-3: the exact answer per route, not merely "< 500". A 400 is the body's Zod refusal
    // (the MANAGER_PAYOUT-shaped body lacks the route's own fields): no service is reached.
    expect(answers).toEqual({
      '/api/finance/salary-month-backfill': '403 FORBIDDEN_INSUFFICIENT_ROLE',
      '/api/finance/usdt-income': '400 ',
      '/api/transactions/admin-income': '400 ',
      '/api/transactions/admin-transfer': '403 FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN',
      '/api/transactions/drop-income': '403 FORBIDDEN_INSUFFICIENT_ROLE',
      '/api/transactions/expense': '400 ',
      // PR 7b part 3: the MANAGER_PAYOUT writer is ADMIN only; the guard refuses a MANAGER.
      '/api/transactions/manager-payout': '403 FORBIDDEN_INSUFFICIENT_ROLE',
      '/api/transactions/onchain-hash/release': '403 FORBIDDEN_INSUFFICIENT_ROLE',
      '/api/transactions/salary': '400 ',
      '/api/transactions/senior-income': '403 FORBIDDEN_INSUFFICIENT_ROLE',
    })
    expect(await payouts()).toBe(before)
    // no row of any type booked by a MANAGER-sent body naming the type was a MANAGER_PAYOUT
    const types = await q<{ type: string }>(
      `SELECT DISTINCT type FROM transactions WHERE created_by = $1`,
      [app.manager.id],
    )
    expect(types.map((t) => t.type)).not.toContain('MANAGER_PAYOUT')
  })
})
