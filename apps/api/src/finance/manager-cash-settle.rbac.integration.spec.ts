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
 * Manager-role plan PR 7b (AC 4, 6, 8) over the real app and a real DB: the MANAGER settles a senior
 * IOU of his own post-cutoff snapshot from his own pocket
 * (`POST /pending-settlements/by-source-transaction/:id/settle-company`). Another payer, the company
 * account, another manager's or a legacy IOU, and an old date are refused by the service.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-settle.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e05'
const SENIOR_ID = nsId(NS, 0x10)
const PROJECT_ID = nsId(NS, 0x20)
const POST_CUTOFF = '2026-12'
const LEGACY = '2026-11'
const FILE_RECEIPT = { receiptExternalUrl: 'https://drive.google.com/file/pm7b-settle-receipt' }

const kyivDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Kyiv',
  })
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code
/** The settled row in a settle response body (`created[0]`). */
const createdOf = (res: { body: unknown }) =>
  (res.body as { created: Record<string, unknown>[] }).created[0]

describe.skipIf(!hasDatabaseUrl())('PR 7b — MANAGER senior IOU settle over HTTP', () => {
  let app: ManagerDenyApp
  let seq = 0

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const stateOf = async (sourceId: string) => {
    const [row] = await q<{ status: string; sender_id: string | null; ob: string }>(
      `SELECT t.status, t.sender_id, o.status AS ob FROM transactions t
       JOIN pending_obligations o ON o.source_transaction_id = t.id WHERE t.id = $1`,
      [sourceId],
    )
    return row
  }

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE project_id = $1`
    await q(`DELETE FROM pending_obligations WHERE creditor_user_id = $1`, [SENIOR_ID])
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${txs})`, [PROJECT_ID])
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [PROJECT_ID])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [PROJECT_ID],
    )
    await q(`DELETE FROM transactions WHERE project_id = $1`, [PROJECT_ID])
    await q(`DELETE FROM documents WHERE owner_id = $1`, [SENIOR_ID])
    await q(`DELETE FROM projects WHERE id = $1`, [PROJECT_ID])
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
       VALUES ($1, 'PM7b settle', 'PM7b Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJECT_ID, SENIOR_ID, app.manager.id],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  /** A senior IOU the company owes, booked 60 days ago with the snapshot PR 7a stamps on it. */
  async function seedIou(periodMonth: string, managerId: string | null) {
    const id = randomUUID()
    const amount = 200 + ++seq
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_label, receiver_id, recipient_id,
         project_id, period_month, tx_date, created_by, manager_id, manager_share_percent,
         manager_share_percent_source)
       VALUES ($1, 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', $2, 'USDT', 'COMPANY', $3, $3, $4, $5,
         now() - interval '60 days', $6, $7,
         CASE WHEN $7::uuid IS NULL THEN NULL ELSE 10 END,
         CASE WHEN $7::uuid IS NULL THEN NULL ELSE 'USER_DEFAULT' END)`,
      [id, amount, SENIOR_ID, PROJECT_ID, periodMonth, app.admin.id, managerId],
    )
    await q(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, source_transaction_id, amount,
         currency, status)
       VALUES ($1, 'COMPANY', $2, $3, 'USDT', 'PENDING')`,
      [SENIOR_ID, id, amount],
    )
    return id
  }

  const settle = (who: Session, sourceId: string, extra: Record<string, unknown> = {}) =>
    app.call(
      who,
      'POST',
      `/api/pending-settlements/by-source-transaction/${sourceId}/settle-company`,
      {
        fundingSource: 'ADMIN_PERSONAL',
        currency: 'USD',
        ...FILE_RECEIPT,
        ...extra,
      },
    )

  async function expectSettleRefused(
    sourceId: string,
    extra: Record<string, unknown>,
    code: string,
  ) {
    const res = await settle(app.manager, sourceId, extra)
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe(code)
    expect(await stateOf(sourceId)).toMatchObject({ status: 'PENDING_PAYMENT', ob: 'PENDING' })
  }

  it('AC 4 + 8: he settles his own IOU from his own pocket', async () => {
    for (const extra of [{}, { payerAdminId: app.manager.id }]) {
      const id = await seedIou(POST_CUTOFF, app.manager.id)
      const res = await settle(app.manager, id, extra)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await stateOf(id)).toEqual({ status: 'PAID', sender_id: app.manager.id, ob: 'PAID' })
      // Fix round 8 (SO7 SO-1): the response row is his list's projection; his own receipt shows.
      expect(createdOf(res)).toMatchObject({
        id,
        status: 'PAID',
        receiptExternalUrl: FILE_RECEIPT.receiptExternalUrl,
        receiverId: null,
        senderId: null,
        notes: null,
      })
    }
  })

  it('AC 8: an ADMIN as the payer is refused', async () => {
    const id = await seedIou(POST_CUTOFF, app.manager.id)
    await expectSettleRefused(
      id,
      { payerAdminId: app.admin.id },
      'FINANCE_MANAGER_CASH_PARTY_NOT_SELF',
    )
  })

  it('AC 8: company-account funding is ADMIN only', async () => {
    const id = await seedIou(POST_CUTOFF, app.manager.id)
    await expectSettleRefused(
      id,
      {
        fundingSource: 'COMPANY_ACCOUNT',
        currency: 'USDT',
        receiptExternalUrl: 'https://etherscan.io/tx/0xpm7b',
      },
      'FINANCE_MANAGER_CASH_ADMIN_ONLY',
    )
  })

  it("AC 4: another manager's IOU is refused by the service", async () => {
    const id = await seedIou(POST_CUTOFF, app.otherManager.id)
    await expectSettleRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('SR-H-1: his own IOU on an archived project is refused by the service', async () => {
    const id = await seedIou(POST_CUTOFF, app.manager.id)
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJECT_ID])
    try {
      await expectSettleRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
    } finally {
      await q(`UPDATE projects SET archived_at = NULL WHERE id = $1`, [PROJECT_ID])
    }
  })

  it('AC 4: a legacy IOU (no snapshot) is refused by the service', async () => {
    const id = await seedIou(LEGACY, null)
    await expectSettleRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('AC 4: an unknown source row answers the same refusal (no existence oracle)', async () => {
    const res = await settle(app.manager, randomUUID())
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  it('AC 6: a date older than the window is refused (MANAGER is not backdate-exempt)', async () => {
    const id = await seedIou(POST_CUTOFF, app.manager.id)
    const res = await settle(app.manager, id, { txDate: kyivDay(-40) })
    expect(res.status).toBe(400)
    expect(codeOf(res)).toBe('FINANCE_TX_DATE_TOO_OLD')
    expect(await stateOf(id)).toMatchObject({ status: 'PENDING_PAYMENT', ob: 'PENDING' })
  })

  it("ADMIN unchanged: another manager's IOU, a legacy one and an old date settle", async () => {
    for (const id of [
      await seedIou(POST_CUTOFF, app.otherManager.id),
      await seedIou(LEGACY, null),
    ]) {
      const res = await settle(app.admin, id, { txDate: kyivDay(-40) })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await stateOf(id)).toEqual({ status: 'PAID', sender_id: app.admin.id, ob: 'PAID' })
    }
  })

  // Fix round 7 (SO-2; owner decision 2026-12-08): an IOU that already carries a receipt he did not
  // bind settles without a new one and keeps it; sending one is the scope 403 and the row is unchanged.
  describe('a receipt already on his IOU', () => {
    const ADMIN_LINK = 'https://example.com/pm7b-settle-admin-receipt'
    const receiptOf = async (id: string) =>
      (
        await q<{ url: string | null }>(
          `SELECT receipt_external_url AS url FROM transactions WHERE id = $1`,
          [id],
        )
      )[0]?.url
    async function seedWithAdminLink() {
      const id = await seedIou(POST_CUTOFF, app.manager.id)
      await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = $2`, [ADMIN_LINK, id])
      await q(
        `INSERT INTO transaction_audit_log (actor_id, target_id, action, metadata)
         VALUES ($1, $2, 'ATTACH', jsonb_build_object('newDocId', null, 'newExtUrl', $3::text))`,
        [app.admin.id, id, ADMIN_LINK],
      )
      return id
    }

    it('he settles it without a receipt; the ADMIN one stays and is still not his to read', async () => {
      const id = await seedWithAdminLink()
      const list = await app.call(app.manager, 'GET', '/api/transactions')
      const row = (
        list.body as { id: string; payKeepsReceipt?: boolean; receiptExternalUrl: string | null }[]
      ).find((r) => r.id === id)
      expect(row).toMatchObject({ payKeepsReceipt: true, receiptExternalUrl: null })

      const res = await settle(app.manager, id, { receiptExternalUrl: undefined })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await stateOf(id)).toEqual({ status: 'PAID', sender_id: app.manager.id, ob: 'PAID' })
      expect(await receiptOf(id)).toBe(ADMIN_LINK)
      // Fix round 8 (SO7 SO-1): the 201 body names no field of the kept receipt either.
      expect(createdOf(res)).toMatchObject({
        id,
        receiptExternalUrl: null,
        receiptDocumentId: null,
        receiverId: null,
        senderId: null,
        createdBy: null,
        notes: null,
      })
    })

    it('with a receipt it is the scope 403 and the row is unchanged', async () => {
      const id = await seedWithAdminLink()
      await expectSettleRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      expect(await receiptOf(id)).toBe(ADMIN_LINK)
    })

    it('ADMIN unchanged: he settles over it with his own receipt', async () => {
      const id = await seedWithAdminLink()
      const res = await settle(app.admin, id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await receiptOf(id)).toBe(FILE_RECEIPT.receiptExternalUrl)
      expect(createdOf(res)).toMatchObject({
        receiptExternalUrl: FILE_RECEIPT.receiptExternalUrl,
        receiverId: SENIOR_ID,
        createdBy: app.admin.id,
      })
    })
  })

  // Fix round 8 (QA-LOW-9, Master A1): a kept receipt meets the same USDT rule an ADMIN settle's
  // receipt does (`receiptMandatoryError`); a refusal leaves the row as it was.
  describe('the USDT rule on a kept receipt', () => {
    const EXPLORER = `https://etherscan.io/tx/0x${'a'.repeat(64)}`
    async function seedKept(kept: { file: true } | { url: string }) {
      const id = await seedIou(POST_CUTOFF, app.manager.id)
      if ('file' in kept) {
        const [doc] = await q<{ id: string }>(
          `INSERT INTO documents (owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
           VALUES ($1, 'RECEIPT', 'r.pdf', $2, 1, 'application/pdf', $3) RETURNING id`,
          [SENIOR_ID, `pm8-settle/${id}`, app.admin.id],
        )
        await q(`UPDATE transactions SET receipt_document_id = $1 WHERE id = $2`, [doc!.id, id])
      } else {
        await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = $2`, [kept.url, id])
      }
      return id
    }
    const noReceipt = { receiptExternalUrl: undefined }

    it('a kept file in USDT is RECEIPT_USDT_LINK_ONLY; a kept plain link is LINK_REQUIRED', async () => {
      for (const [kept, code] of [
        [{ file: true }, 'RECEIPT_USDT_LINK_ONLY'],
        [{ url: 'https://example.com/pm8-plain' }, 'RECEIPT_USDT_LINK_REQUIRED'],
      ] as const) {
        const id = await seedKept(kept)
        const res = await settle(app.manager, id, { ...noReceipt, currency: 'USDT' })
        expect(res.status, JSON.stringify(res.body)).toBe(400)
        expect(JSON.stringify(res.body)).toContain(code)
        expect(await stateOf(id)).toMatchObject({ status: 'PENDING_PAYMENT', ob: 'PENDING' })
      }
    })

    it('a kept explorer link settles in USDT; a kept file settles in USD', async () => {
      for (const [kept, currency] of [
        [{ url: EXPLORER }, 'USDT'],
        [{ file: true }, 'USD'],
      ] as const) {
        const id = await seedKept(kept)
        const res = await settle(app.manager, id, { ...noReceipt, currency })
        expect(res.status, JSON.stringify(res.body)).toBe(201)
        expect(await stateOf(id)).toMatchObject({ status: 'PAID', ob: 'PAID' })
      }
    })
  })
})
