import type { SessionUser } from '@crm/shared'
import { NOTIFICATION_TITLES } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import type { TeamWithMembers } from './team-mapping.util'
import { buildTeamMemberAddedNotifications } from './team-notifications.util'

const PAST = new Date('2026-01-02T03:04:05.000Z')

function members(
  rows: Array<{ userId: string; role: string | null; leftAt?: Date | null }>,
): TeamWithMembers['members'] {
  return rows.map((r) => ({
    userId: r.userId,
    leftAt: r.leftAt ?? null,
    user: r.role === null ? null : { id: r.userId, role: r.role },
  })) as unknown as TeamWithMembers['members']
}

function build(over: {
  addedUserId?: string
  addedUserRole: string
  members: TeamWithMembers['members']
  currentUser?: Partial<SessionUser>
}) {
  return buildTeamMemberAddedNotifications({
    teamId: 'T',
    teamName: 'Team A',
    addedUserId: over.addedUserId ?? 'new',
    addedUserRole: over.addedUserRole,
    addedUserName: 'New Person',
    members: over.members,
    currentUser: { id: 'actor', role: 'ADMIN', ...over.currentUser } as SessionUser,
  })
}

const told = (out: ReturnType<typeof build>) =>
  out.filter((n) => n.type === 'TEAM_NEW_MEMBER').map((n) => n.userId)

