/**
 * PR #1521 (ACCOUNTANT removed): `ProjectsService.update` is open to ADMIN,
 * HR and (manager-role plan PR 3, part 2a) MANAGER only. Every other role, and an unknown one, is refused with 403 BEFORE
 * the project is looked up — a 404 for them would leak which ids exist. The locked caller is refused at
 * the same place.
 */
import { ForbiddenException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { lockSessionActor } from '../common/lock-session-actor'
import type { ProjectsService } from './projects.service'
import { buildProjectsService } from './__test-helpers__/build-projects-service'

vi.mock('../common/lock-session-actor')
const lockCaller = vi.mocked(lockSessionActor)
beforeEach(() => {
  lockCaller.mockReset().mockResolvedValue([])
})

const TX = { name: 'the transaction' }

function makeService(): {
  service: ProjectsService
  projectLookup: ReturnType<typeof vi.fn>
  transaction: ReturnType<typeof vi.fn>
} {
  const projectLookup = vi.fn().mockResolvedValue(undefined)
  const transaction = vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(TX))
  const db = { db: { query: { projects: { findFirst: projectLookup } }, transaction } }
  const service = buildProjectsService(db as never, {
    projectAuditLogService: { record: vi.fn() } as never,
    approvals: {} as never,
  })
  return { service, projectLookup, transaction }
}

const caller = (role: string) => ({ id: `${role}-id`, role }) as unknown as SessionUser

describe('ProjectsService.update — role gate', () => {
  it.each(['SENIOR', 'JUNIOR', 'DROP', 'ACCOUNTANT', 'GUEST'])(
    '%s → 403 before the project lookup',
    async (role) => {
      const { service, projectLookup } = makeService()
      await expect(service.update('p-1', { name: 'X' }, caller(role))).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      expect(projectLookup).not.toHaveBeenCalled()
      expect(lockCaller).not.toHaveBeenCalled()
    },
  )

  it.each(['ADMIN', 'HR', 'MANAGER'])(
    '%s passes the gate (reaches the lookup → 404)',
    async (role) => {
      const { service, projectLookup } = makeService()
      await expect(service.update('p-1', { name: 'X' }, caller(role))).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'PROJECT_NOT_FOUND' }),
      })
      expect(projectLookup).toHaveBeenCalledOnce()
    },
  )

  // `makeService` has no `select`: the lookup of the new manager would fail on it.
  it.each([
    ['ADMIN', { managerId: 'm-1' }],
    ['HR', { name: 'X' }],
    ['MANAGER', { name: 'X' }],
  ])('%s refused on his locked row: no lookup', async (role, patch) => {
    const { service, projectLookup } = makeService()
    const refused = new Error('refused')
    lockCaller.mockRejectedValue(refused)
    await expect(service.update('p-1', patch, caller(role))).rejects.toBe(refused)
    expect(lockCaller.mock.calls).toEqual([[TX, caller(role), [], ['ADMIN', 'HR', 'MANAGER']]])
    expect(projectLookup).not.toHaveBeenCalled()
  })

  it('a deadlock on the lock of the caller is retried in a new transaction', async () => {
    const { service, projectLookup, transaction } = makeService()
    lockCaller.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '40P01' }))
    await expect(service.update('p-1', { name: 'X' }, caller('ADMIN'))).rejects.toMatchObject({
      response: { code: 'PROJECT_NOT_FOUND' },
    })
    expect(transaction).toHaveBeenCalledTimes(2)
    expect(projectLookup).toHaveBeenCalledOnce()
  })
})
