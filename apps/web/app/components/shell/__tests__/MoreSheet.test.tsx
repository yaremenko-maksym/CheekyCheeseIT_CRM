import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { SessionUser } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { moreItemsFor, type NavItem } from '@/lib/nav-model'
import { MoreSheet } from '../MoreSheet'
import { renderInRouter, testUser } from './shell-test-utils'

const logout = vi.fn()
vi.mock('@/lib/use-logout', () => ({ useLogout: () => logout }))
// The sheet's contract with ResponsiveSheet and UserAvatar is the props it passes on.
vi.mock('@/components/ui/responsive-sheet', () => ({
  ResponsiveSheet: ({
    open,
    title,
    detents,
    children,
  }: {
    open: boolean
    title: string
    detents: string[]
    children: ReactNode
  }) =>
    open ? (
      <div role="dialog" aria-label={title} data-detents={detents.join(',')}>
        {children}
      </div>
    ) : null,
}))
vi.mock('@/components/users/UserAvatar', () => ({
  UserAvatar: ({ avatarDocumentId }: { avatarDocumentId: string | null }) => (
    <span data-testid="avatar" data-doc={String(avatarDocumentId)} />
  ),
}))

const items = moreItemsFor('ADMIN', { isTeamless: false })
const onOpenChange = vi.fn()

function renderSheet(
  opts: {
    user?: SessionUser
    avatarEnabled?: boolean
    items?: readonly NavItem[]
    badgeOf?: (item: NavItem) => number
  } = {},
) {
  const { user = testUser, avatarEnabled, badgeOf = () => 0 } = opts
  return renderInRouter(
    (outlet) => (
      <>
        <MoreSheet
          open
          onOpenChange={onOpenChange}
          user={user}
          items={opts.items ?? items}
          badgeOf={badgeOf}
          {...(avatarEnabled === undefined ? {} : { avatarEnabled })}
        />
        {outlet}
      </>
    ),
    { paths: items.map((i) => i.to), entries: ['/finance'] },
  )
}

beforeEach(async () => {
  onOpenChange.mockClear()
  logout.mockClear()
  await loadCatalog('uk')
})

describe('MoreSheet', () => {
  it('is a full-height sheet titled «Ще»', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog', { name: 'Ще' })
    expect(dialog).toHaveAttribute('data-detents', 'full')
  })

  it('picking a destination navigates and closes the sheet', async () => {
    const { router } = renderSheet()
    const dialog = await screen.findByRole('dialog', { name: 'Ще' })
    const target = items.find((i) => i.group !== null && i.to !== '/')!
    fireEvent.click(within(dialog).getByRole('link', { name: target.label.message ?? '' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => expect(router.state.location.pathname).toBe(target.to))
  })

  it('the profile row closes the sheet too', async () => {
    renderSheet()
    fireEvent.click(await screen.findByTestId('more-profile-row'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('renders no empty group', async () => {
    renderSheet({ items: items.filter((i) => i.group === null || i.group === 'money') })
    await screen.findByRole('dialog', { name: 'Ще' })
    expect(screen.queryByRole('region', { name: 'Система' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Система' })).toBeNull()
  })

  it('a badged row names and shows its count', async () => {
    renderSheet({ badgeOf: (i) => (i.id === 'pending' ? 4 : 0) })
    const row = await screen.findByRole('link', { name: 'Чекають рішення, 4 нові' })
    expect(within(row).getByText('4')).toBeInTheDocument()
  })

  it('sign-out calls logout', async () => {
    renderSheet()
    fireEvent.click(await screen.findByRole('button', { name: 'Вийти з акаунта' }))
    expect(logout).toHaveBeenCalled()
  })

  it('passes the avatar document by default, null when disabled or absent', async () => {
    const withDoc = { ...testUser, avatarDocumentId: 'doc-1' } as SessionUser
    const first = renderSheet({ user: withDoc })
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('doc-1')
    first.unmount()
    const second = renderSheet({ user: withDoc, avatarEnabled: false })
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('null')
    second.unmount()
    renderSheet()
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('null')
  })

  // OD-5 (DES-MED-2): bare 24 px icons as more-sheet-admin-375 draws them, no filled tile behind.
  it('draws every row icon bare, with no filled tile', async () => {
    renderSheet()
    const sheet = await screen.findByTestId('more-sheet')
    const rows = [
      ...within(sheet)
        .getAllByRole('link')
        .filter((row) => row.dataset['testid'] !== 'more-profile-row'),
      screen.getByRole('button', { name: 'Вийти з акаунта' }),
    ]
    expect(rows.length).toBe(items.filter((i) => i.group !== null).length + 1)
    for (const row of rows) {
      // eslint-disable-next-line testing-library/no-node-access -- the icon is the row's first child, an svg with no role
      const icon = row.firstElementChild
      expect(icon?.tagName.toLowerCase()).toBe('svg')
      expect(icon).toHaveClass('h-6', 'w-6')
    }
    // eslint-disable-next-line testing-library/no-node-access -- a tile is a styled span, it has no role
    expect(sheet.querySelectorAll('span.bg-accent')).toHaveLength(0)
  })

  it('insets the row dividers to the label, not the full width', async () => {
    renderSheet()
    const row = await screen.findByRole('link', { name: 'Команда' })
    // eslint-disable-next-line testing-library/no-node-access -- the divider is drawn on the list item, which has no role of its own here
    const li = row.parentElement
    expect(li?.className).not.toContain('[&+li>a]:border-t')
    expect(li).toHaveClass('[&+li]:before:left-[52px]')
  })
})
