import type { ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role, TeamDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({
      children,
      to,
      ...rest
    }: { children?: ReactNode; to?: string } & Record<string, unknown>) => (
      <a href={to ?? '#'} {...rest}>
        {children}
      </a>
    ),
  }
})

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

vi.mock('../components/TeamUnarchiveHeaderButton', () => ({
  TeamUnarchiveHeaderButton: ({ teamId, isDropTeam }: { teamId: string; isDropTeam: boolean }) => (
    <button data-testid="unarchive-stub" data-team={teamId} data-drop={isDropTeam} />
  ),
}))

const formatDateSpy = vi.hoisted(() => vi.fn())
vi.mock('@crm/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@crm/shared')>()
  return {
    ...actual,
    formatDate: (...args: Parameters<typeof actual.formatDate>) => {
      formatDateSpy(...args)
      return actual.formatDate(...args)
    },
  }
})

import { TeamDetailHeader } from '../components/TeamDetailHeader'
import { canRotateSeniorOn } from '../constants'

type Member = TeamDto['members'][number]

function member(userId: string, role: string, displayName: string): Member {
  return { id: `m-${userId}`, userId, role, displayName } as unknown as Member
}

function makeTeam(extra: Record<string, unknown> = {}): TeamDto {
  return {
    id: 't1',
    name: 'Alpha Team',
    createdAt: '2026-03-05T10:00:00.000Z',
    archivedAt: null,
    ...extra,
  } as unknown as TeamDto
}

interface Opts {
  team?: TeamDto
  viewerRole?: Role | undefined
  isDropTeam?: boolean
  dropOwner?: Member | null
  activeSenior?: Member | null
  canManage?: boolean | undefined
  canRotateSenior?: boolean
}

function renderHeader(opts: Opts = {}) {
  const cb = {
    onRotateSenior: vi.fn(),
    onAddMember: vi.fn(),
    onEdit: vi.fn(),
    onArchive: vi.fn(),
  }
  render(
    <I18nTestProvider>
      <TeamDetailHeader
        team={opts.team ?? makeTeam()}
        viewerRole={'viewerRole' in opts ? opts.viewerRole : 'ADMIN'}
        isDropTeam={opts.isDropTeam ?? false}
        dropOwner={opts.dropOwner ?? null}
        activeSenior={opts.activeSenior ?? null}
        canManage={'canManage' in opts ? opts.canManage : true}
        canRotateSenior={opts.canRotateSenior ?? false}
        {...cb}
      />
    </I18nTestProvider>,
  )
  return cb
}

const q = (id: string) => screen.queryByTestId(id)

beforeEach(async () => {
  await loadCatalog('uk')
  formatDateSpy.mockClear()
})

