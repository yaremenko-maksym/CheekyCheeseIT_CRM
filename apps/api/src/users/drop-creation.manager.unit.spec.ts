/**
 * Manager-role plan PR 3, part 2a: the MANAGER branch of `DropCreationService.createDrop`.
 * Over a recording double: his HRs are checked before anything is read by email or written, the
 * drop records him as `createdById`, and the drop team is created as his. The same path over HTTP:
 * `users.manager-drops.rbac.integration.spec.ts`.
 */
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isExclusivelyMine } from '../common/manager-scope'
import type { DatabaseService } from '../database/database.service'
import type { TeamAuditLogService } from '../teams/team-audit-log.service'
import type { TeamsService } from '../teams/teams.service'
import type { AuditLogService } from './audit-log.service'
import { DropCreationService, type CreateDropInput } from './drop-creation.service'
import { lockTiesOf } from './archive-scope-lock.util'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'

// The operator's own rows are proven in write-actor-locks.unit.spec.ts.
vi.mock('./manager-user-writes', async (original) =>
  (await import('../test/without-actor-lock')).withoutActorLock(original),
)

vi.mock('../common/manager-scope', () => ({ isExclusivelyMine: vi.fn() }))
vi.mock('./archive-scope-lock.util')
const exclusive = vi.mocked(isExclusivelyMine)

const as = (id: string, role: string) => ({ id, role }) as unknown as SessionUser
const MANAGER = as('mgr-1', 'MANAGER')
const ADMIN = as('admin-1', 'ADMIN')
const input = (over: Partial<CreateDropInput> = {}): CreateDropInput => ({
  email: 'drop@cc.com',
  displayName: 'Drop',
  hrIds: ['hr-1', 'hr-2', 'hr-1'],
  ...over,
})

let inserted: Record<string, unknown>[]
const tx = {
  select: makeJoinLock().select,
  insert: vi.fn(() => ({
    values: (v: Record<string, unknown>) => {
      inserted.push(v)
      return Object.assign(Promise.resolve(), {
        returning: async () => [{ id: 'drop-new', email: v['email'], displayName: 'Drop' }],
      })
    },
  })),
}
const db = { db: { transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) } }
const teams = { createDropTeam: vi.fn(async () => ({ id: 'team-9', name: 'T' })) }
const helpers = {
  findByEmail: vi.fn(async () => undefined),
  assertEmailAvailable: vi.fn(async () => undefined),
  writeUserEmailOrConflict: vi.fn((fn: () => Promise<unknown>) => fn()),
}
const service = new DropCreationService(
  db as unknown as DatabaseService,
  { record: vi.fn() } as unknown as AuditLogService,
  { record: vi.fn() } as unknown as TeamAuditLogService,
  teams as unknown as TeamsService,
  helpers as never,
)

beforeEach(() => {
  vi.clearAllMocks()
  inserted = []
  exclusive.mockResolvedValue(true)
})

describe('DropCreationService.createDrop — MANAGER', () => {
  it('checks each distinct HR once with his id, then writes the drop as his', async () => {
    const result = await service.createDrop(input(), MANAGER)
    expect(exclusive.mock.calls).toEqual([
      [db, 'mgr-1', 'hr-1'],
      [db, 'mgr-1', 'hr-2'],
      [{ db: tx }, 'mgr-1', 'hr-1'],
      [{ db: tx }, 'mgr-1', 'hr-2'],
    ])
    expect(inserted[0]).toMatchObject({ role: 'DROP', createdById: 'mgr-1' })
    // The HRs' teams and projects are held before the check in the transaction reads them.
    expect(vi.mocked(lockTiesOf).mock.calls).toEqual([[tx, ['hr-1', 'hr-2', 'hr-1']]])
    expect(vi.mocked(lockTiesOf).mock.invocationCallOrder[0]).toBeLessThan(
      exclusive.mock.invocationCallOrder[2] ?? 0,
    )
    expect(teams.createDropTeam).toHaveBeenCalledWith(
      'drop-new',
      ['hr-1', 'hr-2', 'hr-1'],
      tx,
      'mgr-1',
    )
    expect(result).toEqual({ user: expect.objectContaining({ id: 'drop-new' }), teamId: 'team-9' })
  })

  it('an HR not exclusively his: 403 MANAGER_USER_NOT_EXCLUSIVE before the email lookup', async () => {
    exclusive.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await expect(service.createDrop(input(), MANAGER)).rejects.toMatchObject({
      status: 403,
      response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' },
    })
    expect(helpers.findByEmail).not.toHaveBeenCalled()
    expect(db.db.transaction).not.toHaveBeenCalled()
  })
})

describe('DropCreationService.createDrop — ADMIN is unchanged', () => {
  it('no scope check, no creator, the team has no manager', async () => {
    await service.createDrop(input(), ADMIN)
    expect(exclusive).not.toHaveBeenCalled()
    expect(lockTiesOf).not.toHaveBeenCalled()
    expect(inserted[0]).not.toHaveProperty('createdById')
    expect(teams.createDropTeam).toHaveBeenCalledWith(
      'drop-new',
      ['hr-1', 'hr-2', 'hr-1'],
      tx,
      null,
    )
  })
})
