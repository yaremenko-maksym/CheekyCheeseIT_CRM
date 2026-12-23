import type { HttpException } from '@nestjs/common'
import { HttpStatus, Logger } from '@nestjs/common'
import { EMPTY_RESUME_CONTENT, EMPTY_RESUME_FACTS, type SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { apiError } from '../common/api-error'
import { seniorResumes } from '../database/schema'
import { SeniorResumesService } from './resumes.service'
import { ResumeVerificationService } from './verification/resume-verification.service'

const { resolveManagerResumeScope, canWriteResume, lockExclusiveForManager } = vi.hoisted(() => ({
  resolveManagerResumeScope: vi.fn(),
  canWriteResume: vi.fn(),
  lockExclusiveForManager: vi.fn(),
}))
vi.mock('./manager-resume-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manager-resume-scope')>()),
  resolveManagerResumeScope,
  canWriteResume,
}))
vi.mock('../common/manager-write-lock', () => ({ lockExclusiveForManager }))

/**
 * Manager-role plan PR 3b: the service hands the MANAGER's per-target scope to the pure rule on
 * every gate. Each refusal below happens before any query (the DB is a throwing proxy); the real
 * scope is pinned by `resumes.manager-scope.rbac.integration.spec.ts`.
 */

const untouchable = new Proxy(
  {},
  {
    get() {
      throw new Error('touched')
    },
  },
)
const dbService = { db: untouchable }
const serviceOn = (db: unknown) =>
  new SeniorResumesService(
    db as never,
    untouchable as never,
    untouchable as never,
    untouchable as never,
    untouchable as never,
    untouchable as never,
  )
const service = serviceOn(dbService)

const MANAGER = {
  id: 'a15e0000-0000-4000-8000-0000000000e1',
  email: 'm@unit.spec',
  role: 'MANAGER',
} as SessionUser
const SENIOR = 'a15e0000-0000-4000-8000-0000000000a1'
const RUN = 'a15e0000-0000-4000-8000-000000000001'
const READ_ONLY = { readable: true, exclusive: false }
/** The row `lockExclusiveForManager` returns for a senior still a SENIOR (round 2, S18-2). */
const LOCKED_SENIOR = { role: 'SENIOR', archivedAt: null }
const MINE = { readable: true, exclusive: true }

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as HttpException,
  )

/** A DB double that reaches the write: the senior exists, his resume row exists, writes are logged. */
function writableDb(
  calls: string[],
  resume: Record<string, unknown> | undefined,
  sets: unknown[] = [],
) {
  const update = () => {
    calls.push('update')
    const chain = {
      set: (values: unknown) => (sets.push(values), chain),
      where: () => chain,
      returning: async () => [],
    }
    return chain
  }
  const reread = async () => [resume]
  const db = {
    query: {
      users: { findFirst: async () => ({ id: SENIOR, role: 'SENIOR' }) },
      seniorResumes: { findFirst: async () => resume },
    },
    // What an upload reads again after its write failed.
    select: () => ({ from: () => ({ where: () => ({ for: reread, limit: reread }) }) }),
    update,
    transaction: async (fn: (tx: unknown) => unknown) => {
      calls.push('tx')
      return fn({ update })
    },
  }
  return { db }
}

