/**
 * Manager-role plan PR 5c, AC 1 + AC 2: who a junior's SALARY is attributed to, and how much it is.
 * Hand-written literals only.
 */
import { describe, expect, it, vi } from 'vitest'
import type { DrizzleTx } from '../database/types'
import {
  juniorSalaryManagerId,
  membershipCoversMonth,
  resolveJuniorSalaryAmount,
  resolveJuniorSalaryAttribution,
} from './junior-salary-attribution.util'

const JUNIOR = 'c0000000-0000-4000-8000-000000000001'
const MANAGER = 'c0000000-0000-4000-8000-000000000002'
const OTHER = 'c0000000-0000-4000-8000-000000000003'
const NONE = { managerId: null, managerSharePercent: null, managerSharePercentSource: null }

const active = (managerId: string | null) => ({ status: 'ACTIVE', managerId })

describe('juniorSalaryManagerId', () => {
  it('one active project with a manager -> that manager', () => {
    expect(juniorSalaryManagerId([active(MANAGER)])).toBe(MANAGER)
  })

  it('every active project with the same manager -> that manager', () => {
    expect(juniorSalaryManagerId([active(MANAGER), active(MANAGER)])).toBe(MANAGER)
  })

  it('two different managers (mixed) -> none', () => {
    expect(juniorSalaryManagerId([active(MANAGER), active(OTHER)])).toBeNull()
  })

  it('a project with no manager next to a managed one (mixed) -> none', () => {
    expect(juniorSalaryManagerId([active(MANAGER), active(null)])).toBeNull()
    expect(juniorSalaryManagerId([active(null), active(MANAGER)])).toBeNull()
  })

  it('no active project, or only unmanaged ones -> none', () => {
    expect(juniorSalaryManagerId([])).toBeNull()
    expect(juniorSalaryManagerId([active(null)])).toBeNull()
  })

  it('ignores a project that is not ACTIVE (DRAFT / REJECTED mint no salary)', () => {
    expect(juniorSalaryManagerId([active(MANAGER), { status: 'DRAFT', managerId: OTHER }])).toBe(
      MANAGER,
    )
    expect(juniorSalaryManagerId([{ status: 'REJECTED', managerId: MANAGER }])).toBeNull()
  })
})

describe('resolveJuniorSalaryAmount', () => {
  it('no override anywhere -> monthlySalary, not flagged', () => {
    expect(resolveJuniorSalaryAmount('1000', [null, null])).toEqual({
      amount: '1000',
      conflict: false,
    })
  })

  it('every project carries the same override -> the override, not flagged', () => {
    expect(resolveJuniorSalaryAmount('1000', ['800.00', '800'])).toEqual({
      amount: '800.00',
      conflict: false,
    })
    expect(resolveJuniorSalaryAmount(null, ['800.00'])).toEqual({
      amount: '800.00',
      conflict: false,
    })
  })

  it('overrides that differ -> monthlySalary, flagged for ADMIN', () => {
    expect(resolveJuniorSalaryAmount('1000', ['800', '900'])).toEqual({
      amount: '1000',
      conflict: true,
    })
  })

  it('an override on one project only also differs -> monthlySalary, flagged', () => {
    expect(resolveJuniorSalaryAmount('1000', ['800', null])).toEqual({
      amount: '1000',
      conflict: true,
    })
    expect(resolveJuniorSalaryAmount('1000', [null, '800'])).toEqual({
      amount: '1000',
      conflict: true,
    })
  })

  it('a zero override next to none still differs: "no override" is not the number 0', () => {
    expect(resolveJuniorSalaryAmount('1000', [null, '0'])).toEqual({
      amount: '1000',
      conflict: true,
    })
  })

  it('differing overrides and no monthlySalary -> no amount, still flagged', () => {
    expect(resolveJuniorSalaryAmount(null, ['800', '900'])).toEqual({
      amount: null,
      conflict: true,
    })
  })

  it('no project at all -> monthlySalary, not flagged', () => {
    expect(resolveJuniorSalaryAmount('1000', [])).toEqual({ amount: '1000', conflict: false })
  })
})

