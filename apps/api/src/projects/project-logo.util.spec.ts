import { HttpStatus } from '@nestjs/common'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { assertLogoDocument, bindLogoDocument } from './project-logo.util'

type Row = {
  id: string
  category: string
  deletedAt: Date | null
  projectId: string | null
  uploadedBy: string
}

const okRow: Row = {
  id: 'doc-1',
  category: 'LOGO',
  deletedAt: null,
  projectId: 'proj-1',
  uploadedBy: 'hr-1',
}
const HR = { id: 'hr-1', role: 'HR' } as const
const OTHER_HR = { id: 'hr-2', role: 'HR' } as const
const ADMIN = { id: 'admin-1', role: 'ADMIN' } as const

function stubDb(row: Row | undefined) {
  const findFirst = vi.fn().mockResolvedValue(row)
  const db = { query: { documents: { findFirst } } } as unknown as DatabaseService['db']
  return { db, findFirst }
}

// Rejections are HttpExceptions built by apiError: assert BOTH the code and the
// HTTP status (a 400 -> 404 regression must not pass).
async function expectRejects(p: Promise<void>, code: string): Promise<void> {
  const err: unknown = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toMatchObject({ response: expect.objectContaining({ code }) })
  expect((err as { getStatus(): number }).getStatus()).toBe(HttpStatus.BAD_REQUEST)
}

