import { describe, expect, it } from 'vitest'
import {
  canRotateSeniorOn,
  container,
  isAddMemberCandidate,
  item,
  needsUserList,
} from '../constants'

// The team card's role badge map is `ROLE_VARIANT` of `components/users/constants` (one map for
// every MANAGER badge, manual QA round 4 QA-L-2); its pin lives in that file's test.

describe('motion variants', () => {
  it('container fades in and staggers children by 0.1s', () => {
    expect(container).toEqual({
      hidden: { opacity: 0 },
      show: { opacity: 1, transition: { staggerChildren: 0.1 } },
    })
  })

  it('item slides up 16px over 0.35s with the standard ease curve', () => {
    expect(item).toEqual({
      hidden: { opacity: 0, y: 16 },
      show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.25, 0.1, 0.25, 1] } },
    })
  })
})

describe('isAddMemberCandidate (QA-L-3)', () => {
  it('an HR viewer is not offered a MANAGER', () => {
    expect(isAddMemberCandidate('MANAGER', 'HR')).toBe(false)
  })

  it('a viewer with no known role is not offered a MANAGER', () => {
    expect(isAddMemberCandidate('MANAGER', undefined)).toBe(false)
  })

  it('an ADMIN viewer is offered a MANAGER', () => {
    expect(isAddMemberCandidate('MANAGER', 'ADMIN')).toBe(true)
  })

  it('an ADMIN is never offered, even to an ADMIN viewer', () => {
    expect(isAddMemberCandidate('ADMIN', 'ADMIN')).toBe(false)
  })

  it('an HR viewer is still offered seniors, juniors and HR', () => {
    expect(isAddMemberCandidate('SENIOR', 'HR')).toBe(true)
    expect(isAddMemberCandidate('JUNIOR', 'HR')).toBe(true)
    expect(isAddMemberCandidate('HR', 'HR')).toBe(true)
  })
})

describe('canRotateSeniorOn (#1615 group 4)', () => {
  const live = { type: 'DROP' as const, archivedAt: null, members: [{ userId: 'hr-1' }] }

  it('a MANAGER may rotate on a live DROP team (the API serves him only his own)', () => {
    expect(canRotateSeniorOn({ id: 'mgr-1', role: 'MANAGER' }, live)).toBe(true)
  })

  it('a MANAGER may not rotate on an archived DROP team', () => {
    expect(
      canRotateSeniorOn(
        { id: 'mgr-1', role: 'MANAGER' },
        { ...live, archivedAt: '2026-12-01T00:00:00.000Z' },
      ),
    ).toBe(false)
  })

  it('a MANAGER may not rotate on a regular team', () => {
    expect(canRotateSeniorOn({ id: 'mgr-1', role: 'MANAGER' }, { ...live, type: 'SENIOR' })).toBe(
      false,
    )
  })

  it('ADMIN and an HR member keep the action; an HR outsider and other roles do not', () => {
    expect(canRotateSeniorOn({ id: 'adm-1', role: 'ADMIN' }, live)).toBe(true)
    expect(canRotateSeniorOn({ id: 'hr-1', role: 'HR' }, live)).toBe(true)
    expect(canRotateSeniorOn({ id: 'hr-2', role: 'HR' }, live)).toBe(false)
    expect(canRotateSeniorOn({ id: 'hr-1', role: 'SENIOR' }, live)).toBe(false)
  })

  it('an HR member of a two-member team keeps the action (any member matches, not every one)', () => {
    const twoMembers = { ...live, members: [{ userId: 'drop-1' }, { userId: 'hr-1' }] }
    expect(canRotateSeniorOn({ id: 'hr-1', role: 'HR' }, twoMembers)).toBe(true)
  })

  it('no viewer or no team means no action', () => {
    expect(canRotateSeniorOn(undefined, live)).toBe(false)
    expect(canRotateSeniorOn({ id: 'adm-1', role: 'ADMIN' }, undefined)).toBe(false)
  })
})

describe('needsUserList (#1615 group 4)', () => {
  const live = { type: 'DROP' as const, archivedAt: null, members: [{ userId: 'hr-1' }] }
  const mgr = { id: 'mgr-1', role: 'MANAGER' as const }

  it('a MANAGER on a live DROP team loads the list for the rotate-senior picker', () => {
    expect(needsUserList(false, canRotateSeniorOn(mgr, live))).toBe(true)
  })

  it('a MANAGER without the rotate action (archived team) does not load it', () => {
    const archived = { ...live, archivedAt: '2026-12-01T00:00:00.000Z' }
    expect(needsUserList(false, canRotateSeniorOn(mgr, archived))).toBe(false)
  })

  it('a team manager (ADMIN / HR member) loads it; nobody else does', () => {
    expect(needsUserList(true, false)).toBe(true)
    expect(needsUserList(undefined, false)).toBe(false)
  })
})
