/**
 * DocumentsService — unit tests.
 *
 * Harness rationale: drizzle predicate objects are circular (PgUUID ↔
 * PgTable), so we cannot inspect them via JSON.stringify. Instead we mock
 * findFirst / select / update / insert / delete with semantics-only stubs:
 * they assume "find by predicate → return the single seeded doc that
 * matches the caller's intent" (every test seeds at most one doc and
 * passes its id explicitly when needed). That gives us full coverage of
 * the RBAC and lifecycle logic without parsing drizzle's AST.
 *
 * Coverage:
 *  - upload RBAC matrix (6 categories × 5 roles)
 *  - upload validation (MIME, size, CONTRACT+projectId)
 *  - upload S3 compensation on failure
 *  - upload S3 contract (sanitized key + correct mime)
 *  - soft + restore + hard delete RBAC
 *  - getDownloadUrl visibility (incl. HR team scope)
 *  - soft-deleted docs invisible to getDownloadUrl
 */
import '../test/__test-helpers__/stub-heavy-packages'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { DocumentsService } from './documents.service'
import * as deleteGuard from './document-delete-guard.util'
import {
  documentAccessLog,
  projectMembers,
  projects,
  teamMembers,
  transactionAuditLog,
  transactions,
  users,
  visibleProjects,
} from '../database/schema'
import type { HrAccessService } from '../common/hr-access.service'

// -----------------------------------------------------------------------------
// Magic-byte buffers for upload tests.
//
// The magic-byte MIME detection (added in hardening PR) runs BEFORE RBAC and
// size checks. All tests that exercise RBAC / size / other validations on the
// upload() path must pass a buffer whose magic bytes match the declared MIME,
// otherwise the test hits the 415 magic-byte gate instead of the intended error.
//
// Tests for the whitelist-rejection path (e.g. 'text/csv') still use a dummy
// buffer because they never reach magic-byte detection.
// -----------------------------------------------------------------------------

/** Minimal PDF magic bytes (%PDF header). Matches 'application/pdf'. */
const PDF_MAGIC_BUF = Buffer.from('%PDF-1.4 stub-content-for-testing')

/** Minimal PNG magic bytes (89 50 4E 47 0D 0A 1A 0A). Matches 'image/png'. */
const PNG_MAGIC_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])

/**
 * Build a big (>10 MB) buffer that still passes magic-byte detection as PDF.
 * The first bytes are %PDF; the rest is zero-padded to exceed the size limit.
 */
function bigPdfBuf(sizeMb = 11): Buffer {
  const buf = Buffer.alloc(sizeMb * 1024 * 1024, 0)
  PDF_MAGIC_BUF.copy(buf)
  return buf
}

// -----------------------------------------------------------------------------
// User fixtures
// -----------------------------------------------------------------------------

const u = (id: string, role: SessionUser['role'], name = id): SessionUser => ({
  id,
  role,
  displayName: name,
  email: `${id}@x.com`,
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
})

const ADMIN = u('admin-1', 'ADMIN')
const SENIOR = u('senior-1', 'SENIOR')
const SENIOR2 = u('senior-2', 'SENIOR')
const JUNIOR = u('junior-1', 'JUNIOR')
const HR = u('hr-1', 'HR')
const DROP = u('drop-1', 'DROP')
const DROP2 = u('drop-2', 'DROP')

// -----------------------------------------------------------------------------
// Harness: predicate-blind drizzle imposter
// -----------------------------------------------------------------------------

interface DocRow {
  id: string
  ownerId: string
  projectId: string | null
  category: string
  name: string
  originalName: string | null
  s3Key: string
  thumbnailS3Key: string | null
  sizeBytes: number
  mimeType: string
  uploadedBy: string
  deletedAt: Date | null
  deletedBy: string | null
  createdAt: Date
}

interface HarnessOptions {
  /** Seed rows for findFirst/select. Each test uses 0 or 1 row. */
  docs?: Partial<DocRow>[]
  /** Senior IDs returned for HR's team scope query (innerJoin path, getHrSeniorIds — unchanged). */
  hrSeniorIds?: string[]
  /**
   * task-file-storage-hardening HIGH-1 fix: active team peers (id + role)
   * returned by the injected `HrAccessService.getActiveTeamPeers` mock —
   * feeds `DocumentsService.getTeammateIds`' team-overlap step.
   */
  teamPeers?: { userId: string; role: string }[]
  /**
   * Projects owned by the SENIOR(s) `getTeammateIds` resolved — feeds its
   * `select({id}).from(projects).where(inArray(seniorId, ...))` query.
   */
  seniorProjects?: { id: string; seniorId: string }[]
  /**
   * Active project_members rows on those projects — feeds `getTeammateIds`'
   * JUNIOR-resolution query. This is the ONLY path a JUNIOR can appear in
   * `getTeammateIds`' result (JUNIORs are never `team_members` rows).
   */
  activeProjectMembers?: { projectId: string; userId: string }[]
  /** If true, findFirst pretends the looked-up doc does not exist. */
  pretendDocMissing?: boolean
  /** If true, findFirst only returns the doc when it is NOT soft-deleted
   *  (mirrors the "WHERE id=? AND deletedAt IS NULL" path). Used to test
   *  the soft-delete invisibility for getDownloadUrl. */
  honorSoftDeleteFilter?: boolean
  /** The transaction that points at the document, for the delete guard. */
  owningTransaction?: { deletedAt: Date | null }
  /** How many attempts of the permanent delete find the file shown again, and where. */
  shownAgain?: { as: 'avatar' | 'logo'; times: number }
}

// task-project-draft-status: captures the LAST `select({...})` columns
// argument passed anywhere through `makeHarness`'s db stub — the stub itself
// ignores it (routes purely by table identity), so a mutation gutting the
// SELECTED-COLUMNS shape (e.g. `.select({ id: visibleProjects.id })` →
// `.select({})`) is otherwise unobservable. `capturedSelectArg` lets a test
// assert on it directly instead.
let capturedSelectArg: unknown

