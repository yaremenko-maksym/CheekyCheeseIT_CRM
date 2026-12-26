import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  ensureActiveTos,
  nsId,
  reachedReason,
  sweepManagerDeny,
  type HttpResult,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Documents, contracts, ToS and invoices: MANAGER default deny over the real app, and the
 * guard-less self endpoints (task item 4) — kept as they are: his own rows only.
 *
 * Every refusal is shown on a REAL row of another user (a SENIOR's document, signed contract,
 * employee contract and invoice) the ADMIN control reaches, so a 404 on a missing row cannot
 * stand in for the deny.
 */

const NS = 'b2a10005-0005'
const TEMPLATE_ID = nsId(NS, 3) // the harness's inactive SENIOR template
const SENIOR_ID = nsId(NS, 10)
const SENIOR_DOC = nsId(NS, 11)
const MANAGER_DOC = nsId(NS, 12)
const SENIOR_CONTRACT = nsId(NS, 13)
const MANAGER_CONTRACT = nsId(NS, 14)
const SENIOR_INVOICE_DOC = nsId(NS, 15)
const SENIOR_INVOICE_TX = nsId(NS, 16)

/** Refused: 403 or 404, never the onboarding block, never the other user's row. */
function refusedReason(res: HttpResult, leaked: string): string | null {
  if (res.status !== 403 && res.status !== 404) return `expected 403/404, got ${res.status}`
  const body = JSON.stringify(res.body)
  if (body.includes('ONBOARDING_REQUIRED')) return 'refused by OnboardingGuard, not by the handler'
  if (body.includes(leaked)) return `leaked ${leaked}`
  return null
}

