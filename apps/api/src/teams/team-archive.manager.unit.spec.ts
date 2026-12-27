/**
 * #1615 g3 (owner 2026-12-10; supersedes OQ-5 of PR #1559): a MANAGER archives, unarchives and
 * previews only the team he manages, and a drop team only when the drop cascade stays his.
 * Unit doubles for the mutation gate; the real-DB proof is
 * `projects/manager-archive.rbac.integration.spec.ts`.
 */
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { lockUserRowsFirst } from '../common/lock-order'
import { teamMembers, users } from '../database/schema'
import { assertArchiveCascadeInScope } from '../users/manager-user-writes'
import {
  archiveTeam,
  getTeamArchiveImpact,
  unarchiveTeam,
  type TeamArchiveDeps,
} from './team-archive.util'

vi.mock('../common/lock-order')
vi.mock('../users/manager-user-writes', () => ({ assertArchiveCascadeInScope: vi.fn() }))
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>()
  return { ...actual, eq: vi.fn(actual.eq) }
})

const cascadeGate = vi.mocked(assertArchiveCascadeInScope)

const mgr = { id: 'm-1', role: 'MANAGER' } as unknown as SessionUser
const admin = { id: 'admin-1', role: 'ADMIN' } as unknown as SessionUser
const senior = { userId: 's-1', leftAt: null, user: { role: 'SENIOR' } }

function harness(team: unknown, selectRows: unknown[][] = []) {
  const queue = [...selectRows]
  const select = vi.fn(() => {
    const rows = queue.shift() ?? []
    const b: Record<string, unknown> = {}
    for (const m of ['from', 'innerJoin', 'where']) b[m] = () => b
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(rows).then(res)
    return b
  })
  const tx = { select }
  const db = {
    select,
    transaction: vi.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    query: { teams: { findFirst: vi.fn().mockResolvedValue(team) } },
  }
  const usersService = {
    archive: vi.fn().mockResolvedValue(undefined),
    unarchive: vi.fn().mockResolvedValue(undefined),
    getArchiveImpact: vi.fn().mockResolvedValue({ type: 'user', role: 'SENIOR' }),
  }
  const archiveDropTeam = vi.fn().mockResolvedValue({ archivedProjects: 0 })
  const findOne = vi.fn().mockResolvedValue({ id: 'found' })
  const deps = { db, usersService, archiveDropTeam, findOne } as unknown as TeamArchiveDeps
  return { deps, usersService, archiveDropTeam, tx }
}

const outOfScope = { status: 403, response: { code: 'MANAGER_TEAM_OUT_OF_SCOPE' } }

beforeEach(() => {
  cascadeGate.mockReset()
  cascadeGate.mockResolvedValue(undefined)
  vi.mocked(lockUserRowsFirst).mockReset()
  vi.mocked(lockUserRowsFirst).mockResolvedValue([
    { id: 'm-1', role: 'MANAGER', archivedAt: null },
    { id: 'admin-1', role: 'ADMIN', archivedAt: null },
  ])
})

