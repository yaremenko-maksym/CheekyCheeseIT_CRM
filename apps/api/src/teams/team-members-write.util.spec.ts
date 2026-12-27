import type { SQL } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { describe, expect, it, vi } from 'vitest'
import { teamMembers } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'
import { render } from '../test/__test-helpers__/team-membership-deps'
import {
  addTeamMembers,
  lockJoiningUsers,
  lockRegularTeamsOf,
  lockTiedProjectsOf,
  reactivateTeamMember,
} from './team-members-write.util'

const handleOf = (lock: ReturnType<typeof makeJoinLock>) => lock as unknown as DrizzleTx

// #1690 (SR-L-1): the archived check under a lock, shared by every join path.
describe('lockJoiningUsers', () => {
  // SR-H-2: two joins of one SENIOR exclude each other; those of anyone else only a role change.
  // Neither is FOR UPDATE: two adds that notify each other's user would deadlock on it.
  it.each([
    ['SENIOR', 'no key update'],
    ['HR', 'share'],
    ['DROP', 'share'],
    ['JUNIOR', 'share'],
  ] as const)('locks the row of a %s FOR %s', async (role, strength) => {
    const lock = makeJoinLock()
    lock.roles['u1'] = role
    await expect(lockJoiningUsers(handleOf(lock), { [role]: ['u1'] })).resolves.toBeUndefined()
    expect(lock.locks).toEqual([[strength, 'u1']])
  })

  // The senior first and then his HRs would deadlock with the edit of that senior, which locks by id.
  it('locks everyone who joins in one ascending id order, whatever the role and the case', async () => {
    const lock = makeJoinLock()
    await lockJoiningUsers(handleOf(lock), { SENIOR: ['U2'], HR: ['u3', 'U1', 'u1'] })
    expect(lock.locks).toEqual([
      ['share', 'u1'],
      ['no key update', 'u2'],
      ['share', 'u3'],
    ])
  })

  it('refuses when any locked user is archived', async () => {
    const lock = makeJoinLock()
    lock.archivedAt = new Date()
    await expect(lockJoiningUsers(handleOf(lock), { HR: ['u1'] })).rejects.toMatchObject({
      status: 400,
      response: { code: 'ARCHIVED_USER_CANNOT_JOIN_TEAM' },
    })
  })

  it('refuses with 409 when any locked user has another role by now, not only the first', async () => {
    const lock = makeJoinLock()
    lock.roles['u2'] = 'SENIOR'
    await expect(lockJoiningUsers(handleOf(lock), { HR: ['u1', 'u2'] })).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
    expect(lock.locks).toHaveLength(2)
  })
})

function fakeHandle(failWith?: unknown) {
  const values = vi.fn(async () => {
    if (failWith !== undefined) throw failWith
  })
  const insert = vi.fn(() => ({ values }))
  return { handle: { insert } as unknown as DrizzleTx, insert, values }
}

/** The statements `call` sends. */
async function queriesOf(call: (tx: DrizzleTx) => Promise<void>) {
  const queries: Array<{ sql: string; params: unknown[] }> = []
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params })
    return { rows: [] }
  })
  await call(db as unknown as DrizzleTx)
  return queries
}

describe('lockTiedProjectsOf', () => {
  it('locks the projects the user is the senior or an active member of for share, in id order', async () => {
    expect(await queriesOf((tx) => lockTiedProjectsOf(tx, 'd1'))).toEqual([
      {
        sql:
          'select "id" from "projects" where ("projects"."senior_id" = $1 or "projects"."id" in' +
          ' (select "project_id" from "project_members" where ("project_members"."user_id" = $2' +
          ' and "project_members"."left_at" is null))) order by "projects"."id" asc for share',
        params: ['d1', 'd1'],
      },
    ])
  })
})

describe('lockRegularTeamsOf', () => {
  it('locks the regular teams these users are active on for share, in id order', async () => {
    expect(await queriesOf((tx) => lockRegularTeamsOf(tx, ['d1', 'd2']))).toEqual([
      {
        sql:
          'select "id" from "teams" where ("teams"."id" in (select "team_id" from "team_members"' +
          ' where ("team_members"."user_id" in ($1, $2) and "team_members"."left_at" is null))' +
          ' and "teams"."type" <> $3) order by "teams"."id" asc for share',
        params: ['d1', 'd2', 'DROP'],
      },
    ])
  })
})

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

function fakeUpdateHandle(failWith?: unknown, changed: Array<{ id: string }> = [{ id: 'tm-1' }]) {
  const returning = vi.fn(async (_fields: unknown) => {
    if (failWith !== undefined) throw failWith
    return changed
  })
  const where = vi.fn((_where: SQL) => ({ returning }))
  const set = vi.fn(() => ({ where }))
  const update = vi.fn(() => ({ set }))
  return { handle: { update } as unknown as DrizzleTx, update, set, where, returning }
}

describe('reactivateTeamMember', () => {
  it('clears leftAt on the one team_members row, only while the member is not back', async () => {
    const f = fakeUpdateHandle()
    await expect(reactivateTeamMember(f.handle, 'tm-1')).resolves.toBe(true)
    expect(f.update).toHaveBeenCalledWith(teamMembers)
    expect(f.set).toHaveBeenCalledWith({ leftAt: null })
    expect(f.returning).toHaveBeenCalledWith({ id: teamMembers.id })
    expect(render(f.where.mock.calls[0]![0])).toMatchObject({
      sql: '("team_members"."id" = $1 and "team_members"."left_at" is not null)',
      params: ['tm-1'],
    })
  })

  it('says so when another call brought the member back first', async () => {
    const f = fakeUpdateHandle(undefined, [])
    await expect(reactivateTeamMember(f.handle, 'tm-1')).resolves.toBe(false)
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
