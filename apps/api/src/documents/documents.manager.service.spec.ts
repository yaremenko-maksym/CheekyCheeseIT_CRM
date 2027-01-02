import '../test/__test-helpers__/stub-heavy-packages'
import { PgDialect } from 'drizzle-orm/pg-core'
import { sql, type SQL } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'

/**
 * Manager-role plan PR 3b, part 3: where the documents module asks `document-manager-access.util`
 * (doubled here; its own rules are pinned in `document-manager-access.util.spec.ts`): the list
 * visibility, the by-id gate behind download / preview / thumbnail, and the upload gate.
 */
const access = vi.hoisted(() => ({
  getManagerDocumentScope: vi.fn(),
  managerVisibilityClauses: vi.fn(),
  managerSeesDocument: vi.fn(),
  assertManagerMayUpload: vi.fn(),
  formerPartnerReadsReceipt: vi.fn(),
}))
vi.mock('./document-manager-access.util', () => access)
vi.mock('./document-scope.util', () => ({
  getTeammateIds: vi.fn().mockResolvedValue([]),
  getHrSeniorIds: vi.fn().mockResolvedValue([]),
}))

import { buildVisibilityClause } from './document-visibility.util'
import { DocumentsService } from './documents.service'

const actor = (role: Role, id = `${role.toLowerCase()}-1`): SessionUser =>
  ({ id, role, displayName: role, email: `${role}@t.com` }) as SessionUser
const manager = actor('MANAGER')
const SCOPE = { userIds: ['u-1'], projectIds: ['p-1'] }
const MARK = sql`manager_clause`
const dialect = new PgDialect()
const render = (q: SQL) => dialect.sqlToQuery(q).sql

beforeEach(() => {
  for (const fn of Object.values(access)) fn.mockReset()
  access.getManagerDocumentScope.mockResolvedValue(SCOPE)
})

describe('buildVisibilityClause — MANAGER', () => {
  const db = { db: {} } as never

  it('adds his clauses to the shared own-row clauses', async () => {
    access.managerVisibilityClauses.mockReturnValue([MARK])
    const r = await buildVisibilityClause(db, {} as never, manager, { includeDeleted: false })
    expect(access.getManagerDocumentScope).toHaveBeenCalledWith(db, manager.id)
    expect(access.managerVisibilityClauses).toHaveBeenCalledWith(SCOPE, undefined)
    expect(r).not.toBe('NONE')
    expect(render(r as SQL)).toContain('manager_clause')
    expect(render(r as SQL)).toContain('"documents"."owner_id"')
  })

  it('passes the category through; no clause of his and none shared is NONE', async () => {
    access.managerVisibilityClauses.mockReturnValue([])
    expect(
      await buildVisibilityClause(db, {} as never, manager, {
        category: 'RECEIPT',
        includeDeleted: false,
      }),
    ).toBe('NONE')
    expect(access.managerVisibilityClauses).toHaveBeenCalledWith(SCOPE, 'RECEIPT')
  })

  it.each(['SENIOR', 'HR', 'JUNIOR', 'DROP'] as const)(
    '%s never asks the manager scope',
    async (role) => {
      await buildVisibilityClause(db, {} as never, actor(role), { includeDeleted: false })
      expect(access.getManagerDocumentScope).not.toHaveBeenCalled()
    },
  )
})

const PDF = Buffer.from('%PDF-1.4 stub-content-for-testing')

function makeService(doc?: Record<string, unknown>) {
  const tx = { select: () => ({ from: () => ({ where: () => ({ for: async () => [doc] }) }) }) }
  const db = {
    db: {
      query: { documents: { findFirst: vi.fn().mockResolvedValue(doc) } },
      transaction: (run: (t: typeof tx) => unknown) => run(tx),
    },
  }
  const compression = { compress: vi.fn().mockRejectedValue(new Error('stop after the gate')) }
  const service = new DocumentsService(db as never, {} as never, compression as never, {} as never)
  return { service, db, compression }
}

