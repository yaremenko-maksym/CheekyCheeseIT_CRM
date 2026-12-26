import { act, renderHook } from '@testing-library/react'
import type { TeamDto, UserProfileDto } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { useTeamSelection } from '../useTeamSelection'

type Args = Parameters<typeof useTeamSelection>[0]

const user = (over: Record<string, unknown>) => ({ id: 'u', ...over }) as unknown as UserProfileDto
const member = (userId: string, role: string, leftAt: string | null = null) => ({
  userId,
  role,
  leftAt,
})
const team = (
  members: ReturnType<typeof member>[],
  over: { id?: string; type?: 'SENIOR' | 'DROP'; archivedAt?: string | null } = {},
) =>
  ({
    id: 't',
    type: 'SENIOR',
    archivedAt: null,
    members,
    ...over,
  }) as unknown as TeamDto

const senior = user({ id: 's1', role: 'SENIOR' })
const editArgs = (allTeams: TeamDto[] | undefined, over: Partial<Args> = {}): Args => ({
  editingUser: senior,
  allTeams,
  hrUsers: [],
  isCreate: false,
  isEdit: true,
  open: true,
  ...over,
})
const createArgs = (over: Partial<Args> = {}): Args => ({
  editingUser: null,
  allTeams: undefined,
  hrUsers: [],
  isCreate: true,
  isEdit: false,
  open: true,
  ...over,
})

function render(args: Args) {
  return renderHook((a: Args) => useTeamSelection(a), { initialProps: args })
}

