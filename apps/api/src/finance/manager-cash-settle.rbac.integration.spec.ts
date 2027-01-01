import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Query } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 7b (AC 4, 6, 8) over the real app and a real DB: the MANAGER settles a senior
 * IOU of his own post-cutoff snapshot from his own pocket or an active ADMIN's
 * (`POST /pending-settlements/by-source-transaction/:id/settle-admin`). The company account,
 * another manager's or a legacy IOU, and an old date are refused by the service.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-settle.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e05'
const SENIOR_ID = nsId(NS, 0x10)
const PROJECT_ID = nsId(NS, 0x20)
const ARCHIVED_PROJECT_ID = nsId(NS, 0x21)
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
    const PROJECT_IDS = [PROJECT_ID, ARCHIVED_PROJECT_ID]
    const txs = `SELECT id FROM transactions WHERE project_id = ANY($1)`
    await q(`DELETE FROM pending_obligations WHERE creditor_user_id = $1`, [SENIOR_ID])
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${txs})`, [PROJECT_IDS])
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [PROJECT_IDS])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [PROJECT_IDS],
    )
    await q(`DELETE FROM transactions WHERE project_id = ANY($1)`, [PROJECT_IDS])
    await q(`DELETE FROM documents WHERE owner_id = $1`, [SENIOR_ID])
    await q(`DELETE FROM projects WHERE id = ANY($1)`, [PROJECT_IDS])
    await q(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
  }

  // S2 (L-B, D11): an ADMIN settle with no payer resolves the sole active ADMIN.
  let restoreSoleAdmin: (() => Promise<void>) | undefined

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    restoreSoleAdmin = await isolateSoleAdmin(drizzle(app.pool), app.admin.id)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'PM7b senior', 'SENIOR')`,
      [SENIOR_ID, `senior-${NS}@pm7b.spec`],
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id,
         archived_at)
       VALUES ($1, 'PM7b settle', 'PM7b Co', 'Other', now(), $2, 1000, 'ACTIVE', $3, NULL),
         ($4, 'PM7b settle archived', 'PM7b Co', 'Other', now(), $2, 1000, 'ACTIVE', $3, now())`,
      [PROJECT_ID, SENIOR_ID, app.manager.id, ARCHIVED_PROJECT_ID],
    )
  }, 300_000)

  afterAll(async () => {
    await restoreSoleAdmin?.()
    if (app) await cleanup()
    await app?.close()
  })

  /** A senior IOU the company owes, booked 60 days ago with the snapshot PR 7a stamps on it. */
  async function seedIou(
    periodMonth: string,
    managerId: string | null,
    projectId: string = PROJECT_ID,
    type: 'SENIOR_PENDING_PAYOUT' | 'DROP_PENDING_PAYOUT' = 'SENIOR_PENDING_PAYOUT',
  ) {
    const id = randomUUID()
    const amount = 200 + ++seq
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_label, receiver_id, recipient_id,
         project_id, period_month, tx_date, created_by, manager_id, manager_share_percent,
         manager_share_percent_source)
       VALUES ($1, $8, 'PENDING_PAYMENT', $2, 'USDT', 'COMPANY', $3, $3, $4, $5,
         now() - interval '60 days', $6, $7,
         CASE WHEN $7::uuid IS NULL THEN NULL ELSE 10 END,
         CASE WHEN $7::uuid IS NULL THEN NULL ELSE 'USER_DEFAULT' END)`,
      [id, amount, SENIOR_ID, projectId, periodMonth, app.admin.id, managerId, type],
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
      `/api/pending-settlements/by-source-transaction/${sourceId}/settle-admin`,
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

  // Manager finance parity (D2 / D-AUDIT): an active ADMIN may be the payer; the PAY entry names
  // him as the paying manager.
  it('parity: an active ADMIN as the payer settles it, his PAY entry names him', async () => {
    const id = await seedIou(POST_CUTOFF, app.manager.id)
    const res = await settle(app.manager, id, { payerAdminId: app.admin.id })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(await stateOf(id)).toEqual({ status: 'PAID', sender_id: app.admin.id, ob: 'PAID' })
    const entries = await q<{ actor_id: string; metadata: Record<string, unknown> }>(
      `SELECT actor_id, metadata FROM transaction_audit_log WHERE target_id = $1 AND action = 'PAY'`,
      [id],
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      actor_id: app.manager.id,
      metadata: { payingManagerId: app.manager.id },
    })
  })

  // Company-account removal S2: COMPANY_ACCOUNT is no settle funding any more. The schema
  // refuses it (400) for every role, before any role check; the IOU stays open (AC 1).
  it('AC 8 (S2): company-account funding is rejected by the schema for every role (400)', async () => {
    for (const who of [app.admin, app.manager]) {
      const id = await seedIou(POST_CUTOFF, app.manager.id)
      const res = await settle(who, id, {
        fundingSource: 'COMPANY_ACCOUNT',
        currency: 'USDT',
        receiptExternalUrl:
          'https://etherscan.io/tx/0xad3eb06ac7221d9a11e957e0f4d1a7ff478a25e68ddcde872068120ea4e125ef',
      })
      expect(res.status).toBe(400)
      // The Zod filter lists field paths only to an ADMIN; other roles get the bare 400.
      expect((res.body as { errors?: { path: string }[] }).errors?.map((e) => e.path)).toEqual(
        who === app.admin ? ['fundingSource'] : undefined,
      )
      expect(await stateOf(id)).toMatchObject({ status: 'PENDING_PAYMENT', ob: 'PENDING' })
    }
  })

  it("AC 4: another manager's IOU is refused by the service", async () => {
    const id = await seedIou(POST_CUTOFF, app.otherManager.id)
    await expectSettleRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
  })

  // SR-L-1 of #1617: the DROP rows go through the same scope as the SENIOR ones, over HTTP too.
  it("DROP_PENDING_PAYOUT: he reads and settles his own; another manager's is absent and refused", async () => {
    const own = await seedIou(POST_CUTOFF, app.manager.id, PROJECT_ID, 'DROP_PENDING_PAYOUT')
    const foreign = await seedIou(
      POST_CUTOFF,
      app.otherManager.id,
      PROJECT_ID,
      'DROP_PENDING_PAYOUT',
    )

    const list = await app.call(app.manager, 'GET', '/api/transactions')
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    const listed = (list.body as { id: string; type: string }[]).filter(
      (r) => r.id === own || r.id === foreign,
    )
    expect(listed).toEqual([expect.objectContaining({ id: own, type: 'DROP_PENDING_PAYOUT' })])

    const refused = await settle(app.manager, foreign)
    expect(refused.status, JSON.stringify(refused.body)).toBe(403)
    expect(codeOf(refused)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
    expect(await stateOf(foreign)).toMatchObject({ status: 'PENDING_PAYMENT', ob: 'PENDING' })

    const res = await settle(app.manager, own)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(await stateOf(own)).toEqual({ status: 'PAID', sender_id: app.manager.id, ob: 'PAID' })
  })

  // #1721: "pay" is offered exactly where the settle accepts it.
  it('the list and the detail tell him which pending payouts the settle accepts', async () => {
    type Row = { id: string; canSettlePendingPayout?: boolean | null }
    const DROP = 'DROP_PENDING_PAYOUT'
    const me = app.manager.id
    const cases = [
      { id: await seedIou(POST_CUTOFF, me), accepted: true },
      { id: await seedIou(POST_CUTOFF, me, PROJECT_ID, DROP), accepted: true },
      { id: await seedIou(POST_CUTOFF, me, ARCHIVED_PROJECT_ID), accepted: false },
      { id: await seedIou(POST_CUTOFF, me, ARCHIVED_PROJECT_ID, DROP), accepted: false },
    ]
    const expected = Object.fromEntries(cases.map((c) => [c.id, c.accepted]))
    const flags = (rows: Row[]) =>
      Object.fromEntries(
        rows.filter((r) => r.id in expected).map((r) => [r.id, r.canSettlePendingPayout]),
      )

    // Not `Client.query`: the privilege reporter wraps it per client. Every statement passes `submit`.
    const submit = vi.spyOn(Query.prototype, 'submit')
    const list = await app.call(app.manager, 'GET', '/api/transactions')
    const sqls = submit.mock.contexts.map((sent) => String((sent as { text?: string }).text))
    submit.mockRestore()
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    expect(flags(list.body as Row[])).toEqual(expected)
    // One read of the live projects for all four rows, never one per row.
    expect(sqls.filter((text) => /^select "id" from "projects" where/.test(text))).toHaveLength(1)

    const details = await Promise.all(
      cases.map(({ id }) => app.call(app.manager, 'GET', `/api/transactions/${id}`)),
    )
    expect(flags(details.map((res) => res.body as Row))).toEqual(expected)

    // An ADMIN reads the field nowhere: his button does not depend on it.
    const admin = await app.call(app.admin, 'GET', `/api/transactions/${cases[0]!.id}`)
    expect(admin.status).toBe(200)
    expect(admin.body).not.toHaveProperty('canSettlePendingPayout')

    // The write agrees with the flag on every one of them.
    for (const { id, accepted } of cases) {
      if (!accepted) {
        await expectSettleRefused(id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
        continue
      }
      // In upper case: the scope check must not depend on how the id was written.
      const res = await settle(app.manager, id.toUpperCase())
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      // Settled: nothing left to offer.
      const after = await app.call(app.manager, 'GET', `/api/transactions/${id}`)
      expect(after.body).toMatchObject({ canSettlePendingPayout: false })
    }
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
  // bind settles without a new one and keeps it; sending one is refused and the row is unchanged
  // (the 409 since fix round 10, CPY-L-1: his dialog is stale).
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

    it('with a receipt it is the 409 and the row is unchanged', async () => {
      const id = await seedWithAdminLink()
      const res = await settle(app.manager, id, {})
      expect(res.status, JSON.stringify(res.body)).toBe(409)
      expect(codeOf(res)).toBe('FINANCE_MANAGER_RECEIPT_CHANGED')
      expect(await stateOf(id)).toMatchObject({ status: 'PENDING_PAYMENT', ob: 'PENDING' })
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

  // Fix round 9 (SO8 SO-1, CPY-M-1; Master A1 withdraws the fix-8 QA-LOW-9 rule): the kept receipt
  // stays unchanged in every currency. A web-shaped senior settle sends no `currency`; the server
  // resolves the IOU's own USDT, and the kept ADMIN receipt stays on the row.
  describe('a kept receipt on a USDT IOU (web-shaped settle, no currency)', () => {
    async function seedKept(kept: { file: true } | { url: string }) {
      const id = await seedIou(POST_CUTOFF, app.manager.id)
      if ('file' in kept) {
        const [doc] = await q<{ id: string }>(
          `INSERT INTO documents (owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
           VALUES ($1, 'RECEIPT', 'r.pdf', $2, 1, 'application/pdf', $3) RETURNING id`,
          [SENIOR_ID, `pm9-settle/${id}`, app.admin.id],
        )
        await q(`UPDATE transactions SET receipt_document_id = $1 WHERE id = $2`, [doc!.id, id])
      } else {
        await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = $2`, [kept.url, id])
      }
      return id
    }
    const receiptRow = async (id: string) =>
      (
        await q<{ doc: string | null; url: string | null }>(
          `SELECT receipt_document_id AS doc, receipt_external_url AS url FROM transactions WHERE id = $1`,
          [id],
        )
      )[0]

    it.each([
      ['a kept file', { file: true } as const],
      ['a kept plain link', { url: 'https://example.com/pm9-plain' }],
    ])('%s settles and the row keeps the ADMIN receipt', async (_l, kept) => {
      const id = await seedKept(kept)
      const before = await receiptRow(id)
      const res = await settle(app.manager, id, {
        receiptExternalUrl: undefined,
        currency: undefined,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await stateOf(id)).toMatchObject({ status: 'PAID', ob: 'PAID' })
      expect(await receiptRow(id)).toEqual(before)
      expect(before?.doc ?? before?.url).toBeTruthy()
    })
  })

  // Fix round 9 (QA-MED-1 = SO8 SO-3 widened, SR-M-1): his settle response names no payee and no
  // payout request: `creditorUserId`, `debtorUserId` and `payoutRequestId` are always null for
  // him. ADMIN unchanged.
  describe('the obligation in the settle response', () => {
    async function seedLinkedIou(managerId: string | null) {
      const id = await seedIou(POST_CUTOFF, managerId)
      const [pr] = await q<{ id: string }>(
        `INSERT INTO payout_requests (senior_id, income_amount, payable_amount, contract_address)
         VALUES ($1, 100, 100, 'pm9-contract') RETURNING id`,
        [app.admin.id],
      )
      await q(
        `UPDATE pending_obligations SET payout_request_id = $1, debtor_user_id = $2
         WHERE source_transaction_id = $3`,
        [pr!.id, app.admin.id, id],
      )
      return { id, payoutRequestId: pr!.id }
    }
    const obligationOf = (res: { body: unknown }) =>
      (res.body as { obligation: Record<string, unknown> }).obligation

    it('MANAGER: creditorUserId, debtorUserId and payoutRequestId are null', async () => {
      const { id } = await seedLinkedIou(app.manager.id)
      const res = await settle(app.manager, id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(obligationOf(res)).toMatchObject({
        status: 'PAID',
        creditorUserId: null,
        debtorUserId: null,
        payoutRequestId: null,
      })
    })

    it('ADMIN: the real values', async () => {
      const { id, payoutRequestId } = await seedLinkedIou(app.manager.id)
      const res = await settle(app.admin, id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(obligationOf(res)).toMatchObject({
        status: 'PAID',
        creditorUserId: SENIOR_ID,
        debtorUserId: app.admin.id,
        payoutRequestId,
      })
    })
  })
})
