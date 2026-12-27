/* Node access: the lines of a row have no role or label of their own. */
/* eslint-disable testing-library/no-node-access */
import type { ReactNode } from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role, TeamDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/components/users/ProfileNameLink', () => ({
  ProfileNameLink: ({
    userId,
    viewerRole,
    className,
    children,
  }: {
    userId: string
    viewerRole: string
    className?: string
    children?: ReactNode
  }) => (
    <span
      data-testid="profile-link"
      data-user={userId}
      data-viewer={viewerRole}
      className={className}
    >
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
        removing={[]}
      />
    </I18nTestProvider>,
  )
  return onRemove
}

/** The card in its team, which takes a lost focus. The returned function shows another roster. */
function renderInTeam(members: Member[]) {
  const page = (now: Member[]) => (
    <I18nTestProvider>
      <div data-testid="team" data-focus-holder tabIndex={-1}>
        <MembersCard
          members={now}
          viewerRole="ADMIN"
          viewerId="admin1"
          canManage
          onRemove={vi.fn()}
          removing={[]}
        />
      </div>
    </I18nTestProvider>
  )
  const { rerender } = render(page(members))
  return (now: Member[]) => rerender(page(now))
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
    const show = renderInTeam([member('h1', 'HR'), member('h2', 'HR')])
    expect(hasRemove('h1')).toBe(true)
    show([member('h1', 'HR')])
    expect(hasRemove('h1')).toBe(false)
  })

  it('a row that opens a profile shows the focus, a closed one does not look like a link', () => {
    renderCard([member('h1', 'HR'), member('m1', 'MANAGER')], { viewerRole: 'HR' })
    const focus = 'focus-visible:ring-2'
    expect(within(row('h1')).getByTestId('profile-link')).toHaveClass(focus)
    expect(within(row('m1')).getByTestId('profile-link')).not.toHaveClass(focus)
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

describe('the facts of a member for those who cannot open a profile', () => {
  const full = {
    telegram: '@oksana_hr',
    phone: '+380501112233',
    techStack: ['React', 'Node'],
  }
  const hrefs = (id: string) =>
    within(row(id))
      .queryAllByRole('link')
      .map((link) => link.getAttribute('href'))

  it.each(['SENIOR', 'DROP'] as const)('%s: email, Telegram and phone are links', (viewerRole) => {
    renderCard([member('h1', 'HR', full)], { viewerRole })
    expect(hrefs('h1')).toEqual([
      'mailto:h1@test.dev',
      'https://t.me/oksana_hr',
      'tel:+380501112233',
    ])
    const telegram = within(row('h1')).getByRole('link', { name: '@oksana_hr' })
    expect(telegram).toHaveAttribute('target', '_blank')
    expect(telegram).toHaveAttribute('rel', 'noopener noreferrer')
    expect(within(row('h1')).getByTestId('member-stack').textContent).toBe('ReactNode')
  })

  it.each(['ADMIN', 'HR', 'MANAGER'] as const)(
    '%s, who can open the profile, sees the name, the role and the email alone',
    (viewerRole) => {
      renderCard([member('h1', 'HR', full)], { viewerRole })
      expect(hrefs('h1')).toEqual([])
      expect(screen.queryByTestId('member-stack')).toBeNull()
      expect(row('h1').textContent).not.toMatch(/oksana_hr|380501112233/)
      expect(row('h1').textContent).toContain('h1@test.dev')
    },
  )

  it.each(['HR', 'MANAGER'] as const)(
    '%s cannot open the profile of a MANAGER: the row has the facts and is no link',
    (viewerRole) => {
      renderCard([member('m1', 'MANAGER', full), member('h1', 'HR', full)], { viewerRole })
      expect(hrefs('m1')).toEqual([
        'mailto:m1@test.dev',
        'https://t.me/oksana_hr',
        'tel:+380501112233',
      ])
      expect(hrefs('h1')).toEqual([])
    },
  )

  it.each([
    ['a whole address', 'https://t.me/oksana_hr', '@oksana_hr', 'https://t.me/oksana_hr'],
    ['a bare name', 'oksana_hr', '@oksana_hr', 'https://t.me/oksana_hr'],
    ['what is no name', 'call me', '@call me', undefined],
  ])('Telegram as %s', (_, telegram, text, href) => {
    renderCard([member('h1', 'HR', { telegram })], { viewerRole: 'DROP' })
    const link = within(row('h1')).getByText(text).closest('a')
    expect(link?.getAttribute('href')).toBe(href)
  })

  it('what is not known has no line; a phone of the country code alone is not known', () => {
    renderCard([member('h1', 'HR', { phone: '+380', techStack: [] })], { viewerRole: 'SENIOR' })
    expect(hrefs('h1')).toEqual(['mailto:h1@test.dev'])
    expect(screen.queryByTestId('member-stack')).toBeNull()
  })

  it('a senior has up to 3 technical roles and «+N», never the stack', () => {
    const technicalRoles = ['FRONTEND', 'BACKEND', 'MOBILE', 'DEVOPS']
    renderCard([member('s1', 'SENIOR', { ...full, technicalRoles })], { viewerRole: 'DROP' })
    expect(screen.getAllByTestId(/^role-chip-/)).toHaveLength(3)
    expect(screen.getByTestId('role-chips-more').textContent).toBe('+1')
    expect(screen.queryByTestId('member-stack')).toBeNull()
  })

  it('a senior without technical roles has neither', () => {
    renderCard([member('s1', 'SENIOR', full)], { viewerRole: 'DROP' })
    expect(screen.queryByTestId('role-chips')).toBeNull()
    expect(screen.queryByTestId('member-stack')).toBeNull()
  })
})

describe('the focus when a row goes away', () => {
  const two = [member('d1', 'DROP'), member('d2', 'DROP')]
  const later = () => new Promise((done) => setTimeout(done, 80))

  it('the open menu of the row had it: the team takes it, and the page does not jump', async () => {
    const show = renderInTeam(two)
    await userEvent.setup().click(within(row('d2')).getByRole('button'))
    await screen.findByRole('menuitem')
    const team = screen.getByTestId('team')
    const focus = vi.spyOn(team, 'focus')
    show([two[0]!])
    await waitFor(() => expect(team).toHaveFocus())
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  })

  it('something else has it: it stays there', async () => {
    const show = renderInTeam(two)
    const button = within(row('d1')).getByRole('button')
    button.focus()
    show([two[0]!])
    await later()
    expect(button).toHaveFocus()
  })

  it('somebody comes and goes again: the team takes the focus then too', async () => {
    const show = renderInTeam(two)
    show([...two, member('d3', 'DROP')])
    await later()
    expect(document.body).toHaveFocus()
    show(two)
    await waitFor(() => expect(screen.getByTestId('team')).toHaveFocus())
  })

  it('nobody has left: a page that opens, or a new member, takes no focus', async () => {
    const show = renderInTeam(two)
    await later()
    expect(document.body).toHaveFocus()
    show([...two, member('d3', 'DROP')])
    await later()
    expect(document.body).toHaveFocus()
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
    expect(items.map((item) => item.textContent)).toEqual(['Прибрати з команди'])
    await user.click(items[0]!)
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('d2')
  })
})
