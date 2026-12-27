import { ForbiddenException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import {
  assertAccess,
  assertManagerOwnsTeam,
  hasTeamEditForm,
  isHrOfTeam,
} from './team-access.util'
import type { ProjectWithMembers, TeamWithMembers } from './team-mapping.util'

const PAST = new Date('2026-01-02T03:04:05.000Z')

type M = { userId: string; role: string | null; leftAt: Date | null }

function team(members: M[]): TeamWithMembers {
  return {
    id: 't1',
    members: members.map((m) => ({
      userId: m.userId,
      leftAt: m.leftAt,
      user: m.role === null ? null : { id: m.userId, role: m.role },
    })),
  } as unknown as TeamWithMembers
}

function project(seniorId: string, members: Array<{ userId: string; leftAt: Date | null }>) {
  return { seniorId, members } as unknown as ProjectWithMembers
}

function actor(id: string, role: string): SessionUser {
  return { id, role } as unknown as SessionUser
}

describe('isHrOfTeam', () => {
  it('true for an ACTIVE HR member', () => {
    expect(isHrOfTeam(team([{ userId: 'u1', role: 'HR', leftAt: null }]), 'u1')).toBe(true)
  })
  it('false when the HR membership is soft-deleted (leftAt set)', () => {
    expect(isHrOfTeam(team([{ userId: 'u1', role: 'HR', leftAt: PAST }]), 'u1')).toBe(false)
  })
  it('false when the member is not HR', () => {
    expect(isHrOfTeam(team([{ userId: 'u1', role: 'SENIOR', leftAt: null }]), 'u1')).toBe(false)
  })
  it('false for a different user id', () => {
    expect(isHrOfTeam(team([{ userId: 'u1', role: 'HR', leftAt: null }]), 'u2')).toBe(false)
  })
  it('false when the user relation is dangling (null)', () => {
    expect(isHrOfTeam(team([{ userId: 'u1', role: null, leftAt: null }]), 'u1')).toBe(false)
  })
})

describe('hasTeamEditForm', () => {
  it('the fields come with the edit form only: the role of the session counts too', () => {
    const t = team([{ userId: 'u1', role: 'HR', leftAt: null }])
    expect(hasTeamEditForm(t, actor('u1', 'HR'))).toBe(true)
    expect(hasTeamEditForm(t, actor('u1', 'JUNIOR'))).toBe(false)
  })
})

describe('assertAccess', () => {
  const senior: M = { userId: 's1', role: 'SENIOR', leftAt: null }

  it.each(['ADMIN'])('%s passes without membership', (role) => {
    expect(assertAccess(team([]), actor('x', role), [])).toBeUndefined()
  })

  it('DROP: active member passes', () => {
    const t = team([{ userId: 'd1', role: 'DROP', leftAt: null }])
    expect(assertAccess(t, actor('d1', 'DROP'), [])).toBeUndefined()
  })
  it('DROP: former member (leftAt set) is forbidden', () => {
    const t = team([{ userId: 'd1', role: 'DROP', leftAt: PAST }])
    expect(() => assertAccess(t, actor('d1', 'DROP'), [])).toThrow(ForbiddenException)
  })
  it('DROP: foreign team is forbidden', () => {
    expect(() => assertAccess(team([senior]), actor('d1', 'DROP'), [])).toThrow(ForbiddenException)
  })
  it('DROP is never granted access via the JUNIOR project derivation', () => {
    const p = project('s1', [{ userId: 'd1', leftAt: null }])
    expect(() => assertAccess(team([senior]), actor('d1', 'DROP'), [p])).toThrow(ForbiddenException)
  })

  it('active member of any role passes', () => {
    const t = team([{ userId: 'h1', role: 'HR', leftAt: null }])
    expect(assertAccess(t, actor('h1', 'HR'), [])).toBeUndefined()
  })
  it('soft-deleted member is forbidden', () => {
    const t = team([{ userId: 'h1', role: 'HR', leftAt: PAST }])
    expect(() => assertAccess(t, actor('h1', 'HR'), [])).toThrow(ForbiddenException)
  })
  it('non-member non-JUNIOR is forbidden', () => {
    expect(() => assertAccess(team([senior]), actor('x', 'SENIOR'), [])).toThrow(ForbiddenException)
  })

  it('JUNIOR with an active project under the team senior passes', () => {
    const p = project('s1', [{ userId: 'j1', leftAt: null }])
    expect(assertAccess(team([senior]), actor('j1', 'JUNIOR'), [p])).toBeUndefined()
  })
  it('JUNIOR whose project membership has ended is forbidden', () => {
    const p = project('s1', [{ userId: 'j1', leftAt: PAST }])
    expect(() => assertAccess(team([senior]), actor('j1', 'JUNIOR'), [p])).toThrow(
      ForbiddenException,
    )
  })
  it('JUNIOR with a project under a DIFFERENT senior is forbidden', () => {
    const p = project('s2', [{ userId: 'j1', leftAt: null }])
    expect(() => assertAccess(team([senior]), actor('j1', 'JUNIOR'), [p])).toThrow(
      ForbiddenException,
    )
  })
  it('a non-JUNIOR non-member (SENIOR) is NOT granted access via the project derivation', () => {
    const p = project('s1', [{ userId: 'x', leftAt: null }])
    expect(() => assertAccess(team([senior]), actor('x', 'SENIOR'), [p])).toThrow(
      ForbiddenException,
    )
  })
  it('JUNIOR who is not a member of the senior project is forbidden even if others are', () => {
    const p = project('s1', [{ userId: 'other', leftAt: null }])
    expect(() => assertAccess(team([senior]), actor('j1', 'JUNIOR'), [p])).toThrow(
      ForbiddenException,
    )
  })
  it('JUNIOR: a dangling-user member listed before the senior does not break the senior lookup', () => {
    const t = team([{ userId: 'ghost', role: null, leftAt: null }, senior])
    const p = project('s1', [{ userId: 'j1', leftAt: null }])
    expect(assertAccess(t, actor('j1', 'JUNIOR'), [p])).toBeUndefined()
  })
  it('JUNIOR: a rotated-out senior (leftAt set) does not seed the lookup', () => {
    const t = team([{ userId: 's1', role: 'SENIOR', leftAt: PAST }])
    const p = project('s1', [{ userId: 'j1', leftAt: null }])
    expect(() => assertAccess(t, actor('j1', 'JUNIOR'), [p])).toThrow(ForbiddenException)
  })
  it('JUNIOR: the active senior is used even when a rotated-out senior is listed first', () => {
    const t = team([
      { userId: 's0', role: 'SENIOR', leftAt: PAST },
      { userId: 's1', role: 'SENIOR', leftAt: null },
    ])
    const p = project('s1', [{ userId: 'j1', leftAt: null }])
    expect(assertAccess(t, actor('j1', 'JUNIOR'), [p])).toBeUndefined()
  })
  it('JUNIOR on a team with no senior is forbidden', () => {
    const p = project('s1', [{ userId: 'j1', leftAt: null }])
    expect(() => assertAccess(team([]), actor('j1', 'JUNIOR'), [p])).toThrow(ForbiddenException)
  })
})

describe('assertManagerOwnsTeam (manager-role design §5)', () => {
  const refusal = (fn: () => void) => {
    try {
      fn()
    } catch (e) {
      const err = e as { getStatus: () => number; getResponse: () => { code?: unknown } }
      return { status: err.getStatus(), code: err.getResponse().code }
    }
    return null
  }
  const out = { status: 403, code: 'MANAGER_TEAM_OUT_OF_SCOPE' }

  it('MANAGER on his own live team: passes', () => {
    expect(
      refusal(() =>
        assertManagerOwnsTeam({ managerId: 'm1', archivedAt: null }, actor('m1', 'MANAGER')),
      ),
    ).toBeNull()
  })

  it('MANAGER on a foreign team: 403', () => {
    expect(
      refusal(() =>
        assertManagerOwnsTeam({ managerId: 'm2', archivedAt: null }, actor('m1', 'MANAGER')),
      ),
    ).toEqual(out)
    expect(
      refusal(() =>
        assertManagerOwnsTeam({ managerId: null, archivedAt: null }, actor('m1', 'MANAGER')),
      ),
    ).toEqual(out)
  })

  it('MANAGER on his own archived team: 403', () => {
    expect(
      refusal(() =>
        assertManagerOwnsTeam({ managerId: 'm1', archivedAt: PAST }, actor('m1', 'MANAGER')),
      ),
    ).toEqual(out)
  })

  it.each(['ADMIN', 'HR'])('%s: no-op', (role) => {
    expect(
      refusal(() =>
        assertManagerOwnsTeam({ managerId: 'm2', archivedAt: PAST }, actor('m1', role)),
      ),
    ).toBeNull()
  })
})
