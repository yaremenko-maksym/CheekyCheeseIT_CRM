import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import type { SessionUser } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { NavSidebar } from '../nav-sidebar'
import { renderInRouter, testUser } from '@/components/shell/__tests__/shell-test-utils'

let pendingMine: unknown[] = []
vi.mock('@/hooks/use-pending-items', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-pending-items')>()),
  usePendingItems: () => ({ mine: pendingMine }),
}))
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: false, isLoading: false }),
}))
let dialogOpen = false
vi.mock('@/hooks/use-any-dialog-open', () => ({ useAnyDialogOpen: () => dialogOpen }))
const logout = vi.fn()
vi.mock('@/lib/use-logout', () => ({ useLogout: () => logout }))
// The sidebar's contract with the avatar is the document id it passes on (or null when disabled).
vi.mock('@/components/users/UserAvatar', () => ({
  UserAvatar: ({ avatarDocumentId }: { avatarDocumentId: string | null }) => (
    <span data-testid="avatar" data-doc={String(avatarDocumentId)} />
  ),
}))

const asRole = (role: SessionUser['role']): SessionUser => ({ ...testUser, role })

function renderSidebar(
  opts: { user?: SessionUser; collapsed?: boolean; avatarEnabled?: boolean } = {},
) {
  const { user = testUser, collapsed = false, avatarEnabled } = opts
  return renderInRouter(
    (outlet) => (
      <>
        <NavSidebar
          user={user}
          collapsed={collapsed}
          onToggle={() => {}}
          {...(avatarEnabled === undefined ? {} : { avatarEnabled })}
        />
        {outlet}
      </>
    ),
    { paths: ['/finance', '/profile'], entries: ['/finance'] },
  )
}

beforeEach(async () => {
  pendingMine = []
  dialogOpen = false
  logout.mockClear()
  await loadCatalog('uk')
})

describe('NavSidebar (shell v2)', () => {
  it('shows the wordmark only when expanded', async () => {
    const { unmount } = renderSidebar()
    expect(await screen.findByText('Cheeky Cheese')).toBeInTheDocument()
    unmount()
    renderSidebar({ collapsed: true })
    await screen.findByTestId('desktop-sidebar')
    expect(screen.queryByText('Cheeky Cheese')).toBeNull()
  })

  it('group headings stay for screen readers but are visually hidden when collapsed', async () => {
    const { unmount } = renderSidebar()
    const money = await screen.findByRole('region', { name: 'Гроші' })
    expect(within(money).getByRole('heading', { name: 'Гроші' })).not.toHaveClass('sr-only')
    unmount()
    renderSidebar({ collapsed: true })
    const collapsed = await screen.findByRole('region', { name: 'Гроші' })
    expect(within(collapsed).getByRole('heading', { name: 'Гроші' })).toHaveClass('sr-only')
  })

  it('a role with no item in a group gets no empty group', async () => {
    renderSidebar({ user: asRole('JUNIOR') })
    await screen.findByTestId('desktop-sidebar')
    expect(screen.queryByRole('region', { name: 'Система' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Система' })).toBeNull()
  })

  it.each([
    ['JUNIOR', 'junior-nav'],
    ['DROP', 'drop-nav'],
  ] as const)('%s nav set carries the %s test id', async (role, id) => {
    renderSidebar({ user: asRole(role) })
    await screen.findByTestId('desktop-sidebar')
    expect(screen.getByTestId(id)).toBeInTheDocument()
    expect(screen.queryByTestId(id === 'junior-nav' ? 'drop-nav' : 'junior-nav')).toBeNull()
  })

  it('other roles carry neither role test id', async () => {
    renderSidebar({ user: asRole('ADMIN') })
    await screen.findByTestId('desktop-sidebar')
    expect(screen.queryByTestId('junior-nav')).toBeNull()
    expect(screen.queryByTestId('drop-nav')).toBeNull()
  })

  it('the collapsed profile link is named by the user and role; expanded shows them as text', async () => {
    const { unmount } = renderSidebar({ collapsed: true })
    expect(
      await screen.findByRole('link', { name: `${testUser.displayName}, Адміністратор` }),
    ).toHaveAttribute('href', '/profile')
    unmount()
    renderSidebar()
    const link = await screen.findByRole('link', { name: `${testUser.displayName} Адміністратор` })
    expect(link).not.toHaveAttribute('aria-label')
  })

  it('a badged item names its count; the collapsed badge sits on the icon corner', async () => {
    pendingMine = [{ id: '1' }, { id: '2' }, { id: '3' }]
    renderSidebar({ collapsed: true })
    const pending = await screen.findByRole('link', { name: 'Чекають рішення, 3' })
    expect(within(pending).getByTestId('nav-pending-badge')).toHaveClass('absolute')
  })

  it('the profile menu opens by name and signs out', async () => {
    renderSidebar()
    const trigger = await screen.findByRole('button', { name: 'Меню профілю' })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByTestId('header-user-menu-logout'))
    expect(logout).toHaveBeenCalled()
  })

  it('the collapse toggle shows a tooltip, but not while a dialog is open', async () => {
    const { unmount } = renderSidebar()
    const open = await screen.findByRole('button', { name: 'Згорнути' })
    act(() => open.focus())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Згорнути')
    unmount()
    dialogOpen = true
    renderSidebar()
    const toggle = await screen.findByRole('button', { name: 'Згорнути' })
    act(() => toggle.focus())
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('passes the avatar document by default, null when disabled or absent', async () => {
    const withDoc = { ...testUser, avatarDocumentId: 'doc-1' } as SessionUser
    const first = renderSidebar({ user: withDoc })
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('doc-1')
    first.unmount()
    const second = renderSidebar({ user: withDoc, avatarEnabled: false })
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('null')
    second.unmount()
    renderSidebar()
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('null')
  })
})
