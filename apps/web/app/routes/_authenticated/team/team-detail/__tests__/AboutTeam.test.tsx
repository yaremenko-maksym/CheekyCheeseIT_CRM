/** «Про команду»: the leads, the HRs, the status, the date (was the page header's test). */
import type { ReactNode } from 'react'
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role, TeamDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/components/users/ProfileNameLink', () => ({
  ProfileNameLink: ({
    userId,
    viewerRole,
    children,
  }: {
    userId: string
    viewerRole: string
    children?: ReactNode
  }) => (
    <span data-testid="profile-link" data-user={userId} data-viewer={viewerRole}>
      {children}
    </span>
  ),
}))

import { AboutTeam } from '../components/AboutTeam'

const LEFT = '2026-01-01T00:00:00.000Z'
const member = (userId: string, role: Role, leftAt: string | null = null) =>
  ({
    id: userId,
    userId,
    role,
    displayName: `Name ${userId}`,
    leftAt,
  }) as TeamDto['members'][number]

function show(more: Partial<TeamDto>, viewerRole?: Role, showNotes = true) {
  const team = {
    id: 't1',
    type: 'SENIOR',
    archivedAt: null,
    notes: null,
    createdAt: '2026-03-05T10:00:00.000Z',
    members: [],
    ...more,
  } as unknown as TeamDto
  render(
    <AboutTeam
      team={team}
      viewerRole={viewerRole}
      showNotes={showNotes}
      action={<button>act</button>}
    />,
    {
      wrapper: I18nTestProvider,
    },
  )
}
const value = (testId: string) => within(screen.getByTestId(testId)).getByRole('definition')
const links = () =>
  screen.queryAllByTestId('profile-link').map((l) => [l.dataset.user, l.dataset.viewer])

beforeEach(() => loadCatalog('uk'))

describe('AboutTeam', () => {
  it('a senior team: its senior, one HR under the other, the date; the action beside the title', () => {
    show(
      {
        members: [
          member('s1', 'SENIOR'),
          member('h1', 'HR'),
          member('h2', 'HR'),
          member('d1', 'DROP'),
        ],
      },
      'HR',
    )
    expect(value('team-lead-senior').textContent).toBe('Name s1')
    expect(screen.queryByTestId('team-lead-drop')).toBeNull()
    expect(links()).toEqual([
      ['s1', 'HR'],
      ['h1', 'HR'],
      ['h2', 'HR'],
    ])
    expect(screen.getByText('5 березня 2026 р.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'act' })).toBeTruthy()
  })

  it('a drop team: the drop, then the senior', () => {
    show({ type: 'DROP', members: [member('s1', 'SENIOR'), member('d1', 'DROP')] })
    expect(value('team-lead-drop').textContent).toBe('Name d1')
    // A viewer who is not known yet is taken for the one with the least access.
    expect(links()).toEqual([
      ['d1', 'JUNIOR'],
      ['s1', 'JUNIOR'],
    ])
  })

  it('says who is missing; whoever has left is missing', () => {
    show({ type: 'DROP', members: [member('s1', 'SENIOR', LEFT)] })
    expect(value('team-lead-drop').textContent).toBe('Дропа не призначено')
    expect(value('team-lead-senior').textContent).toBe('Сеньйора не призначено')
    expect(value('team-hrs').textContent).toBe('HR не призначено')
  })

  it.each([
    [null, 'Активна', false],
    [LEFT, 'В архіві', true],
  ])('archived at %s: «%s»', (archivedAt, text, badge) => {
    show({ archivedAt })
    expect(value('team-status').textContent).toBe(text)
    expect(screen.queryByTestId('team-archived-badge') !== null).toBe(badge)
  })

  it.each([
    [null, true, false],
    ['', true, false],
    ['Синк о 10:00', true, true],
    ['Синк о 10:00', false, false],
  ])('the notes %j, open to the viewer: %s, have a row: %s', (notes, open, shown) => {
    show({ notes }, undefined, open)
    expect(screen.queryByTestId('team-notes') !== null).toBe(shown)
  })
})