function makeHarness(opts: HarnessOptions = {}) {
  const docsRows: DocRow[] = (opts.docs ?? []).map((d, idx) => ({
    id: d.id ?? `doc-${idx}`,
    ownerId: d.ownerId ?? 'owner-x',
    projectId: d.projectId ?? null,
    category: d.category ?? 'RESUME',
    name: d.name ?? 'file.pdf',
    originalName: d.originalName ?? d.name ?? 'file.pdf',
    s3Key:
      d.s3Key ?? `documents/${d.category ?? 'RESUME'}/${d.ownerId ?? 'x'}/${d.id ?? idx}-file.pdf`,
    thumbnailS3Key: d.thumbnailS3Key ?? null,
    sizeBytes: d.sizeBytes ?? 1024,
    mimeType: d.mimeType ?? 'application/pdf',
    uploadedBy: d.uploadedBy ?? d.ownerId ?? 'owner-x',
    deletedAt: d.deletedAt ?? null,
    deletedBy: d.deletedBy ?? null,
    createdAt: d.createdAt ?? new Date('2026-05-24'),
  }))

  // findFirst counter — first call from getDownloadUrl is the "active-only"
  // query, subsequent calls (softDelete/restore/hardDelete) ignore the
  // soft-delete filter.
  let findFirstCallCount = 0

  // task-file-storage-hardening MED-5: captures rows inserted into
  // documentAccessLog (logAccess) so tests can assert on them directly.
  const accessLogRows: Record<string, unknown>[] = []

  // What a delete did, in order, and through which handle: 'tx: ...' or 'pool: ...'.
  const steps: string[] = []
  let handle = 'pool'
  const viaTx =
    <A extends unknown[], R>(op: (...args: A) => R) =>
    (...args: A): R => {
      handle = 'tx'
      const result = op(...args)
      handle = 'pool'
      return result
    }

  const db = {
    db: {
      transaction: (run: (tx: unknown) => unknown): unknown =>
        run({
          ...db.db,
          select: viaTx(db.db.select),
          update: viaTx(db.db.update),
          delete: viaTx(db.db.delete),
        }),
      query: {
        documents: {
          findFirst: async (_args: unknown) => {
            findFirstCallCount += 1
            if (opts.pretendDocMissing) return undefined
            const row = docsRows[0]
            if (!row) return undefined
            if (opts.honorSoftDeleteFilter && row.deletedAt) return undefined
            return row
          },
        },
        users: {
          // Used by `restore()` to re-attach the uploader's display name
          // to the restored row. The test harness has no users seeded —
          // returning `undefined` produces `uploadedByDisplayName: null`,
          // which mirrors a hard-deleted uploader and is a valid DTO shape.
          findFirst: async (_args: unknown): Promise<{ displayName: string } | undefined> =>
            undefined,
        },
      },

      select: (arg?: unknown): { from: (table: unknown) => unknown } => {
        const via = handle
        return {
          from: (_table: unknown) => {
            // task-file-storage-hardening HIGH-1 fix: routed by TABLE IDENTITY
            // (the real imported Drizzle table objects — `_table` is the exact
            // reference `getTeammateIds`/`getHrSeniorIds` pass to `.from()`,
            // so `===` reliably distinguishes them) instead of the previous
            // single-bucket heuristic that couldn't tell `projects` /
            // `projectMembers` / `teamMembers` apart. task-project-draft-status:
            // production code now reads via the `visibleProjects` VIEW, not the
            // raw `projects` table (ESLint bans the raw import in this module) —
            // route on that identity instead.
            if (_table === visibleProjects) {
              // Captured HERE (not at the outer `select(arg)`) — `getTeammateIds`
              // makes several `.select(...)` calls (visibleProjects, then
              // projectMembers) per request, and a bare capture at `select()`
              // would keep overwriting itself with whichever table was queried
              // LAST, never actually pinning the `visibleProjects` one.
              capturedSelectArg = arg
              return {
                where: async (_pred: unknown) => opts.seniorProjects ?? [],
              }
            }
            if (_table === projectMembers) {
              return {
                where: async (_pred: unknown) => opts.activeProjectMembers ?? [],
              }
            }
            if (_table === teamMembers) {
              // `select({fields}).from(teamMembers).where(...)` (getHrSeniorIds'
              // first query) returns a Promise directly; the innerJoin path
              // (its second query) resolves the SENIOR-filtered list.
              return {
                where: async (_p: unknown) =>
                  (opts.hrSeniorIds ?? []).map((id) => ({ teamId: 't1', userId: id })),
                innerJoin: (_t: unknown, _on: unknown) => ({
                  where: async (_p: unknown) =>
                    (opts.hrSeniorIds ?? []).map((id) => ({ userId: id })),
                }),
              }
            }
            if (_table === transactions) {
              return {
                where: (pred: SQL) => ({
                  limit: async (_n: number) => {
                    steps.push(`${via}: link check`)
                    const owner = opts.owningTransaction
                    const liveOnly = new PgDialect().sqlToQuery(pred).sql.includes('deleted_at')
                    return owner && !(liveOnly && owner.deletedAt) ? [{ id: 't1' }] : []
                  },
                }),
              }
            }
            if (_table === transactionAuditLog) {
              return {
                innerJoin: () => ({
                  where: () => ({
                    limit: async () => {
                      steps.push(`${via}: journal check`)
                      return []
                    },
                  }),
                }),
              }
            }
            if (_table === users || _table === projects) {
              const as = _table === users ? 'avatar' : 'logo'
              const read = Object.keys((arg as object | undefined) ?? {}).join()
              return {
                where: () => ({
                  limit: async () => {
                    steps.push(`${via}: ${as} check by ${read}`)
                    if (opts.shownAgain?.as !== as || opts.shownAgain.times === 0) return []
                    opts.shownAgain.times -= 1
                    return [{ id: 'shows-it' }]
                  },
                }),
              }
            }
            // Fallback (documents, etc.): the list()-style builder, plus the row
            // lock softDelete/hardDelete read the document with.
            const builder = {
              for: async (_strength: string) => {
                steps.push(`${via}: lock`)
                return opts.pretendDocMissing ? [] : docsRows.slice(0, 1)
              },
              where: (_pred: unknown) => builder,
              innerJoin: (_t: unknown, _on: unknown) => builder,
              orderBy: async (_o: unknown) => docsRows.map((r) => ({ ...r })),
            }
            return builder
          },
        }
      },

      insert: (_table: unknown) => {
        if (_table === documentAccessLog) {
          return {
            values: (values: Record<string, unknown>) => {
              accessLogRows.push(values)
              // logAccess() awaits this directly with no `.returning()` —
              // a plain resolved value makes `await insert().values(...)` work.
              return Promise.resolve(undefined)
            },
          }
        }
        return {
          values: (values: Record<string, unknown>) => ({
            returning: async () => {
              const row: DocRow = {
                id: (values['id'] as string) ?? `new-${docsRows.length}`,
                ownerId: values['ownerId'] as string,
                projectId: (values['projectId'] as string) ?? null,
                category: values['category'] as string,
                name: values['name'] as string,
                originalName: (values['originalName'] as string) ?? null,
                s3Key: values['s3Key'] as string,
                thumbnailS3Key: (values['thumbnailS3Key'] as string) ?? null,
                sizeBytes: values['sizeBytes'] as number,
                mimeType: values['mimeType'] as string,
                uploadedBy: values['uploadedBy'] as string,
                deletedAt: null,
                deletedBy: null,
                createdAt: new Date(),
              }
              docsRows.push(row)
              return [row]
            },
          }),
        }
      },

      update: (table: unknown, via = handle) => ({
        set: (values: Record<string, unknown>) => ({
          where: (_pred: unknown) => {
            if (table === users || table === projects) {
              expect(values['updatedAt']).toBeInstanceOf(Date)
              const { updatedAt: _now, ...shown } = values
              steps.push(`${via}: set ${JSON.stringify(shown)}`)
              return Promise.resolve()
            }
            const apply = () => {
              docsRows.forEach((r) => {
                if ('deletedAt' in values) {
                  r.deletedAt = (values['deletedAt'] as Date | null) ?? null
                  r.deletedBy = (values['deletedBy'] as string | null) ?? null
                }
                if ('thumbnailS3Key' in values) {
                  r.thumbnailS3Key = (values['thumbnailS3Key'] as string | null) ?? null
                }
              })
            }
            return {
              // Promise interface (await update().set().where())
              then: (resolve: (v: unknown) => void) => {
                apply()
                resolve(undefined)
              },
              returning: async () => {
                apply()
                return docsRows.map((r) => ({ ...r }))
              },
            }
          },
        }),
      }),

      delete: (_table: unknown) => {
        const via = handle
        return {
          where: async (_pred: unknown) => {
            steps.push(`${via}: row delete`)
            docsRows.length = 0
          },
        }
      },
    },
  }

  const s3 = {
    upload: vi.fn().mockResolvedValue(undefined),
    getPresignedDownloadUrl: vi.fn().mockResolvedValue({
      url: 'https://signed.example/abc',
      expiresAt: new Date(Date.now() + 86_400 * 1000).toISOString(),
    }),
    delete: vi.fn().mockResolvedValue(undefined),
    deleteOrThrow: vi.fn(async (_key: string, _opts?: unknown) => {
      steps.push('storage')
    }),
  }

  const compression = {
    compress: vi.fn(async (buffer: Buffer, mime: string) => ({
      buffer,
      finalMimeType: mime === 'image/png' ? 'image/jpeg' : mime,
      sizeBytes: buffer.length,
    })),
    makeThumbnail: vi.fn().mockResolvedValue(null),
  }

  const hrAccess = {
    getActiveTeamPeers: vi.fn().mockResolvedValue(opts.teamPeers ?? []),
  }

  const service = new DocumentsService(
    db as never,
    s3 as never,
    compression as never,
    hrAccess as unknown as HrAccessService,
  )
  return {
    service,
    s3,
    compression,
    hrAccess,
    db,
    docsRows,
    accessLogRows,
    steps,
    removedKeys: () => s3.deleteOrThrow.mock.calls.map(([key]) => key),
    getFindFirstCount: () => findFirstCallCount,
    getCapturedSelectArg: () => capturedSelectArg,
  }
}

// =============================================================================
// Upload — MIME / size validation
// =============================================================================

describe('DocumentsService.upload — MIME / size validation', () => {
  it('rejects MIME outside the whitelist (415)', async () => {
    const h = makeHarness()
    await expect(
      h.service.upload(
        ADMIN,
        { buffer: Buffer.from('x'), mimetype: 'text/csv', originalname: 'a.csv' },
        { category: 'RESUME' },
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'DOCUMENT_MIME_NOT_ALLOWED',
        statusCode: 415,
      },
    })
  })

  it('rejects payload > 10 MB (413)', async () => {
    const h = makeHarness()
    await expect(
      h.service.upload(
        ADMIN,
        { buffer: bigPdfBuf(), mimetype: 'application/pdf', originalname: 'big.pdf' },
        { category: 'RESUME' },
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'DOCUMENT_TOO_LARGE',
        statusCode: 413,
        params: { maxMb: 10 },
      },
    })
  })

  it('rejects CONTRACT without projectId (400)', async () => {
    const h = makeHarness()
    await expect(
      h.service.upload(
        ADMIN,
        { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'c.pdf' },
        { category: 'CONTRACT' },
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_PROJECT_ID_REQUIRED', statusCode: 400 }),
    })
  })
})

// =============================================================================
// Upload — RBAC matrix
// =============================================================================