describe('assertLogoDocument', () => {
  it('short-circuits on null / undefined without querying', async () => {
    const { db, findFirst } = stubDb(okRow)
    await expect(assertLogoDocument(db, null, 'proj-1', OTHER_HR)).resolves.toBeUndefined()
    await expect(assertLogoDocument(db, undefined, 'proj-1', OTHER_HR)).resolves.toBeUndefined()
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('accepts a live LOGO document of the same project', async () => {
    const { db, findFirst } = stubDb(okRow)
    await expect(assertLogoDocument(db, 'doc-1', 'proj-1', OTHER_HR)).resolves.toBeUndefined()
    expect(findFirst).toHaveBeenCalledTimes(1)
    // The lookup must be filtered (a bare findFirst({}) would fetch an arbitrary document).
    expect(findFirst).toHaveBeenCalledWith({ where: expect.anything() })
  })

  it('accepts a project-less LOGO document for any project', async () => {
    const { db } = stubDb({ ...okRow, projectId: null })
    await expect(assertLogoDocument(db, 'doc-1', 'proj-9', HR)).resolves.toBeUndefined()
  })

  it('on creation (no project yet) accepts only a document of no project', async () => {
    const { db: free } = stubDb({ ...okRow, projectId: null })
    await expect(assertLogoDocument(free, 'doc-1', null, HR)).resolves.toBeUndefined()
    const { db: bound } = stubDb(okRow)
    await expectRejects(assertLogoDocument(bound, 'doc-1', null, HR), 'LOGO_DOCUMENT_WRONG_PROJECT')
  })

  it('a document of no project is for its uploader and an ADMIN; for others it does not exist', async () => {
    const { db } = stubDb({ ...okRow, projectId: null })
    for (const projectId of ['proj-1', null]) {
      await expect(assertLogoDocument(db, 'doc-1', projectId, ADMIN)).resolves.toBeUndefined()
      await expectRejects(
        assertLogoDocument(db, 'doc-1', projectId, OTHER_HR),
        'LOGO_DOCUMENT_NOT_FOUND',
      )
    }
  })

  it('a draft, an archived file or a non-logo of someone else does not exist', async () => {
    for (const hidden of [
      { ...okRow, deletedAt: new Date() },
      { ...okRow, projectId: 'proj-2', deletedAt: new Date() },
      { ...okRow, projectId: null, deletedAt: new Date() },
      { ...okRow, projectId: null, category: 'RECEIPT' },
      { ...okRow, category: 'RECEIPT' },
    ]) {
      const { db } = stubDb(hidden)
      await expectRejects(
        assertLogoDocument(db, 'doc-1', 'proj-1', OTHER_HR),
        'LOGO_DOCUMENT_NOT_FOUND',
      )
    }
  })

  it('an ADMIN gets the real reason', async () => {
    const { db } = stubDb({ ...okRow, projectId: null, category: 'RECEIPT' })
    await expectRejects(
      assertLogoDocument(db, 'doc-1', 'proj-1', ADMIN),
      'LOGO_DOCUMENT_WRONG_CATEGORY',
    )
    const { db: archived } = stubDb({ ...okRow, deletedAt: new Date() })
    await expectRejects(
      assertLogoDocument(archived, 'doc-1', 'proj-1', ADMIN),
      'LOGO_DOCUMENT_DELETED',
    )
  })

  it('rejects a missing document', async () => {
    const { db } = stubDb(undefined)
    await expectRejects(assertLogoDocument(db, 'doc-x', 'proj-1', HR), 'LOGO_DOCUMENT_NOT_FOUND')
  })

  it('rejects a wrong category', async () => {
    const { db } = stubDb({ ...okRow, category: 'CONTRACT' })
    await expectRejects(
      assertLogoDocument(db, 'doc-1', 'proj-1', HR),
      'LOGO_DOCUMENT_WRONG_CATEGORY',
    )
  })

  it('rejects a soft-deleted document', async () => {
    const { db } = stubDb({ ...okRow, deletedAt: new Date() })
    await expectRejects(assertLogoDocument(db, 'doc-1', 'proj-1', HR), 'LOGO_DOCUMENT_DELETED')
  })

  it("rejects another project's document", async () => {
    const { db } = stubDb({ ...okRow, projectId: 'proj-other' })
    await expectRejects(
      assertLogoDocument(db, 'doc-1', 'proj-1', HR),
      'LOGO_DOCUMENT_WRONG_PROJECT',
    )
  })

  it('checks category before deleted, deleted before project', async () => {
    const { db } = stubDb({ ...okRow, category: 'X', deletedAt: new Date(), projectId: 'p2' })
    await expectRejects(
      assertLogoDocument(db, 'doc-1', 'proj-1', HR),
      'LOGO_DOCUMENT_WRONG_CATEGORY',
    )
    const { db: db2 } = stubDb({ ...okRow, deletedAt: new Date(), projectId: 'p2' })
    await expectRejects(assertLogoDocument(db2, 'doc-1', 'proj-1', HR), 'LOGO_DOCUMENT_DELETED')
  })
})

describe('bindLogoDocument', () => {
  function stubTx(rows: { id: string }[], locked: Row | undefined = { ...okRow, projectId: null }) {
    const lock = vi.fn(async () => (locked ? [locked] : []))
    const select = vi.fn(() => ({ from: () => ({ where: () => ({ for: lock }) }) }))
    const returning = vi.fn().mockResolvedValue(rows)
    const where = vi.fn((_condition: SQL) => ({ returning }))
    const set = vi.fn(() => ({ where }))
    const update = vi.fn(() => ({ set }))
    const tx = { select, update } as unknown as Pick<DrizzleTx, 'select' | 'update'>
    return { tx, lock, select, update, set, where }
  }

  it('does nothing without a logo', async () => {
    const { tx, select, update } = stubTx([])
    await bindLogoDocument(tx, null, 'proj-1', HR)
    await bindLogoDocument(tx, undefined, 'proj-1', HR)
    expect(select).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('gives a document that no other project shows to the project', async () => {
    const { tx, lock, set, where } = stubTx([{ id: 'doc-1' }])
    await bindLogoDocument(tx, 'doc-1', 'proj-1', HR)
    expect(lock).toHaveBeenCalledWith('no key update')
    expect(set).toHaveBeenCalledWith({ projectId: 'proj-1' })
    const { sql, params } = new PgDialect().sqlToQuery(where.mock.calls[0]![0])
    expect(sql).toContain('"documents"."id" = $1 and not exists')
    expect(sql).toContain('("projects"."logo_document_id" = $2 and "projects"."id" <> $3)')
    expect(params).toEqual(['doc-1', 'doc-1', 'proj-1'])
  })

  it('refuses a document another project shows', async () => {
    const { tx } = stubTx([])
    await expectRejects(bindLogoDocument(tx, 'doc-1', 'proj-1', HR), 'LOGO_DOCUMENT_WRONG_PROJECT')
  })

  it.each([
    ['another project took it', { projectId: 'proj-2' }, HR, 'LOGO_DOCUMENT_WRONG_PROJECT'],
    ['it was deleted', { deletedAt: new Date() }, HR, 'LOGO_DOCUMENT_DELETED'],
    ['someone else uploaded it', {}, OTHER_HR, 'LOGO_DOCUMENT_NOT_FOUND'],
  ])('checks the locked row again: %s', async (_label, change, actor, code) => {
    const { tx, update } = stubTx([{ id: 'doc-1' }], { ...okRow, projectId: null, ...change })
    await expectRejects(bindLogoDocument(tx, 'doc-1', 'proj-1', actor), code)
    expect(update).not.toHaveBeenCalled()
  })
})
