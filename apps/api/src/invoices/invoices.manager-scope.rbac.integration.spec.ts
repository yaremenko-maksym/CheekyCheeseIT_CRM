import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Invoices: manager-role plan PR 3b, part 3 (plan AC 3). An invoice stays counterparty-only for a
 * MANAGER (the invoice carries the company requisites and the amount; widening it to his projects
 * waits for the owner, PR body decision brief). So manager A never sees the invoice of B's project,
 * nor the one of his own project's junior, through the list, the detail, the sign endpoint or the
 * documents INVOICE tab; B is his mirror. The ADMIN control reaches both.
 */

const NS = 'b3b30005-0005'
const JUN_A = nsId(NS, 10)
const JUN_B = nsId(NS, 11)
const SEN_A = nsId(NS, 12)
const SEN_B = nsId(NS, 13)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const TX = { A: nsId(NS, 40), B: nsId(NS, 41) }
const DOC = { A: nsId(NS, 50), B: nsId(NS, 51) }
const USERS = [JUN_A, JUN_B, SEN_A, SEN_B]

describe.skipIf(!hasDatabaseUrl())('invoices — MANAGER scope over HTTP (PR 3b)', () => {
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
    for (const [doc, owner] of [
      [DOC.A, JUN_A],
      [DOC.B, JUN_B],
    ] as const) {
      await q(
        `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
         VALUES ($1, $2, 'INVOICE', 'invoice.pdf', $3, 10, 'application/pdf', $4)`,
        [doc, owner, `invoices-scope-spec/${doc}.pdf`, app.admin.id],
      )
    }
    for (const [tx, receiver, project, doc] of [
      [TX.A, JUN_A, PROJ_A, DOC.A],
      [TX.B, JUN_B, PROJ_B, DOC.B],
    ] as const) {
      await q(
        `INSERT INTO transactions (id, type, status, amount, tx_date, period_month, created_by, receiver_id, project_id, invoice_document_id)
         VALUES ($1, 'SALARY', 'PAID', 1000, now(), to_char(now(), 'YYYY-MM'), $2, $3, $4, $5)`,
        [tx, app.admin.id, receiver, project, doc],
      )
    }
  }, 120_000)

  afterAll(async () => {
    if (!app) return
    await cleanup()
    await app.close()
  })

  const cases: [string, () => Session, string[]][] = [
    ['A', () => app.manager, [TX.A, TX.B]],
    ['B', () => app.otherManager, [TX.B, TX.A]],
  ]

  it.each(cases)(
    'manager %s: no invoice of a counterparty other than himself, in his project or not',
    async (_n, who, txs) => {
      const list = await app.call(who(), 'GET', '/api/invoices')
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      for (const tx of txs) expect(JSON.stringify(list.body)).not.toContain(tx)
      for (const tx of txs) {
        const detail = await app.call(who(), 'GET', `/api/invoices/${tx}`)
        expect(detail.status, tx).toBe(403)
        expect(detail.body).toMatchObject({ code: 'INVOICE_ACCESS_DENIED' })
        expect((await app.call(who(), 'POST', `/api/invoices/${tx}/sign`)).status, tx).toBe(403)
      }
    },
  )

  it('the documents INVOICE tab and the by-id routes hide both invoice files (AC 3)', async () => {
    for (const who of [app.manager, app.otherManager]) {
      const tab = await app.call(who, 'GET', '/api/documents?category=INVOICE')
      expect(tab.status).toBe(200)
      for (const doc of Object.values(DOC)) {
        expect(JSON.stringify(tab.body)).not.toContain(doc)
        const res = await app.call(who, 'GET', `/api/documents/${doc}/download`)
        expect(res.status, doc).toBe(404)
      }
    }
  })

  it('the ADMIN control reaches both invoices; no refusal wrote a signature', async () => {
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
