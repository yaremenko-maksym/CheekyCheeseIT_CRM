/**
 * Backlog 459: a source object whose delete failed at an earlier replacement goes with the next
 * upload. Nothing cites it any more, and it holds the senior's personal data.
 */
import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RESUME_LAYOUT, type SessionUser } from '@crm/shared'
import { SeniorResumesService } from './resumes.service'

vi.mock('../job-sourcing/dirty-producers')

const OWNER_ID = 'a4590000-0000-4000-8000-0000000000a1'
const OWNER = { id: OWNER_ID, role: 'SENIOR', displayName: 'Jane Doe', email: 'jane@unit.spec' }
const HR_ID = 'a4590000-0000-4000-8000-0000000000b2'
const hr = { id: HR_ID, email: 'hr@unit.spec', role: 'HR' } as SessionUser
const PREVIOUS = `senior-resumes/${OWNER_ID}/r-1-1000`
const LEFTOVER = `senior-resumes/${OWNER_ID}/r-1-900`
const file = { buffer: Buffer.from('%PDF-1.4\n%unit\n'), originalname: 'cv.pdf' }
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000)

function build(stored: [key: string, lastModified: Date][]) {
  const row: Record<string, unknown> = {
    id: 'r-1',
    userId: OWNER_ID,
    content: null,
    layout: DEFAULT_RESUME_LAYOUT,
    templateName: 'classic',
    templateSource: null,
    status: 'READY',
    sourceS3Key: PREVIOUS,
    createdAt: new Date(),
    updatedAt: new Date(),
  }
  const db = {
    db: {
      query: {
        users: { findFirst: vi.fn(async () => OWNER) },
        seniorResumes: { findFirst: vi.fn(async () => ({ ...row })) },
      },
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => {
            Object.assign(row, values)
            return Object.assign(Promise.resolve(), { returning: async () => [{ ...row }] })
          },
        }),
      }),
    },
  }
  const objects = new Map(stored)
  const s3 = {
    upload: vi.fn(async (key: string) => void objects.set(key, new Date())),
    delete: vi.fn(async (key: string) => void objects.delete(key)),
    listObjects: vi.fn(async (_token: string | undefined, prefix: string) => ({
      objects: [...objects]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, lastModified]) => ({ key, sizeBytes: 1, lastModified })),
      nextContinuationToken: undefined,
    })),
  }
  const extract = vi.fn(() => new Promise<never>(() => undefined))
  const svc = new SeniorResumesService(
    db as never,
    s3 as never,
    {} as never,
    { extract } as never,
    {} as never,
    { toDtoFields: () => ({}) } as never,
  )
  return { svc, row, s3, extract, objects }
}

describe('uploadSource: superseded source objects (backlog 459)', () => {
  // a fixed clock, so an object can sit exactly on the ten-minute grace
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('deletes the previous source and an older one whose delete had failed', async () => {
    const { svc, row, objects } = build([
      [PREVIOUS, minutesAgo(60)],
      [LEFTOVER, new Date(minutesAgo(10).getTime() - 1)],
    ])
    await svc.uploadSource(hr, OWNER_ID, file as never)
    expect([...objects.keys()]).toEqual([row.sourceS3Key])
  })

  it('keeps an object of a parallel upload, one of unknown age, a rendered PDF and another row', async () => {
    const kept: [string, Date][] = [
      [`senior-resumes/${OWNER_ID}/r-1-2000`, minutesAgo(10)],
      [`senior-resumes/${OWNER_ID}/r-1-2001`, new Date(0)],
      [`senior-resumes/${OWNER_ID}/pdf/r-1-fp.pdf`, minutesAgo(120)],
      [`senior-resumes/${OWNER_ID}/r-10-900`, minutesAgo(120)],
    ]
    const { svc, row, objects } = build([[PREVIOUS, minutesAgo(60)], ...kept])
    await svc.uploadSource(hr, OWNER_ID, file as never)
    expect([...objects.keys()].sort()).toEqual(
      [...kept.map(([key]) => key), String(row.sourceS3Key)].sort(),
    )
  })

  it('never deletes the source just stored, even when storage reports it as old', async () => {
    const { svc, row, s3, objects } = build([[PREVIOUS, minutesAgo(60)]])
    s3.upload.mockImplementation(async (key) => void objects.set(key, minutesAgo(60)))
    await svc.uploadSource(hr, OWNER_ID, file as never)
    expect([...objects.keys()]).toEqual([row.sourceS3Key])
  })

  describe('storage stalls on the delete of the previous source', () => {
    async function stalledUpload() {
      const h = build([[PREVIOUS, minutesAgo(60)]])
      let release = () => {}
      const atDelete = new Promise<void>((reached) => {
        h.s3.delete.mockImplementationOnce((key) => {
          reached()
          return new Promise((resolve) => (release = () => resolve(void h.objects.delete(key))))
        })
      })
      const first = h.svc.uploadSource(hr, OWNER_ID, file as never)
      await atDelete
      const finish = async () => {
        release()
        await first
      }
      return { ...h, finish }
    }

    it('a clean-up that starts late keeps the source of a newer upload', async () => {
      const { svc, row, objects, finish } = await stalledUpload()
      const start = Date.now()
      vi.setSystemTime(start + 2 * 60_000)
      await svc.uploadSource(hr, OWNER_ID, file as never)
      vi.setSystemTime(start + 15 * 60_000)
      await finish()
      expect([...objects.keys()]).toEqual([row.sourceS3Key])
    })

    it('the extraction does not wait for storage', async () => {
      const { extract, finish } = await stalledUpload()
      await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(1))
      await finish()
    })
  })

  it('a failed listing does not fail an upload that is already stored', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { svc, s3, row } = build([[PREVIOUS, minutesAgo(60)]])
    s3.listObjects.mockRejectedValue(new Error('R2 unavailable'))
    await expect(svc.uploadSource(hr, OWNER_ID, file as never)).resolves.toBeDefined()
    expect(row.sourceS3Key).not.toBe(PREVIOUS)
    expect(warn).toHaveBeenCalled()
  })
})
