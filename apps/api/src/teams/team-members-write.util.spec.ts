import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { teamMembers, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { addTeamMembers, lockJoiningUsers, reactivateTeamMember } from './team-members-write.util'

// #1690 (SR-L-1): the archived check under a lock, shared by every join path.
describe('lockJoiningUsers', () => {
  function fakeLockHandle(rows: Array<{ role: string; archivedAt: Date | null }>) {
    const lock = vi.fn(async (_strength: string) => rows)
    const orderBy = vi.fn((_order: SQL) => ({ for: lock }))
    const where = vi.fn((_cond: SQL) => ({ orderBy }))
    const from = vi.fn((_table: unknown) => ({ where }))
    const select = vi.fn((_fields: unknown) => ({ from }))
    return { handle: { select } as unknown as DrizzleTx, select, from, where, orderBy, lock }
  }
  const render = (part: SQL) => new PgDialect().sqlToQuery(part)

  // SR-H-2: two joins of one SENIOR exclude each other; those of anyone else only a role change.
  // Neither is FOR UPDATE: two adds that notify each other's user would deadlock on it.
  it.each([
    ['SENIOR', 'no key update'],
    ['HR', 'share'],
    ['DROP', 'share'],
    ['JUNIOR', 'share'],
  ] as const)('locks the rows of %s users FOR %s, in ascending id order', async (role, lock) => {
    const row = { role, archivedAt: null }
    const f = fakeLockHandle([row, row])
    await expect(lockJoiningUsers(f.handle, ['u2', 'u1'], role)).resolves.toBeUndefined()
    expect(f.select).toHaveBeenCalledWith({ role: users.role, archivedAt: users.archivedAt })
    expect(f.from).toHaveBeenCalledWith(users)
    expect(render(f.where.mock.calls[0]![0])).toMatchObject({
      sql: '"users"."id" in ($1, $2)',
      params: ['u2', 'u1'],
    })
    expect(render(f.orderBy.mock.calls[0]![0]).sql).toBe('"users"."id" asc')
    expect(f.lock).toHaveBeenCalledWith(lock)
  })

  it('refuses when any locked user is archived, not only the first', async () => {
    const f = fakeLockHandle([
      { role: 'HR', archivedAt: null },
      { role: 'HR', archivedAt: new Date() },
    ])
    await expect(lockJoiningUsers(f.handle, ['u1', 'u2'], 'HR')).rejects.toMatchObject({
      status: 400,
      response: { code: 'ARCHIVED_USER_CANNOT_JOIN_TEAM' },
    })
  })

  it('refuses with 409 when any locked user has another role by now', async () => {
    const f = fakeLockHandle([
      { role: 'HR', archivedAt: null },
      { role: 'SENIOR', archivedAt: null },
    ])
    await expect(lockJoiningUsers(f.handle, ['u1', 'u2'], 'HR')).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
  })
})

function fakeHandle(failWith?: unknown) {
  const values = vi.fn(async () => {
    if (failWith !== undefined) throw failWith
  })
  const insert = vi.fn(() => ({ values }))
  return { handle: { insert } as unknown as DrizzleTx, insert, values }
}

describe('addTeamMembers', () => {
  it('writes every row in one multi-row insert into team_members', async () => {
    const f = fakeHandle()
    const rows = [
      { teamId: 'T1', userId: 'u1' },
      { teamId: 'T1', userId: 'u2' },
    ]
    await addTeamMembers(f.handle, rows)
    expect(f.insert).toHaveBeenCalledTimes(1)
    expect(f.insert).toHaveBeenCalledWith(teamMembers)
    expect(f.values).toHaveBeenCalledWith(rows)
  })

  // #1690 (CR-L-1): a repeated HR id made two active rows of one pair.
  it('writes a repeated (team, user) pair once, whatever the uuid case', async () => {
    const f = fakeHandle()
    await addTeamMembers(f.handle, [
      { teamId: 't1', userId: 'h2' },
      { teamId: 't1', userId: 'h2' },
      { teamId: 'T1', userId: 'H2' },
      { teamId: 't1', userId: 'h3' },
    ])
    const [written] = f.values.mock.calls[0] as unknown as [Array<{ userId: string }>]
    expect(written.map((r) => r.userId.toLowerCase())).toEqual(['h2', 'h3'])
  })

  it('keeps one user on two teams and two users on one team', async () => {
    const f = fakeHandle()
    const rows = [
      { teamId: 'T1', userId: 'u1' },
      { teamId: 'T2', userId: 'u1' },
      { teamId: 'T2', userId: 'u2' },
    ]
    await addTeamMembers(f.handle, rows)
    expect(f.values).toHaveBeenCalledWith(rows)
  })

  it('is a no-op on no rows', async () => {
    const f = fakeHandle()
    await addTeamMembers(f.handle, [])
    expect(f.insert).not.toHaveBeenCalled()
  })

  it('maps a unique violation on the driver error (.cause) to 409 TEAM_USER_ALREADY_MEMBER', async () => {
    const wrapped = Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'uq_team_members_active' },
    })
    const f = fakeHandle(wrapped)
    await expect(addTeamMembers(f.handle, [{ teamId: 'T1', userId: 'u1' }])).rejects.toMatchObject({
      status: 409,
      response: { code: 'TEAM_USER_ALREADY_MEMBER' },
    })
  })

  it('rethrows any other error unchanged', async () => {
    const fkViolation = Object.assign(new Error('Failed query'), { cause: { code: '23503' } })
    const f = fakeHandle(fkViolation)
    await expect(addTeamMembers(f.handle, [{ teamId: 'T1', userId: 'u1' }])).rejects.toBe(
      fkViolation,
    )
  })
})

function fakeUpdateHandle(failWith?: unknown) {
  const where = vi.fn(async () => {
    if (failWith !== undefined) throw failWith
  })
  const set = vi.fn(() => ({ where }))
  const update = vi.fn(() => ({ set }))
  return { handle: { update } as unknown as DrizzleTx, update, set, where }
}

describe('reactivateTeamMember', () => {
  it('clears leftAt on the one team_members row', async () => {
    const f = fakeUpdateHandle()
    await reactivateTeamMember(f.handle, 'tm-1')
    expect(f.update).toHaveBeenCalledWith(teamMembers)
    expect(f.set).toHaveBeenCalledWith({ leftAt: null })
    expect(f.where).toHaveBeenCalledTimes(1)
  })

  it('maps a 23505 on the reactivation UPDATE to 409 TEAM_USER_ALREADY_MEMBER', async () => {
    const wrapped = Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'uq_team_members_active' },
    })
    const f = fakeUpdateHandle(wrapped)
    await expect(reactivateTeamMember(f.handle, 'tm-1')).rejects.toMatchObject({
      status: 409,
      response: { code: 'TEAM_USER_ALREADY_MEMBER' },
    })
  })

  it('rethrows any other error unchanged', async () => {
    const other = Object.assign(new Error('Failed query'), { cause: { code: '40P01' } })
    const f = fakeUpdateHandle(other)
    await expect(reactivateTeamMember(f.handle, 'tm-1')).rejects.toBe(other)
  })
})
