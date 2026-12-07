import { randomUUID } from 'node:crypto'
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
 * Manager-role plan PR 7b (AC 4, 6, 8) over the real app and a real DB: the MANAGER confirms a
 * PAYOUT of his own post-cutoff snapshot as landed with himself (`POST /transactions/:id/confirm-payout`).
 * Any other recipient, another manager's or a legacy payout, and an old date are refused.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-payout.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e04'
const SENIOR_ID = nsId(NS, 0x10)
const PROJECT_ID = nsId(NS, 0x20)
const ARCHIVED_PROJECT_ID = nsId(NS, 0x21)
const PROJECT_IDS = [PROJECT_ID, ARCHIVED_PROJECT_ID]
const POST_CUTOFF = '2026-12'
const LEGACY = '2026-11'

const kyivDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Kyiv',
  })
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code

describe.skipIf(!hasDatabaseUrl())('PR 7b — MANAGER payout confirmation over HTTP', () => {
  let app: ManagerDenyApp
  let seq = 0

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const statusOf = async (id: string) =>
    (await q<{ status: string }>(`SELECT status FROM transactions WHERE id = $1`, [id]))[0]?.status

  /** The PAYOUT_CONFIRMED rows of one payout: each seeded payout has its own amount. */
  const confirmations = (payoutId: string) =>
    q<{ receiver_id: string; manager_id: string | null }>(
      `SELECT c.receiver_id, c.manager_id FROM transactions c
       JOIN transactions p ON p.id = $1 AND c.project_id = p.project_id AND c.amount = p.amount
       WHERE c.type = 'PAYOUT_CONFIRMED'`,
      [payoutId],
    )

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE project_id = ANY($1::uuid[])`
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [PROJECT_IDS])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [PROJECT_IDS],
    )
    await q(`DELETE FROM transactions WHERE project_id = ANY($1::uuid[])`, [PROJECT_IDS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECT_IDS])
    await q(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'PM7b senior', 'SENIOR')`,
      [SENIOR_ID, `senior-${NS}@pm7b.spec`],
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'PM7b payout', 'PM7b Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJECT_ID, SENIOR_ID, app.manager.id],
    )
    // SR-H-1: his own project, archived — a closed project takes no new money from a MANAGER
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, archived_at)
       VALUES ($1, 'PM7b payout archived', 'PM7b Co', 'Other', now(), $2, 1000, 'ACTIVE', $3, now())`,
      [ARCHIVED_PROJECT_ID, SENIOR_ID, app.manager.id],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  /** A PENDING_PAYMENT payout the senior owes, stamped with a snapshot as PR 7a does at request time. */
  async function seedPayout(periodMonth: string, managerId: string | null, projectId = PROJECT_ID) {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_id, project_id, period_month,
         tx_date, created_by, manager_id, manager_share_percent, manager_share_percent_source)
       VALUES ($1, 'PAYOUT', 'PENDING_PAYMENT', $6, 'USD', $2, $3, $4, now(), $2, $5,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 10 END,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 'USER_DEFAULT' END)`,
      [id, SENIOR_ID, projectId, periodMonth, managerId, 300 + ++seq],
    )
    return id
  }

  const confirm = (who: Session, id: string, extra: Record<string, unknown> = {}) =>
    app.call(who, 'POST', `/api/transactions/${id}/confirm-payout`, {
      recipientAdminId: who.id,
      method: 'CASH',
      ...extra,
    })

  async function expectRefused(id: string, extra: Record<string, unknown>, code: string) {
    const res = await confirm(app.manager, id, extra)
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe(code)
    expect(await statusOf(id)).toBe('PENDING_PAYMENT')
    expect(await confirmations(id)).toEqual([])
  }

  it('AC 4 + 8: his own payout is confirmed as landed with himself', async () => {
    const id = await seedPayout(POST_CUTOFF, app.manager.id)
    const res = await confirm(app.manager, id)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(await statusOf(id)).toBe('PAID')
    expect(await confirmations(id)).toEqual([
      { receiver_id: app.manager.id, manager_id: app.manager.id },
    ])
  })

  it('AC 8: an ADMIN as the recipient is refused', async () => {
    const id = await seedPayout(POST_CUTOFF, app.manager.id)
    await expectRefused(
      id,
      { recipientAdminId: app.admin.id },
      'FINANCE_MANAGER_CASH_PARTY_NOT_SELF',
    )
  })

  it("AC 4: another manager's payout is refused by the service", async () => {
    const id = await seedPayout(POST_CUTOFF, app.otherManager.id)
    await expectRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('SR-H-1: his own payout on an archived project is refused by the service', async () => {
    const id = await seedPayout(POST_CUTOFF, app.manager.id, ARCHIVED_PROJECT_ID)
    await expectRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('AC 4: a legacy payout (no snapshot) is refused by the service', async () => {
    const id = await seedPayout(LEGACY, null)
    await expectRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('AC 6: an old date is refused even with a reason (MANAGER is not backdate-exempt)', async () => {
    const id = await seedPayout(POST_CUTOFF, app.manager.id)
    const res = await confirm(app.manager, id, {
      txDate: kyivDay(-40),
      backdateReason: 'late bank statement',
    })
    expect(res.status).toBe(400)
    expect(codeOf(res)).toBe('FINANCE_TX_DATE_TOO_OLD')
    expect(await statusOf(id)).toBe('PENDING_PAYMENT')
  })

  it("ADMIN unchanged: another manager's payout and a legacy one land with an ADMIN", async () => {
    for (const id of [
      await seedPayout(POST_CUTOFF, app.otherManager.id),
      await seedPayout(LEGACY, null),
    ]) {
      const res = await confirm(app.admin, id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect((await confirmations(id))[0]?.receiver_id).toBe(app.admin.id)
    }
  })

  it('ADMIN unchanged: a MANAGER is still refused as the recipient of an ADMIN confirmation', async () => {
    const id = await seedPayout(POST_CUTOFF, app.manager.id)
    const res = await confirm(app.admin, id, { recipientAdminId: app.manager.id })
    expect(codeOf(res)).toBe('FINANCE_RECIPIENT_MUST_BE_ADMIN')
    expect(await statusOf(id)).toBe('PENDING_PAYMENT')
  })
})