describe.skipIf(!hasDatabaseUrl())('documents / contracts / invoices — MANAGER over HTTP', () => {
  let app: ManagerDenyApp

  async function cleanup(): Promise<void> {
    await app.pool.query(`DELETE FROM transactions WHERE id = $1`, [SENIOR_INVOICE_TX])
    await app.pool.query(`DELETE FROM signed_contracts WHERE id = ANY($1::uuid[])`, [
      [SENIOR_CONTRACT, MANAGER_CONTRACT],
    ])
    await app.pool.query(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [
      [SENIOR_DOC, MANAGER_DOC, SENIOR_INVOICE_DOC],
    ])
    await app.pool.query(`DELETE FROM employee_contracts WHERE user_id = $1`, [SENIOR_ID])
    await app.pool.query(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await app.pool.query(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Deny spec SENIOR', 'SENIOR')`,
      [SENIOR_ID, `${SENIOR_ID}@deny.test`],
    )
    await app.pool.query(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       VALUES ($1, $2, 'senior contract', 'SIGNED', $3)`,
      [SENIOR_ID, TEMPLATE_ID, app.admin.id],
    )
    await app.pool.query(
      `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
       VALUES ($1, $4, 'SCAN', 'senior-scan.pdf', 'deny-spec/senior.pdf', 10, 'application/pdf', $4),
              ($2, $5, 'INVOICE', 'manager-invoice.pdf', 'deny-spec/manager.pdf', 10, 'application/pdf', $6),
              ($3, $4, 'INVOICE', 'senior-invoice.pdf', 'deny-spec/invoice.pdf', 10, 'application/pdf', $6)`,
      [SENIOR_DOC, MANAGER_DOC, SENIOR_INVOICE_DOC, SENIOR_ID, app.manager.id, app.admin.id],
    )
    await app.pool.query(
      `INSERT INTO signed_contracts (id, user_id, template_id, body_markdown_snapshot, signed_typed_name, contract_number)
       VALUES ($1, $3, $5, 'senior body', 'Senior', $6), ($2, $4, $5, 'manager body', 'Manager', $7)`,
      [
        SENIOR_CONTRACT,
        MANAGER_CONTRACT,
        SENIOR_ID,
        app.manager.id,
        TEMPLATE_ID,
        `DENY-${NS}-1`,
        `DENY-${NS}-2`,
      ],
    )
    await app.pool.query(
      `INSERT INTO transactions (id, type, status, amount, tx_date, period_month, created_by, receiver_id, invoice_document_id)
       VALUES ($1, 'SALARY', 'PAID', 1000, now(), to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM'), $2, $3, $4)`,
      [SENIOR_INVOICE_TX, app.admin.id, SENIOR_ID, SENIOR_INVOICE_DOC],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('sweep: employee-contract handlers refuse the MANAGER on a real SENIOR contract', async () => {
    const r = await sweepManagerDeny(app, ['EmployeeContractsController'], {
      params: { id: SENIOR_ID },
    })
    expect(r.failures).toEqual([])
    expect(r.swept.length).toBe(8)
  })

  it('sweep: template, ToS and admin document handlers refuse the MANAGER', async () => {
    const r = await sweepManagerDeny(app, ['ContractTemplatesController', 'TosController'], {
      except: {
        'TosController.current': 'the active ToS text: read by every onboarding user',
        'TosController.accept': 'self endpoint — proved below',
      },
      params: { id: TEMPLATE_ID, templateId: TEMPLATE_ID, role: 'SENIOR' },
    })
    expect(r.unknownKeys).toEqual([])
    expect(r.failures).toEqual([])
    expect(r.swept.length).toBe(9)
    const docs = await sweepManagerDeny(app, ['DocumentsController'], {
      except: {
        'DocumentsController.upload': 'multipart S3 write — not swept',
        'DocumentsController.list': 'self list — proved below',
        'DocumentsController.download': 'another user row — proved below',
        'DocumentsController.preview': 'another user row — proved below',
        'DocumentsController.thumbnail': 'another user row — proved below',
        'DocumentsController.softDelete': 'another user row — proved below',
      },
      params: { id: SENIOR_DOC },
    })
    expect(docs.unknownKeys).toEqual([])
    expect(docs.failures).toEqual([])
    expect(docs.swept.length).toBe(3)
  })

  it('own documents: the list holds his own invoice row only; another user’s document is refused', async () => {
    const list = await app.call(app.manager, 'GET', '/api/documents')
    expect(list.status).toBe(200)
    const body = JSON.stringify(list.body)
    expect(body).toContain(MANAGER_DOC)
    expect(body).not.toContain(SENIOR_DOC)
    expect(JSON.stringify((await app.call(app.admin, 'GET', '/api/documents')).body)).toContain(
      SENIOR_DOC,
    )
    for (const [method, url] of [
      ['GET', `/api/documents/${SENIOR_DOC}/download`],
      ['GET', `/api/documents/${SENIOR_DOC}/preview`],
      ['GET', `/api/documents/${SENIOR_DOC}/thumbnail`],
      ['DELETE', `/api/documents/${SENIOR_DOC}`],
    ] as const) {
      expect(refusedReason(await app.call(app.manager, method, url), 'senior-scan.pdf')).toBeNull()
    }
    const { rows } = await app.pool.query(`SELECT deleted_at FROM documents WHERE id = $1`, [
      SENIOR_DOC,
    ])
    expect(rows).toEqual([{ deleted_at: null }])
  })

  it('signed contracts: his own list and status; another user’s contract and PDF refused', async () => {
    const mine = await app.call(app.manager, 'GET', '/api/contracts/me')
    expect(mine.status).toBe(200)
    expect(JSON.stringify(mine.body)).not.toContain(SENIOR_CONTRACT)
    expect((await app.call(app.manager, 'GET', '/api/contracts/me/status')).status).toBe(200)
    expect(
      reachedReason(await app.call(app.admin, 'GET', `/api/contracts/${SENIOR_CONTRACT}`)),
    ).toBeNull()
    for (const url of [
      `/api/contracts/${SENIOR_CONTRACT}`,
      `/api/contracts/${SENIOR_CONTRACT}/pdf`,
    ]) {
      expect(refusedReason(await app.call(app.manager, 'GET', url), 'senior body')).toBeNull()
    }
  })

  it('employee contract: another user’s id refused, the ADMIN control reaches it', async () => {
    const url = `/api/users/${SENIOR_ID}/contract`
    expect(reachedReason(await app.call(app.admin, 'GET', url))).toBeNull()
    expect(deniedReason(await app.call(app.manager, 'GET', url))).toBeNull()
  })

  it('invoices: his list holds no other counterparty; another user’s invoice refused', async () => {
    const list = await app.call(app.manager, 'GET', '/api/invoices')
    expect(list.status).toBe(200)
    expect(JSON.stringify(list.body)).not.toContain(SENIOR_INVOICE_TX)
    const url = `/api/invoices/${SENIOR_INVOICE_TX}`
    expect((await app.call(app.admin, 'GET', url)).status).toBe(200)
    expect(refusedReason(await app.call(app.manager, 'GET', url), 'Deny spec SENIOR')).toBeNull()
    const sign = await app.call(app.manager, 'POST', `${url}/sign`)
    expect(refusedReason(sign, 'Deny spec SENIOR')).toBeNull()
  })

  it('sign and ToS accept: an injected user id never writes another user’s row', async () => {
    const count = async (): Promise<unknown[]> =>
      (
        await app.pool.query(
          `SELECT (SELECT count(*)::int FROM signed_contracts WHERE user_id = $1) AS signed,
                  (SELECT count(*)::int FROM tos_acceptances WHERE user_id = $1) AS tos`,
          [SENIOR_ID],
        )
      ).rows
    const before = await count()
    const sign = await app.call(app.manager, 'POST', '/api/contracts/sign', {
      typedName: 'Manager',
      userId: SENIOR_ID,
    })
    expect(sign.status).toBeLessThan(500)
    expect(JSON.stringify(sign.body)).not.toContain(SENIOR_ID)
    const dropTos = await ensureActiveTos(app)
    try {
      const tos = await app.call(app.manager, 'GET', '/api/tos/current')
      const accept = await app.call(app.manager, 'POST', '/api/tos/accept', {
        userId: SENIOR_ID,
        tosVersionId: (tos.body as { id: string }).id,
      })
      expect(accept.status).toBe(409)
      expect(JSON.stringify(accept.body)).not.toContain(SENIOR_ID)
      expect(await count()).toEqual(before)
    } finally {
      await dropTos()
    }
  })

  it('onboarding contract and ToS: answer about his own (already signed) state only', async () => {
    const ownPdf = `/api/onboarding/contract/pdf?userId=${app.manager.id}`
    for (const url of ['/api/onboarding/contract', ownPdf]) {
      const res = await app.call(app.manager, 'GET', url)
      expect(res.status).toBe(409)
      expect(JSON.stringify(res.body)).not.toContain('senior contract')
    }
    expect((await app.call(app.manager, 'GET', '/api/tos/current')).status).toBe(200)
    const status = await app.call(app.manager, 'GET', '/api/onboarding/status')
    expect(status.status).toBe(200)
  })
})