describe('DocumentsService.upload — RBAC by category', () => {
  const pdfFile = {
    buffer: PDF_MAGIC_BUF,
    mimetype: 'application/pdf',
    originalname: 'a.pdf',
  }

  describe('RESUME / SCAN', () => {
    it('JUNIOR upload for someone else → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(JUNIOR, pdfFile, { category: 'RESUME', ownerId: SENIOR.id }),
      ).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_SELF_ONLY',
          statusCode: 403,
        },
      })
    })
    it('JUNIOR upload for self → ok', async () => {
      const h = makeHarness()
      const doc = await h.service.upload(JUNIOR, pdfFile, { category: 'RESUME' })
      expect(doc.category).toBe('RESUME')
      expect(doc.ownerId).toBe(JUNIOR.id)
    })

    it('ADMIN/HR/SENIOR upload SCAN for any ownerId → ok', async () => {
      for (const actor of [ADMIN, HR, SENIOR]) {
        const h = makeHarness()
        const doc = await h.service.upload(actor, pdfFile, {
          category: 'SCAN',
          ownerId: JUNIOR.id,
        })
        expect(doc.ownerId).toBe(JUNIOR.id)
      }
    })
  })

  describe('CONTRACT', () => {
    const projId = '00000000-0000-0000-0000-00000000aaaa'
    it('ADMIN → ok (any ownerId, with projectId)', async () => {
      const h = makeHarness()
      const doc = await h.service.upload(ADMIN, pdfFile, {
        category: 'CONTRACT',
        ownerId: SENIOR.id,
        projectId: projId,
      })
      expect(doc.category).toBe('CONTRACT')
    })
    it('SENIOR for self with projectId → ok', async () => {
      const h = makeHarness()
      const doc = await h.service.upload(SENIOR, pdfFile, {
        category: 'CONTRACT',
        projectId: projId,
      })
      expect(doc.ownerId).toBe(SENIOR.id)
    })
    it('SENIOR for another SENIOR → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(SENIOR, pdfFile, {
          category: 'CONTRACT',
          ownerId: SENIOR2.id,
          projectId: projId,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'DOCUMENT_UPLOAD_CONTRACT_RESTRICTED',
          statusCode: 403,
        }),
      })
    })
    it('HR → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(HR, pdfFile, {
          category: 'CONTRACT',
          ownerId: SENIOR.id,
          projectId: projId,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'DOCUMENT_UPLOAD_CONTRACT_RESTRICTED',
          statusCode: 403,
        }),
      })
    })
  })

  describe('RECEIPT', () => {
    it('HR upload RECEIPT → 403', async () => {
      const h = makeHarness()
      await expect(h.service.upload(HR, pdfFile, { category: 'RECEIPT' })).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN',
          statusCode: 403,
          params: { category: 'RECEIPT' },
        },
      })
    })
    it('JUNIOR upload RECEIPT → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(JUNIOR, pdfFile, { category: 'RECEIPT' }),
      ).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN',
          statusCode: 403,
          params: { category: 'RECEIPT' },
        },
      })
    })
    it('SENIOR for self → ok', async () => {
      const h = makeHarness()
      const doc = await h.service.upload(SENIOR, pdfFile, { category: 'RECEIPT' })
      expect(doc.ownerId).toBe(SENIOR.id)
    })
    it('SENIOR for someone else → 403 DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY (COPY-M-14, fix-round 2)', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(SENIOR, pdfFile, { category: 'RECEIPT', ownerId: SENIOR2.id }),
      ).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY',
          statusCode: 403,
        },
      })
    })
  })

  describe('AVATAR', () => {
    it('any role for self → ok', async () => {
      for (const actor of [JUNIOR, HR, SENIOR, ADMIN]) {
        const h = makeHarness()
        const doc = await h.service.upload(actor, pdfFile, { category: 'AVATAR' })
        expect(doc.ownerId).toBe(actor.id)
      }
    })
    it('non-ADMIN for other → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(SENIOR, pdfFile, { category: 'AVATAR', ownerId: JUNIOR.id }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'DOCUMENT_UPLOAD_AVATAR_SELF_ONLY',
          statusCode: 403,
        }),
      })
    })
    it('ADMIN for other → ok (impersonation)', async () => {
      const h = makeHarness()
      const doc = await h.service.upload(ADMIN, pdfFile, {
        category: 'AVATAR',
        ownerId: JUNIOR.id,
      })
      expect(doc.ownerId).toBe(JUNIOR.id)
    })
  })

  describe('LOGO', () => {
    it('ADMIN / HR / SENIOR → ok', async () => {
      for (const actor of [ADMIN, HR, SENIOR]) {
        const h = makeHarness()
        const doc = await h.service.upload(actor, pdfFile, { category: 'LOGO' })
        expect(doc.category).toBe('LOGO')
      }
    })
    it('JUNIOR → 403', async () => {
      const h = makeHarness()
      await expect(h.service.upload(JUNIOR, pdfFile, { category: 'LOGO' })).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN',
          statusCode: 403,
          params: { category: 'LOGO' },
        },
      })
    })
  })
})

// =============================================================================
// Upload — S3 compensation + key contract
// =============================================================================

describe('DocumentsService.upload — compensation on S3 failure', () => {
  it('deletes the DB row when S3.upload throws', async () => {
    const h = makeHarness()
    h.s3.upload.mockRejectedValueOnce(new Error('S3 down'))
    await expect(
      h.service.upload(
        ADMIN,
        { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'a.pdf' },
        { category: 'RESUME' },
      ),
    ).rejects.toThrow('S3 down')
    expect(h.docsRows.length).toBe(0)
  })
})

describe('DocumentsService.upload — S3 contract', () => {
  it('calls compression then S3.upload with sanitized key + compressed mime', async () => {
    const h = makeHarness()
    await h.service.upload(
      ADMIN,
      { buffer: PNG_MAGIC_BUF, mimetype: 'image/png', originalname: 'My file.png' },
      { category: 'RESUME' },
    )
    expect(h.compression.compress).toHaveBeenCalledTimes(1)
    expect(h.s3.upload).toHaveBeenCalledTimes(1)
    const [s3Key, , finalMime] = h.s3.upload.mock.calls[0]!
    expect(finalMime).toBe('image/jpeg') // PNG → JPEG via mock
    expect(s3Key).toMatch(/^documents\/RESUME\/admin-1\/[0-9a-f-]+-My_file\.png$/)
  })
})

// =============================================================================
// Hard delete
// =============================================================================

describe('DocumentsService.hardDelete', () => {
  it('non-ADMIN → 403', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date() }],
    })
    await expect(h.service.hardDelete(SENIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_HARD_DELETE_ADMIN_ONLY',
        statusCode: 403,
      }),
    })
  })

  it('ADMIN + NOT soft-deleted → 400', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: null }],
    })
    await expect(h.service.hardDelete(ADMIN, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE',
        statusCode: 400,
      }),
    })
    expect(h.docsRows.length).toBe(1)
  })

  it('ADMIN + soft-deleted → S3 deleted (incl. thumbnail) + DB row gone', async () => {
    const h = makeHarness({
      docs: [
        {
          id: 'd1',
          ownerId: SENIOR.id,
          category: 'RESUME',
          s3Key: 'documents/RESUME/x/d1-f.pdf',
          thumbnailS3Key: 'documents/RESUME/x/d1-f-thumb.jpg',
          deletedAt: new Date(),
        },
      ],
    })
    await h.service.hardDelete(ADMIN, 'd1')
    expect(h.removedKeys()).toContain('documents/RESUME/x/d1-f.pdf')
    expect(h.removedKeys()).toContain('documents/RESUME/x/d1-f-thumb.jpg')
    expect(h.docsRows.length).toBe(0)
  })

  it('ADMIN + soft-deleted PDF (no thumb) → skips thumbnail delete', async () => {
    const h = makeHarness({
      docs: [
        {
          id: 'd1',
          ownerId: SENIOR.id,
          category: 'RESUME',
          s3Key: 'documents/RESUME/x/d1-f.pdf',
          thumbnailS3Key: null,
          deletedAt: new Date(),
        },
      ],
    })
    await h.service.hardDelete(ADMIN, 'd1')
    expect(h.s3.deleteOrThrow).toHaveBeenCalledTimes(1)
    expect(h.removedKeys()).toContain('documents/RESUME/x/d1-f.pdf')
  })

  it('ADMIN + missing doc → 404', async () => {
    const h = makeHarness({ pretendDocMissing: true })
    await expect(h.service.hardDelete(ADMIN, 'd-missing')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it.each([
    ['live', null],
    ['deleted', new Date('2026-01-02')],
  ])('a document of a %s transaction → 409, file and row stay', async (_name, deletedAt) => {
    const h = makeHarness({
      docs: [{ id: 'd1', category: 'RECEIPT', deletedAt: new Date('2026-01-01') }],
      owningTransaction: { deletedAt },
    })
    await expect(h.service.hardDelete(ADMIN, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_OWNED_BY_TRANSACTION', statusCode: 409 }),
    })
    expect(h.s3.deleteOrThrow).not.toHaveBeenCalled()
    expect(h.docsRows).toHaveLength(1)
  })

  it('avatar and logo, lock, link check, storage, row delete: in this order, one transaction', async () => {
    const h = makeHarness({ docs: [{ id: 'd1', deletedAt: new Date() }] })
    await h.service.hardDelete(ADMIN, 'd1')
    expect(h.steps).toEqual([
      'tx: set {"avatarDocumentId":null}',
      'tx: set {"logoDocumentId":null}',
      'tx: lock',
      'tx: link check',
      'tx: journal check',
      'tx: avatar check by id',
      'tx: logo check by id',
      'storage',
      'tx: row delete',
    ])
  })

  it.each(['avatar', 'logo'] as const)(
    'shown again as the %s after the clear → the whole delete runs again, storage once',
    async (as) => {
      const h = makeHarness({
        docs: [{ id: 'd1', deletedAt: new Date() }],
        shownAgain: { as, times: 1 },
      })
      await h.service.hardDelete(ADMIN, 'd1')
      expect(h.steps.filter((step) => step === 'tx: set {"logoDocumentId":null}')).toHaveLength(2)
      expect(h.s3.deleteOrThrow).toHaveBeenCalledTimes(1)
      expect(h.docsRows).toHaveLength(0)
    },
  )

  it('shown again every time → 409, file and row stay', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', deletedAt: new Date() }],
      shownAgain: { as: 'logo', times: Infinity },
    })
    await expect(h.service.hardDelete(ADMIN, 'd1')).rejects.toMatchObject({
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', statusCode: 409 },
    })
    expect(h.s3.deleteOrThrow).not.toHaveBeenCalled()
    expect(h.docsRows).toHaveLength(1)
  })

  it('storage fails → 503, the row stays', async () => {
    const h = makeHarness({ docs: [{ id: 'd1', deletedAt: new Date() }] })
    h.s3.deleteOrThrow.mockRejectedValue(new Error('refused'))
    await expect(h.service.hardDelete(ADMIN, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_DELETE_STORAGE_FAILED',
        statusCode: 503,
      }),
    })
    expect(h.docsRows).toHaveLength(1)
  })
})

// =============================================================================
// Soft delete + restore
// =============================================================================

