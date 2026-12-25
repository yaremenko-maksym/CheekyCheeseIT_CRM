/* Node access: the lines of a row have no role or label of their own. */
/* eslint-disable testing-library/no-node-access */
import type { ReactNode } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

// Radix AvatarImage renders nothing until the image loads (never in jsdom).
vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AvatarImage: ({ src, alt }: { src: string; alt?: string }) => (
    <img data-testid="avatar-image" src={src} alt={alt} />
  ),
  AvatarFallback: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}))

import { MembersCard } from '../components/MembersCard'

type Member = TeamDto['members'][number]

function member(userId: string, role: string, extra: Record<string, unknown> = {}): Member {
  return {
    id: `m-${userId}`,
    userId,
    role,
    displayName: `Name ${userId}`,
    email: `${userId}@test.dev`,
    avatarUrl: null,
    telegram: null,
    phone: null,
    techStack: null,
    technicalRoles: [],
    ...extra,
  } as unknown as Member
}

function renderCard(
  members: Member[],
  opts: {
    viewerRole?: Role | undefined
    viewerId?: string | undefined
    canManage?: boolean | undefined
    onRemove?: () => void
  } = {},
) {
  const onRemove = opts.onRemove ?? vi.fn()
  render(
    <I18nTestProvider>
      <MembersCard
        members={members}
        viewerRole={'viewerRole' in opts ? opts.viewerRole : 'ADMIN'}
        viewerId={'viewerId' in opts ? opts.viewerId : 'admin1'}
        canManage={'canManage' in opts ? opts.canManage : true}
        onRemove={onRemove}
      />
    </I18nTestProvider>,
  )
  return onRemove
}

const row = (userId: string) => screen.getByTestId(`team-member-${userId}`)
const menus = () => screen.queryAllByRole('button', { name: /^Інші дії/ })