describe('buildTeamMemberAddedNotifications', () => {
  it('notifies the added user and an existing member with exact payloads', () => {
    const out = build({
      addedUserRole: 'HR',
      members: members([{ userId: 'm1', role: 'SENIOR' }]),
    })
    expect(out).toEqual([
      {
        userId: 'new',
        type: 'TEAM_MEMBER_ADDED',
        title: NOTIFICATION_TITLES.TEAM_MEMBER_ADDED,
        subjectType: 'TEAM',
        subjectId: 'T',
        data: { teamName: 'Team A' },
      },
      {
        userId: 'm1',
        type: 'TEAM_NEW_MEMBER',
        title: NOTIFICATION_TITLES.TEAM_NEW_MEMBER,
        subjectType: 'TEAM',
        subjectId: 'T',
        secondaryId: 'new',
        data: { teamName: 'Team A', memberName: 'New Person' },
      },
    ])
  })

  it('does not notify the actor about their own action (added user == actor)', () => {
    const out = build({
      addedUserId: 'actor',
      addedUserRole: 'HR',
      members: members([{ userId: 'm1', role: 'HR' }]),
    })
    expect(out.map((n) => n.type)).toEqual(['TEAM_NEW_MEMBER'])
  })

  it('under impersonation the REAL operator is the actor', () => {
    const out = build({
      addedUserRole: 'HR',
      members: members([
        { userId: 'op', role: 'HR' },
        { userId: 'actor', role: 'HR' },
      ]),
      currentUser: { id: 'actor', impersonatorId: 'op' },
    })
    expect(told(out)).toEqual(['actor'])
  })

  it('skips soft-deleted members, the added user and the actor', () => {
    const out = build({
      addedUserRole: 'HR',
      members: members([
        { userId: 'gone', role: 'HR', leftAt: PAST },
        { userId: 'new', role: 'HR' },
        { userId: 'actor', role: 'HR' },
        { userId: 'keep', role: 'HR' },
      ]),
    })
    expect(told(out)).toEqual(['keep'])
  })

  // Postgres reads a uuid in any case as one value and returns it in lower case.
  it('an added id in upper case is the same person as their member row', () => {
    const out = build({
      addedUserId: 'NEW',
      addedUserRole: 'HR',
      members: members([
        { userId: 'new', role: 'HR' },
        { userId: 'keep', role: 'HR' },
      ]),
    })
    expect(out.map((n) => [n.type, n.userId, n.secondaryId])).toEqual([
      ['TEAM_MEMBER_ADDED', 'new', undefined],
      ['TEAM_NEW_MEMBER', 'keep', 'new'],
    ])
  })

  it('an actor who adds themself in upper case gets no notification', () => {
    const out = build({
      addedUserId: 'ACTOR',
      addedUserRole: 'HR',
      members: members([{ userId: 'actor', role: 'HR' }]),
    })
    expect(out).toEqual([])
  })

  it('an existing MANAGER member is not told who joined (his row is no teammate)', () => {
    const out = build({
      addedUserRole: 'HR',
      members: members([
        { userId: 'mgr', role: 'MANAGER' },
        { userId: 'keep', role: 'HR' },
      ]),
    })
    expect(told(out)).toEqual(['keep'])
  })

  it('an added MANAGER is not told about the team he is refused; his teammates are told', () => {
    const out = build({
      addedUserId: 'mgr',
      addedUserRole: 'MANAGER',
      members: members([
        { userId: 'mgr', role: 'MANAGER' },
        { userId: 'hr1', role: 'HR' },
        { userId: 's1', role: 'SENIOR' },
      ]),
    })
    expect(out.filter((n) => n.userId === 'mgr')).toEqual([])
    expect(out.map((n) => [n.type, n.userId])).toEqual([
      ['TEAM_NEW_MEMBER', 'hr1'],
      ['TEAM_NEW_MEMBER', 's1'],
    ])
  })

  it('a JUNIOR added: SENIOR and JUNIOR members are NOT told, others are', () => {
    const out = build({
      addedUserRole: 'JUNIOR',
      members: members([
        { userId: 's', role: 'SENIOR' },
        { userId: 'j', role: 'JUNIOR' },
        { userId: 'h', role: 'HR' },
        { userId: 'a', role: 'ADMIN' },
      ]),
    })
    expect(told(out)).toEqual(['h', 'a'])
  })

  it('a JUNIOR added: a member with a dangling user (role unknown) is treated as JUNIOR and skipped', () => {
    const out = build({
      addedUserRole: 'JUNIOR',
      members: members([{ userId: 'x', role: null }]),
    })
    expect(told(out)).toEqual([])
  })

  it('a non-JUNIOR added: SENIOR, JUNIOR and dangling-user members ARE told', () => {
    const out = build({
      addedUserRole: 'SENIOR',
      members: members([
        { userId: 's', role: 'SENIOR' },
        { userId: 'j', role: 'JUNIOR' },
        { userId: 'x', role: null },
      ]),
    })
    expect(told(out)).toEqual(['s', 'j', 'x'])
  })

  // Backlog 177: the bell follows `teamMemberNameFor`, the same contour as the team screen.
  it('a DROP added: a SENIOR member is told with the real name, as are HR and ADMIN', () => {
    const out = build({
      addedUserRole: 'DROP',
      members: members([
        { userId: 's', role: 'SENIOR' },
        { userId: 'h', role: 'HR' },
        { userId: 'a', role: 'ADMIN' },
      ]),
    })
    expect(told(out)).toEqual(['s', 'h', 'a'])
    const names = out
      .filter((n) => n.type === 'TEAM_NEW_MEMBER')
      .map((n) => (n.data as { memberName?: string } | undefined)?.memberName)
    expect(names).toEqual(['New Person', 'New Person', 'New Person'])
  })

  it('a JUNIOR added to a drop team: the DROP member is NOT told (mapDropTeam hides juniors)', () => {
    const out = build({
      addedUserRole: 'JUNIOR',
      members: members([
        { userId: 'd', role: 'DROP' },
        { userId: 'h', role: 'HR' },
      ]),
    })
    expect(told(out)).toEqual(['h'])
  })

  it('a SENIOR / HR added: a DROP member is told with the real name', () => {
    for (const role of ['SENIOR', 'HR']) {
      const out = build({ addedUserRole: role, members: members([{ userId: 'd', role: 'DROP' }]) })
      expect(out.find((n) => n.userId === 'd')?.data).toEqual({
        teamName: 'Team A',
        memberName: 'New Person',
      })
    }
  })
})