describe('DocumentsService.softDelete', () => {
  it('locks and checks the link in one transaction', async () => {
    const h = makeHarness({ docs: [{ id: 'd1', ownerId: SENIOR.id }] })
    await h.service.softDelete(SENIOR, 'd1')
    expect(h.steps).toEqual(['tx: lock', 'tx: link check', 'tx: journal check'])
  })

  it('an archived document of a live transaction: nothing to do, no refusal', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RECEIPT', deletedAt: new Date() }],
      owningTransaction: { deletedAt: null },
    })
    await expect(h.service.softDelete(SENIOR, 'd1')).resolves.toBeUndefined()
  })

  it('owner can soft-delete own doc', async () => {
    const h = makeHarness({ docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }] })
    await h.service.softDelete(SENIOR, 'd1')
    expect(h.docsRows[0]?.deletedAt).not.toBeNull()
    expect(h.docsRows[0]?.deletedBy).toBe(SENIOR.id)
  })

  it('ADMIN can soft-delete any doc', async () => {
    const h = makeHarness({ docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }] })
    await h.service.softDelete(ADMIN, 'd1')
    expect(h.docsRows[0]?.deletedAt).not.toBeNull()
  })

  it('non-owner non-ADMIN → 403', async () => {
    const h = makeHarness({ docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }] })
    await expect(h.service.softDelete(JUNIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY',
        statusCode: 403,
      }),
    })
  })

  it('idempotent: already-deleted is a no-op (no error)', async () => {
    const h = makeHarness({
      docs: [
        { id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date('2026-01-01') },
      ],
    })
    await expect(h.service.softDelete(SENIOR, 'd1')).resolves.toBeUndefined()
    expect(h.docsRows[0]).toMatchObject({ deletedAt: new Date('2026-01-01'), deletedBy: null })
  })

  it.each([
    ['the owner', SENIOR],
    ['an ADMIN', ADMIN],
  ])('a document of a live transaction → 409 for %s', async (_who, actor) => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'INVOICE' }],
      owningTransaction: { deletedAt: null },
    })
    await expect(h.service.softDelete(actor, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_OWNED_BY_TRANSACTION', statusCode: 409 }),
    })
    expect(h.docsRows[0]?.deletedAt).toBeNull()
  })

  it('a document of a live transaction → still 403 for a stranger, the link is not revealed', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'INVOICE' }],
      owningTransaction: { deletedAt: null },
    })
    await expect(h.service.softDelete(JUNIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY' }),
    })
  })

  it('a document of a deleted transaction can be soft-deleted', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RECEIPT' }],
      owningTransaction: { deletedAt: new Date('2026-01-02') },
    })
    await h.service.softDelete(SENIOR, 'd1')
    expect(h.docsRows[0]?.deletedBy).toBe(SENIOR.id)
  })

  it('throws DOCUMENT_NOT_FOUND when the doc row does not exist', async () => {
    const h = makeHarness({ docs: [] })
    await expect(h.service.softDelete(SENIOR, 'no-such-doc')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })
})

describe('DocumentsService.restore', () => {
  it('non-ADMIN → 403', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date() }],
    })
    await expect(h.service.restore(SENIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_RESTORE_ADMIN_ONLY', statusCode: 403 }),
    })
  })

  it('ADMIN → clears deletedAt', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date() }],
    })
    await h.service.restore(ADMIN, 'd1')
    expect(h.docsRows[0]?.deletedAt).toBeNull()
  })

  it('restored DTO carries uploadedByDisplayName as null when uploader not in users table', async () => {
    // Mock users.findFirst returns undefined for this harness — restored
    // doc should still include the field, just null.
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date() }],
    })
    const restored = await h.service.restore(ADMIN, 'd1')
    expect(restored.uploadedByDisplayName).toBeNull()
  })

  it('restored DTO carries the uploader display name when the uploader exists', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date() }],
    })
    h.db.db.query.users.findFirst = async () => ({ displayName: 'Ann Uploader' })
    const restored = await h.service.restore(ADMIN, 'd1')
    expect(restored.uploadedByDisplayName).toBe('Ann Uploader')
  })

  it('throws DOCUMENT_NOT_FOUND when the doc row does not exist (never reaches the UPDATE)', async () => {
    const h = makeHarness({ docs: [] })
    // With an empty docsRows array the harness's own update().returning()
    // would ALSO resolve empty, so a plain rejects.toMatchObject on the code
    // alone cannot distinguish "never called update" from "called it and it
    // came back empty" — both guards throw the identical DOCUMENT_NOT_FOUND.
    // Force update() to throw if reached at all, so this test pins the
    // FIRST guard (findFirst) specifically, distinct from the race test below.
    h.db.db.update = () => {
      throw new Error('must not reach UPDATE when the doc row was never found')
    }
    await expect(h.service.restore(ADMIN, 'no-such-doc')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('throws DOCUMENT_NOT_FOUND when the row vanishes between findFirst and the UPDATE (race)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date() }],
    })
    // findFirst still sees the row, but the UPDATE's own .returning() comes
    // back empty — the defensive branch this pins, distinct from the
    // "row never existed" case above.
    h.db.db.update = (() => ({
      set: () => ({ where: () => ({ returning: async () => [] }) }),
    })) as unknown as typeof h.db.db.update
    await expect(h.service.restore(ADMIN, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })
})

// =============================================================================
// DTO shape — uploadedByDisplayName on upload
// =============================================================================

describe('DocumentsService.upload — DTO shape', () => {
  it('returns uploadedByDisplayName from actor.displayName', async () => {
    const h = makeHarness()
    const doc = await h.service.upload(
      ADMIN,
      { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'cv.pdf' },
      { category: 'RESUME' },
    )
    expect(doc.uploadedByDisplayName).toBe(ADMIN.displayName)
  })

  // i18n server-text PR2: a real upload's `name` is a filename, not prose — it
  // carries no contract-name structure, so the client keeps `originalName ?? name`.
  it('a real upload has no contract-name structure (nameKind/contractNumber null)', async () => {
    const h = makeHarness()
    const doc = await h.service.upload(
      ADMIN,
      { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'cv.pdf' },
      { category: 'RESUME' },
    )
    expect(doc.nameKind).toBeNull()
    expect(doc.contractNumber).toBeNull()
    expect(doc.originalName).toBe('cv.pdf')
  })
})

// =============================================================================
// Presigned download URL
// =============================================================================

describe('DocumentsService.getDownloadUrl', () => {
  it('ADMIN can download any doc', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'CONTRACT' }],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getDownloadUrl(ADMIN, 'd1')
    expect(result.url).toContain('signed.example')
    expect(h.s3.getPresignedDownloadUrl).toHaveBeenCalledTimes(1)
  })

  it('owner can download own doc', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getDownloadUrl(SENIOR, 'd1')
    expect(result.url).toBeTruthy()
  })

  // task-file-storage-hardening MED-2 (security-review round 1): the doc's
  // category must reach S3Service so it can override Cache-Control on the
  // GET response — this is what closes MED-2 for objects uploaded before
  // the category-aware header shipped.
  it('forwards the document category to S3Service.getPresignedDownloadUrl (MED-2)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
      honorSoftDeleteFilter: true,
    })
    await h.service.getDownloadUrl(SENIOR, 'd1')
    expect(h.s3.getPresignedDownloadUrl).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Number),
      expect.anything(),
      'attachment',
      'RESUME',
    )
  })

  it("JUNIOR cannot download someone else's RESUME → 404 (not 403, no leak)", async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(JUNIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  // task-file-storage-hardening MED-5 (security-review round 1): the
  // documents.ts path (getDownloadUrl/getPreviewUrl/getThumbnailUrl) had no
  // test coverage for the access-log write at all — applications.service.ts
  // (vacancy resumes) did, this closes the gap for the `documents` table path.
  describe('access-log coverage on the documents path (MED-5)', () => {
    it('getDownloadUrl writes a DOWNLOAD row to documentAccessLog, without the URL', async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
        honorSoftDeleteFilter: true,
      })
      await h.service.getDownloadUrl(SENIOR, 'd1')

      expect(h.accessLogRows).toHaveLength(1)
      const row = h.accessLogRows[0]!
      expect(row['actorId']).toBe(SENIOR.id)
      expect(row['targetId']).toBe('d1')
      expect(row['action']).toBe('DOWNLOAD')
      expect(row['metadata']).toEqual({ category: 'RESUME' })
      expect(JSON.stringify(row)).not.toContain('signed.example')
    })

    // security-review round 3, MED-1: `actorId` must be the REAL human
    // (`impersonatorId ?? id`), not the impersonated account — this log is
    // the audit trail of every document read, so a wrong actor here weakens it.
    it('while impersonating: logs the IMPERSONATOR (real admin) as actorId, not the impersonated account', async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
        honorSoftDeleteFilter: true,
      })
      // Impersonate the doc's OWNER (SENIOR) so this test only exercises
      // the actorId-attribution question, not team/project RBAC scoping —
      // ownership is always self-accessible regardless of team overlap.
      const impersonatedActor = { ...SENIOR, impersonatorId: ADMIN.id }
      await h.service.getDownloadUrl(impersonatedActor, 'd1')

      expect(h.accessLogRows).toHaveLength(1)
      expect(h.accessLogRows[0]!['actorId']).toBe(ADMIN.id)
      expect(h.accessLogRows[0]!['actorId']).not.toBe(SENIOR.id)
    })

    it('getPreviewUrl writes a PREVIEW row to documentAccessLog', async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'CONTRACT' }],
        honorSoftDeleteFilter: true,
      })
      await h.service.getPreviewUrl(SENIOR, 'd1')

      expect(h.accessLogRows).toHaveLength(1)
      expect(h.accessLogRows[0]!['action']).toBe('PREVIEW')
      expect(h.accessLogRows[0]!['metadata']).toEqual({ category: 'CONTRACT' })
    })

    it('getThumbnailUrl writes a THUMBNAIL row for a sensitive category (MED-5 — thumbnails are logged now)', async () => {
      const h = makeHarness({
        docs: [
          {
            id: 'd1',
            ownerId: SENIOR.id,
            category: 'SCAN',
            thumbnailS3Key: 'documents/SCAN/x/thumb.jpg',
          },
        ],
        honorSoftDeleteFilter: true,
      })
      await h.service.getThumbnailUrl(SENIOR, 'd1')

      expect(h.accessLogRows).toHaveLength(1)
      expect(h.accessLogRows[0]!['action']).toBe('THUMBNAIL')
      expect(h.accessLogRows[0]!['metadata']).toEqual({ category: 'SCAN' })
    })

    it('getDownloadUrl does NOT log AVATAR (non-sensitive category, unaffected by MED-5)', async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'AVATAR' }],
        honorSoftDeleteFilter: true,
      })
      await h.service.getDownloadUrl(SENIOR, 'd1')
      expect(h.accessLogRows).toHaveLength(0)
    })

    it('a failing access-log write does not block the download (best-effort)', async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
        honorSoftDeleteFilter: true,
      })
      // Force the insert to throw by pointing the mock's documentAccessLog
      // branch at a rejecting promise for this one test.
      h.db.db.insert = ((_table: unknown) => {
        if (_table === documentAccessLog) {
          return { values: () => Promise.reject(new Error('DB down')) }
        }
        return { values: () => ({ returning: async () => [] }) }
      }) as typeof h.db.db.insert
      const result = await h.service.getDownloadUrl(SENIOR, 'd1')
      expect(result.url).toBeTruthy()
    })
  })

  it('HR can download contracts of seniors from own teams', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'CONTRACT' }],
      hrSeniorIds: [SENIOR.id],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getDownloadUrl(HR, 'd1')
    expect(result.url).toBeTruthy()
  })

  it('HR cannot download contracts of seniors NOT in own teams → 404', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'CONTRACT' }],
      hrSeniorIds: [],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(HR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('owner cannot fetch URL for own soft-deleted doc → 404', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME', deletedAt: new Date() }],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(SENIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })
})