// SPEC-M-3 / CR-L-2 (PR #1598 round 1): a membership counts for the salary month it overlaps.
// Kyiv is UTC+2 in winter: 2026-11-30T22:30Z is 2026-12-01 00:30 Kyiv.
describe('membershipCoversMonth', () => {
  const at = (iso: string) => new Date(iso)
  it('an open membership that started in or before the month covers it', () => {
    expect(
      membershipCoversMonth({ joinedAt: at('2026-12-31T21:00:00Z'), leftAt: null }, '2026-12'),
    ).toBe(true)
    expect(
      membershipCoversMonth({ joinedAt: at('2026-01-10T00:00:00Z'), leftAt: null }, '2026-12'),
    ).toBe(true)
  })

  it('a membership that starts after the month (Kyiv) does not cover it', () => {
    // 2026-12-31T22:30Z is 2027-01-01 00:30 Kyiv
    expect(
      membershipCoversMonth({ joinedAt: at('2026-12-31T22:30:00Z'), leftAt: null }, '2026-12'),
    ).toBe(false)
  })

  it('a membership that ended inside the month covers it, even on its first Kyiv minute', () => {
    const joinedAt = at('2026-01-10T00:00:00Z')
    expect(membershipCoversMonth({ joinedAt, leftAt: at('2026-11-30T22:30:00Z') }, '2026-12')).toBe(
      true,
    )
    expect(membershipCoversMonth({ joinedAt, leftAt: at('2026-12-15T00:00:00Z') }, '2026-12')).toBe(
      true,
    )
  })

  it('a membership that ended before the month (Kyiv) does not cover it', () => {
    // 2026-11-30T21:30Z is 2026-11-30 23:30 Kyiv
    const joinedAt = at('2026-01-10T00:00:00Z')
    expect(membershipCoversMonth({ joinedAt, leftAt: at('2026-11-30T21:30:00Z') }, '2026-12')).toBe(
      false,
    )
  })
})

type Span = { joinedAt: Date; leftAt: Date | null }
type Membership = Span & {
  project: { status: string; managerId: string | null; archivedAt: Date | null } | null
}
const OPEN_SINCE_JANUARY: Span = { joinedAt: new Date('2026-01-10T00:00:00Z'), leftAt: null }
type ManagerRow = { managerSharePercent: number | null; archivedAt: Date | null; role: string }

function fakeDb(opts: { role?: string; memberships?: Membership[]; manager?: ManagerRow }) {
  const usersFindFirst = vi
    .fn()
    .mockResolvedValueOnce(opts.role === undefined ? undefined : { role: opts.role })
    .mockResolvedValueOnce(opts.manager)
  const membersFindMany = vi.fn().mockResolvedValue(opts.memberships ?? [])
  const db = {
    query: {
      users: { findFirst: usersFindFirst },
      projectMembers: { findMany: membersFindMany },
    },
  } as unknown as DrizzleTx
  return { db, usersFindFirst, membersFindMany }
}

const manager = (managerSharePercent: number | null, over: Partial<ManagerRow> = {}) => ({
  managerSharePercent,
  archivedAt: null,
  role: 'MANAGER',
  ...over,
})
const on = (
  managerId: string | null,
  status = 'ACTIVE',
  span = OPEN_SINCE_JANUARY,
  archivedAt: Date | null = null,
): Membership => ({
  ...span,
  project: { status, managerId, archivedAt },
})

