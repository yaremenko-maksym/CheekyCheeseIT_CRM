/**
 * The guarded delete of `ResumeErasure` and its retries: which row the statement may remove.
 */
import type { Logger } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import type { SeniorResume } from '../database/schema'
import type { S3Service } from '../documents/s3.service'
import { recordingDb } from '../test/__test-helpers__/recording-db'
import { ResumeErasure } from './resume-erase'

vi.mock('../job-sourcing/dirty-producers')

const HR = { id: 'hr-1', role: 'HR' } as SessionUser
const ROW = {
  id: 'resume-1',
  userId: 'user-1',
  sourceS3Key: 'source-key',
  pdfS3Key: 'pdf-key',
  stagedPdfS3Key: 'staged-key',
  verificationStatus: 'DRAFT',
} as SeniorResume

const T = '"senior_resumes"'
const isDelete = (statement: string) => statement.startsWith('delete')
const deleteOf = (source: string, pdf: string, staged: string) =>
  `delete from ${T} where (${T}."id" = 'resume-1' and ${T}."source_s3_key" IS NOT DISTINCT FROM ${source} and ${T}."pdf_s3_key" IS NOT DISTINCT FROM ${pdf} and ${T}."staged_pdf_s3_key" IS NOT DISTINCT FROM ${staged}) returning "id"`

/** `rows`: what each read of the resume finds; `removed`: the delete matches the row. */
function build(rows: (SeniorResume | undefined)[], removed: (statement: string) => boolean) {
  const { db, statements } = recordingDb((statement) =>
    isDelete(statement) && removed(statement) ? [['resume-1']] : [],
  )
  // No tailored row: resumes-tailored-delete.spec.ts has those.
  Object.assign(db, { execute: async () => ({ rows: [] }) })
  const s3 = {
    delete: vi.fn(async () => undefined),
    deleteOrThrow: vi.fn(async (_key: string, _limit?: { timeoutMs?: number }) => undefined),
    listObjects: vi.fn(async () => ({ objects: [], nextContinuationToken: undefined })),
  }
  const logger = { error: vi.fn(), warn: vi.fn(), log: vi.fn() }
  const reads = [...rows]
  const erasure = new ResumeErasure(
    { db } as unknown as DatabaseService,
    s3 as unknown as S3Service,
    async () => reads.shift(),
    logger as unknown as Logger,
  )
  const erased = () => s3.deleteOrThrow.mock.calls.map(([key]) => key)
  return { erasure, s3, logger, erased, deletes: () => statements.filter(isDelete) }
}

const retry = (attempt: number) => [
  `Resume of user-1: source changed mid-delete, retrying (attempt ${attempt})`,
]

beforeEach(() => vi.clearAllMocks())

describe('ResumeErasure.erase', () => {
  it('removes the row only while it still names the three files that were erased', async () => {
    const { erasure, erased, deletes, logger, s3 } = build([ROW], () => true)
    await erasure.erase(HR, 'user-1')

    expect(erased()).toEqual(['source-key', 'pdf-key', 'staged-key'])
    // Each delete is bounded: the tailored rows stay locked while the storage answers.
    expect(s3.deleteOrThrow.mock.calls.map(([, limit]) => limit)).toEqual(
      Array(3).fill({ timeoutMs: 5_000 }),
    )
    expect(deletes()).toEqual([deleteOf(`'source-key'`, `'pdf-key'`, `'staged-key'`)])
    expect(logger.log.mock.calls).toEqual([['Resume of user-1 deleted by hr-1']])
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('an upload that lands in between: the new file is erased too', async () => {
    const newer = { ...ROW, sourceS3Key: 'newer-key', pdfS3Key: null, stagedPdfS3Key: null }
    const { erasure, erased, deletes, logger } = build([ROW, newer], (statement) =>
      statement.includes('newer-key'),
    )
    await erasure.erase(HR, 'user-1')

    expect(erased()).toEqual(['source-key', 'pdf-key', 'staged-key', 'newer-key'])
    expect(deletes()[1]).toBe(deleteOf(`'newer-key'`, 'null', 'null'))
    expect(logger.warn.mock.calls).toEqual([retry(1)])
  })

  it('a row that changes three times: 409, and no fourth try', async () => {
    const { erasure, deletes, s3, logger } = build([ROW, ROW, ROW, ROW], () => false)
    await expect(erasure.erase(HR, 'user-1')).rejects.toMatchObject({
      status: 409,
      response: { code: 'RESUME_DELETE_BUSY' },
    })
    expect(deletes()).toHaveLength(3)
    expect(logger.warn.mock.calls).toEqual([retry(1), retry(2), retry(3)])
    expect(s3.listObjects).not.toHaveBeenCalled()
  })

  it('no resume: 404', async () => {
    const { erasure, deletes } = build([], () => true)
    await expect(erasure.erase(HR, 'user-1')).rejects.toMatchObject({
      status: 404,
      response: { code: 'RESUME_NOT_CREATED' },
    })
    expect(deletes()).toEqual([])
  })

  it('a resume that another request removed after the first try: done, like a normal delete', async () => {
    const { erasure, deletes } = build([ROW], () => false)
    await expect(erasure.erase(HR, 'user-1')).resolves.toBeUndefined()
    expect(deletes()).toHaveLength(1)
  })
})