// =============================================================================
// task-file-storage-hardening §1 (owner decision 2026-08-01) — SENIOR/HR
// resume+scan access is TEAM-and-PROJECT-SCOPED, not "any employee". These
// pin the per-role matrix AC ("Синьор не получает скан и резюме сотрудника
// вне своей команды: 404, не 403") AND the security-review round 1 HIGH-1
// fix: a JUNIOR is reachable ONLY via `seniorProjects` +
// `activeProjectMembers` (project-derived) — `teamPeers` (team_members) can
// NEVER surface a JUNIOR, mirroring the real schema invariant (see
// getTeammateIds' own doc comment for why).
// =============================================================================

describe('DocumentsService — team-scoped RESUME/SCAN (task-file-storage-hardening §1)', () => {
  it("SENIOR can download a JUNIOR's RESUME via project membership (the HIGH-1 fix)", async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: JUNIOR.id, category: 'RESUME' }],
      seniorProjects: [{ id: 'proj-1', seniorId: SENIOR.id }],
      activeProjectMembers: [{ projectId: 'proj-1', userId: JUNIOR.id }],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getDownloadUrl(SENIOR, 'd1')
    expect(result.url).toBeTruthy()
    // task-project-draft-status: the `visibleProjects` read only asks for
    // `id` — a gutted `{}` (selects every column) would still pass every
    // OTHER assertion in this suite (the stub ignores the shape either way),
    // so this pins the actual columns requested.
    expect(h.getCapturedSelectArg()).toEqual({ id: expect.anything() })
  })

  it("SENIOR CANNOT download a JUNIOR's RESUME who is NOT on their project → 404, not 403", async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: JUNIOR.id, category: 'RESUME' }],
      seniorProjects: [{ id: 'proj-1', seniorId: SENIOR.id }],
      activeProjectMembers: [], // JUNIOR is not a member of proj-1 (or any of SENIOR's projects)
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(SENIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('SENIOR CANNOT download SCAN of another SENIOR outside their team → 404', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR2.id, category: 'SCAN' }],
      teamPeers: [],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(SENIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('SENIOR can download SCAN of a teammate SENIOR (pure team_members overlap — non-JUNIOR path)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR2.id, category: 'SCAN' }],
      teamPeers: [{ userId: SENIOR2.id, role: 'SENIOR' }],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getDownloadUrl(SENIOR, 'd1')
    expect(result.url).toBeTruthy()
  })

  it("HR can download a JUNIOR's SCAN via their team's SENIOR's project", async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: JUNIOR.id, category: 'SCAN' }],
      teamPeers: [{ userId: SENIOR.id, role: 'SENIOR' }],
      seniorProjects: [{ id: 'proj-1', seniorId: SENIOR.id }],
      activeProjectMembers: [{ projectId: 'proj-1', userId: JUNIOR.id }],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getDownloadUrl(HR, 'd1')
    expect(result.url).toBeTruthy()
  })

  it("HR CANNOT download a JUNIOR's SCAN when HR shares no team with that JUNIOR's SENIOR → 404", async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: JUNIOR.id, category: 'SCAN' }],
      teamPeers: [], // HR has no active team at all
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(HR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('HR CANNOT download RESUME of a non-teammate SENIOR → 404', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR2.id, category: 'RESUME' }],
      teamPeers: [],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(HR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it("JUNIOR cannot download a teammate's SCAN either (own-only, unaffected by this task)", async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'SCAN' }],
      teamPeers: [{ userId: SENIOR.id, role: 'SENIOR' }],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(JUNIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it("DROP cannot download another user's RESUME (own-only, unaffected by this task)", async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: JUNIOR.id, category: 'RESUME' }],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getDownloadUrl(DROP, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('ADMIN still downloads ANY resume/scan regardless of team (unaffected by this task)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: JUNIOR.id, category: 'RESUME' }],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getDownloadUrl(ADMIN, 'd1')
    expect(result.url).toBeTruthy()
  })
})

// =============================================================================
// Presigned inline preview URL
// =============================================================================

describe('DocumentsService.getPreviewUrl', () => {
  it('returns a presigned URL (ADMIN can preview any doc)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'INVOICE' }],
      honorSoftDeleteFilter: true,
    })
    const result = await h.service.getPreviewUrl(ADMIN, 'd1')
    expect(result.url).toContain('signed.example')
    expect(h.s3.getPresignedDownloadUrl).toHaveBeenCalledTimes(1)
  })

  it('calls getPresignedDownloadUrl with disposition="inline" (not attachment)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'INVOICE' }],
      honorSoftDeleteFilter: true,
    })
    await h.service.getPreviewUrl(ADMIN, 'd1')
    const [, , , disposition] = h.s3.getPresignedDownloadUrl.mock.calls[0] as [
      string,
      number,
      string,
      'inline' | 'attachment',
    ]
    expect(disposition).toBe('inline')
  })

  it('getDownloadUrl uses disposition="attachment" (regression guard)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd2', ownerId: SENIOR.id, category: 'INVOICE' }],
      honorSoftDeleteFilter: true,
    })
    await h.service.getDownloadUrl(ADMIN, 'd2')
    const [, , , disposition] = h.s3.getPresignedDownloadUrl.mock.calls[0] as [
      string,
      number,
      string,
      'inline' | 'attachment',
    ]
    expect(disposition).toBe('attachment')
  })

  it('soft-deleted doc is invisible to getPreviewUrl → 404', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'INVOICE', deletedAt: new Date() }],
      honorSoftDeleteFilter: true,
    })
    await expect(h.service.getPreviewUrl(SENIOR, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })
})

beforeEach(() => {
  vi.clearAllMocks()
})

// =============================================================================
// PR-2 — status badges + employee_contracts virtual entries
// =============================================================================
//
// These tests extend the mock harness with:
//  - `invoiceSigs`: simulated invoice_signatures rows for a given tx id
//  - `txRows`: simulated transactions rows (for receipt badge derivation)
//  - `contractRows`: simulated employee_contracts rows (for virtual entries)
//
// The service is extended (Task 2 implementation) to:
//  (a) attach statusBadge to INVOICE rows (from invoice_signatures completeness)
//  (b) attach statusBadge to RECEIPT rows (from linked transaction.status)
//  (c) append employee_contracts (non-CANCELLED) as virtual source:'employee_contract' entries
//  (d) leave RESUME/SCAN with statusBadge: null

interface ExtendedHarnessOptions extends HarnessOptions {
  /** invoice_signatures rows for lookup by transactionId */
  invoiceSigs?: Array<{ transactionId: string; signerRole: 'COMPANY' | 'COUNTERPARTY' }>
  /** transactions rows for receipt badge derivation */
  txRows?: Array<{
    id: string
    status: 'PENDING' | 'VALIDATED' | 'PENDING_PAYMENT' | 'PAID' | 'REJECTED'
    receiptDocumentId?: string | null
    invoiceDocumentId?: string | null
    type?: string
    senderId?: string | null
    receiverId?: string | null
  }>
  /** employee_contracts rows for virtual entries */
  contractRows?: Array<{
    id: string
    userId: string
    status: 'DRAFT' | 'READY_TO_SIGN' | 'SIGNED' | 'CANCELLED'
    createdAt?: Date
  }>
}