describe('resolveJuniorSalaryAttribution', () => {
  it('one manager on every active project -> that manager at their user default', async () => {
    const { db } = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER), on(MANAGER)],
      manager: manager(15),
    })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')).toEqual({
      managerId: MANAGER,
      managerSharePercent: 15,
      managerSharePercentSource: 'USER_DEFAULT',
    })
  })

  it('a manager with no default percent -> the manager, percent unknown', async () => {
    const { db } = fakeDb({ role: 'JUNIOR', memberships: [on(MANAGER)], manager: manager(null) })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')).toEqual({
      managerId: MANAGER,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })

  it('reads the receiver, every membership with its dates and the manager on the given connection', async () => {
    const { db, usersFindFirst, membersFindMany } = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER)],
      manager: manager(15),
    })
    await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')
    expect(usersFindFirst).toHaveBeenNthCalledWith(1, {
      where: expect.anything(),
      columns: { role: true },
    })
    expect(membersFindMany).toHaveBeenCalledWith({
      where: expect.anything(),
      columns: { joinedAt: true, leftAt: true },
      with: { project: { columns: { status: true, managerId: true, archivedAt: true } } },
    })
    expect(usersFindFirst).toHaveBeenNthCalledWith(2, {
      where: expect.anything(),
      columns: { managerSharePercent: true, archivedAt: true, role: true },
    })
  })

  // The archive of a project closes the memberships, the archive of its SENIOR leaves them open:
  // both charge the manager for the month of the archive and for no later one.
  it.each([
    ['membership closed', '2026-12-10T09:00:00Z'],
    ['membership left open', null],
    ['membership closed later', '2027-02-10T09:00:00Z'],
  ])('a project archived during the month, %s', async (_name, leftAt) => {
    const ended = new Date('2026-12-10T09:00:00Z')
    const span = { ...OPEN_SINCE_JANUARY, leftAt: leftAt ? new Date(leftAt) : null }
    const inMonth = async (month: string) => {
      const { db } = fakeDb({
        role: 'JUNIOR',
        memberships: [on(MANAGER, 'ACTIVE', span, ended)],
        manager: manager(15),
      })
      return (await resolveJuniorSalaryAttribution(db, JUNIOR, month)).managerId
    }
    expect(await inMonth('2026-12')).toBe(MANAGER)
    expect(await inMonth('2027-01')).toBeNull()
  })

  it('mixed managers -> empty snapshot, no manager read', async () => {
    const { db, usersFindFirst } = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER), on(OTHER)],
      manager: manager(15),
    })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')).toEqual(NONE)
    expect(usersFindFirst).toHaveBeenCalledTimes(1)
  })

  it('no manager on the projects -> empty snapshot', async () => {
    const { db } = fakeDb({ role: 'JUNIOR', memberships: [on(null)], manager: manager(15) })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')).toEqual(NONE)
  })

  it('a membership whose project is gone counts as no project', async () => {
    const { db } = fakeDb({
      role: 'JUNIOR',
      memberships: [{ ...OPEN_SINCE_JANUARY, project: null }, on(MANAGER)],
      manager: manager(15),
    })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')).toMatchObject({
      managerId: MANAGER,
    })
  })

  // SPEC-M-3 / CR-L-2: the projects the junior was on in the salary month, not today.
  it('a membership outside the salary month is ignored; one that ended inside it counts', async () => {
    const endedBefore = {
      joinedAt: new Date('2026-01-10T00:00:00Z'),
      leftAt: new Date('2026-11-20T00:00:00Z'),
    }
    const startsAfter = { joinedAt: new Date('2027-01-05T00:00:00Z'), leftAt: null }
    const endedInside = {
      joinedAt: new Date('2026-01-10T00:00:00Z'),
      leftAt: new Date('2026-12-20T00:00:00Z'),
    }
    const outside = fakeDb({
      role: 'JUNIOR',
      memberships: [
        on(MANAGER),
        on(OTHER, 'ACTIVE', endedBefore),
        on(OTHER, 'ACTIVE', startsAfter),
      ],
      manager: manager(15),
    })
    expect(await resolveJuniorSalaryAttribution(outside.db, JUNIOR, '2026-12')).toMatchObject({
      managerId: MANAGER,
    })
    const inside = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER), on(OTHER, 'ACTIVE', endedInside)],
      manager: manager(15),
    })
    expect(await resolveJuniorSalaryAttribution(inside.db, JUNIOR, '2026-12')).toEqual(NONE)
    // the same left membership is outside a later month
    const later = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER), on(OTHER, 'ACTIVE', endedInside)],
      manager: manager(15),
    })
    expect(await resolveJuniorSalaryAttribution(later.db, JUNIOR, '2027-01')).toMatchObject({
      managerId: MANAGER,
    })
  })

  it('an archived or demoted manager -> empty snapshot', async () => {
    const archived = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER)],
      manager: manager(15, { archivedAt: new Date('2026-12-01T00:00:00Z') }),
    })
    expect(await resolveJuniorSalaryAttribution(archived.db, JUNIOR, '2026-12')).toEqual(NONE)
    const demoted = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER)],
      manager: manager(15, { role: 'SENIOR' }),
    })
    expect(await resolveJuniorSalaryAttribution(demoted.db, JUNIOR, '2026-12')).toEqual(NONE)
  })

  it('HR (any non-JUNIOR receiver) -> empty snapshot, no membership read', async () => {
    const { db, membersFindMany } = fakeDb({ role: 'HR', memberships: [on(MANAGER)] })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')).toEqual(NONE)
    expect(membersFindMany).not.toHaveBeenCalled()
  })

  it('a receiver that cannot be read -> empty snapshot', async () => {
    const { db } = fakeDb({ memberships: [on(MANAGER)], manager: manager(15) })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-12')).toEqual(NONE)
  })

  it('a legacy month (<= 2026-11) -> empty snapshot, nothing read', async () => {
    const { db, usersFindFirst } = fakeDb({
      role: 'JUNIOR',
      memberships: [on(MANAGER)],
      manager: manager(15),
    })
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2026-11')).toEqual(NONE)
    expect(await resolveJuniorSalaryAttribution(db, JUNIOR, '2025-12')).toEqual(NONE)
    expect(usersFindFirst).not.toHaveBeenCalled()
  })
})