describe('archiveTeam — MANAGER', () => {
  it('archives the senior team he manages through the user archive, as himself', async () => {
    const h = harness({
      id: 't1',
      type: 'SENIOR',
      managerId: 'm-1',
      archivedAt: null,
      members: [senior],
    })
    await archiveTeam(h.deps, 't1', mgr)
    expect(h.usersService.archive).toHaveBeenCalledWith('s-1', 'm-1', mgr)
  })

  it("refuses another manager's team with 403 before the state check", async () => {
    const live = harness({
      id: 't1',
      type: 'SENIOR',
      managerId: 'm-2',
      archivedAt: null,
      members: [senior],
    })
    await expect(archiveTeam(live.deps, 't1', mgr)).rejects.toMatchObject(outOfScope)
    expect(live.usersService.archive).not.toHaveBeenCalled()
    const archived = harness({
      id: 't1',
      type: 'SENIOR',
      managerId: 'm-2',
      archivedAt: new Date(),
      members: [],
    })
    await expect(archiveTeam(archived.deps, 't1', mgr)).rejects.toMatchObject(outOfScope)
  })

  it('a drop team: the drop cascade is checked inside the tx before the drop archive', async () => {
    const h = harness({ id: 't1', type: 'DROP', managerId: 'm-1', archivedAt: null, members: [] }, [
      [{ id: 'drop-1' }],
    ])
    await archiveTeam(h.deps, 't1', mgr)
    expect(cascadeGate).toHaveBeenCalledWith({ db: h.tx }, 'm-1', 'drop-1')
    // CR-H-2: the drop read here goes along as `expectedDropId`, with the actor for the locked check
    expect(h.archiveDropTeam).toHaveBeenCalledWith('t1', h.tx, 'drop-1', mgr)
    // activeDropId reads the active DROP member's id
    expect(h.tx.select).toHaveBeenCalledWith({ id: users.id })
    expect(vi.mocked(eq)).toHaveBeenCalledWith(users.role, 'DROP')
    expect(vi.mocked(eq)).toHaveBeenCalledWith(teamMembers.teamId, 't1')
  })

  it('a drop team whose cascade is out of scope archives nothing', async () => {
    cascadeGate.mockRejectedValue(apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403))
    const h = harness({ id: 't1', type: 'DROP', managerId: 'm-1', archivedAt: null, members: [] }, [
      [{ id: 'drop-1' }],
    ])
    await expect(archiveTeam(h.deps, 't1', mgr)).rejects.toMatchObject({ status: 403 })
    expect(h.archiveDropTeam).not.toHaveBeenCalled()
    expect(lockUserRowsFirst).not.toHaveBeenCalled() // refused before any lock
  })

  it('a drop team with no active drop skips the cascade check', async () => {
    const h = harness({ id: 't1', type: 'DROP', managerId: 'm-1', archivedAt: null, members: [] }, [
      [],
    ])
    await archiveTeam(h.deps, 't1', mgr)
    expect(cascadeGate).not.toHaveBeenCalled()
    expect(h.archiveDropTeam).toHaveBeenCalledWith('t1', h.tx, undefined, mgr)
  })

  it('the ADMIN archives a drop team with no cascade check', async () => {
    const h = harness({ id: 't1', type: 'DROP', managerId: 'm-2', archivedAt: null, members: [] }, [
      [{ id: 'drop-1' }],
    ])
    await archiveTeam(h.deps, 't1', admin)
    expect(cascadeGate).not.toHaveBeenCalled()
    expect(h.archiveDropTeam).toHaveBeenCalledWith('t1', h.tx, undefined, admin)
  })
})

describe('unarchiveTeam — MANAGER', () => {
  it('unarchives his team through the user unarchive, passing himself as the actor', async () => {
    const h = harness({ id: 't1', managerId: 'm-1', archivedAt: new Date(), members: [] }, [
      [{ id: 's-1' }],
    ])
    await unarchiveTeam(h.deps, 't1', mgr)
    expect(h.usersService.unarchive).toHaveBeenCalledWith('s-1', 'm-1', mgr, 't1')
  })

  it("refuses another manager's team with 403, even when it is not archived", async () => {
    const h = harness({ id: 't1', managerId: 'm-2', archivedAt: null, members: [] })
    await expect(unarchiveTeam(h.deps, 't1', mgr)).rejects.toMatchObject(outOfScope)
    expect(h.usersService.unarchive).not.toHaveBeenCalled()
  })
})

describe('getTeamArchiveImpact — MANAGER', () => {
  it("refuses another manager's team with 403 before any lookup", async () => {
    const h = harness({ id: 't1', type: 'SENIOR', managerId: 'm-2', archivedAt: null })
    await expect(getTeamArchiveImpact(h.deps, 't1', mgr)).rejects.toMatchObject(outOfScope)
    expect(h.usersService.getArchiveImpact).not.toHaveBeenCalled()
  })

  it('previews his senior team through the user impact, as himself', async () => {
    const h = harness({ id: 't1', type: 'SENIOR', managerId: 'm-1', archivedAt: null }, [
      [{ id: 's-1', displayName: 'Sen' }],
    ])
    await getTeamArchiveImpact(h.deps, 't1', mgr).catch(() => undefined)
    expect(h.usersService.getArchiveImpact).toHaveBeenCalledWith('s-1', mgr)
  })
})