describe('SeniorResumesService — MANAGER scope', () => {
  beforeEach(() => {
    resolveManagerResumeScope.mockReset()
    canWriteResume.mockReset()
    lockExclusiveForManager.mockReset()
  })

  it('canWrite: the upload pre-check is canWriteResume on this service’s DB', async () => {
    canWriteResume.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await service.canWrite(MANAGER, SENIOR)).toBe(true)
    expect(await service.canWrite(MANAGER, SENIOR)).toBe(false)
    // Identity, not deep equality: the DB double is a throwing proxy.
    const [db, viewer, target] = canWriteResume.mock.calls[0]!
    expect(db).toBe(dbService)
    expect([viewer, target]).toEqual([MANAGER, SENIOR])
  })

  it('a senior he reads passes the read gate (reaches the DB); a write on him is 403 before any query', async () => {
    resolveManagerResumeScope.mockResolvedValue(READ_ONLY)
    const read = await rejection(service.getForUser(MANAGER, SENIOR))
    expect((read as unknown as Error).message).toBe('touched')
    const write = await rejection(service.ingestText(MANAGER, SENIOR, 'text'))
    expect(write?.getStatus()).toBe(403)
    expect(write?.getResponse()).toMatchObject({ code: 'RESUME_NO_ACCESS' })
  })

  it.each([MINE, READ_ONLY])(
    'CR-H-1: erasing a resume is refused to a MANAGER, his senior or not, before any lookup',
    async (scope) => {
      resolveManagerResumeScope.mockResolvedValue(scope)
      const err = await rejection(service.deleteResume(MANAGER, SENIOR))
      expect(err?.getStatus()).toBe(403)
      expect(err?.getResponse()).toMatchObject({ code: 'FORBIDDEN_INSUFFICIENT_ROLE' })
      expect(resolveManagerResumeScope).not.toHaveBeenCalled()
    },
  )

  it('staged PDF out of scope answers the hiding 404 before any query', async () => {
    resolveManagerResumeScope.mockResolvedValue({ readable: false, exclusive: false })
    const err = await rejection(service.getStagedPdf(MANAGER, SENIOR))
    expect(err?.getStatus()).toBe(404)
  })

  it('confirm on a senior he only reads is 403 before any query', async () => {
    resolveManagerResumeScope.mockResolvedValue(READ_ONLY)
    const err = await rejection(service.confirm(MANAGER, SENIOR, { runId: RUN, version: 1 }))
    expect(err?.getStatus()).toBe(403)
    expect(err?.getResponse()).toMatchObject({ code: 'RESUME_NO_ACCESS' })
  })

  it('CR-M-1: one request resolves his scope once, and the rights come from it', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    const res = await serviceOn(writableDb([], undefined)).getForUser(MANAGER, SENIOR)
    expect(res).toEqual({ resume: null, canEdit: true, canConfirm: true })
    expect(resolveManagerResumeScope).toHaveBeenCalledTimes(1)
  })

  it('a stored resume goes on to the row response, never the empty one', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    const at = new Date('2026-12-01T00:00:00Z')
    const row = {
      id: 'resume-1',
      userId: SENIOR,
      updatedByUserId: null,
      createdAt: at,
      updatedAt: at,
    }
    const svc = serviceOn(writableDb([], row))
    // The row response needs services this double leaves untouchable: reaching one is the proof.
    const err = await rejection(svc.getForUser(MANAGER, SENIOR))
    expect((err as unknown as Error | null)?.message).toBe('touched')
  })

  it('CR-H-2: his write locks the senior inside its own transaction, before the UPDATE', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    const calls: string[] = []
    const sets: unknown[] = []
    lockExclusiveForManager.mockImplementation(async (tx: unknown, actor: unknown, id: unknown) => {
      calls.push(actor === MANAGER && id === SENIOR && tx ? 'lock' : 'lock:?')
      return LOCKED_SENIOR
    })
    const svc = serviceOn(writableDb(calls, { id: 'resume-1', userId: SENIOR }, sets))
    // The UPDATE matches nothing, so the miss reaches the (untouchable) verification service.
    expect(
      ((await rejection(svc.ingestText(MANAGER, SENIOR, 'text'))) as unknown as Error).message,
    ).toBe('touched')
    expect(calls).toEqual(['tx', 'lock', 'update'])
    expect(sets[0]).toMatchObject({
      status: 'QUEUED',
      extractionRunId: expect.stringMatching(/^[\da-f-]{36}$/),
      updatedByUserId: MANAGER.id,
    })
  })

  it('SR-M-R2-2: an upload locks the senior inside its own transaction, before the UPDATE', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    const calls: string[] = []
    lockExclusiveForManager.mockImplementation(async (tx: unknown, actor: unknown, id: unknown) => {
      calls.push(actor === MANAGER && id === SENIOR && tx ? 'lock' : 'lock:?')
      return LOCKED_SENIOR
    })
    const sets: unknown[] = []
    const s3 = {
      upload: vi.fn(async () => void calls.push('upload')),
      delete: vi.fn(async () => void calls.push('s3-delete')),
    }
    const svc = new SeniorResumesService(
      writableDb(calls, { id: 'resume-1', userId: SENIOR }, sets) as never,
      s3 as never,
      untouchable as never,
      untouchable as never,
      untouchable as never,
      untouchable as never,
    )
    const file = { buffer: Buffer.from('%PDF-1.4\n%unit\n'), originalname: 'cv.pdf' }
    // The UPDATE matches nothing: the upload is dropped and the miss reaches the verification service.
    await rejection(svc.uploadSource(MANAGER, SENIOR, file as never))
    expect(calls).toEqual(['upload', 'tx', 'lock', 'update', 's3-delete'])
    expect(sets[0]).toMatchObject({
      sourceS3Key: expect.stringMatching(
        new RegExp(`^senior-resumes/${SENIOR}/resume-1-\\d+-[\\da-f-]{36}$`),
      ),
      sourceFileName: 'cv.pdf',
      sourceFileSizeBytes: file.buffer.length,
      sourceMimeType: 'application/pdf',
      status: 'QUEUED',
      extractionRunId: expect.stringMatching(/^[\da-f-]{36}$/),
      updatedByUserId: MANAGER.id,
    })
    expect(s3.delete).toHaveBeenCalledWith((sets[0] as { sourceS3Key: string }).sourceS3Key)
  })

  it('his first write on a senior with no resume inserts the row under the lock, then writes under it again', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    const calls: string[] = []
    const inserted: unknown[] = []
    const conflicts: unknown[] = []
    lockExclusiveForManager.mockImplementation(async (tx: unknown, actor: unknown, id: unknown) => {
      calls.push(actor === MANAGER && id === SENIOR && tx ? 'lock' : 'lock:?')
      return LOCKED_SENIOR
    })
    const { db } = writableDb(calls, undefined)
    const created = { id: 'resume-1', userId: SENIOR }
    let reads = 0
    db.query.seniorResumes.findFirst = async () => (reads++ === 0 ? undefined : created)
    const insert = () => {
      calls.push('insert')
      return {
        values: (v: unknown) => (
          inserted.push(v),
          { onConflictDoNothing: async (c: unknown) => (conflicts.push(c), []) }
        ),
      }
    }
    Object.assign(db, { insert })
    const transaction = db.transaction
    db.transaction = async (fn) => transaction((tx) => fn({ ...(tx as object), insert }))
    const verification = {
      templateForNewResume: async () => 'classic',
      resolveMiss: () => Promise.reject(new Error('touched')),
    }
    const svc = new SeniorResumesService(
      { db } as never,
      untouchable as never,
      untouchable as never,
      untouchable as never,
      untouchable as never,
      verification as never,
    )
    await rejection(svc.ingestText(MANAGER, SENIOR, 'text'))
    expect(calls).toEqual(['tx', 'lock', 'insert', 'tx', 'lock', 'update'])
    expect(inserted[0]).toMatchObject({ userId: SENIOR, templateName: 'classic' })
    // A racing first write is skipped on the UNIQUE senior, never a second row (PR #1580 round 3).
    expect(conflicts).toEqual([{ target: seniorResumes.userId }])
  })

  it('a dropped upload whose delete fails is logged as an orphan, never a 500 of its own', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    lockExclusiveForManager.mockRejectedValue(
      apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN),
    )
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const s3 = {
        upload: vi.fn(async () => undefined),
        delete: vi.fn(async () => Promise.reject(new Error('s3 down'))),
      }
      const svc = new SeniorResumesService(
        writableDb([], { id: 'resume-1', userId: SENIOR }) as never,
        s3 as never,
        untouchable as never,
        untouchable as never,
        untouchable as never,
        untouchable as never,
      )
      const file = { buffer: Buffer.from('%PDF-1.4\n%unit\n'), originalname: 'cv.pdf' }
      const err = await rejection(svc.uploadSource(MANAGER, SENIOR, file as never))
      expect(err?.getResponse()).toMatchObject({ code: 'MANAGER_USER_NOT_EXCLUSIVE' })
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^Unreferenced resume source not deleted: senior-resumes\//),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('CR-H-2: a content save locks the senior inside its own transaction, before the UPDATE', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    const calls: string[] = []
    lockExclusiveForManager.mockImplementation(async (tx: unknown, actor: unknown, id: unknown) => {
      calls.push(actor === MANAGER && id === SENIOR && tx ? 'lock' : 'lock:?')
      return LOCKED_SENIOR
    })
    const svc = serviceOn(writableDb(calls, { id: 'resume-1', userId: SENIOR }))
    await rejection(svc.updateContent(MANAGER, SENIOR, EMPTY_RESUME_CONTENT))
    expect(calls).toEqual(['tx', 'lock', 'update'])
  })

  it('CR-H-2: a facts save runs the write gate inside its own transaction, before the UPDATE', async () => {
    const calls: string[] = []
    const { db } = writableDb(calls, undefined)
    const verification = new ResumeVerificationService(
      { db } as never,
      untouchable as never,
      untouchable as never,
    )
    const gate = vi.fn(async (tx: unknown) => {
      calls.push(tx ? 'gate' : 'gate:?')
    })
    const row = { id: 'resume-1', userId: SENIOR, version: 1, status: 'READY' }
    await rejection(verification.saveFacts(row as never, EMPTY_RESUME_FACTS, MANAGER.id, gate))
    expect(calls).toEqual(['tx', 'gate', 'update'])
  })

  it('without a write gate (ADMIN; a facts save with none) the saves still reach the UPDATE', async () => {
    const ADMIN = { id: 'a15e0000-0000-4000-8000-0000000000f1', role: 'ADMIN' } as SessionUser
    const content: string[] = []
    await rejection(
      serviceOn(writableDb(content, { id: 'resume-1', userId: SENIOR })).updateContent(
        ADMIN,
        SENIOR,
        EMPTY_RESUME_CONTENT,
      ),
    )
    expect(content).toEqual(['tx', 'update'])
    expect(lockExclusiveForManager).not.toHaveBeenCalled()

    const facts: string[] = []
    const { db } = writableDb(facts, undefined)
    const verification = new ResumeVerificationService(
      { db } as never,
      untouchable as never,
      untouchable as never,
    )
    const row = { id: 'resume-1', userId: SENIOR, version: 1, status: 'READY' }
    await rejection(verification.saveFacts(row as never, EMPTY_RESUME_FACTS, ADMIN.id))
    expect(facts).toEqual(['tx', 'update'])
  })

  it('CR-H-2: a senior shared before the lock is refused, and nothing is written', async () => {
    resolveManagerResumeScope.mockResolvedValue(MINE)
    const calls: string[] = []
    lockExclusiveForManager.mockRejectedValue(
      apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN),
    )
    const svc = serviceOn(writableDb(calls, { id: 'resume-1', userId: SENIOR }))
    const err = await rejection(svc.ingestText(MANAGER, SENIOR, 'text'))
    expect(err?.getResponse()).toMatchObject({ code: 'MANAGER_USER_NOT_EXCLUSIVE' })
    expect(calls).toEqual(['tx'])
  })
})
