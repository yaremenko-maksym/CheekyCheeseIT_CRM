import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'
import { assertManagerMayUpload } from './document-manager-access.util'
import { DocumentsService } from './documents.service'

/**
 * Documents: the MANAGER grant of manager-role plan PR 3b, part 3 (owner answer Q-E, plan AC 1,
 * AC 3) over the real app. Manager A created junior A (untied, so exclusively his); manager B
 * created junior B. The shared senior leads A's project and B's project: both read his RESUME /
 * SCAN, each reads only the uploaded CONTRACT of his own project. Receipts and invoices of his
 * people stay invisible; a refusal by id is a 404 (existence hidden) and leaves the row as it was.
 */

const NS = 'b3b30004-0004'
const JUN_A = nsId(NS, 10)
const JUN_B = nsId(NS, 11)
const SEN_SHARED = nsId(NS, 12)
/** #1595 CR-H-1: an onboarded HR (signed contract), so a list can carry his own contract entry. */
const HR = nsId(NS, 13)
const PROJ_A = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const PROJ_A_ARCHIVED = nsId(NS, 32)
const USERS = [JUN_A, JUN_B, SEN_SHARED, HR]
const DOC = {
  RES_A: nsId(NS, 100),
  SCAN_SHARED: nsId(NS, 101),
  CON_A: nsId(NS, 102),
  RES_B: nsId(NS, 103),
  SCAN_ADMIN: nsId(NS, 104),
  CON_B: nsId(NS, 105),
  REC_A: nsId(NS, 106),
  INV_A: nsId(NS, 107),
  LOGO: nsId(NS, 108),
}
/** S8-5: a soft-deleted RESUME of his own person, kept out of `DOC` (every other test counts live rows). */
const DELETED_RES_A = nsId(NS, 109)
const A_SEES = [DOC.RES_A, DOC.SCAN_SHARED, DOC.CON_A]
const A_REFUSED = [DOC.RES_B, DOC.SCAN_ADMIN, DOC.CON_B, DOC.REC_A, DOC.INV_A]