/** Whether the row of `userId` has a menu; its only action is the removal. */
function hasRemove(userId: string): boolean {
  return within(row(userId)).queryByRole('button', { name: `Інші дії: Name ${userId}` }) !== null
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('MembersCard rendering', () => {
  it('one row per member: the name, the role in words, the email', () => {
    renderCard([
      member('s1', 'JUNIOR', { avatarUrl: 'https://img.test/s1.png' }),
      member('h1', 'HR'),
      member('m1', 'MANAGER'),
    ])
    expect(screen.getByRole('heading', { name: 'Учасники' })).toBeTruthy()
    const lines = (id: string) =>
      [...row(id).querySelectorAll('span.block')].map((line) => line.textContent)
    expect(lines('s1').slice(1)).toEqual(['Джуніор', 's1@test.dev'])
    expect(lines('h1').slice(1)).toEqual(['HR', 'h1@test.dev'])
    expect(lines('m1').slice(1)).toEqual(['Менеджер', 'm1@test.dev'])
    expect(screen.getAllByTestId('member-name').map((name) => name.textContent)).toEqual([
      'Name s1',
      'Name h1',
      'Name m1',
    ])
    expect(screen.getByTestId('avatar-image').getAttribute('src')).toBe('https://img.test/s1.png')
    expect(screen.queryByText('Немає учасників')).toBeNull()
  })

  it.each([
    ['SENIOR', true],
    ['DROP', true],
    ['HR', false],
  ] as const)('%s, who has no way to the profile, writes from the row: %s', (viewerRole, link) => {
    renderCard([member('h1', 'HR')], { viewerRole })
    const address = screen.queryByRole('link', { name: 'h1@test.dev' })
    expect(address?.getAttribute('href')).toBe(link ? 'mailto:h1@test.dev' : undefined)
    expect(row('h1').textContent).toContain('h1@test.dev')
  })

  it('«Ви» stands on the row of the viewer alone', () => {
    renderCard([member('h1', 'HR'), member('h2', 'HR')], { viewerId: 'h2' })
    expect(within(row('h2')).getByTestId('member-you').textContent).toBe('Ви')
    expect(screen.getAllByTestId('member-you')).toHaveLength(1)
  })

  it('for a manager every row keeps the room of the actions, for a reader none does', () => {
    const roster = [member('s1', 'SENIOR'), member('d1', 'DROP')]
    renderCard(roster)
    expect(screen.getAllByTestId('member-actions')).toHaveLength(2)
    cleanup()
    renderCard(roster, { canManage: false })
    expect(screen.queryByTestId('member-actions')).toBeNull()
  })

  it('recomputes the last-HR guard when the roster changes', () => {
    const { rerender } = render(
      <I18nTestProvider>
        <MembersCard
          members={[member('h1', 'HR'), member('h2', 'HR')]}
          viewerRole="ADMIN"
          viewerId="admin1"
          canManage
          onRemove={vi.fn()}
        />
      </I18nTestProvider>,
    )
    expect(hasRemove('h1')).toBe(true)
    rerender(
      <I18nTestProvider>
        <MembersCard
          members={[member('h1', 'HR')]}
          viewerRole="ADMIN"
          viewerId="admin1"
          canManage
          onRemove={vi.fn()}
        />
      </I18nTestProvider>,
    )
    expect(hasRemove('h1')).toBe(false)
  })

  it('passes the viewer role to profile links', () => {
    renderCard([member('h1', 'HR')], { viewerRole: 'DROP' })
    for (const link of screen.getAllByTestId('profile-link')) {
      expect(link.getAttribute('data-viewer')).toBe('DROP')
    }
  })

  it('falls back to JUNIOR viewer for profile links when the viewer role is undefined', () => {
    renderCard([member('h1', 'HR')], { viewerRole: undefined })
    for (const link of screen.getAllByTestId('profile-link')) {
      expect(link.getAttribute('data-viewer')).toBe('JUNIOR')
    }
  })
})

describe('MembersCard visibleMembers filter (RBAC)', () => {
  const roster = () => [member('s1', 'SENIOR'), member('j1', 'JUNIOR'), member('h1', 'HR')]

  it.each(['JUNIOR', 'SENIOR'] as const)('%s viewer does not see JUNIOR members', (role) => {
    renderCard(roster(), { viewerRole: role, canManage: false })
    expect(screen.queryByText('Name j1')).toBeNull()
    expect(screen.getByText('Name s1')).toBeTruthy()
    expect(screen.getByText('Name h1')).toBeTruthy()
  })

  it.each(['ADMIN', 'HR', 'DROP', undefined] as const)(
    '%s viewer sees every member including JUNIORs',
    (role) => {
      renderCard(roster(), { viewerRole: role, canManage: false })
      expect(screen.getByText('Name j1')).toBeTruthy()
      expect(screen.getByText('Name s1')).toBeTruthy()
      expect(screen.getByText('Name h1')).toBeTruthy()
    },
  )

  it('shows the empty state when nothing is visible', () => {
    renderCard([member('j1', 'JUNIOR')], { viewerRole: 'SENIOR', canManage: false })
    expect(screen.getByText('Немає учасників')).toBeTruthy()
    expect(screen.queryByText('Name j1')).toBeNull()
  })

  it('shows the empty state for an empty roster', () => {
    renderCard([], { viewerRole: 'ADMIN' })
    expect(screen.getByText('Немає учасників')).toBeTruthy()
  })
})

describe('MembersCard removal matrix (canRemove)', () => {
  it('shows no remove button at all when canManage is false', () => {
    renderCard([member('h1', 'HR'), member('h2', 'HR')], { canManage: false })
    expect(menus()).toHaveLength(0)
  })

  it('shows no remove button when canManage is undefined', () => {
    renderCard([member('h1', 'HR'), member('h2', 'HR')], { canManage: undefined })
    expect(menus()).toHaveLength(0)
  })

  describe('ADMIN viewer', () => {
    it('can remove ADMIN/DROP/HR members when not last', () => {
      renderCard([
        member('a2', 'ADMIN'),
        member('d1', 'DROP'),
        member('h1', 'HR'),
        member('h2', 'HR'),
      ])
      for (const id of ['a2', 'd1', 'h1', 'h2']) expect(hasRemove(id)).toBe(true)
    })

    it('can never remove SENIOR or JUNIOR members', () => {
      renderCard([member('s1', 'SENIOR'), member('j1', 'JUNIOR'), member('d1', 'DROP')])
      expect(hasRemove('s1')).toBe(false)
      expect(hasRemove('j1')).toBe(false)
      expect(hasRemove('d1')).toBe(true)
    })

    it('cannot remove the last HR (exactly one)', () => {
      renderCard([member('h1', 'HR'), member('d1', 'DROP')])
      expect(hasRemove('h1')).toBe(false)
      expect(hasRemove('d1')).toBe(true)
    })
  })

  describe('non-ADMIN manager viewer', () => {
    it('can remove only themselves, not other members', () => {
      renderCard([member('h1', 'HR'), member('h2', 'HR'), member('d1', 'DROP')], {
        viewerRole: 'HR',
        viewerId: 'h1',
      })
      expect(hasRemove('h1')).toBe(true)
      expect(hasRemove('h2')).toBe(false)
      expect(hasRemove('d1')).toBe(false)
    })

    it('cannot remove themselves as the last HR', () => {
      renderCard([member('h1', 'HR'), member('d1', 'DROP')], {
        viewerRole: 'HR',
        viewerId: 'h1',
      })
      expect(hasRemove('h1')).toBe(false)
      expect(hasRemove('d1')).toBe(false)
    })

    it('cannot remove a SENIOR even when it is themselves', () => {
      renderCard([member('s1', 'SENIOR'), member('h1', 'HR')], {
        viewerRole: 'HR',
        viewerId: 's1',
      })
      expect(hasRemove('s1')).toBe(false)
    })

    it('cannot remove a JUNIOR even when it is themselves', () => {
      renderCard([member('x1', 'JUNIOR'), member('x2', 'HR')], {
        viewerRole: 'HR',
        viewerId: 'x1',
      })
      expect(hasRemove('x1')).toBe(false)
    })

    it('an undefined viewer id never matches a member as self', () => {
      renderCard([member('h1', 'HR'), member('h2', 'HR')], {
        viewerRole: 'HR',
        viewerId: undefined,
      })
      expect(menus()).toHaveLength(0)
    })
  })

  it('forwards only the member userId to onRemove, once', async () => {
    const onRemove = vi.fn()
    renderCard([member('d1', 'DROP'), member('d2', 'DROP')], { onRemove })
    const user = userEvent.setup()
    await user.click(within(row('d2')).getByRole('button'))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Виключити з команди'])
    await user.click(items[0]!)
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('d2')
  })
})
