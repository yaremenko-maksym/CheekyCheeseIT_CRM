/**
 * The mutation-gate twin of `interviews.locked-actor.realdb.integration.spec.ts`: what a board write
 * locks first and what it checks again under those locks.
 */
import { ForbiddenException, type HttpException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { lockSessionActor } from '../common/lock-session-actor'
import { recordingDb } from '../test/__test-helpers__/recording-db'
import {
  CHANGE_CARD,
  CREATE_CARD,
  DELETE_CARD,
  lockBoardForWrite,
  unseatFormerHr,
  type BoardWrite,
} from './board-write-access'
import { lockSeniorBoard } from './senior-board-lock'

vi.mock('../common/lock-session-actor', () => ({ lockSessionActor: vi.fn(async () => []) }))
vi.mock('../common/manager-write-lock', () => ({ lockExclusiveForManager: vi.fn() }))
vi.mock('./senior-board-lock', () => ({ lockSeniorBoard: vi.fn(async () => []) }))
const sessionMock = vi.mocked(lockSessionActor)
const boardMock = vi.mocked(lockSeniorBoard)

const SENIOR_ID = '20482000-0000-4000-aa00-000000000001'
const HR_IDS = ['20482000-0000-4000-aa00-000000000002', '20482000-0000-4000-aa00-000000000003']
const HR_TEAMS = ['t-1', 't-2']
/** What a caller reads and locks between the users and the scope. */
const TEAM_STATEMENTS: Record<string, string[]> = {
  HR: [
    "select team_id from team_members where (team_members.user_id = 'caller' and " +
      'team_members.left_at is null)',
    'select id from teams where (teams.id in (select team_members.team_id from team_members ' +
      `where team_members.user_id = '${SENIOR_ID}' and team_members.left_at is null) ` +
      "and teams.id in ('t-1', 't-2')) order by teams.id asc for share",
  ],
  SENIOR: [
    'select id from teams where teams.id in (select team_members.team_id from team_members ' +
      "where team_members.user_id = 'caller' and team_members.left_at is null) " +
      'order by teams.id asc for share',
  ],
}
const actorOf = (role: string) => ({ id: 'caller', role }) as SessionUser

function setup(seniorIds = [SENIOR_ID]) {
  const { db, statements } = recordingDb((s) => {
    if (s.includes("'HR'")) return HR_IDS.map((id) => [id])
    return s.startsWith('select "team_id"') ? HR_TEAMS.map((id) => [id]) : []
  })
  const policy = {
    assertSeniorHasActiveTeam: vi.fn(async () => undefined),
    getAccessibleSeniorIds: vi.fn(async () => new Set(seniorIds)),
  }
  const lock = (role: string, write: BoardWrite, createsProject?: boolean) =>
    lockBoardForWrite(db as never, policy as never, actorOf(role), SENIOR_ID, write, createsProject)
  return { db, statements, policy, lock }
}

const answer = (e: unknown) => {
  const { statusCode, code } = (e as HttpException).getResponse() as Record<string, unknown>
  return code ?? statusCode
}

it('unseatFormerHr takes everyone but an active HR off the new project', async () => {
  const { db, statements } = recordingDb(() => [])
  await unseatFormerHr(db as never, 'p-1')
  expect(statements.map((s) => s.replace(/"/g, ''))).toEqual([
    "delete from project_members where (project_members.project_id = 'p-1' and " +
      'project_members.user_id not in (select id from users ' +
      "where (users.role = 'HR' and users.archived_at is null)))",
  ])
})

describe('lockBoardForWrite', () => {
  beforeEach(() => sessionMock.mockClear())

  const BOARD = ['ADMIN', 'HR', 'MANAGER', 'SENIOR']
  it.each([
    ['create', CREATE_CARD, 'ADMIN', 'no key update', BOARD],
    ['create', CREATE_CARD, 'MANAGER', 'update', BOARD],
    ['change', CHANGE_CARD, 'HR', 'no key update', BOARD],
    ['change', CHANGE_CARD, 'SENIOR', 'no key update', BOARD],
    ['delete', DELETE_CARD, 'HR', 'no key update', ['ADMIN', 'HR']],
  ])('%s by %s: the caller and the senior are locked in one pass', async (...row) => {
    const [, write, role, strength, allowed] = row
    const { db, lock, statements } = setup()
    await lock(role, write)
    expect(sessionMock.mock.calls).toEqual([[db, actorOf(role), [[SENIOR_ID, strength]], allowed]])
    expect(statements.map((s) => s.replace(/"/g, ''))).toEqual(TEAM_STATEMENTS[role] ?? [])
  })

  it.each([
    ['HR', [0, 2, 2]],
    ['SENIOR', [0, 1, 1]],
  ])('%s: the users, the teams, the scope, the cards', async (role, expected) => {
    const { lock, policy, statements } = setup()
    const ran: number[] = []
    const seen = async () => void ran.push(statements.length)
    sessionMock.mockImplementationOnce(async () => (await seen(), []))
    policy.getAccessibleSeniorIds.mockImplementationOnce(
      async () => (await seen(), new Set([SENIOR_ID])),
    )
    policy.assertSeniorHasActiveTeam.mockImplementationOnce(seen)
    boardMock.mockImplementationOnce(async () => (await seen(), []))
    await lock(role, CHANGE_CARD)
    expect(ran).toEqual(expected)
  })

  it('a hire locks the HR of the teams the senior is in with them', async () => {
    const { lock, statements } = setup()
    await lock('ADMIN', CHANGE_CARD, true)
    expect(sessionMock.mock.calls[0]?.[2]).toEqual([
      [SENIOR_ID, 'no key update'],
      ...HR_IDS.map((id) => [id, 'share']),
    ])
    expect(statements[0]?.replace(/"/g, '')).toBe(
      'select users.id from team_members inner join users on users.id = team_members.user_id ' +
        'where (team_members.team_id in (select team_id from team_members ' +
        `where (team_members.user_id = '${SENIOR_ID}' and team_members.left_at is null)) ` +
        "and team_members.left_at is null and users.role = 'HR')",
    )
  })

  it('a caller refused under the lock reads no scope', async () => {
    const { lock, policy, statements } = setup()
    const refused = new ForbiddenException()
    sessionMock.mockRejectedValueOnce(refused)
    await expect(lock('HR', CHANGE_CARD)).rejects.toBe(refused)
    expect(statements).toEqual([])
    expect(policy.getAccessibleSeniorIds).not.toHaveBeenCalled()
  })

  it.each([
    ['create', CREATE_CARD, 'INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS'],
    ['change', CHANGE_CARD, 403],
    ['delete', DELETE_CARD, 'INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS'],
  ])('%s: an HR whose teams do not have the senior any more: %s', async (_w, write, expected) => {
    const { db, lock, policy } = setup(['another senior'])
    const err = await lock('HR', write).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(403)
    expect(answer(err)).toBe(expected)
    expect(policy.getAccessibleSeniorIds).toHaveBeenCalledWith(actorOf('HR'), { db }, HR_TEAMS)
  })

  it('a SENIOR needs his team under the lock too', async () => {
    const { db, lock, policy } = setup([])
    const refused = new ForbiddenException()
    policy.assertSeniorHasActiveTeam.mockRejectedValueOnce(refused)
    await expect(lock('SENIOR', CHANGE_CARD)).rejects.toBe(refused)
    expect(policy.assertSeniorHasActiveTeam).toHaveBeenCalledWith('caller', { db })
  })

  it.each(['ADMIN', 'MANAGER'])('%s: no team is read', async (role) => {
    const { lock, policy } = setup([])
    await expect(lock(role, CHANGE_CARD)).resolves.toEqual([])
    expect(policy.assertSeniorHasActiveTeam).not.toHaveBeenCalled()
    expect(policy.getAccessibleSeniorIds).not.toHaveBeenCalled()
  })
})