describe.skipIf(!hasDatabaseUrl())('documents — MANAGER scope over HTTP (PR 3b)', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const ids = (body: unknown) => (body as { id: string }[]).map((d) => d.id)
  const listIds = async (who: Session, query = '') => {
    const res = await app.call(who, 'GET', `/api/documents${query}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return ids(res.body)
  }
  const sessionUser = (s: Session): SessionUser =>
    ({ id: s.id, role: s.role, email: s.email, displayName: 'spec' }) as SessionUser

  async function cleanup(): Promise<void> {
    const docs = [...Object.values(DOC), DELETED_RES_A]
    await q(`DELETE FROM document_access_log WHERE target_id = ANY($1::uuid[])`, [docs])
    await q(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [docs])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [[PROJ_A, PROJ_B, PROJ_A_ARCHIVED]])
    await q(`DELETE FROM tos_acceptances WHERE user_id = $1`, [HR])
    await q(`DELETE FROM employee_contracts WHERE user_id = $1`, [HR])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role, created_by_id) VALUES
         ($1::uuid, $1::text || '@documents.spec', 'Documents spec junior A', 'JUNIOR', $4),
         ($2::uuid, $2::text || '@documents.spec', 'Documents spec junior B', 'JUNIOR', $5),
         ($3::uuid, $3::text || '@documents.spec', 'Documents spec shared senior', 'SENIOR', NULL),
         ($6::uuid, $6::text || '@documents.spec', 'Documents spec HR', 'HR', NULL)`,
      [JUN_A, JUN_B, SEN_SHARED, app.manager.id, app.otherManager.id, HR],
    )
    // the HR session passes the onboarding guard: a signed contract (his role needs one) + ToS
    await q(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       VALUES ($1, $2, 'documents scope spec', 'SIGNED', $3)`,
      [HR, nsId(NS, 3), app.admin.id],
    )
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [HR],
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Documents A', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $4),
              ($2, 'Documents B', 'Scope Co', 'Other', now(), $3, 1000, 'ACTIVE', $5)`,
      [PROJ_A, PROJ_B, SEN_SHARED, app.manager.id, app.otherManager.id],
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, archived_at)
       VALUES ($1, 'Documents A archived', 'Scope Co', 'Other', now(), $2, 1000, 'ACTIVE', $3, now())`,
      [PROJ_A_ARCHIVED, SEN_SHARED, app.manager.id],
    )
    const rows: [string, string, string, string | null][] = [
      [DOC.RES_A, JUN_A, 'RESUME', null],
      [DOC.SCAN_SHARED, SEN_SHARED, 'SCAN', null],
      [DOC.CON_A, SEN_SHARED, 'CONTRACT', PROJ_A],
      [DOC.RES_B, JUN_B, 'RESUME', null],
      [DOC.SCAN_ADMIN, app.admin.id, 'SCAN', null],
      [DOC.CON_B, SEN_SHARED, 'CONTRACT', PROJ_B],
      [DOC.REC_A, JUN_A, 'RECEIPT', null],
      [DOC.INV_A, JUN_A, 'INVOICE', null],
      [DOC.LOGO, app.admin.id, 'LOGO', null],
    ]
    for (const [id, owner, category, project] of rows) {
      await q(
        `INSERT INTO documents (id, owner_id, project_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, 10, 'application/pdf', $7)`,
        [
          id,
          owner,
          project,
          category,
          `${category}.pdf`,
          `docs-scope-spec/${id}.pdf`,
          app.admin.id,
        ],
      )
    }
    await q(
      `INSERT INTO documents (id, owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by, deleted_at)
       VALUES ($1, $2, 'RESUME', 'deleted.pdf', $3, 10, 'application/pdf', $4, now())`,
      [DELETED_RES_A, JUN_A, `docs-scope-spec/${DELETED_RES_A}.pdf`, app.admin.id],
    )
  }, 120_000)

  afterAll(async () => {
    if (!app) return
    await cleanup()
    await app.close()
  })

  it("A's list holds his people's RESUME / SCAN and his project's CONTRACT, nothing else of theirs", async () => {
    const mine = await listIds(app.manager)
    for (const id of A_SEES) expect(mine, id).toContain(id)
    for (const id of [...A_REFUSED, DOC.LOGO]) expect(mine, id).not.toContain(id)
    const admin = await listIds(app.admin)
    for (const id of [...A_SEES, ...A_REFUSED]) expect(admin, id).toContain(id)
  })

  it("B's list is his mirror: the shared senior's SCAN and his own project's CONTRACT only", async () => {
    const his = await listIds(app.otherManager)
    for (const id of [DOC.RES_B, DOC.SCAN_SHARED, DOC.CON_B]) expect(his, id).toContain(id)
    for (const id of [DOC.RES_A, DOC.CON_A, DOC.REC_A, DOC.INV_A]) expect(his, id).not.toContain(id)
  })

  it('category, owner and project filters never widen his list (AC 3: search)', async () => {
    expect(await listIds(app.manager, '?category=CONTRACT')).toEqual(
      expect.not.arrayContaining([DOC.CON_B]),
    )
    expect(await listIds(app.manager, '?category=CONTRACT')).toContain(DOC.CON_A)
    // His own signed-contract entry may ride along; no spec document of B's may.
    const specDocs = Object.values(DOC)
    for (const query of [`?projectId=${PROJ_B}`, `?ownerId=${JUN_B}`, `?ownerId=${app.admin.id}`]) {
      const got = await listIds(app.manager, query)
      expect(
        got.filter((id) => specDocs.includes(id)),
        query,
      ).toEqual([])
    }
    const invoices = await listIds(app.manager, '?category=INVOICE')
    expect(invoices).not.toContain(DOC.INV_A)
    expect(await listIds(app.manager, '?category=RECEIPT')).toEqual([])
    expect(await listIds(app.manager, '?category=LOGO')).toContain(DOC.LOGO)
  })

  it('by id: a document he sees answers like the ADMIN control; the rest is a 404', async () => {
    for (const id of [...A_SEES, DOC.LOGO]) {
      const thumb = await app.call(app.manager, 'GET', `/api/documents/${id}/thumbnail`)
      expect(thumb.status, `${id} ${JSON.stringify(thumb.body)}`).toBe(200)
      for (const action of ['download', 'preview']) {
        const path = `/api/documents/${id}/${action}`
        const admin = await app.call(app.admin, 'GET', path)
        const mine = await app.call(app.manager, 'GET', path)
        expect(mine.status, path).not.toBe(404)
        expect(mine.status, path).toBe(admin.status)
      }
    }
    for (const id of A_REFUSED) {
      for (const action of ['download', 'preview', 'thumbnail']) {
        const res = await app.call(app.manager, 'GET', `/api/documents/${id}/${action}`)
        expect(res.status, `${action} ${id}`).toBe(404)
        expect(res.body).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' })
      }
    }
  })

  it('by id: a soft-deleted RESUME of his own person is a 404, as for the ADMIN (S8-5)', async () => {
    expect(await listIds(app.manager, '?category=RESUME')).not.toContain(DELETED_RES_A)
    for (const action of ['download', 'preview', 'thumbnail']) {
      const path = `/api/documents/${DELETED_RES_A}/${action}`
      for (const session of [app.manager, app.admin]) {
        const res = await app.call(session, 'GET', path)
        expect(res.status, `${session.role} ${action}`).toBe(404)
        expect(res.body).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' })
      }
    }
  })

  it('delete stays owner-or-ADMIN, restore and hard delete ADMIN only; no row changes', async () => {
    const del = await app.call(app.manager, 'DELETE', `/api/documents/${DOC.RES_A}`)
    expect(del.status).toBe(403)
    expect(del.body).toMatchObject({ code: 'DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY' })
    const other = await app.call(app.manager, 'DELETE', `/api/documents/${DOC.RES_B}`)
    expect(other.body).toMatchObject({ code: 'DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY' })
    expect(
      (await app.call(app.manager, 'POST', `/api/documents/${DOC.RES_A}/restore`)).status,
    ).toBe(403)
    expect((await app.call(app.manager, 'DELETE', `/api/documents/${DOC.RES_A}/hard`)).status).toBe(
      403,
    )
    const { rows } = await q(
      `SELECT count(*)::int AS n FROM documents WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
      [Object.values(DOC)],
    )
    expect(rows).toEqual([{ n: Object.values(DOC).length }])
  })

  it('upload: RESUME / SCAN only for a user exclusively his; never for B, a shared or an ADMIN user', async () => {
    // `app.get` does not resolve these classes in the harness module graph: the gate and
    // the service run here on a drizzle handle over the same real database.
    const db = { db: drizzle(app.pool, { schema }) } as unknown as DatabaseService
    const service = new DocumentsService(db, {} as never, {} as never, {} as never)
    await expect(assertManagerMayUpload(db, app.manager.id, 'RESUME', JUN_A)).resolves.toBe(
      undefined,
    )
    const file = {
      buffer: Buffer.from('%PDF-1.4 documents scope spec'),
      mimetype: 'application/pdf',
      originalname: 'cv.pdf',
    }
    for (const [category, ownerId, code] of [
      ['RESUME', JUN_B, 'MANAGER_USER_NOT_EXCLUSIVE'],
      ['SCAN', SEN_SHARED, 'MANAGER_USER_NOT_EXCLUSIVE'],
      ['SCAN', app.admin.id, 'MANAGER_USER_NOT_EXCLUSIVE'],
      // #1595 SO-1: no such user gets the same 403 as a stranger (no existence oracle)
      ['RESUME', nsId(NS, 99), 'MANAGER_USER_NOT_EXCLUSIVE'],
      ['CONTRACT', SEN_SHARED, 'DOCUMENT_UPLOAD_CONTRACT_RESTRICTED'],
      // D-RECEIPT (PR 7b): a RECEIPT is his own, for a cash row of his scope; another owner is
      // refused first, and his own with no row named is the scope 403.
      ['RECEIPT', JUN_A, 'DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY'],
      ['RECEIPT', app.manager.id, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'],
    ] as const) {
      await expect(
        service.upload(sessionUser(app.manager), file, {
          category,
          ownerId,
          projectId: category === 'CONTRACT' ? PROJ_A : undefined,
        } as never),
        `${category} ${ownerId}`,
      ).rejects.toMatchObject({ response: expect.objectContaining({ code, statusCode: 403 }) })
    }
    const { rows } = await q(
      `SELECT count(*)::int AS n FROM documents WHERE owner_id = ANY($1::uuid[])`,
      [USERS],
    )
    expect(rows).toEqual([{ n: 8 }]) // the 7 live documents of USERS + DELETED_RES_A
  })

  it('upload: a LOGO of the own, for a live project of the manager or for none (owner 2026-12-27)', async () => {
    const db = { db: drizzle(app.pool, { schema }) } as unknown as DatabaseService
    const service = new DocumentsService(db, {} as never, {} as never, {} as never)
    const file = {
      // The PNG signature: the content check runs before the scope gate.
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
      mimetype: 'image/png',
      originalname: 'logo.png',
    }
    for (const projectId of [PROJ_A, undefined]) {
      await expect(
        assertManagerMayUpload(db, app.manager.id, 'LOGO', app.manager.id, undefined, projectId),
      ).resolves.toBeUndefined()
    }
    for (const [ownerId, projectId, code] of [
      [undefined, PROJ_B, 'MANAGER_PROJECT_OUT_OF_SCOPE'],
      [undefined, PROJ_A_ARCHIVED, 'MANAGER_PROJECT_OUT_OF_SCOPE'],
      [undefined, nsId(NS, 99), 'MANAGER_PROJECT_OUT_OF_SCOPE'],
      [JUN_A, PROJ_A, 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN'],
    ] as const) {
      await expect(
        service.upload(sessionUser(app.manager), file, {
          category: 'LOGO',
          ownerId,
          projectId,
        } as never),
        `${ownerId} ${projectId}`,
      ).rejects.toMatchObject({ response: expect.objectContaining({ code, statusCode: 403 }) })
    }
    const { rows } = await q(
      `SELECT count(*)::int AS n FROM documents WHERE category = 'LOGO' AND owner_id = ANY($1::uuid[])`,
      [[app.manager.id, JUN_A]],
    )
    expect(rows).toEqual([{ n: 0 }])
  })

  it('upload picker (owner 2026-12-05 (b)): `?writable=true` offers exactly the owners the gate accepts', async () => {
    const res = await app.call(app.manager, 'GET', '/api/users?writable=true')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const offered = ids(res.body)
    expect(offered).toContain(JUN_A)
    for (const id of [JUN_B, SEN_SHARED, app.admin.id, app.otherManager.id]) {
      expect(offered, id).not.toContain(id)
    }
    // Every offered owner passes the upload gate, so the picker never offers a refused upload.
    const db = { db: drizzle(app.pool, { schema }) } as unknown as DatabaseService
    for (const id of offered) {
      await expect(assertManagerMayUpload(db, app.manager.id, 'RESUME', id), id).resolves.toBe(
        undefined,
      )
    }
  })

  it('#1595 SO-3: among his readable users, the gate accepts exactly the owners `?writable=true` offers', async () => {
    const offered = ids((await app.call(app.manager, 'GET', '/api/users?writable=true')).body)
    const res = await app.call(app.manager, 'GET', '/api/users')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const readable = ids(res.body)
    // not vacuous: one readable user he may upload for, one he may not
    expect(readable).toEqual(expect.arrayContaining([JUN_A, SEN_SHARED]))
    const db = { db: drizzle(app.pool, { schema }) } as unknown as DatabaseService
    const accepted: string[] = []
    const refusals: unknown[] = []
    for (const id of readable) {
      const refusal = await assertManagerMayUpload(db, app.manager.id, 'RESUME', id).then(
        () => null,
        (err: unknown) => err,
      )
      if (refusal === null) accepted.push(id)
      else refusals.push(refusal)
    }
    // only the gate's own refusal counts as "refused"; anything else fails the test
    for (const refusal of refusals) {
      expect(refusal).toMatchObject({
        response: expect.objectContaining({ code: 'MANAGER_USER_NOT_EXCLUSIVE', statusCode: 403 }),
      })
    }
    expect(accepted).toContain(JUN_A)
    expect(accepted).not.toContain(SEN_SHARED)
    expect([...accepted].sort()).toEqual([...offered].sort())
  })

  it("#1595 CR-H-1: another owner's list never carries the viewer's own contract (MANAGER, HR)", async () => {
    const hr: Session = { id: HR, email: `${HR}@documents.spec`, role: 'HR' }
    for (const who of [app.manager, hr]) {
      const contractOwners = async (query: string) => {
        const res = await app.call(who, 'GET', `/api/documents${query}`)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        return (res.body as { source: string; ownerId: string }[])
          .filter((d) => d.source === 'employee_contract')
          .map((d) => d.ownerId)
      }
      // the profile Documents tab of an in-scope junior / the `/documents` owner filter
      expect(await contractOwners(`?ownerId=${JUN_A}`), who.role).toEqual([])
      // his own profile, and the unfiltered list, still show his own signed contract; a MANAGER
      // holds none (owner decision 2026-12-09), so his lists carry no contract at all
      const own = who.role === 'MANAGER' ? [] : [who.id]
      expect(await contractOwners(`?ownerId=${who.id}`), who.role).toEqual(own)
      expect(await contractOwners(''), who.role).toEqual(own)
    }
  })
})