describe('useTeamSelection seed effect', () => {
  it('seeds active HRs from the senior active team', () => {
    const { result } = render(
      editArgs([
        team([
          member('s1', 'SENIOR'),
          member('h1', 'HR'),
          member('h2', 'HR', '2026-01-01'),
          member('h3', 'HR'),
        ]),
      ]),
    )
    expect(result.current.selectedHrIds).toEqual(['h1', 'h3'])
  })

  it('uses empty HRs when the team has none', () => {
    const { result } = render(editArgs([team([member('s1', 'SENIOR')])]))
    expect(result.current.selectedHrIds).toEqual([])
  })

  it('ignores teams where the senior left or is not a SENIOR member', () => {
    const { result } = render(
      editArgs([
        team([member('s1', 'SENIOR', '2026-01-01'), member('h1', 'HR')]),
        team([member('s1', 'HR'), member('h2', 'HR')]),
      ]),
    )
    expect(result.current.selectedHrIds).toEqual([])
  })

  it('picks the team of the edited senior, not another senior active team listed first', () => {
    const { result } = render(
      editArgs([
        team([member('other', 'SENIOR'), member('hx', 'HR')]),
        team([member('s1', 'SENIOR'), member('h1', 'HR')]),
      ]),
    )
    expect(result.current.selectedHrIds).toEqual(['h1'])
  })

  // #1559 follow-up: the dialog seeds from the team the API edit writes to (`seniorEditTeamId` in
  // apps/api/src/users/team-lookup.util.ts): a regular team before a drop team, then a live team
  // before an archived one, then the lowest team id. List order must not matter.
  const regular = team([member('s1', 'SENIOR'), member('hr', 'HR')], { id: 't2' })
  const drop = team([member('s1', 'SENIOR'), member('hd', 'HR')], {
    id: 't1',
    type: 'DROP',
  })
  const archived = team([member('s1', 'SENIOR'), member('ha', 'HR')], {
    id: 't0',
    archivedAt: '2026-01-01T00:00:00.000Z',
  })

  it.each([
    ['drop listed first', [drop, regular]],
    ['regular listed first', [regular, drop]],
  ])('seeds from the regular team, not the drop team (%s)', (_label, teams) => {
    const { result } = render(editArgs(teams))
    expect(result.current.selectedHrIds).toEqual(['hr'])
  })

  it.each([
    ['archived listed first', [archived, regular]],
    ['live listed first', [regular, archived]],
  ])('seeds from the live regular team before an archived one (%s)', (_label, teams) => {
    const { result } = render(editArgs(teams))
    expect(result.current.selectedHrIds).toEqual(['hr'])
  })

  it('an archived regular team still wins over a live drop team', () => {
    const { result } = render(editArgs([drop, archived]))
    expect(result.current.selectedHrIds).toEqual(['ha'])
  })

  it('a drop-team-only senior seeds from his drop team', () => {
    const { result } = render(editArgs([drop]))
    expect(result.current.selectedHrIds).toEqual(['hd'])
  })

  it('two live regular teams: the lowest team id wins, whatever the list order', () => {
    const a = team([member('s1', 'SENIOR'), member('ha', 'HR')], { id: 'a' })
    const b = team([member('s1', 'SENIOR'), member('hb', 'HR')], { id: 'b' })
    expect(render(editArgs([b, a])).result.current.selectedHrIds).toEqual(['ha'])
    expect(render(editArgs([a, b])).result.current.selectedHrIds).toEqual(['ha'])
  })

  it('records the seeded team as the server snapshot (HRs)', () => {
    const { result } = render(editArgs([drop, regular]))
    expect(result.current.seededTeamRef.current).toEqual({ hrIds: ['hr'] })
  })

  it('snapshot is empty for a senior without a team, null until the teams load', () => {
    expect(render(editArgs([])).result.current.seededTeamRef.current).toEqual({ hrIds: [] })
    expect(render(editArgs(undefined)).result.current.seededTeamRef.current).toBeNull()
  })

  it('edit-from-team seeding needs isEdit: create mode with a SENIOR editingUser uses create defaults', () => {
    const { result } = render(
      createArgs({
        editingUser: senior,
        allTeams: [team([member('s1', 'SENIOR'), member('h1', 'HR')])],
        hrUsers: [user({ id: 'h2' })],
      }),
    )
    expect(result.current.selectedHrIds).toEqual(['h2'])
  })

  it('keeps the seeded team apart from a changed selection', () => {
    const { result } = render(editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])]))
    act(() => result.current.pickHrIds(['h7', 'h8']))
    expect(result.current.selectedHrIds).toEqual(['h7', 'h8'])
    expect(result.current.seededTeamRef.current).toEqual({ hrIds: ['h1'] })
  })

  // CR-M-1 (PR #1857): a refetch of the teams ran over what the person had just picked.
  it('a picked list stays through later answers, judged against the team it was picked over', () => {
    const { result, rerender } = render(
      editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])]),
    )
    act(() => result.current.pickHrIds(['h7']))
    rerender(editArgs([team([member('s1', 'SENIOR'), member('h2', 'HR')])]))
    rerender(
      editArgs([team([member('s1', 'SENIOR'), member('h3', 'HR')])], {
        hrUsers: [user({ id: 'h9' })],
      }),
    )
    expect(result.current.selectedHrIds).toEqual(['h7'])
    expect(result.current.seededTeamRef.current).toEqual({ hrIds: ['h1'] })
  })

  it('a saved pick is the team from then on, and the next answer seeds again', () => {
    const { result, rerender } = render(
      editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])]),
    )
    act(() => result.current.pickHrIds(['h7']))
    act(() => result.current.hrIdsSaved(['h7']))
    expect(result.current.selectedHrIds).toEqual(['h7'])
    expect(result.current.seededTeamRef.current).toEqual({ hrIds: ['h7'] })
    rerender(editArgs([team([member('s1', 'SENIOR'), member('h2', 'HR')])]))
    expect(result.current.selectedHrIds).toEqual(['h2'])
    expect(result.current.seededTeamRef.current).toEqual({ hrIds: ['h2'] })
  })

  it('a save before the teams came does not pass for a loaded team', () => {
    const { result } = render(editArgs(undefined))
    act(() => result.current.hrIdsSaved([]))
    expect(result.current.seededTeamRef.current).toBeNull()
  })

  it('clears previous selection when the team disappears', () => {
    const { result, rerender } = render(
      editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])]),
    )
    expect(result.current.selectedHrIds).toEqual(['h1'])
    rerender(editArgs([team([member('other', 'SENIOR')])]))
    expect(result.current.selectedHrIds).toEqual([])
  })

  // manager-role plan PR 2: only the edited user's own role seeds HRs; a MANAGER seeds none
  it('does nothing in edit mode for a MANAGER, even one listed as a senior member', () => {
    const a = render(
      editArgs([team([member('m1', 'SENIOR'), member('h1', 'HR')])], {
        editingUser: user({ id: 'm1', role: 'MANAGER' }),
      }),
    )
    expect(a.result.current.selectedHrIds).toEqual([])
  })

  it('does nothing in edit mode for a non-SENIOR or while teams are loading', () => {
    const a = render(
      editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])], {
        editingUser: user({ id: 's1', role: 'JUNIOR' }),
      }),
    )
    expect(a.result.current.selectedHrIds).toEqual([])
    const b = render(editArgs(undefined))
    expect(b.result.current.selectedHrIds).toEqual([])
  })

  it('create: pre-selects the only HR, none when several or zero', () => {
    const one = render(createArgs({ hrUsers: [user({ id: 'h1' })] }))
    expect(one.result.current.selectedHrIds).toEqual(['h1'])

    const many = render(
      createArgs({
        hrUsers: [user({ id: 'h1' }), user({ id: 'h2' })],
      }),
    )
    expect(many.result.current.selectedHrIds).toEqual([])

    const none = render(createArgs())
    expect(none.result.current.selectedHrIds).toEqual([])
  })

  it('create: does not seed while the dialog is closed', () => {
    const { result } = render(createArgs({ open: false, hrUsers: [user({ id: 'h1' })] }))
    expect(result.current.selectedHrIds).toEqual([])
  })
})
