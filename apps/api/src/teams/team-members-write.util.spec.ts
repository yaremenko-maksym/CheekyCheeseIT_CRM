import { describe, expect, it, vi } from 'vitest'
import { teamMembers } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { addTeamMembers, reactivateTeamMember } from './team-members-write.util'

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
