import type { HttpException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SeniorResumesService } from './resumes.service'

const { resolveManagerResumeScope } = vi.hoisted(() => ({ resolveManagerResumeScope: vi.fn() }))
vi.mock('./manager-resume-scope', () => ({ resolveManagerResumeScope }))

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
const service = new SeniorResumesService(
  dbService as never,
  untouchable as never,
  untouchable as never,
  untouchable as never,
  untouchable as never,
  untouchable as never,
)

const MANAGER = {
  id: 'a15e0000-0000-4000-8000-0000000000e1',
  email: 'm@unit.spec',
  role: 'MANAGER',
} as SessionUser
const SENIOR = 'a15e0000-0000-4000-8000-0000000000a1'
const RUN = 'a15e0000-0000-4000-8000-000000000001'
const READ_ONLY = { readable: true, exclusive: false }
const MINE = { readable: true, exclusive: true }

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as HttpException,
  )

describe('SeniorResumesService — MANAGER scope', () => {
  beforeEach(() => resolveManagerResumeScope.mockReset())

  it('canWrite: true only on an exclusively-his senior, resolved for that senior', async () => {
    resolveManagerResumeScope.mockResolvedValueOnce(MINE)
    expect(await service.canWrite(MANAGER, SENIOR)).toBe(true)
    // Identity, not deep equality: the DB double is a throwing proxy.
    const [db, viewer, target] = resolveManagerResumeScope.mock.calls[0]!
    expect(db).toBe(dbService)
    expect([viewer, target]).toEqual([MANAGER, SENIOR])

    resolveManagerResumeScope.mockResolvedValueOnce(READ_ONLY)
    expect(await service.canWrite(MANAGER, SENIOR)).toBe(false)
  })

  it('a senior he reads passes the read gate (reaches the DB); a write on him is 403 before any query', async () => {
    resolveManagerResumeScope.mockResolvedValue(READ_ONLY)
    const read = await rejection(service.getForUser(MANAGER, SENIOR))
    expect((read as unknown as Error).message).toBe('touched')
    const write = await rejection(service.deleteResume(MANAGER, SENIOR))
    expect(write?.getStatus()).toBe(403)
    expect(write?.getResponse()).toMatchObject({ code: 'RESUME_NO_ACCESS' })
  })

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
})
