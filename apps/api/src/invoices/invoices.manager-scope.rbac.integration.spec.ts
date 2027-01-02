import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Invoices: MANAGER scope over HTTP. Manager-role plan PR 3b kept an invoice counterparty-only;
 * issue #1615 group 5 grants the read: a MANAGER lists and opens his own invoices PLUS the invoices
 * of rows in his snapshot scope (`managerSnapshotScope`, the predicate of his transaction reads).
 * Owner decisions 2026-12-11: he sees the counterparty and signer names and ids (D1), never the PDF
 * (D2: `documentId` null, `pdfAvailable` false, the documents routes 404). `sign` stays
 * counterparty-only. Manager A never reaches B's row nor a row of his own project that carries no
 * snapshot of his; B is his mirror. SI / PO: a SENIOR_INCOME and an aggregated PAYOUT invoice in
 * A's scope, so the branch is proven beyond SALARY.
 */

const NS = 'b3b30005-0005'
const JUN_A = nsId(NS, 10)
const JUN_B = nsId(NS, 11)
const SEN_A = nsId(NS, 12)
const SEN_B = nsId(NS, 13)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
// A: snapshot A; B: snapshot B; NOSNAP: A's project now, but no manager snapshot on the row;
// OWN: the manager A is the counterparty himself (no snapshot); SI / PO: A's SENIOR_INCOME and
// PAYOUT snapshot rows (the PAYOUT counterparty is its sender).
const TX = {
  A: nsId(NS, 40),
  B: nsId(NS, 41),
  NOSNAP: nsId(NS, 42),
  OWN: nsId(NS, 43),
  SI: nsId(NS, 44),
  PO: nsId(NS, 45),
}
const DOC = {
  A: nsId(NS, 50),
  B: nsId(NS, 51),
  NOSNAP: nsId(NS, 52),
  OWN: nsId(NS, 53),
  SI: nsId(NS, 54),
  PO: nsId(NS, 55),
}
const SIG_A = nsId(NS, 60)
const USERS = [JUN_A, JUN_B, SEN_A, SEN_B]

const ids = (body: unknown): string[] =>
  (body as { transactionId: string }[]).map((i) => i.transactionId)