describe('TeamDetailHeader action gates', () => {
  it('canManage on an active team shows add-member + edit and fires their callbacks', () => {
    const cb = renderHeader({ canManage: true, viewerRole: 'HR' })
    expect(screen.getByTestId('team-add-member-button').textContent).toBe('Додати учасника')
    expect(screen.getByTestId('team-edit-button').textContent).toBe('Редагувати')
    fireEvent.click(screen.getByTestId('team-add-member-button'))
    expect(cb.onAddMember).toHaveBeenCalledTimes(1)
    expect(cb.onEdit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('team-edit-button'))
    expect(cb.onEdit).toHaveBeenCalledTimes(1)
    expect(cb.onAddMember).toHaveBeenCalledTimes(1)
  })

  it('canManage false hides add-member and edit', () => {
    renderHeader({ canManage: false, viewerRole: 'HR' })
    expect(q('team-add-member-button')).toBeNull()
    expect(q('team-edit-button')).toBeNull()
  })

  it('canManage undefined hides add-member and edit', () => {
    renderHeader({ canManage: undefined, viewerRole: 'HR' })
    expect(q('team-add-member-button')).toBeNull()
    expect(q('team-edit-button')).toBeNull()
  })

  it('canManage on an archived team hides add-member and edit', () => {
    renderHeader({
      canManage: true,
      viewerRole: 'HR',
      team: makeTeam({ archivedAt: '2026-04-01T00:00:00.000Z' }),
    })
    expect(q('team-add-member-button')).toBeNull()
    expect(q('team-edit-button')).toBeNull()
  })

  it('canRotateSenior shows the rotate button and fires onRotateSenior', () => {
    const cb = renderHeader({ canRotateSenior: true, isDropTeam: true })
    fireEvent.click(screen.getByTestId('team-rotate-senior-button'))
    expect(cb.onRotateSenior).toHaveBeenCalledTimes(1)
  })

  it('canRotateSenior false hides the rotate button even for ADMIN canManage drop team', () => {
    renderHeader({ canRotateSenior: false, isDropTeam: true, canManage: true })
    expect(q('team-rotate-senior-button')).toBeNull()
  })

  // Role matrix aligned with the owner decision of 2026-12-23: the page computes the gate with
  // `canRotateSeniorOn`; an HR of the team keeps add member and edit, without rotate.
  it.each<[Role, boolean]>([
    ['ADMIN', true],
    ['MANAGER', true],
    ['HR', false],
  ])('%s viewing a live drop team they belong to: rotate button shown = %s', (role, shown) => {
    const team = makeTeam({ type: 'DROP', members: [member('v1', role, 'Viewer')] })
    renderHeader({
      team,
      viewerRole: role,
      isDropTeam: true,
      canManage: role !== 'MANAGER',
      canRotateSenior: canRotateSeniorOn({ id: 'v1', role }, team),
    })
    expect(q('team-rotate-senior-button') !== null).toBe(shown)
    expect(q('team-add-member-button') !== null).toBe(role !== 'MANAGER')
  })

  it('rotate button label: "Призначити сеньйора" without a senior, "Змінити сеньйора" with one', () => {
    renderHeader({ canRotateSenior: true, isDropTeam: true, activeSenior: null })
    expect(screen.getByTestId('team-rotate-senior-button').textContent).toBe('Призначити сеньйора')
  })

  it('rotate button label switches to "Змінити сеньйора" when a senior is active', () => {
    renderHeader({
      canRotateSenior: true,
      isDropTeam: true,
      activeSenior: member('s1', 'SENIOR', 'Sen One'),
    })
    expect(screen.getByTestId('team-rotate-senior-button').textContent).toBe('Змінити сеньйора')
  })

  // #1615 g3 (owner 2026-12-10): a MANAGER archives / unarchives his own team (the API scopes it).
  it.each<Role>(['ADMIN', 'MANAGER'])(
    '%s on an active team sees archive and it fires onArchive; no unarchive',
    (viewerRole) => {
      const cb = renderHeader({ viewerRole, activeSenior: member('s1', 'SENIOR', 'Senior One') })
      fireEvent.click(screen.getByTestId('team-archive-button'))
      expect(cb.onArchive).toHaveBeenCalledTimes(1)
      expect(q('unarchive-stub')).toBeNull()
    },
  )

  it.each<Role | undefined>(['HR', 'SENIOR', 'JUNIOR', 'DROP', undefined])(
    'viewer %s never sees archive or unarchive, even with canManage',
    (viewerRole) => {
      renderHeader({ viewerRole, canManage: true })
      expect(q('team-archive-button')).toBeNull()
      expect(q('unarchive-stub')).toBeNull()
    },
  )

  it.each<Role | undefined>(['HR', 'SENIOR', undefined])(
    'viewer %s never sees unarchive on an archived team',
    (viewerRole) => {
      renderHeader({
        viewerRole,
        team: makeTeam({ archivedAt: '2026-04-01T00:00:00.000Z' }),
        activeSenior: member('s1', 'SENIOR', 'Senior One'),
      })
      expect(q('unarchive-stub')).toBeNull()
      expect(q('team-archive-button')).toBeNull()
    },
  )

  it.each(['DROP', 'SENIOR'] as const)(
    'passes the type of an archived %s team to unarchive',
    (type) => {
      renderHeader({
        team: makeTeam({ type, archivedAt: '2026-04-01T00:00:00.000Z' }),
        isDropTeam: type === 'DROP',
        dropOwner: type === 'DROP' ? member('d1', 'DROP', 'Drop One') : null,
        activeSenior: type === 'SENIOR' ? member('s1', 'SENIOR', 'Senior One') : null,
      })
      expect(screen.getByTestId('unarchive-stub').getAttribute('data-drop')).toBe(
        String(type === 'DROP'),
      )
    },
  )

  it("no unarchive on an archived drop's team without an active drop: the API can only refuse it", () => {
    renderHeader({
      team: makeTeam({ type: 'DROP', archivedAt: '2026-04-01T00:00:00.000Z' }),
      isDropTeam: true,
    })
    expect(q('unarchive-stub')).toBeNull()
    expect(q('team-archive-button')).toBeNull()
  })

  it.each([
    ["a drop's team with a senior but without its drop", true],
    ["a senior's team without its senior", false],
  ])('no unarchive on %s', (_, isDropTeam) => {
    const other = isDropTeam ? member('s1', 'SENIOR', 'Senior One') : member('d1', 'DROP', 'Drop')
    renderHeader({
      team: makeTeam({ archivedAt: '2026-04-01T00:00:00.000Z' }),
      isDropTeam,
      ...(isDropTeam ? { activeSenior: other } : { dropOwner: other }),
    })
    expect(q('unarchive-stub')).toBeNull()
  })

  it.each<Role>(['ADMIN', 'MANAGER'])(
    '%s on an archived team sees unarchive bound to the team, not archive',
    (viewerRole) => {
      renderHeader({
        viewerRole,
        team: makeTeam({ archivedAt: '2026-04-01T00:00:00.000Z' }),
        activeSenior: member('s1', 'SENIOR', 'Senior One'),
      })
      expect(screen.getByTestId('unarchive-stub').getAttribute('data-team')).toBe('t1')
      expect(q('team-archive-button')).toBeNull()
    },
  )
})

