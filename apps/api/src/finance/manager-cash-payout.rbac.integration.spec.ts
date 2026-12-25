import { randomUUID } from 'node:crypto'
import { Query } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  ABSENT_ID,
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 7b (AC 4, 6, 8) over the real app and a real DB: the MANAGER confirms a
 * PAYOUT of his own post-cutoff snapshot as landed with himself or an active ADMIN
 * (`POST /transactions/:id/confirm-payout`). Another manager's or a legacy payout and an old date
 * are refused; the other recipients are covered by manager-finance-parity.rbac.integration.spec.ts.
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
    await q(`DELETE FROM payout_requests WHERE senior_id = $1`, [SENIOR_ID])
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

  // Manager finance parity (D-PAYOUT): an active ADMIN may be the recipient.
  it('parity: an active ADMIN as the recipient is confirmed', async () => {
    const id = await seedPayout(POST_CUTOFF, app.manager.id)
    const res = await confirm(app.manager, id, { recipientAdminId: app.admin.id })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(await statusOf(id)).toBe('PAID')
    expect(await confirmations(id)).toEqual([
      { receiver_id: app.admin.id, manager_id: app.manager.id },
    ])
  })

  it("AC 4: another manager's payout is refused by the service", async () => {
    const id = await seedPayout(POST_CUTOFF, app.otherManager.id)
    await expectRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('SR-H-1: his own payout on an archived project is refused by the service', async () => {
    const id = await seedPayout(POST_CUTOFF, app.manager.id, ARCHIVED_PROJECT_ID)
    await expectRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('SR-M-2: a missing payout is the same 403 as a foreign one', async () => {
    const res = await confirm(app.manager, ABSENT_ID)
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  /** A batch whose PAYOUT row carries his live project and one income on `incomeProject`. */
  async function seedBatch(incomeProject: string) {
    const requestId = randomUUID()
    await q(
      `INSERT INTO payout_requests (id, senior_id, income_amount, payable_amount, contract_address)
       VALUES ($1, $2, 1000, 300, 'n/a')`,
      [requestId, SENIOR_ID],
    )
    const id = await seedPayout(POST_CUTOFF, app.manager.id)
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, project_id, period_month,
         tx_date, created_by, payout_request_id)
       VALUES ($1, 'SENIOR_INCOME', 'PAID', 700, 'USD', $2, $3, $4, now(), $2, $5)`,
      [randomUUID(), SENIOR_ID, incomeProject, POST_CUTOFF, requestId],
    )
    await q(`UPDATE transactions SET payout_request_id = $1 WHERE id = $2`, [requestId, id])
    return id
  }

  // QA-LOW-5 (#1721): "confirm payment" is offered exactly where the confirmation accepts it.
  it('the list and the detail tell him which payouts the confirmation accepts', async () => {
    type Row = { id: string; canConfirmPayout?: boolean | null }
    const cases = {
      live: { id: await seedPayout(POST_CUTOFF, app.manager.id), accepted: true },
      liveBatch: { id: await seedBatch(PROJECT_ID), accepted: true },
      archived: {
        id: await seedPayout(POST_CUTOFF, app.manager.id, ARCHIVED_PROJECT_ID),
        accepted: false,
      },
      archivedInBatch: { id: await seedBatch(ARCHIVED_PROJECT_ID), accepted: false },
    }
    const expected = Object.fromEntries(Object.values(cases).map((c) => [c.id, c.accepted]))
    const flags = (rows: Row[]) =>
      Object.fromEntries(
        rows.filter((r) => r.id in expected).map((r) => [r.id, r.canConfirmPayout]),
      )

    // Not `Client.query`: the privilege reporter wraps it per client, so a client from an earlier test
    // keeps the unspied one. Every statement passes `submit`.
    const submit = vi.spyOn(Query.prototype, 'submit')
    const list = await app.call(app.manager, 'GET', '/api/transactions')
    const sqls = submit.mock.contexts.map((sent) => String((sent as { text?: string }).text))
    submit.mockRestore()
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    expect(flags(list.body as Row[])).toEqual(expected)
    // One read of the archived batches for all four payouts, never one per row.
    expect(sqls.filter((text) => /"projects"\."archived_at" is not null/.test(text))).toHaveLength(
      1,
    )

    const details = await Promise.all(
      Object.keys(expected).map((id) => app.call(app.manager, 'GET', `/api/transactions/${id}`)),
    )
    expect(flags(details.map((res) => res.body as Row))).toEqual(expected)

    // An ADMIN reads the field nowhere: his button does not depend on it.
    const admin = await app.call(app.admin, 'GET', `/api/transactions/${cases.live.id}`)
    expect(admin.status).toBe(200)
    expect(admin.body).not.toHaveProperty('canConfirmPayout')

    // The write agrees with the flag on every one of them.
    for (const { id, accepted } of Object.values(cases)) {
      if (!accepted) {
        await expectRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
        continue
      }
      const res = await confirm(app.manager, id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
    }
    // Confirmed: nothing left to offer.
    const after = await app.call(app.manager, 'GET', `/api/transactions/${cases.live.id}`)
    expect(after.body).toMatchObject({ status: 'PAID', canConfirmPayout: false })
  })

  it('SR-H-1: an archived project anywhere in his batch refuses it, not only the primary one', async () => {
    await expectRefused(
      await seedBatch(ARCHIVED_PROJECT_ID),
      {},
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
    // Control: the same batch with a live income project is confirmed, so the archive is the cause.
    const live = await confirm(app.manager, await seedBatch(PROJECT_ID))
    expect(live.status, JSON.stringify(live.body)).toBe(201)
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
