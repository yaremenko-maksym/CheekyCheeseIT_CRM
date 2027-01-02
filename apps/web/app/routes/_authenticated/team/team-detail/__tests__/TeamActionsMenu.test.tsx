/** «Інші дії» of a team: the RBAC gates of the sensitive actions (was the page header's test). */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role, TeamDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const mutate = vi.hoisted(() => vi.fn())
const useUnarchiveEntity = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-archive', () => ({ useUnarchiveEntity }))

import { TeamActionsMenu } from '../components/TeamActionsMenu'
import { canRotateSeniorOn } from '../constants'

const ARCHIVED = '2026-04-01T00:00:00.000Z'
const member = (userId: string, role: Role, leftAt: string | null = null) =>
  ({ id: userId, userId, role, displayName: userId, leftAt }) as TeamDto['members'][number]
const senior = member('s1', 'SENIOR')
const drop = member('d1', 'DROP')
const team = (more: Partial<TeamDto> = {}) =>
  ({ id: 't1', type: 'SENIOR', archivedAt: null, members: [senior], ...more }) as TeamDto

const onRotateSenior = vi.fn()
const onArchive = vi.fn()

/** The test ids of what the menu offers; without a menu, none. */
async function offered(
  of: TeamDto,
  viewerRole: Role | undefined,
  canRotateSenior = false,
): Promise<(string | null)[]> {
  render(
    <I18nTestProvider>
      <TeamActionsMenu
        team={of}
        viewerRole={viewerRole}
        canRotateSenior={canRotateSenior}
        onRotateSenior={onRotateSenior}
        onArchive={onArchive}
      />
    </I18nTestProvider>,
  )
  const button = screen.queryByRole('button', { name: 'Інші дії' })
  if (!button) return []
  await userEvent.setup().click(button)
  return screen.getAllByRole('menuitem').map((item) => item.getAttribute('data-testid'))
}
const press = (testId: string) => userEvent.setup().click(screen.getByTestId(testId))

const ROTATE = 'team-rotate-senior-button'
const ARCHIVE = 'team-archive-button'
const RESTORE = 'team-unarchive-button'

beforeEach(async () => {
  vi.clearAllMocks()
  useUnarchiveEntity.mockReturnValue({ mutate, isPending: false })
  await loadCatalog('uk')
})

describe('rotate the senior', () => {
  // The page computes the gate with `canRotateSeniorOn` (owner decision of 2026-12-23).
  it.each<[Role, string[]]>([
    ['ADMIN', [ROTATE, ARCHIVE]],
    ['MANAGER', [ROTATE, ARCHIVE]],
    ['HR', []],
    ['SENIOR', []],
    ['DROP', []],
  ])('%s viewing a live drop team: %j', async (role, items) => {
    const of = team({ type: 'DROP', members: [drop, senior] })
    expect(await offered(of, role, canRotateSeniorOn({ id: 'v1', role }, of))).toEqual(items)
  })

  it('is told apart by the senior: change one, or assign one', async () => {
    await offered(team({ type: 'DROP', members: [drop, senior] }), 'ADMIN', true)
    expect(screen.getByTestId(ROTATE).textContent).toBe('Змінити сеньйора')
    await press(ROTATE)
    expect(onRotateSenior).toHaveBeenCalledOnce()
    expect(onArchive).not.toHaveBeenCalled()
  })

  it('a senior who has left is no senior', async () => {
    await offered(
      team({ type: 'DROP', members: [member('s1', 'SENIOR', ARCHIVED)] }),
      'ADMIN',
      true,
    )
    expect(screen.getByTestId(ROTATE).textContent).toBe('Призначити сеньйора')
  })
})

describe('archive and restore', () => {
  // #1615 g3 (owner 2026-12-10): a MANAGER archives / restores his own team (the API scopes it).
  it.each<Role>(['ADMIN', 'MANAGER'])('%s archives a live team', async (role) => {
    expect(await offered(team(), role)).toEqual([ARCHIVE])
    await press(ARCHIVE)
    expect(onArchive).toHaveBeenCalledOnce()
  })

  it.each<Role | undefined>(['HR', 'SENIOR', 'JUNIOR', 'DROP', undefined])(
    '%s has no menu, on a live and on an archived team',
    async (role) => {
      expect(await offered(team(), role)).toEqual([])
      expect(await offered(team({ archivedAt: ARCHIVED }), role)).toEqual([])
    },
  )

  it.each<[Role, 'SENIOR' | 'DROP']>([
    ['ADMIN', 'SENIOR'],
    ['ADMIN', 'DROP'],
    ['MANAGER', 'SENIOR'],
  ])('%s restores an archived %s team, bound to it', async (role, type) => {
    const of = team({ type, archivedAt: ARCHIVED, members: [type === 'DROP' ? drop : senior] })
    expect(await offered(of, role)).toEqual([RESTORE])
    expect(screen.getByTestId('team-actions')).not.toHaveAttribute('aria-busy')
    expect(useUnarchiveEntity).toHaveBeenCalledWith('team', 't1', type === 'DROP')
    expect(screen.getByTestId(RESTORE).textContent).toBe('Відновити з архіву')
    await press(RESTORE)
    expect(mutate).toHaveBeenCalledExactlyOnceWith({})
  })

  it.each([
    ["a drop's team without its drop", team({ type: 'DROP', members: [senior] })],
    ["a senior's team without its senior", team({ members: [drop] })],
    ['a senior who has left', team({ members: [member('s1', 'SENIOR', ARCHIVED)] })],
  ])('no restore on %s: the API can only refuse it', async (_, of) => {
    expect(await offered({ ...of, archivedAt: ARCHIVED }, 'ADMIN')).toEqual([])
  })

  it('while it restores the menu says busy and does not send again', async () => {
    useUnarchiveEntity.mockReturnValue({ mutate, isPending: true })
    await offered(team({ archivedAt: ARCHIVED }), 'ADMIN')
    expect(screen.getByTestId('team-actions').getAttribute('aria-busy')).toBe('true')
    await press(RESTORE)
    expect(mutate).not.toHaveBeenCalled()
  })
})