describe('TeamDetailHeader back button', () => {
  it.each<Role>(['ADMIN', 'HR'])('is shown for %s and links to /team', (role) => {
    renderHeader({ viewerRole: role })
    expect(screen.getByTestId('back-button').getAttribute('href')).toBe('/team')
  })

  it.each<Role>(['SENIOR', 'JUNIOR', 'DROP'])('is hidden for %s', (role) => {
    renderHeader({ viewerRole: role })
    expect(q('back-button')).toBeNull()
  })

  it('is shown when the viewer role is unknown', () => {
    renderHeader({ viewerRole: undefined })
    expect(q('back-button')).not.toBeNull()
  })
})

describe('TeamDetailHeader title, badges, meta', () => {
  it('renders the team name, active badge and no drop/archived badge for a regular team', () => {
    renderHeader()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Alpha Team')
    expect(screen.getByText('Активна')).toBeTruthy()
    expect(q('team-drop-badge')).toBeNull()
    expect(q('team-archived-badge')).toBeNull()
  })

  it('shows the archived badge instead of the active badge for an archived team', () => {
    renderHeader({ team: makeTeam({ archivedAt: '2026-04-01T00:00:00.000Z' }) })
    expect(q('team-archived-badge')!.textContent).toBe('В архіві')
    expect(screen.queryByText('Активна')).toBeNull()
  })

  it('shows the drop badge only for a drop team', () => {
    renderHeader({ isDropTeam: true })
    expect(q('team-drop-badge')!.textContent).toBe('Команда дропа')
  })

  it('formats the creation date with the page locale in long form', () => {
    renderHeader()
    expect(formatDateSpy).toHaveBeenCalledWith('2026-03-05T10:00:00.000Z', 'uk', 'long')
    expect(screen.getByText(/^Створено /)).toBeTruthy()
  })
})

describe('TeamDetailHeader drop owner / senior line', () => {
  const owner = member('d1', 'DROP', 'Drop Owner')
  const senior = member('s1', 'SENIOR', 'Sen One')

  it('renders nothing for a non-drop team even if a drop owner is passed', () => {
    renderHeader({ isDropTeam: false, dropOwner: owner })
    expect(screen.queryByText('Drop Owner')).toBeNull()
    expect(screen.queryByText(/^Дроп:/)).toBeNull()
  })

  it('renders nothing for a drop team without a drop owner', () => {
    renderHeader({ isDropTeam: true, dropOwner: null, activeSenior: senior })
    expect(screen.queryByText(/^Дроп:/)).toBeNull()
    expect(screen.queryByText('Sen One')).toBeNull()
  })

  it('shows the drop owner and active senior links with the viewer role', () => {
    renderHeader({ isDropTeam: true, dropOwner: owner, activeSenior: senior, viewerRole: 'HR' })
    expect(screen.getByText(/^Дроп:/).textContent).toBe('Дроп: Drop Owner · Сеньйор: Sen One')
    const links = screen.getAllByTestId('profile-link')
    expect(links.map((l) => l.getAttribute('data-user'))).toEqual(['d1', 's1'])
    expect(links.map((l) => l.getAttribute('data-viewer'))).toEqual(['HR', 'HR'])
    expect(links.map((l) => l.textContent)).toEqual(['Drop Owner', 'Sen One'])
    expect(screen.queryByText('· Сеньйора не призначено')).toBeNull()
  })

  it('shows the "no senior" caption when the drop team has no active senior', () => {
    renderHeader({ isDropTeam: true, dropOwner: owner, activeSenior: null })
    expect(screen.getAllByTestId('profile-link')).toHaveLength(1)
    expect(screen.getByText('· Сеньйора не призначено')).toBeTruthy()
  })

  it('falls back to JUNIOR as the link viewer role when the viewer is unknown', () => {
    renderHeader({
      isDropTeam: true,
      dropOwner: owner,
      activeSenior: senior,
      viewerRole: undefined,
    })
    const links = screen.getAllByTestId('profile-link')
    expect(links.map((l) => l.getAttribute('data-viewer'))).toEqual(['JUNIOR', 'JUNIOR'])
  })
})
