import '../test/__test-helpers__/stub-heavy-packages'
import { describe, expect, it, vi } from 'vitest'
import { HttpException } from '@nestjs/common'
import type { Logger } from '@nestjs/common'
import type { DatabaseService } from '../database/database.service'
import type { S3Service } from './s3.service'
import {
  deleteS3Keys,
  executeHardDelete,
  hardDeleteById,
  restartIfShown,
} from './document-hard-delete.util'

function makeHarness(opts: { row?: unknown; s3Reject?: (key: string) => boolean } = {}) {
  const calls: string[] = []
  const where = vi.fn(async () => {
    calls.push('db.delete')
  })
  const del = vi.fn(() => ({ where }))
  const findFirst = vi.fn(async (_args?: unknown) => opts.row)
  const db = {
    db: { delete: del, query: { documents: { findFirst } } },
  } as unknown as DatabaseService
  const remove = async (key: string) => {
    calls.push(`s3:${key}`)
    if (opts.s3Reject?.(key)) throw new Error(`boom ${key}`)
  }
  const s3 = {
    delete: vi.fn(remove),
    deleteOrThrow: vi.fn(remove),
  } as unknown as S3Service
  const logger = { warn: vi.fn(), error: vi.fn() } as unknown as Logger
  return { calls, where, del, findFirst, db, s3, logger }
}

describe('executeHardDelete', () => {
  it('deletes the thumbnail key, then the main S3 key, then the DB row (in that order)', async () => {
    const h = makeHarness()
    await executeHardDelete(h.db, h.s3, h.logger, {
      id: 'd1',
      s3Key: 'main/k',
      thumbnailS3Key: 'thumb/k',
    })
    expect(h.calls).toEqual(['s3:thumb/k', 's3:main/k', 'db.delete'])
    expect(h.where).toHaveBeenCalledTimes(1)
  })

  it('passes the time limit for the file and for the thumbnail', async () => {
    const h = makeHarness()
    await executeHardDelete(h.db, h.s3, h.logger, { id: 'd1', s3Key: 'm', thumbnailS3Key: 't' })
    const bounded = { timeoutMs: 3_000 }
    expect(h.s3.deleteOrThrow).toHaveBeenNthCalledWith(1, 't', bounded)
    expect(h.s3.deleteOrThrow).toHaveBeenNthCalledWith(2, 'm', bounded)
    expect(h.s3.delete).not.toHaveBeenCalled()
  })

  it('skips the thumbnail S3 delete when thumbnailS3Key is null', async () => {
    const h = makeHarness()
    await executeHardDelete(h.db, h.s3, h.logger, {
      id: 'd1',
      s3Key: 'main/k',
      thumbnailS3Key: null,
    })
    expect(h.calls).toEqual(['s3:main/k', 'db.delete'])
    expect(h.s3.deleteOrThrow).toHaveBeenCalledTimes(1)
  })

  it.each([
    { failing: 'thumb/k', calls: ['s3:thumb/k'] },
    { failing: 'main/k', calls: ['s3:thumb/k', 's3:main/k'] },
  ])('storage fails on $failing: 503, the row stays', async ({ failing, calls }) => {
    const h = makeHarness({ s3Reject: (key) => key === failing })
    await expect(
      executeHardDelete(h.db, h.s3, h.logger, {
        id: 'd1',
        s3Key: 'main/k',
        thumbnailS3Key: 'thumb/k',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_DELETE_STORAGE_FAILED',
        statusCode: 503,
      }),
    })
    expect(h.calls).toEqual(calls)
    expect(h.logger.error).toHaveBeenCalledWith(
      `Document d1: storage delete failed, row kept: boom ${failing}`,
    )
  })

  it('targets the DB row via delete(documents).where(...)', async () => {
    const h = makeHarness()
    await executeHardDelete(h.db, h.s3, h.logger, { id: 'd1', s3Key: 'k', thumbnailS3Key: null })
    expect(h.del).toHaveBeenCalledTimes(1)
    expect(h.where).toHaveBeenCalledTimes(1)
  })
})

