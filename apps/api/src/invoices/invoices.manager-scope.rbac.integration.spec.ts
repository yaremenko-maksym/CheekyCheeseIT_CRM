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
 * of rows in his snapshot scope (`managerSnapshotScope`, the predicate of his transaction reads),
 * with every party identity and the PDF id stripped. `sign` stays counterparty-only, and the
 * documents INVOICE tab (the PDF, with its requisites) stays owner-only. Manager A never reaches
 * B's row nor a row of his own project that carries no snapshot of his; B is his mirror.
 */

const NS = 'b3b30005-0005'
const JUN_A = nsId(NS, 10)
const JUN_B = nsId(NS, 11)
const SEN_A = nsId(NS, 12)
const SEN_B = nsId(NS, 13)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
// A: snapshot A; B: snapshot B; NOSNAP: A's project now, but no manager snapshot on the row;
// OWN: the manager A is the counterparty himself (no snapshot).
const TX = { A: nsId(NS, 40), B: nsId(NS, 41), NOSNAP: nsId(NS, 42), OWN: nsId(NS, 43) }
const DOC = { A: nsId(NS, 50), B: nsId(NS, 51), NOSNAP: nsId(NS, 52), OWN: nsId(NS, 53) }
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
    const rows = [
      [TX.A, DOC.A, JUN_A, PROJ_A, app.manager.id],
      [TX.B, DOC.B, JUN_B, PROJ_B, app.otherManager.id],
      [TX.NOSNAP, DOC.NOSNAP, JUN_A, PROJ_A, null],
      [TX.OWN, DOC.OWN, app.manager.id, null, null],
    ] as const
    for (const [tx, doc, receiver, project, manager] of rows) {
      await q(
        `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
         VALUES ($1, $2, 'INVOICE', 'invoice.pdf', $3, 10, 'application/pdf', $4)`,
        [doc, receiver, `invoices-scope-spec/${doc}.pdf`, app.admin.id],
      )
      await q(
        `INSERT INTO transactions (id, type, status, amount, tx_date, period_month, created_by, receiver_id, project_id, manager_id, invoice_document_id)
         VALUES ($1, 'SALARY', 'PAID', 1000, now(), to_char(now(), 'YYYY-MM'), $2, $3, $4, $5, $6)`,
        [tx, app.admin.id, receiver, project, manager, doc],
      )
    }
  }, 120_000)

  afterAll(async () => {
    if (!app) return
    await cleanup()
    await app.close()
  })

  const cases: [string, () => Session, string, string][] = [
    ['A', () => app.manager, TX.A, TX.B],
    ['B', () => app.otherManager, TX.B, TX.A],
  ]

  it.each(cases)(
    'manager %s: lists and opens the invoice of his snapshot row, never the other manager row',
    async (_n, who, mine, theirs) => {
      const list = await app.call(who(), 'GET', '/api/invoices')
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      expect(ids(list.body)).toContain(mine)
      expect(ids(list.body)).not.toContain(theirs)
      expect(ids(list.body)).not.toContain(TX.NOSNAP)
      const item = (list.body as { transactionId: string; counterpartyName: string }[]).find(
        (i) => i.transactionId === mine,
      )
      expect(item?.counterpartyName).toBe('—')

      const detail = await app.call(who(), 'GET', `/api/invoices/${mine}`)
      expect(detail.status, JSON.stringify(detail.body)).toBe(200)
      expect(detail.body).toMatchObject({
        transactionId: mine,
        documentId: null,
        counterpartyId: '',
        counterpartyName: '—',
        amount: '1000.000000',
      })
      expect(JSON.stringify(detail.body)).not.toContain('Invoices spec junior')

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
      for (const tx of [mine, theirs, TX.NOSNAP]) {
        const res = await app.call(who(), 'POST', `/api/invoices/${tx}/sign`)
        expect(res.status, tx).toBe(403)
        expect(res.body, tx).toMatchObject({ code: 'INVOICE_NOT_COUNTERPARTY' })
      }
    },
  )

  it('his own invoice stays visible to him unmasked, and to no other manager', async () => {
    const list = await app.call(app.manager, 'GET', '/api/invoices')
    expect(ids(list.body)).toContain(TX.OWN)
    const detail = await app.call(app.manager, 'GET', `/api/invoices/${TX.OWN}`)
    expect(detail.status).toBe(200)
    expect(detail.body).toMatchObject({ documentId: DOC.OWN, counterpartyId: app.manager.id })

    const other = await app.call(app.otherManager, 'GET', '/api/invoices')
    expect(ids(other.body)).not.toContain(TX.OWN)
    expect((await app.call(app.otherManager, 'GET', `/api/invoices/${TX.OWN}`)).status).toBe(403)
  })

  it('the documents INVOICE tab and the by-id routes still hide his people invoice files', async () => {
    for (const who of [app.manager, app.otherManager]) {
      const tab = await app.call(who, 'GET', '/api/documents?category=INVOICE')
      expect(tab.status).toBe(200)
      for (const doc of [DOC.A, DOC.B, DOC.NOSNAP]) {
        expect(JSON.stringify(tab.body)).not.toContain(doc)
        const res = await app.call(who, 'GET', `/api/documents/${doc}/download`)
        expect(res.status, doc).toBe(404)
      }
    }
  })

  it('the ADMIN control reaches every invoice; no refusal wrote a signature', async () => {
    for (const tx of Object.values(TX)) {
      expect((await app.call(app.admin, 'GET', `/api/invoices/${tx}`)).status, tx).toBe(200)
    }
    const { rows } = await q(
      `SELECT count(*)::int AS n FROM invoice_signatures WHERE transaction_id = ANY($1::uuid[])`,
      [Object.values(TX)],
    )
    expect(rows).toEqual([{ n: 0 }])
  })
})