function makeExtendedHarness(opts: ExtendedHarnessOptions = {}) {
  const { invoiceSigs = [], txRows = [], contractRows = [], ...baseOpts } = opts

  const docsRows: DocRow[] = (baseOpts.docs ?? []).map((d, idx) => ({
    id: d.id ?? `doc-${idx}`,
    ownerId: d.ownerId ?? 'owner-x',
    projectId: d.projectId ?? null,
    category: d.category ?? 'RESUME',
    name: d.name ?? 'file.pdf',
    originalName: d.originalName ?? d.name ?? 'file.pdf',
    s3Key:
      d.s3Key ?? `documents/${d.category ?? 'RESUME'}/${d.ownerId ?? 'x'}/${d.id ?? idx}-file.pdf`,
    thumbnailS3Key: d.thumbnailS3Key ?? null,
    sizeBytes: d.sizeBytes ?? 1024,
    mimeType: d.mimeType ?? 'application/pdf',
    uploadedBy: d.uploadedBy ?? d.ownerId ?? 'owner-x',
    deletedAt: d.deletedAt ?? null,
    deletedBy: d.deletedBy ?? null,
    createdAt: d.createdAt ?? new Date('2026-05-24'),
  }))

  // Build a mock db that the extended service can query. The service's list()
  // method uses db.select().from().leftJoin().where().orderBy() for the main
  // query, then separate db.select().from().where() calls for badge sub-queries
  // and db.query.employeeContracts.findMany() for virtual entries.
  const db = {
    db: {
      query: {
        documents: {
          findFirst: async (_args: unknown) => {
            if (baseOpts.pretendDocMissing) return undefined
            const row = docsRows[0]
            if (!row) return undefined
            if (baseOpts.honorSoftDeleteFilter && row.deletedAt) return undefined
            return row
          },
        },
        users: {
          findFirst: async (_args: unknown) => undefined,
          findMany: async (args?: {
            where?: (
              tbl: { id: string },
              ops: { inArray: (col: string, ids: string[]) => boolean },
            ) => boolean
            columns?: Record<string, boolean>
          }) => {
            // Return id+displayName for all contract row owners
            const ownerMap: Record<string, string> = {}
            for (const c of contractRows) {
              ownerMap[c.userId] = `User-${c.userId.slice(-4)}`
            }
            const all = Object.entries(ownerMap).map(([id, displayName]) => ({ id, displayName }))
            if (!args?.where) return all
            return all.filter((u) =>
              args.where!(
                { id: u.id },
                { inArray: (col, ids) => ids.includes(col === 'id' ? u.id : u.id) },
              ),
            )
          },
        },
        employeeContracts: {
          // Simulate Drizzle's findMany with a where callback.
          // The service passes `where: (tbl, { ne, eq, and }) => ...`.
          // We interpret it by building minimal Drizzle-like operator mocks
          // that return plain boolean predicates, then apply them to each row.
          findMany: async (args?: {
            where?: (
              tbl: { userId: string; status: string },
              ops: {
                ne: (a: string, b: string) => boolean
                eq: (a: string, b: string) => boolean
                and: (...bools: boolean[]) => boolean
              },
            ) => boolean
          }) => {
            if (!args?.where) return contractRows.filter((c) => c.status !== 'CANCELLED')
            return contractRows.filter((c) =>
              args.where!(
                { userId: c.userId, status: c.status },
                {
                  ne: (a, b) => a !== b,
                  eq: (a, b) => a === b,
                  and: (...bools) => bools.every(Boolean),
                },
              ),
            )
          },
        },
      },

      select: (_arg?: unknown) => ({
        from: (table: unknown) => {
          // Which of the deleted documents a transaction still holds
          if (table === transactions) {
            return {
              where: async (_p: unknown) =>
                txRows.map((tx) => ({
                  receipt: tx.receiptDocumentId,
                  invoice: tx.invoiceDocumentId,
                })),
            }
          }
          // Return builder that chains where/leftJoin/orderBy
          const rows = docsRows
          const builder = {
            where: (_pred: unknown) => builder,
            leftJoin: (_t: unknown, _on: unknown) => builder,
            orderBy: async (_o: unknown) =>
              rows.map((r) => ({
                doc: r,
                uploaderName: null,
                invoiceTxId: txRows.find((tx) => tx.invoiceDocumentId === r.id)?.id ?? null,
                invoicePendingSignature: false,
                // new fields populated by extended service
                receiptTxStatus: txRows.find((tx) => tx.receiptDocumentId === r.id)?.status ?? null,
                invoiceSigned:
                  invoiceSigs.filter(
                    (s) =>
                      s.transactionId === txRows.find((tx) => tx.invoiceDocumentId === r.id)?.id,
                  ).length >= 2,
              })),
          }
          // For team_members queries (HR scope)
          const teamMembersBuilder = {
            where: async (_p: unknown) =>
              (baseOpts.hrSeniorIds ?? []).map((id) => ({ teamId: 't1', userId: id })),
            innerJoin: (_t: unknown, _on: unknown) => ({
              where: async (_p: unknown) =>
                (baseOpts.hrSeniorIds ?? []).map((id) => ({ userId: id })),
            }),
          }
          return new Proxy(builder, {
            get(target, prop: string | symbol) {
              return (
                (teamMembersBuilder as Record<string, unknown>)[prop as string] ??
                (target as unknown as Record<string, unknown>)[prop as string]
              )
            },
          })
        },
      }),

      insert: (_table: unknown) => ({
        values: (values: Record<string, unknown>) => ({
          returning: async () => {
            const row: DocRow = {
              id: (values['id'] as string) ?? `new-${docsRows.length}`,
              ownerId: values['ownerId'] as string,
              projectId: (values['projectId'] as string) ?? null,
              category: values['category'] as string,
              name: values['name'] as string,
              originalName: (values['originalName'] as string) ?? null,
              s3Key: values['s3Key'] as string,
              thumbnailS3Key: (values['thumbnailS3Key'] as string) ?? null,
              sizeBytes: values['sizeBytes'] as number,
              mimeType: values['mimeType'] as string,
              uploadedBy: values['uploadedBy'] as string,
              deletedAt: null,
              deletedBy: null,
              createdAt: new Date(),
            }
            docsRows.push(row)
            return [row]
          },
        }),
      }),

      update: (_table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: (_pred: unknown) => {
            const apply = () => {
              docsRows.forEach((r) => {
                if ('deletedAt' in values) {
                  r.deletedAt = (values['deletedAt'] as Date | null) ?? null
                  r.deletedBy = (values['deletedBy'] as string | null) ?? null
                }
              })
            }
            return {
              then: (resolve: (v: unknown) => void) => {
                apply()
                resolve(undefined)
              },
              returning: async () => {
                apply()
                return docsRows.map((r) => ({ ...r }))
              },
            }
          },
        }),
      }),

      delete: (_table: unknown) => ({
        where: async (_pred: unknown) => {
          docsRows.length = 0
        },
      }),
    },
  }

  const s3 = {
    upload: vi.fn().mockResolvedValue(undefined),
    getPresignedDownloadUrl: vi.fn().mockResolvedValue({
      url: 'https://signed.example/abc',
      expiresAt: new Date(Date.now() + 86_400 * 1000).toISOString(),
    }),
    delete: vi.fn().mockResolvedValue(undefined),
  }

  const compression = {
    compress: vi.fn(async (buffer: Buffer, mime: string) => ({
      buffer,
      finalMimeType: mime === 'image/png' ? 'image/jpeg' : mime,
      sizeBytes: buffer.length,
    })),
    makeThumbnail: vi.fn().mockResolvedValue(null),
  }

  const hrAccess = {
    getActiveTeamPeers: vi.fn().mockResolvedValue(baseOpts.teamPeers ?? []),
  }

  const service = new DocumentsService(
    db as never,
    s3 as never,
    compression as never,
    hrAccess as unknown as HrAccessService,
  )
  return { service, docsRows, db, s3, hrAccess }
}

describe('DocumentsService.list — documents a transaction still holds', () => {
  it('marks a deleted one only: a live one cannot be deleted for good anyway', async () => {
    const deletedAt = new Date('2026-05-25')
    const h = makeExtendedHarness({
      docs: [
        { id: 'held', ownerId: SENIOR.id, category: 'RECEIPT', deletedAt },
        { id: 'free', ownerId: SENIOR.id, category: 'RECEIPT', deletedAt },
        { id: 'live', ownerId: SENIOR.id, category: 'RECEIPT' },
      ],
      txRows: [
        { id: 'tx-1', status: 'PAID', receiptDocumentId: 'held' },
        { id: 'tx-2', status: 'PAID', receiptDocumentId: 'live' },
      ],
    })
    // the read must not ask about the live document
    const asked = vi.spyOn(deleteGuard, 'findHeldByTransaction')

    const result = await h.service.list(ADMIN, { includeDeleted: true })

    expect(asked).toHaveBeenCalledWith(expect.anything(), ['held', 'free'])
    expect(result.find((d) => d.id === 'held')).toHaveProperty('heldByTransaction', true)
    expect(result.find((d) => d.id === 'free')).not.toHaveProperty('heldByTransaction')
  })
})

