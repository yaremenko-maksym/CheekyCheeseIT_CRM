/**
 * manager-role plan PR 3b part 4 — `GET /interviews/seniors` tells the web which boards a viewer
 * may write. A MANAGER writes only a senior exclusively his (`assertManagerOwnsBoard`), so each row
 * carries `canWrite` from the same predicate (`managerOwnsBoard`); every other role keeps `true`
 * and is gated by its own role rules on the page.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { InterviewsService } from './interviews.service'

const MINE = { id: 'senior-mine', displayName: 'Mine', avatarUrl: null, avatarDocumentId: null }
const SHARED = {
  id: 'senior-shared',
  displayName: 'Shared',
  avatarUrl: null,
  avatarDocumentId: null,
}

function build(role: 'MANAGER' | 'HR') {
  const db = { db: { query: { users: { findMany: vi.fn().mockResolvedValue([MINE, SHARED]) } } } }
  const policy = {
    getAccessibleSeniorIds: vi.fn().mockResolvedValue(new Set([MINE.id, SHARED.id])),
    // mirrors the real predicate: true for every role but MANAGER
    managerOwnsBoard: vi.fn(
      async (u: SessionUser, seniorId: string) => u.role !== 'MANAGER' || seniorId === MINE.id,
    ),
  }
  const service = new InterviewsService(db as never, {} as never, policy as never)
  const user = { id: 'viewer-1', role } as SessionUser
  return { service, policy, user }
}

describe('InterviewsService.getBoardSeniors — canWrite', () => {
  it('MANAGER: canWrite mirrors managerOwnsBoard per senior', async () => {
    const { service, policy, user } = build('MANAGER')
    const rows = await service.getBoardSeniors(user)
    expect(rows.map((r) => [r.id, r.canWrite])).toEqual([
      [MINE.id, true],
      [SHARED.id, false],
    ])
    expect(policy.managerOwnsBoard).toHaveBeenCalledWith(user, SHARED.id)
  })

  it('HR: every board in scope is writable', async () => {
    const { service, user } = build('HR')
    const rows = await service.getBoardSeniors(user)
    expect(rows.map((r) => r.canWrite)).toEqual([true, true])
  })
})
