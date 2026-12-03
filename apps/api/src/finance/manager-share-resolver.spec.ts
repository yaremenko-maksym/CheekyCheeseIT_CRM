import { describe, expect, it } from 'vitest'
import { resolveManagerShare } from './manager-share-resolver'

/**
 * Manager-role plan PR 5a, AC 1: precedence PROJECT -> TEAM -> USER_DEFAULT, and `managerId`
 * comes from `projects.managerId` only. Expected values are literals from the plan, not
 * recomputed.
 */
const MANAGER = 'b0000000-0000-4000-8000-000000000001'
/** A manager row as it reads at write time: live and still role MANAGER. */
const LIVE = { archivedAt: null, role: 'MANAGER' }

describe('resolveManagerShare', () => {
  it('no manager on the project: all three snapshot values are null, whatever is configured', () => {
    expect(
      resolveManagerShare({
        project: { managerId: null, managerSharePercentOverride: 30 },
        manager: { ...LIVE, managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: 25 }],
      }),
    ).toEqual({ managerId: null, percent: null, source: null })
  })

  it('project override wins over a team override and the user default', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: 30 },
        manager: { ...LIVE, managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: 25 }],
      }),
    ).toEqual({ managerId: MANAGER, percent: 30, source: 'PROJECT' })
  })

  it('a project override of 0 is an override, not a missing value', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: 0 },
        manager: { ...LIVE, managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: 25 }],
      }),
    ).toEqual({ managerId: MANAGER, percent: 0, source: 'PROJECT' })
  })

  it('exactly one team override wins over the user default', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: null },
        manager: { ...LIVE, managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: null }, { managerSharePercentOverride: 25 }],
      }),
    ).toEqual({ managerId: MANAGER, percent: 25, source: 'TEAM' })
  })

  it('a team override of 0 is an override', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: null },
        manager: { ...LIVE, managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: 0 }],
      }),
    ).toEqual({ managerId: MANAGER, percent: 0, source: 'TEAM' })
  })

  it('two team overrides are ambiguous: falls through to the user default', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: null },
        manager: { ...LIVE, managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: 25 }, { managerSharePercentOverride: 35 }],
      }),
    ).toEqual({ managerId: MANAGER, percent: 20, source: 'USER_DEFAULT' })
  })

  it('no override anywhere: the user default', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: null },
        manager: { ...LIVE, managerSharePercent: 20 },
        teams: [],
      }),
    ).toEqual({ managerId: MANAGER, percent: 20, source: 'USER_DEFAULT' })
  })

  it('a user default of 0 is a configured default', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: undefined },
        manager: { ...LIVE, managerSharePercent: 0 },
        teams: [{ managerSharePercentOverride: undefined }],
      }),
    ).toEqual({ managerId: MANAGER, percent: 0, source: 'USER_DEFAULT' })
  })

  it('a manager with no percent configured at any level: managerId kept, percent and source null (never an invented default)', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: null },
        manager: { ...LIVE, managerSharePercent: null },
        teams: [],
      }),
    ).toEqual({ managerId: MANAGER, percent: null, source: null })
  })

  it('a manager user row that cannot be read: no snapshot at all, even with a PROJECT override (SR-M-1)', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: 30 },
        manager: null,
        teams: [],
      }),
    ).toEqual({ managerId: null, percent: null, source: null })
  })

  it('an archived manager: no snapshot at all, whatever is configured (SR-M-1)', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: 30 },
        manager: { archivedAt: new Date('2026-12-01'), role: 'MANAGER', managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: 25 }],
      }),
    ).toEqual({ managerId: null, percent: null, source: null })
  })

  it('a manager who is no longer role MANAGER: no snapshot at all, whatever is configured (SR-M-1)', () => {
    expect(
      resolveManagerShare({
        project: { managerId: MANAGER, managerSharePercentOverride: 30 },
        manager: { archivedAt: null, role: 'SENIOR', managerSharePercent: 20 },
        teams: [{ managerSharePercentOverride: 25 }],
      }),
    ).toEqual({ managerId: null, percent: null, source: null })
  })
})