describe('hardDeleteById', () => {
  it('throws 404 DOCUMENT_NOT_FOUND and touches neither S3 nor the DB when the row is missing', async () => {
    const h = makeHarness({ row: undefined })
    let caught: unknown
    try {
      await hardDeleteById(h.db, h.s3, h.logger, 'missing')
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(HttpException)
    expect((caught as HttpException).getStatus()).toBe(404)
    expect(JSON.stringify((caught as HttpException).getResponse())).toContain('DOCUMENT_NOT_FOUND')
    expect(h.s3.deleteOrThrow).not.toHaveBeenCalled()
    expect(h.del).not.toHaveBeenCalled()
  })

  it('looks the row up then deletes S3 keys and the row (no soft-delete requirement)', async () => {
    const h = makeHarness({
      row: { id: 'd9', s3Key: 'm9', thumbnailS3Key: 't9', deletedAt: null },
    })
    await hardDeleteById(h.db, h.s3, h.logger, 'd9')
    expect(h.findFirst).toHaveBeenCalledTimes(1)
    expect(h.findFirst).toHaveBeenCalledWith({ where: expect.anything() })
    expect(h.calls).toEqual(['s3:t9', 's3:m9', 'db.delete'])
  })
})

describe('deleteS3Keys', () => {
  it('deletes main then thumb with no warnings on success', async () => {
    const h = makeHarness()
    await deleteS3Keys(h.s3, h.logger, 'm', 't')
    expect(h.calls).toEqual(['s3:m', 's3:t'])
    expect(h.logger.warn).not.toHaveBeenCalled()
  })

  it('skips thumb when null/undefined/empty', async () => {
    const h = makeHarness()
    await deleteS3Keys(h.s3, h.logger, 'm', null)
    await deleteS3Keys(h.s3, h.logger, 'm', undefined)
    await deleteS3Keys(h.s3, h.logger, 'm', '')
    expect(h.calls).toEqual(['s3:m', 's3:m', 's3:m'])
  })

  it('swallows a main-key failure with an exact warning and still attempts the thumb', async () => {
    const h = makeHarness({ s3Reject: (k) => k === 'm' })
    await deleteS3Keys(h.s3, h.logger, 'm', 't')
    expect(h.calls).toEqual(['s3:m', 's3:t'])
    expect(h.logger.warn).toHaveBeenCalledTimes(1)
    expect(h.logger.warn).toHaveBeenCalledWith(
      'deleteS3Keys: failed to delete main key="m": boom m',
    )
  })

  it('swallows a thumb-key failure with an exact warning', async () => {
    const h = makeHarness({ s3Reject: (k) => k === 't' })
    await deleteS3Keys(h.s3, h.logger, 'm', 't')
    expect(h.logger.warn).toHaveBeenCalledTimes(1)
    expect(h.logger.warn).toHaveBeenCalledWith(
      'deleteS3Keys: failed to delete thumb key="t": boom t',
    )
  })

  it('names the file and the thumbnail by the id, and deletes both by the full key', async () => {
    const id = 'documents/SCAN/u-1/0e0b6c1a-1111-4222-8333-444455556666'
    const h = makeHarness()
    vi.mocked(h.s3.delete).mockRejectedValue(new Error('R2 unreachable'))
    await deleteS3Keys(h.s3, h.logger, `${id}-Jane_Doe.png`, `${id}-Jane_Doe.thumb.jpg`)
    expect(vi.mocked(h.s3.delete).mock.calls).toEqual([
      [`${id}-Jane_Doe.png`],
      [`${id}-Jane_Doe.thumb.jpg`],
    ])
    expect(vi.mocked(h.logger.warn).mock.calls).toEqual([
      [`deleteS3Keys: failed to delete main key="${id}": R2 unreachable`],
      [`deleteS3Keys: failed to delete thumb key="${id}": R2 unreachable`],
    ])
  })

  it('warns for both when both fail', async () => {
    const h = makeHarness({ s3Reject: () => true })
    await deleteS3Keys(h.s3, h.logger, 'm', 't')
    expect(h.logger.warn).toHaveBeenCalledTimes(2)
  })
})

describe('restartIfShown', () => {
  it('names the reason of the restart', async () => {
    const limit = vi.fn(async () => [{ id: 'u-1' }])
    const tx = { select: () => ({ from: () => ({ where: () => ({ limit }) }) }) }
    await expect(restartIfShown(tx as never, 'd1')).rejects.toThrow('the file is shown')
  })
})