describe('DocumentsService.upload — MANAGER', () => {
  const file = { buffer: PDF, mimetype: 'application/pdf', originalname: 'cv.pdf' }

  it('asks the manager upload gate; a refusal stops before any processing', async () => {
    const refused = new Error('refused')
    access.assertManagerMayUpload.mockRejectedValue(refused)
    const { service, db, compression } = makeService()
    await expect(
      service.upload(manager, file, {
        category: 'RECEIPT',
        ownerId: manager.id,
        transactionId: 'tx-1',
        projectId: 'p-1',
      } as never),
    ).rejects.toBe(refused)
    // D-RECEIPT: the cash row the receipt is for and the project it names reach the gate (SO-3).
    expect(access.assertManagerMayUpload).toHaveBeenCalledWith(
      db,
      manager.id,
      'RECEIPT',
      manager.id,
      'tx-1',
      'p-1',
    )
    expect(compression.compress).not.toHaveBeenCalled()
    // F2 (design 2026-12-12 §5.1): the former partner read rule never widens an upload.
    expect(access.formerPartnerReadsReceipt).not.toHaveBeenCalled()
  })

  it('a passed gate goes on to processing; the owner defaults to himself', async () => {
    access.assertManagerMayUpload.mockResolvedValue(undefined)
    const { service, db, compression } = makeService()
    await expect(service.upload(manager, file, { category: 'AVATAR' } as never)).rejects.toThrow(
      'stop after the gate',
    )
    expect(access.assertManagerMayUpload).toHaveBeenCalledWith(
      db,
      manager.id,
      'AVATAR',
      manager.id,
      undefined,
      undefined,
    )
    expect(compression.compress).toHaveBeenCalled()
  })

  it('another role keeps the shared matrix and never asks the manager gate', async () => {
    const { service } = makeService()
    await expect(
      service.upload(actor('JUNIOR'), file, { category: 'RESUME', ownerId: 'u-1' } as never),
    ).rejects.toMatchObject({ response: expect.objectContaining({ statusCode: 403 }) })
    expect(access.assertManagerMayUpload).not.toHaveBeenCalled()
  })
})

describe('DocumentsService by-id gate — MANAGER', () => {
  const doc = {
    id: 'd-1',
    category: 'RESUME',
    ownerId: 'u-1',
    projectId: null,
    thumbnailS3Key: null,
  }

  it('a document he sees passes the gate', async () => {
    access.managerSeesDocument.mockReturnValue(true)
    const { service, db } = makeService(doc)
    await expect(service.getThumbnailUrl(manager, doc.id)).resolves.toBeNull()
    expect(access.getManagerDocumentScope).toHaveBeenCalledWith(db, manager.id)
    expect(access.managerSeesDocument).toHaveBeenCalledWith(SCOPE, doc)
  })

  it('a document he does not see is a 404, existence hidden', async () => {
    access.managerSeesDocument.mockReturnValue(false)
    const { service } = makeService(doc)
    await expect(service.getThumbnailUrl(manager, doc.id)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('another role never asks the manager scope', async () => {
    const { service } = makeService(doc)
    await expect(service.getThumbnailUrl(actor('JUNIOR'), doc.id)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND' }),
    })
    expect(access.getManagerDocumentScope).not.toHaveBeenCalled()
    expect(access.formerPartnerReadsReceipt).not.toHaveBeenCalled()
  })
})

// Former partner history (design 2026-12-12 §5.1, fix round 1 F2): the read-only RECEIPT exception.
describe('DocumentsService — former partner reads a pre-cutoff receipt', () => {
  // A receipt the other ADMIN uploaded and owns.
  const receipt = {
    id: 'd-r',
    category: 'RECEIPT',
    ownerId: 'admin-2',
    uploadedBy: 'admin-2',
    projectId: null,
    thumbnailS3Key: null,
    deletedAt: null,
  }

  it('the by-id gate passes a receipt the former partner rule admits', async () => {
    access.managerSeesDocument.mockReturnValue(false)
    access.formerPartnerReadsReceipt.mockResolvedValue(true)
    const { service, db } = makeService(receipt)
    await expect(service.getThumbnailUrl(manager, receipt.id)).resolves.toBeNull()
    expect(access.formerPartnerReadsReceipt).toHaveBeenCalledWith(db, manager.id, receipt)
  })

  it('a receipt the rule refuses (a plain manager) is a 404, existence hidden', async () => {
    access.managerSeesDocument.mockReturnValue(false)
    access.formerPartnerReadsReceipt.mockResolvedValue(false)
    const { service } = makeService(receipt)
    await expect(service.getThumbnailUrl(manager, receipt.id)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('a delete stays owner-or-ADMIN only and never asks the read rule', async () => {
    access.formerPartnerReadsReceipt.mockResolvedValue(true)
    const { service } = makeService(receipt)
    await expect(service.softDelete(manager, receipt.id)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY',
        statusCode: 403,
      }),
    })
    expect(access.formerPartnerReadsReceipt).not.toHaveBeenCalled()
  })
})