describe.skipIf(!hasDatabaseUrl())('invoices — MANAGER scope over HTTP (#1615 group 5)', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM invoice_signatures WHERE transaction_id = ANY($1::uuid[])`, [
      Object.values(TX),
    ])
    await q(`DELETE FROM transactions WHERE id = ANY($1::uuid[])`, [Object.values(TX)])
    await q(`DELETE FROM document_access_log WHERE target_id = ANY($1::uuid[])`, [
      Object.values(DOC),
    ])
    await q(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [Object.values(DOC)])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [[PROJ_A, PROJ_B]])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role, created_by_id) VALUES
         ($1::uuid, $1::text || '@invoices.spec', 'Invoices spec junior A', 'JUNIOR', $5),
         ($2::uuid, $2::text || '@invoices.spec', 'Invoices spec junior B', 'JUNIOR', $6),
         ($3::uuid, $3::text || '@invoices.spec', 'Invoices spec senior A', 'SENIOR', $5),
         ($4::uuid, $4::text || '@invoices.spec', 'Invoices spec senior B', 'SENIOR', $6)`,
      [JUN_A, JUN_B, SEN_A, SEN_B, app.manager.id, app.otherManager.id],
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Invoices A', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $5),
              ($2, 'Invoices B', 'Scope Co', 'Other', now(), $4, 1000, 'ACTIVE', $6)`,
      [PROJ_A, PROJ_B, SEN_A, SEN_B, app.manager.id, app.otherManager.id],
    )
    // [tx, doc, type, counterparty (the document owner), sender, receiver, project, manager]
    const rows = [
      [TX.A, DOC.A, 'SALARY', JUN_A, null, JUN_A, PROJ_A, app.manager.id],
      [TX.B, DOC.B, 'SALARY', JUN_B, null, JUN_B, PROJ_B, app.otherManager.id],
      [TX.NOSNAP, DOC.NOSNAP, 'SALARY', JUN_A, null, JUN_A, PROJ_A, null],
      [TX.OWN, DOC.OWN, 'SALARY', app.manager.id, null, app.manager.id, null, null],
      [TX.SI, DOC.SI, 'SENIOR_INCOME', SEN_A, null, SEN_A, PROJ_A, app.manager.id],
      [TX.PO, DOC.PO, 'PAYOUT', SEN_A, SEN_A, app.admin.id, PROJ_A, app.manager.id],
    ] as const
    for (const [tx, doc, type, owner, sender, receiver, project, manager] of rows) {
      await q(
        `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
         VALUES ($1, $2, 'INVOICE', 'invoice.pdf', $3, 10, 'application/pdf', $4)`,
        [doc, owner, `invoices-scope-spec/${doc}.pdf`, app.admin.id],
      )
      await q(
        `INSERT INTO transactions (id, type, status, amount, tx_date, period_month, created_by, sender_id, receiver_id, project_id, manager_id, invoice_document_id)
         VALUES ($1, $2, 'PAID', 1000, now(), to_char(now(), 'YYYY-MM'), $3, $4, $5, $6, $7, $8)`,
        [tx, type, app.admin.id, sender, receiver, project, manager, doc],
      )
    }
    // SR-M-2: the counterparty already signed A's row — the manager reads the signer, not the PDF.
    await q(
      `INSERT INTO invoice_signatures (id, transaction_id, signer_role, signer_id, pdf_hash, method)
       VALUES ($1, $2, 'COUNTERPARTY', $3, repeat('a', 64), 'MANUAL_CLICK')`,
      [SIG_A, TX.A, JUN_A],
    )
  }, 120_000)

  afterAll(async () => {
    if (!app) return
    await cleanup()
    await app.close()
  })

  const cases: [string, () => Session, string, string, string, string][] = [
    ['A', () => app.manager, TX.A, TX.B, JUN_A, 'Invoices spec junior A'],
    ['B', () => app.otherManager, TX.B, TX.A, JUN_B, 'Invoices spec junior B'],
  ]

  it.each(cases)(
    'manager %s: lists and opens the invoice of his snapshot row with names, no PDF; never the other manager row',
    async (_n, who, mine, theirs, counterpartyId, counterpartyName) => {
      const list = await app.call(who(), 'GET', '/api/invoices')
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      expect(ids(list.body)).toContain(mine)
      expect(ids(list.body)).not.toContain(theirs)
      expect(ids(list.body)).not.toContain(TX.NOSNAP)
      const item = (list.body as { transactionId: string; counterpartyName: string }[]).find(
        (i) => i.transactionId === mine,
      )
      expect(item?.counterpartyName).toBe(counterpartyName)

      const detail = await app.call(who(), 'GET', `/api/invoices/${mine}`)
      expect(detail.status, JSON.stringify(detail.body)).toBe(200)
      expect(detail.body).toMatchObject({
        transactionId: mine,
        documentId: null,
        pdfAvailable: false,
        counterpartyId,
        counterpartyName,
        amount: '1000.000000',
      })

      for (const tx of [theirs, TX.NOSNAP]) {
        const denied = await app.call(who(), 'GET', `/api/invoices/${tx}`)
        expect(denied.status, tx).toBe(403)
        expect(denied.body).toMatchObject({ code: 'INVOICE_ACCESS_DENIED' })
      }
    },
  )

  it.each(cases)(
    'manager %s: sign stays counterparty-only, in his scope or not',
    async (_n, who, mine, theirs) => {
      for (const tx of [mine, theirs, TX.NOSNAP, TX.SI, TX.PO]) {
        const res = await app.call(who(), 'POST', `/api/invoices/${tx}/sign`)
        expect(res.status, tx).toBe(403)
        expect(res.body, tx).toMatchObject({ code: 'INVOICE_NOT_COUNTERPARTY' })
      }
    },
  )

  it('SR-M-2: a counterparty signature on his scope invoice shows the signer, the PDF stays out', async () => {
    const detail = await app.call(app.manager, 'GET', `/api/invoices/${TX.A}`)
    expect(detail.status).toBe(200)
    expect(detail.body).toMatchObject({
      documentId: null,
      pdfAvailable: false,
      signatures: [
        {
          id: SIG_A,
          signerRole: 'COUNTERPARTY',
          signerId: JUN_A,
          signerName: 'Invoices spec junior A',
        },
      ],
    })
    expect((await app.call(app.manager, 'GET', `/api/documents/${DOC.A}/preview`)).status).toBe(404)
  })

  it('a SENIOR_INCOME and an aggregated PAYOUT invoice in his scope: listed and opened; 403 to the other manager', async () => {
    const list = await app.call(app.manager, 'GET', '/api/invoices')
    expect(ids(list.body)).toEqual(expect.arrayContaining([TX.SI, TX.PO]))
    for (const tx of [TX.SI, TX.PO]) {
      const detail = await app.call(app.manager, 'GET', `/api/invoices/${tx}`)
      expect(detail.status, tx).toBe(200)
      expect(detail.body, tx).toMatchObject({
        documentId: null,
        pdfAvailable: false,
        counterpartyId: SEN_A,
        counterpartyName: 'Invoices spec senior A',
      })
    }
    // The PAYOUT here has no linked income, so its document amount is unknown: never the payable.
    const payout = await app.call(app.manager, 'GET', `/api/invoices/${TX.PO}`)
    expect(payout.body).toMatchObject({ amount: null, currency: null })
    const other = await app.call(app.otherManager, 'GET', '/api/invoices')
    expect(ids(other.body)).not.toContain(TX.SI)
    expect(ids(other.body)).not.toContain(TX.PO)
    for (const tx of [TX.SI, TX.PO]) {
      const denied = await app.call(app.otherManager, 'GET', `/api/invoices/${tx}`)
      expect(denied.status, tx).toBe(403)
      expect(denied.body).toMatchObject({ code: 'INVOICE_ACCESS_DENIED' })
    }
  })

  it('his own invoice stays visible to him with its PDF, and to no other manager', async () => {
    const list = await app.call(app.manager, 'GET', '/api/invoices')
    expect(ids(list.body)).toContain(TX.OWN)
    const detail = await app.call(app.manager, 'GET', `/api/invoices/${TX.OWN}`)
    expect(detail.status).toBe(200)
    expect(detail.body).toMatchObject({
      documentId: DOC.OWN,
      pdfAvailable: true,
      counterpartyId: app.manager.id,
    })

    const other = await app.call(app.otherManager, 'GET', '/api/invoices')
    expect(ids(other.body)).not.toContain(TX.OWN)
    expect((await app.call(app.otherManager, 'GET', `/api/invoices/${TX.OWN}`)).status).toBe(403)
  })

  it('the documents INVOICE tab and the by-id routes still hide his people invoice files', async () => {
    for (const who of [app.manager, app.otherManager]) {
      const tab = await app.call(who, 'GET', '/api/documents?category=INVOICE')
      expect(tab.status).toBe(200)
      for (const doc of [DOC.A, DOC.B, DOC.NOSNAP, DOC.SI, DOC.PO]) {
        expect(JSON.stringify(tab.body)).not.toContain(doc)
        for (const route of ['download', 'preview']) {
          const res = await app.call(who, 'GET', `/api/documents/${doc}/${route}`)
          expect(res.status, `${doc} ${route}`).toBe(404)
        }
      }
    }
  })

  it('the ADMIN control reaches every invoice; no refusal wrote a signature', async () => {
    for (const tx of Object.values(TX)) {
      expect((await app.call(app.admin, 'GET', `/api/invoices/${tx}`)).status, tx).toBe(200)
    }
    const { rows } = await q(
      `SELECT id FROM invoice_signatures WHERE transaction_id = ANY($1::uuid[])`,
      [Object.values(TX)],
    )
    // Only the seeded SR-M-2 signature.
    expect(rows).toEqual([{ id: SIG_A }])
  })
})