describe('DocumentsService.list — PR-2 statusBadge (Task 2)', () => {
  it('RESUME rows have statusBadge: null (no badge for plain uploads)', async () => {
    const h = makeExtendedHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === 'd1')
    expect(row).toBeDefined()
    expect(row?.statusBadge ?? null).toBeNull()
  })

  it('SCAN rows have statusBadge: null', async () => {
    const h = makeExtendedHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'SCAN' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === 'd1')
    expect(row?.statusBadge ?? null).toBeNull()
  })

  it('INVOICE with both COMPANY + COUNTERPARTY sigs → statusBadge {kind:invoice, state:signed}', async () => {
    const TX_ID = 'tx-001'
    const DOC_ID = 'inv-doc-001'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'INVOICE' }],
      txRows: [
        {
          id: TX_ID,
          status: 'VALIDATED',
          invoiceDocumentId: DOC_ID,
          type: 'SENIOR_INCOME',
          senderId: SENIOR.id,
          receiverId: null,
        },
      ],
      invoiceSigs: [
        { transactionId: TX_ID, signerRole: 'COMPANY' },
        { transactionId: TX_ID, signerRole: 'COUNTERPARTY' },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toEqual({ kind: 'invoice', state: 'signed' })
  })

  it('INVOICE missing COUNTERPARTY sig → statusBadge {kind:invoice, state:ready}', async () => {
    const TX_ID = 'tx-002'
    const DOC_ID = 'inv-doc-002'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'INVOICE' }],
      txRows: [
        {
          id: TX_ID,
          status: 'PENDING',
          invoiceDocumentId: DOC_ID,
          type: 'SENIOR_INCOME',
          senderId: SENIOR.id,
          receiverId: null,
        },
      ],
      invoiceSigs: [{ transactionId: TX_ID, signerRole: 'COMPANY' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toEqual({ kind: 'invoice', state: 'ready' })
  })

  it('RECEIPT with VALIDATED tx → statusBadge {kind:receipt, state:validated}', async () => {
    const TX_ID = 'tx-003'
    const DOC_ID = 'rcpt-doc-001'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'RECEIPT' }],
      txRows: [
        {
          id: TX_ID,
          status: 'VALIDATED',
          receiptDocumentId: DOC_ID,
          type: 'SENIOR_INCOME',
          senderId: SENIOR.id,
          receiverId: null,
        },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toEqual({ kind: 'receipt', state: 'validated' })
  })

  it('RECEIPT with PENDING tx → statusBadge {kind:receipt, state:pending}', async () => {
    const TX_ID = 'tx-004'
    const DOC_ID = 'rcpt-doc-002'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'RECEIPT' }],
      txRows: [
        {
          id: TX_ID,
          status: 'PENDING',
          receiptDocumentId: DOC_ID,
          type: 'SENIOR_INCOME',
          senderId: SENIOR.id,
          receiverId: null,
        },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toEqual({ kind: 'receipt', state: 'pending' })
  })

  it('RECEIPT with REJECTED tx → statusBadge {kind:receipt, state:pending} (rejection = re-confirm needed)', async () => {
    const TX_ID = 'tx-005'
    const DOC_ID = 'rcpt-doc-003'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'RECEIPT' }],
      txRows: [
        {
          id: TX_ID,
          status: 'REJECTED',
          receiptDocumentId: DOC_ID,
          type: 'SENIOR_INCOME',
          senderId: SENIOR.id,
          receiverId: null,
        },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toEqual({ kind: 'receipt', state: 'pending' })
  })

  // Bug fix: PAID and PENDING_PAYMENT were incorrectly shown as 'pending'
  // (Требует подтверждения) because deriveStatusBadge only checked for VALIDATED.
  // Income lifecycle: PENDING → VALIDATED → PENDING_PAYMENT → PAID.
  it('RECEIPT with PAID tx → statusBadge {kind:receipt, state:validated} (already paid out, not pending)', async () => {
    const TX_ID = 'tx-006'
    const DOC_ID = 'rcpt-doc-004'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'RECEIPT' }],
      txRows: [
        {
          id: TX_ID,
          status: 'PAID',
          receiptDocumentId: DOC_ID,
          type: 'SENIOR_INCOME',
          senderId: SENIOR.id,
          receiverId: null,
        },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toEqual({ kind: 'receipt', state: 'validated' })
  })

  it('RECEIPT with PENDING_PAYMENT tx → statusBadge {kind:receipt, state:validated} (approved, payout in progress)', async () => {
    const TX_ID = 'tx-007'
    const DOC_ID = 'rcpt-doc-005'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'RECEIPT' }],
      txRows: [
        {
          id: TX_ID,
          status: 'PENDING_PAYMENT',
          receiptDocumentId: DOC_ID,
          type: 'SENIOR_INCOME',
          senderId: SENIOR.id,
          receiverId: null,
        },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toEqual({ kind: 'receipt', state: 'validated' })
  })

  it('RECEIPT without linked tx → statusBadge null (no badge rendered)', async () => {
    const DOC_ID = 'rcpt-doc-006'
    const h = makeExtendedHarness({
      docs: [{ id: DOC_ID, ownerId: SENIOR.id, category: 'RECEIPT' }],
      txRows: [], // no tx linked to this doc
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const row = result.find((r) => r.id === DOC_ID)
    expect(row?.statusBadge).toBeNull()
  })
})

describe('DocumentsService.list — PR-2 employee_contract virtual entries (Task 2)', () => {
  it('SENIOR gets their non-CANCELLED employee_contract as virtual entry', async () => {
    const CONTRACT_ID = 'contract-001'
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [
        {
          id: CONTRACT_ID,
          userId: SENIOR.id,
          status: 'READY_TO_SIGN',
          createdAt: new Date('2026-01-01'),
        },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtual = result.find((r) => r.source === 'employee_contract')
    expect(virtual).toBeDefined()
    expect(virtual?.id).toBe(CONTRACT_ID)
    expect(virtual?.statusBadge).toEqual({ kind: 'contract', state: 'ready' })
  })

  it('DRAFT contract → statusBadge {kind:contract, state:draft} — visible to ADMIN only', async () => {
    // Non-ADMIN (SENIOR) must NOT see DRAFT contracts (A3-4 onboarding rule).
    // The badge derivation is still correct — we verify it via ADMIN actor.
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [{ id: 'c1', userId: SENIOR.id, status: 'DRAFT' }],
    })
    const resultAdmin = await h.service.list(ADMIN, { includeDeleted: false })
    const virtualAdmin = resultAdmin.find((r) => r.source === 'employee_contract')
    // ADMIN sees DRAFT with correct badge
    expect(virtualAdmin?.statusBadge).toEqual({ kind: 'contract', state: 'draft' })

    // SENIOR (non-ADMIN) does NOT see DRAFT contract at all
    const resultSenior = await h.service.list(SENIOR, { includeDeleted: false })
    const virtualSenior = resultSenior.find((r) => r.source === 'employee_contract')
    expect(virtualSenior).toBeUndefined()
  })

  it('SIGNED contract → statusBadge {kind:contract, state:signed}', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [{ id: 'c1', userId: SENIOR.id, status: 'SIGNED' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtual = result.find((r) => r.source === 'employee_contract')
    expect(virtual?.statusBadge).toEqual({ kind: 'contract', state: 'signed' })
  })

  it('CANCELLED contract is hidden (not in results)', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [{ id: 'c1', userId: SENIOR.id, status: 'CANCELLED' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtual = result.filter((r) => r.source === 'employee_contract')
    expect(virtual).toHaveLength(0)
  })

  it('virtual employee_contract entry has source: employee_contract (no double-count with uploaded CONTRACT files)', async () => {
    // Both an uploaded CONTRACT file AND a virtual entry should coexist
    const CONTRACT_FILE_ID = 'uploaded-contract-doc'
    const CONTRACT_ROW_ID = 'employee-contract-row'
    const h = makeExtendedHarness({
      docs: [{ id: CONTRACT_FILE_ID, ownerId: SENIOR.id, category: 'CONTRACT' }],
      contractRows: [{ id: CONTRACT_ROW_ID, userId: SENIOR.id, status: 'SIGNED' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const fileEntry = result.find((r) => r.id === CONTRACT_FILE_ID)
    const virtualEntry = result.find((r) => r.source === 'employee_contract')
    // Both present — no merging or deduplication
    expect(fileEntry).toBeDefined()
    expect(virtualEntry).toBeDefined()
    expect(fileEntry?.source).not.toBe('employee_contract')
    expect(virtualEntry?.id).toBe(CONTRACT_ROW_ID)
  })

  it('ADMIN sees employee_contracts of all users (not filtered by own id)', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [
        { id: 'c1', userId: SENIOR.id, status: 'SIGNED' },
        { id: 'c2', userId: JUNIOR.id, status: 'DRAFT' },
      ],
    })
    const result = await h.service.list(ADMIN, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    expect(virtuals).toHaveLength(2)
  })

  it('SENIOR only sees own employee_contract (not others)', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [
        { id: 'c1', userId: SENIOR.id, status: 'SIGNED' },
        { id: 'c2', userId: SENIOR2.id, status: 'DRAFT' },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    expect(virtuals).toHaveLength(1)
    expect(virtuals[0]?.id).toBe('c1')
  })
})

// =============================================================================
// PR-2 — Role-based DRAFT visibility for employee_contracts
// =============================================================================

describe('DocumentsService.list — DRAFT contract visibility per role', () => {
  it('ADMIN sees own-user DRAFT contract (DRAFT is admin-only stage)', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [{ id: 'draft-1', userId: SENIOR.id, status: 'DRAFT' }],
    })
    const result = await h.service.list(ADMIN, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    expect(virtuals).toHaveLength(1)
    expect(virtuals[0]?.id).toBe('draft-1')
    expect(virtuals[0]?.statusBadge).toEqual({ kind: 'contract', state: 'draft' })
  })

  it('SENIOR does NOT see own DRAFT contract (visible only from READY_TO_SIGN)', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [{ id: 'draft-1', userId: SENIOR.id, status: 'DRAFT' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    expect(virtuals).toHaveLength(0)
  })

  it('SENIOR sees own READY_TO_SIGN contract (visible to non-ADMIN)', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [{ id: 'ready-1', userId: SENIOR.id, status: 'READY_TO_SIGN' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    expect(virtuals).toHaveLength(1)
    expect(virtuals[0]?.statusBadge).toEqual({ kind: 'contract', state: 'ready' })
  })

  it('SENIOR sees own SIGNED contract (visible to non-ADMIN)', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [{ id: 'signed-1', userId: SENIOR.id, status: 'SIGNED' }],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    expect(virtuals).toHaveLength(1)
    expect(virtuals[0]?.statusBadge).toEqual({ kind: 'contract', state: 'signed' })
  })

  it('ADMIN sees all contract statuses (DRAFT + READY_TO_SIGN + SIGNED) across users', async () => {
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [
        { id: 'draft-2', userId: SENIOR.id, status: 'DRAFT' },
        { id: 'ready-2', userId: SENIOR2.id, status: 'READY_TO_SIGN' },
        { id: 'signed-2', userId: JUNIOR.id, status: 'SIGNED' },
      ],
    })
    const result = await h.service.list(ADMIN, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    expect(virtuals).toHaveLength(3)
    const states = virtuals.map((v) => v.statusBadge?.state).sort()
    expect(states).toEqual(['draft', 'ready', 'signed'])
  })

  it('SENIOR with both DRAFT and READY_TO_SIGN contracts: only READY_TO_SIGN visible', async () => {
    // Unusual but defensive: user has two contracts — draft + ready
    const h = makeExtendedHarness({
      docs: [],
      contractRows: [
        { id: 'draft-3', userId: SENIOR.id, status: 'DRAFT' },
        { id: 'ready-3', userId: SENIOR.id, status: 'READY_TO_SIGN' },
      ],
    })
    const result = await h.service.list(SENIOR, { includeDeleted: false })
    const virtuals = result.filter((r) => r.source === 'employee_contract')
    // Only READY_TO_SIGN is visible; DRAFT is hidden from non-ADMIN
    expect(virtuals).toHaveLength(1)
    expect(virtuals[0]?.id).toBe('ready-3')
  })
})

// =============================================================================
// Task 1 — DocumentsService.hardDeleteInternal (PR-3)
// =============================================================================

describe('DocumentsService.hardDeleteInternal', () => {
  it('deletes S3 object then removes DB row — no RBAC check', async () => {
    const h = makeHarness({
      docs: [
        {
          id: 'd1',
          ownerId: SENIOR.id,
          category: 'RECEIPT',
          s3Key: 'documents/RECEIPT/senior-1/d1-receipt.pdf',
        },
      ],
    })
    await h.service.hardDeleteInternal('d1')
    // S3 delete called with the row's s3Key
    expect(h.removedKeys()).toContain('documents/RECEIPT/senior-1/d1-receipt.pdf')
    // DB row removed
    expect(h.docsRows).toHaveLength(0)
  })

  it('also deletes thumbnailS3Key when present', async () => {
    const h = makeHarness({
      docs: [
        {
          id: 'd2',
          ownerId: SENIOR.id,
          category: 'RECEIPT',
          s3Key: 'documents/RECEIPT/senior-1/d2-receipt.pdf',
          thumbnailS3Key: 'documents/RECEIPT/senior-1/d2-receipt_thumb.jpg',
        },
      ],
    })
    await h.service.hardDeleteInternal('d2')
    expect(h.removedKeys()).toContain('documents/RECEIPT/senior-1/d2-receipt.pdf')
    expect(h.removedKeys()).toContain('documents/RECEIPT/senior-1/d2-receipt_thumb.jpg')
    expect(h.docsRows).toHaveLength(0)
  })

  it('throws NotFoundException when doc row does not exist', async () => {
    const h = makeHarness({ pretendDocMissing: true })
    await expect(h.service.hardDeleteInternal('no-such-doc')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('no RBAC — any caller identity is irrelevant (internal use)', async () => {
    // hardDeleteInternal takes no actor — calling it should work regardless
    // of who triggered it upstream. Test with a doc owned by JUNIOR to show
    // ownership is not checked.
    const h = makeHarness({
      docs: [
        {
          id: 'd3',
          ownerId: JUNIOR.id,
          category: 'RECEIPT',
          s3Key: 'docs/RECEIPT/junior-1/d3.pdf',
        },
      ],
    })
    await expect(h.service.hardDeleteInternal('d3')).resolves.toBeUndefined()
    expect(h.docsRows).toHaveLength(0)
  })
})

// =============================================================================
// Task 3 — 1:1 receipt invariant + RECEIPT soft-delete rule (PR-3)
// =============================================================================

describe('DocumentsService — RECEIPT soft-delete rule (Task 3)', () => {
  // An owner CAN soft-delete a receipt that no transaction holds: the delete guard
  // looks at the link, not at the category.
  it('owner can soft-delete a RECEIPT document that no transaction holds', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RECEIPT' }],
    })
    await expect(h.service.softDelete(SENIOR, 'd1')).resolves.toBeUndefined()
    expect(h.docsRows[0]?.deletedAt).not.toBeNull()
  })

  // hardDeleteInternal IS permitted on RECEIPT (internal, no RBAC) — this is
  // the controlled replace-delete path called by TransactionsService.
  it('hardDeleteInternal succeeds on RECEIPT doc (internal replace-delete allowed)', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RECEIPT', s3Key: 'docs/r/d1.pdf' }],
    })
    await expect(h.service.hardDeleteInternal('d1')).resolves.toBeUndefined()
    expect(h.docsRows).toHaveLength(0)
  })

  // The public hardDelete (ADMIN two-stage) still requires prior soft-delete
  // regardless of category — RECEIPT is no exception.
  it('hardDelete (ADMIN public) still requires prior soft-delete even for RECEIPT', async () => {
    const h = makeHarness({
      docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RECEIPT', deletedAt: null }],
    })
    await expect(h.service.hardDelete(ADMIN, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE',
        statusCode: 400,
      }),
    })
  })
})

