import { act, renderHook } from '@testing-library/react'
import type { TeamDto, UserProfileDto } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { seededTeamChannel, useTeamSelection } from '../useTeamSelection'

type Args = Parameters<typeof useTeamSelection>[1]

const user = (over: Record<string, unknown>) => ({ id: 'u', ...over }) as unknown as UserProfileDto
const member = (userId: string, role: string, leftAt: string | null = null) => ({
  userId,
  role,
  leftAt,
})
const team = (
  members: ReturnType<typeof member>[],
  telegramChannel: string | null = null,
  over: { id?: string; type?: 'SENIOR' | 'DROP'; archivedAt?: string | null } = {},
) =>
  ({
    id: 't',
    type: 'SENIOR',
    archivedAt: null,
    members,
    telegramChannel,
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
  const setFieldValue = vi.fn()
  const hook = renderHook((a: Args) => useTeamSelection({ setFieldValue }, a), {
    initialProps: args,
  })
  return { setFieldValue, ...hook }
}

describe('useTeamSelection seed effect', () => {
  it('seeds active HRs and team channel from the senior active team', () => {
    const { result, setFieldValue } = render(
      editArgs([
        team(
          [
            member('s1', 'SENIOR'),
            member('h1', 'HR'),
            member('h2', 'HR', '2026-01-01'),
            member('h3', 'HR'),
          ],
          'chan',
        ),
      ]),
    )
    expect(result.current.selectedHrIds).toEqual(['h1', 'h3'])
    expect(setFieldValue).toHaveBeenCalledWith('teamTelegramChannel', 'chan')
  })

  it('uses empty HRs and empty channel when team has neither', () => {
    const { result, setFieldValue } = render(editArgs([team([member('s1', 'SENIOR')])]))
    expect(result.current.selectedHrIds).toEqual([])
    expect(setFieldValue).toHaveBeenCalledWith('teamTelegramChannel', '')
  })

  it('ignores teams where the senior left or is not a SENIOR member', () => {
    const { result, setFieldValue } = render(
      editArgs([
        team([member('s1', 'SENIOR', '2026-01-01'), member('h1', 'HR')], 'left'),
        team([member('s1', 'HR'), member('h2', 'HR')], 'wrongrole'),
      ]),
    )
    expect(result.current.selectedHrIds).toEqual([])
    expect(setFieldValue).toHaveBeenCalledTimes(1)
    expect(setFieldValue).toHaveBeenCalledWith('teamTelegramChannel', '')
  })

  it('picks the team of the edited senior, not another senior active team listed first', () => {
    const { result, setFieldValue } = render(
      editArgs([
        team([member('other', 'SENIOR'), member('hx', 'HR')], 'theirs'),
        team([member('s1', 'SENIOR'), member('h1', 'HR')], 'mine'),
      ]),
    )
    expect(result.current.selectedHrIds).toEqual(['h1'])
    expect(setFieldValue).toHaveBeenCalledWith('teamTelegramChannel', 'mine')
  })

  // #1559 follow-up: the dialog seeds from the team the API edit writes to (`seniorEditTeamId` in
  // apps/api/src/users/team-lookup.util.ts): a regular team before a drop team, then a live team
  // before an archived one, then the lowest team id. List order must not matter.
  const regular = team([member('s1', 'SENIOR'), member('hr', 'HR')], 'regular', { id: 't2' })
  const drop = team([member('s1', 'SENIOR'), member('hd', 'HR')], 'drop', {
    id: 't1',
    type: 'DROP',
  })
  const archived = team([member('s1', 'SENIOR'), member('ha', 'HR')], 'archived', {
    id: 't0',
    archivedAt: '2026-01-01T00:00:00.000Z',
  })

  it.each([
    ['drop listed first', [drop, regular]],
    ['regular listed first', [regular, drop]],
  ])('seeds from the regular team, not the drop team (%s)', (_label, teams) => {
    const { result, setFieldValue } = render(editArgs(teams))
    expect(result.current.selectedHrIds).toEqual(['hr'])
    expect(setFieldValue).toHaveBeenCalledWith('teamTelegramChannel', 'regular')
  })

  it.each([
    ['archived listed first', [archived, regular]],
    ['live listed first', [regular, archived]],
  ])('seeds from the live regular team before an archived one (%s)', (_label, teams) => {
    const { result, setFieldValue } = render(editArgs(teams))
    expect(result.current.selectedHrIds).toEqual(['hr'])
    expect(setFieldValue).toHaveBeenCalledWith('teamTelegramChannel', 'regular')
  })

  it('an archived regular team still wins over a live drop team', () => {
    const { result } = render(editArgs([drop, archived]))
    expect(result.current.selectedHrIds).toEqual(['ha'])
  })

  it('a drop-team-only senior seeds from his drop team', () => {
    const { result, setFieldValue } = render(editArgs([drop]))
    expect(result.current.selectedHrIds).toEqual(['hd'])
    expect(setFieldValue).toHaveBeenCalledWith('teamTelegramChannel', 'drop')
  })

  it('two live regular teams: the lowest team id wins, whatever the list order', () => {
    const a = team([member('s1', 'SENIOR'), member('ha', 'HR')], 'a', { id: 'a' })
    const b = team([member('s1', 'SENIOR'), member('hb', 'HR')], 'b', { id: 'b' })
    expect(render(editArgs([b, a])).result.current.selectedHrIds).toEqual(['ha'])
    expect(render(editArgs([a, b])).result.current.selectedHrIds).toEqual(['ha'])
  })

  it('records the seeded team as the server snapshot (HRs + stored channel)', () => {
    const { result } = render(editArgs([drop, regular]))
    expect(result.current.seededTeamRef.current).toEqual({
      hrIds: ['hr'],
      telegramChannel: 'regular',
    })
  })

  it('snapshot is empty for a senior without a team, null until the teams load', () => {
    expect(render(editArgs([])).result.current.seededTeamRef.current).toEqual({
      hrIds: [],
      telegramChannel: null,
    })
    expect(render(editArgs(undefined)).result.current.seededTeamRef.current).toBeNull()
  })

  it('edit-from-team seeding needs isEdit: create mode with a SENIOR editingUser uses create defaults', () => {
    const { result, setFieldValue } = render(
      createArgs({
        editingUser: senior,
        allTeams: [team([member('s1', 'SENIOR'), member('h1', 'HR')], 'chan')],
        hrUsers: [user({ id: 'h2' })],
      }),
    )
    expect(result.current.selectedHrIds).toEqual(['h2'])
    expect(setFieldValue).not.toHaveBeenCalled()
  })

  it('clears previous selection when the team disappears', () => {
    const { result, rerender, setFieldValue } = render(
      editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])]),
    )
    expect(result.current.selectedHrIds).toEqual(['h1'])
    rerender(editArgs([team([member('other', 'SENIOR')])]))
    expect(result.current.selectedHrIds).toEqual([])
    expect(setFieldValue).toHaveBeenLastCalledWith('teamTelegramChannel', '')
  })

  // manager-role plan PR 2: only the edited user's own role seeds HRs; a MANAGER seeds none
  it('does nothing in edit mode for a MANAGER, even one listed as a senior member', () => {
    const a = render(
      editArgs([team([member('m1', 'SENIOR'), member('h1', 'HR')])], {
        editingUser: user({ id: 'm1', role: 'MANAGER' }),
      }),
    )
    expect(a.result.current.selectedHrIds).toEqual([])
    expect(a.setFieldValue).not.toHaveBeenCalled()
  })

  it('does nothing in edit mode for a non-SENIOR or while teams are loading', () => {
    const a = render(
      editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])], {
        editingUser: user({ id: 's1', role: 'JUNIOR' }),
      }),
    )
    expect(a.result.current.selectedHrIds).toEqual([])
    expect(a.setFieldValue).not.toHaveBeenCalled()
    const b = render(editArgs(undefined))
    expect(b.result.current.selectedHrIds).toEqual([])
    expect(b.setFieldValue).not.toHaveBeenCalled()
  })

  it('create: pre-selects the only HR, none when several or zero', () => {
    const one = render(createArgs({ hrUsers: [user({ id: 'h1' })] }))
    expect(one.result.current.selectedHrIds).toEqual(['h1'])
    expect(one.setFieldValue).not.toHaveBeenCalled()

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

describe('useTeamSelection handlers and refs', () => {
  it('handleHrChange updates ids and clears hrError only for a non-empty selection', () => {
    const { result } = render(createArgs())
    act(() => result.current.setHrError('err'))
    expect(result.current.hrError).toBe('err')
    act(() => result.current.handleHrChange([]))
    expect(result.current.hrError).toBe('err')
    act(() => result.current.handleHrChange(['h9']))
    expect(result.current.selectedHrIds).toEqual(['h9'])
    expect(result.current.hrError).toBeUndefined()
  })

  it('refs track the latest selection (seeded and user-changed)', () => {
    const { result } = render(editArgs([team([member('s1', 'SENIOR'), member('h1', 'HR')])]))
    expect(result.current.selectedHrIdsRef.current).toEqual(['h1'])
    act(() => {
      result.current.handleHrChange(['h7', 'h8'])
    })
    expect(result.current.selectedHrIdsRef.current).toEqual(['h7', 'h8'])
  })
})

// QA-M-1 (#1571): the channel UserDialog puts into both useForm's defaults and its reset.
describe('seededTeamChannel', () => {
  const withChannel = [team([member('s1', 'SENIOR')], 'chan_x')]

  it("an edited SENIOR gets his team's channel", () => {
    expect(seededTeamChannel(true, senior, withChannel)).toBe('chan_x')
  })

  it('create mode seeds nothing, even with a SENIOR user and loaded teams', () => {
    expect(seededTeamChannel(false, senior, withChannel)).toBe('')
  })

  it('a non-SENIOR edited user seeds nothing, even when a team lists him as SENIOR', () => {
    const junior = user({ id: 's1', role: 'JUNIOR' })
    expect(seededTeamChannel(true, junior, withChannel)).toBe('')
  })

  it('teams not loaded yet: empty', () => {
    expect(seededTeamChannel(true, senior, undefined)).toBe('')
  })

  it('a SENIOR with no team, or a team without a channel: empty', () => {
    expect(seededTeamChannel(true, senior, [team([member('other', 'SENIOR')], 'chan_x')])).toBe('')
    expect(seededTeamChannel(true, senior, [team([member('s1', 'SENIOR')])])).toBe('')
  })
})