// -----------------------------------------------------------------------------
// DROP RBAC — IDOR self-scope enforcement (security: no cross-user access)
// task: drop-docs-contract UT finding 1
// -----------------------------------------------------------------------------
describe('DocumentsService — DROP IDOR self-scope', () => {
  // UPLOAD: DROP can upload RESUME/SCAN/CONTRACT for self, not for others.
  describe('upload RBAC for DROP', () => {
    it('DROP can upload RESUME for self → ok', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(
          DROP,
          { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'cv.pdf' },
          { category: 'RESUME', ownerId: DROP.id },
        ),
      ).resolves.toBeDefined()
    })

    it('DROP cannot upload RESUME for another user → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(
          DROP,
          { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'cv.pdf' },
          { category: 'RESUME', ownerId: DROP2.id },
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_SELF_ONLY',
          statusCode: 403,
        },
      })
    })

    it('DROP can upload SCAN for self → ok', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(
          DROP,
          { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'scan.pdf' },
          { category: 'SCAN', ownerId: DROP.id },
        ),
      ).resolves.toBeDefined()
    })

    it('DROP cannot upload SCAN for another user → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(
          DROP,
          { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'scan.pdf' },
          { category: 'SCAN', ownerId: DROP2.id },
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_SELF_ONLY',
          statusCode: 403,
        },
      })
    })

    it('DROP can upload CONTRACT for self with projectId → ok', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(
          DROP,
          { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'contract.pdf' },
          { category: 'CONTRACT', ownerId: DROP.id, projectId: 'proj-uuid' },
        ),
      ).resolves.toBeDefined()
    })

    it('DROP cannot upload CONTRACT for another user → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(
          DROP,
          { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'contract.pdf' },
          { category: 'CONTRACT', ownerId: DROP2.id, projectId: 'proj-uuid' },
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'DOCUMENT_UPLOAD_CONTRACT_RESTRICTED',
          statusCode: 403,
        }),
      })
    })

    it('DROP cannot upload RECEIPT → 403', async () => {
      const h = makeHarness()
      await expect(
        h.service.upload(
          DROP,
          { buffer: PDF_MAGIC_BUF, mimetype: 'application/pdf', originalname: 'receipt.pdf' },
          { category: 'RECEIPT', ownerId: DROP.id },
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN',
          statusCode: 403,
          params: { category: 'RECEIPT' },
        },
      })
    })
  })

  // LIST: DROP is forced to ownerId=self — passing a foreign ownerId must be ignored.
  // The service enforces this via effectiveFilters (ownerId override for DROP).
  //
  // NOTE: The unit harness does not support .leftJoin() in the drizzle select chain
  // (the harness builder models .where().orderBy() only). Full list() SQL correctness
  // is verified against a real PostgreSQL in documents-unified.integration.spec.ts.
  //
  // Here we test the IDOR invariant through the public softDelete path: if DROP
  // could access another user's document, softDelete would succeed; if access is
  // properly scoped (owner check), it throws ForbiddenException.
  describe('list() IDOR — DROP cannot access foreign docs via softDelete proxy', () => {
    it("softDelete: DROP cannot delete SENIOR's doc → 403 (ownership check holds)", async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
      })
      // DROP is not the owner and not ADMIN → ForbiddenException
      await expect(h.service.softDelete(DROP, 'd1')).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY',
          statusCode: 403,
        }),
      })
    })

    it('softDelete: DROP can delete own doc → ok (self-ownership check holds)', async () => {
      const h = makeHarness({
        docs: [{ id: 'd2', ownerId: DROP.id, category: 'RESUME' }],
      })
      await expect(h.service.softDelete(DROP, 'd2')).resolves.toBeUndefined()
    })
  })

  // DOWNLOAD: DROP can download their own doc (ownerId === DROP.id).
  describe('getDownloadUrl — DROP self-doc visibility', () => {
    it('DROP can download their own document', async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: DROP.id, category: 'RESUME' }],
        honorSoftDeleteFilter: true,
      })
      await expect(h.service.getDownloadUrl(DROP, 'd1')).resolves.toBeDefined()
    })

    it("DROP cannot download another user's document → 404", async () => {
      const h = makeHarness({
        docs: [{ id: 'd1', ownerId: SENIOR.id, category: 'RESUME' }],
        honorSoftDeleteFilter: true,
      })
      await expect(h.service.getDownloadUrl(DROP, 'd1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
      })
    })
  })
})
