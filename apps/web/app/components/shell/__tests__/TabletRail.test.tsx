import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { SessionUser } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import userEvent from '@testing-library/user-event'
import { NAV_GROUPS, railItemsFor } from '@/lib/nav-model'
import { TabletRail } from '../TabletRail'
import { renderInRouter, testUser } from './shell-test-utils'
import { dropWrite, putWrite } from '@/lib/user-writes'

const CLOSED_WRITE = {
  id: 'w',
  kind: 'edit',
  state: 'failed',
  userId: 'u-1',
  name: 'Ірина',
  open: false,
  holdsValues: false,
} as const

let pendingMine: unknown[] = []
vi.mock('@/hooks/use-pending-items', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-pending-items')>()),
  usePendingItems: () => ({ mine: pendingMine }),
}))
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: false, isLoading: false }),
}))
const logout = vi.fn()
vi.mock('@/lib/use-logout', () => ({ useLogout: () => logout }))
// The rail's contract with the avatar is the document id it passes on (or null when disabled).
vi.mock('@/components/users/UserAvatar', () => ({
  UserAvatar: ({ avatarDocumentId }: { avatarDocumentId: string | null }) => (
    <span data-testid="avatar" data-doc={String(avatarDocumentId)} />
  ),
}))

const ROW_PX = 58
const rail = railItemsFor('ADMIN', { isTeamless: false })

// jsdom has no layout: the list height and the ResizeObserver are driven by the test.
let listHeight = 0
const observers: { cb: () => void; disconnect: ReturnType<typeof vi.fn> }[] = []

beforeEach(async () => {
  dropWrite('w')
  pendingMine = []
  listHeight = 0
  observers.length = 0
  logout.mockClear()
  Object.defineProperty(HTMLUListElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => listHeight,
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      disconnect = vi.fn()
      constructor(cb: () => void) {
        observers.push({ cb, disconnect: this.disconnect })
      }
      observe() {}
      unobserve() {}
    },
  )
  await loadCatalog('uk')
})

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLUListElement.prototype, 'clientHeight')
})

function renderRail(
  entry = '/finance',
  props: { user?: SessionUser; avatarEnabled?: boolean } = {},
) {
  const { user = testUser, avatarEnabled } = props
  return renderInRouter(
    (outlet) => (
      <>
        <TabletRail user={user} {...(avatarEnabled === undefined ? {} : { avatarEnabled })} />
        {outlet}
      </>
    ),
    {
      paths: rail.map((item) => item.to).concat('/profile'),
      page: (path) => <p>page {path}</p>,
      entries: [entry],
    },
  )
}

const railNav = () => screen.getByRole('navigation', { name: 'Основна навігація' })

describe('TabletRail', () => {
  it('shows every destination when the rail is not laid out (height 0), with no «Ще»', async () => {
    renderRail()
    await screen.findByTestId('tablet-rail')
    expect(within(railNav()).getAllByRole('link')).toHaveLength(rail.length)
    expect(screen.queryByTestId('rail-more')).toBeNull()
  })

  it('shows everything without «Ще» when the height fits every row exactly', async () => {
    listHeight = rail.length * ROW_PX
    renderRail()
    await screen.findByTestId('tablet-rail')
    expect(within(railNav()).getAllByRole('link')).toHaveLength(rail.length)
    expect(screen.queryByTestId('rail-more')).toBeNull()
  })

  it('on overflow keeps capacity-1 rows and moves the rest into «Ще»', async () => {
    listHeight = 4 * ROW_PX + 10
    renderRail()
    await screen.findByTestId('tablet-rail')
    const links = within(railNav()).getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual(rail.slice(0, 3).map((i) => i.to))
    const more = screen.getByTestId('rail-more')
    expect(more).toHaveAccessibleName('Ще')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(within(more).getByText('Ще')).toBeInTheDocument()
    // The row height is the unit the fit is computed in.
    expect(more).toHaveStyle({ height: `${ROW_PX}px` })
    expect(links[0]).toHaveStyle({ height: `${ROW_PX}px` })
  })

  it('a one-row rail shows only «Ще» (never a negative slice)', async () => {
    listHeight = ROW_PX
    renderRail()
    await screen.findByTestId('tablet-rail')
    expect(within(railNav()).queryAllByRole('link')).toHaveLength(0)
    expect(screen.getByTestId('rail-more')).toBeInTheDocument()
  })

  it('re-measures on resize and disconnects the observer on unmount', async () => {
    const { unmount } = renderRail()
    await screen.findByTestId('tablet-rail')
    expect(screen.queryByTestId('rail-more')).toBeNull()
    listHeight = 3 * ROW_PX
    act(() => observers.forEach((o) => o.cb()))
    expect(within(railNav()).getAllByRole('link')).toHaveLength(2)
    expect(screen.getByTestId('rail-more')).toBeInTheDocument()
    unmount()
    expect(observers.at(-1)?.disconnect).toHaveBeenCalled()
  })

  it('«Ще» opens a dialog with the hidden destinations; picking one navigates and closes it', async () => {
    listHeight = 4 * ROW_PX
    const { router } = renderRail()
    const more = await screen.findByTestId('rail-more')
    expect(more).not.toHaveClass('ring-2')
    fireEvent.click(more)
    const dialog = await screen.findByRole('dialog', { name: 'Ще' })
    expect(more).toHaveAttribute('aria-expanded', 'true')
    // The open state draws a ring on the trigger.
    expect(more).toHaveClass('ring-2')
    const hidden = rail.slice(3)
    const rows = within(dialog).getAllByRole('link')
    // Rows follow the sidebar groups (tablet-rail-more-768), not the rail order.
    const grouped = NAV_GROUPS.flatMap((g) => hidden.filter((i) => i.group === g.id))
    expect(rows.map((r) => r.getAttribute('href'))).toEqual(grouped.map((i) => i.to))
    const target = hidden.find((i) => i.to !== '/')!
    fireEvent.click(within(dialog).getByRole('link', { name: target.label.message ?? '' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(target.to))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('«Ще» is marked active only when the current route is one it hides', async () => {
    listHeight = 4 * ROW_PX
    const hiddenItem = rail.slice(3).find((i) => i.to !== '/')!
    renderRail(hiddenItem.to)
    const more = await screen.findByTestId('rail-more')
    // eslint-disable-next-line testing-library/no-node-access -- the active highlight is drawn on the icon box, which has no role or name
    expect(more.firstElementChild).toHaveClass('bg-accent', 'text-primary')
  })

  it('«Ще» is not active on a route the rail shows', async () => {
    listHeight = 4 * ROW_PX
    renderRail(rail[0]!.to)
    const more = await screen.findByTestId('rail-more')
    // eslint-disable-next-line testing-library/no-node-access -- the active highlight is drawn on the icon box, which has no role or name
    expect(more.firstElementChild).not.toHaveClass('bg-accent')
  })

  it('the exact «Дашборд» link is not active on another route, in the rail and in «Ще»', async () => {
    renderRail('/finance')
    await screen.findByTestId('tablet-rail')
    const dash = within(railNav()).getByRole('link', { name: 'Дашборд' })
    expect(dash).not.toHaveAttribute('aria-current')
    expect(within(railNav()).getByRole('link', { name: 'Фінанси' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('the exact «Дашборд» row in «Ще» is not active on another route', async () => {
    listHeight = 4 * ROW_PX
    expect(rail.slice(3).some((i) => i.to === '/')).toBe(true)
    renderRail('/finance')
    fireEvent.click(await screen.findByTestId('rail-more'))
    const dialog = await screen.findByRole('dialog', { name: 'Ще' })
    expect(within(dialog).getByRole('link', { name: 'Дашборд' })).not.toHaveAttribute(
      'aria-current',
    )
  })

  it('a visible pending item carries its badge in the name and on screen', async () => {
    pendingMine = [{ id: '1' }, { id: '2' }]
    renderRail()
    await screen.findByTestId('tablet-rail')
    const pending = within(railNav()).getByRole('link', { name: 'Чекають рішення, 2 нові' })
    expect(within(pending).getByText('2')).toBeInTheDocument()
  })

  it('a hidden pending item moves its badge onto «Ще» and into the dialog row', async () => {
    pendingMine = [{ id: '1' }, { id: '2' }, { id: '3' }]
    listHeight = 4 * ROW_PX
    renderRail()
    const more = await screen.findByTestId('rail-more')
    expect(more).toHaveAccessibleName('Ще, 3 нові')
    expect(within(more).queryByTestId('nav-attention-dot')).toBeNull()
    expect(within(more).getByText('3')).toBeInTheDocument()
    fireEvent.click(more)
    const dialog = await screen.findByRole('dialog', { name: 'Ще' })
    const row = within(dialog).getByRole('link', { name: /Чекають рішення/ })
    expect(within(row).getByText('3')).toBeInTheDocument()
  })

  const UNSETTLED = 'Користувачі: є невирішені повідомлення'

  it('an unsettled write of the Users screen marks its destination while its container is closed', async () => {
    putWrite(CLOSED_WRITE)
    renderRail()
    const link = await screen.findByRole('link', { name: UNSETTLED })
    expect(within(link).getByTestId('nav-attention-dot')).toBeInTheDocument()
    expect(screen.getAllByTestId('nav-attention-dot')).toHaveLength(1)
    act(() => putWrite({ ...CLOSED_WRITE, open: true }))
    expect(screen.queryByTestId('nav-attention-dot')).toBeNull()
  })

  it('a hidden Users destination moves its mark onto «Ще» and into the dialog row', async () => {
    listHeight = 2 * ROW_PX
    putWrite(CLOSED_WRITE)
    renderRail()
    const more = await screen.findByTestId('rail-more')
    expect(more).toHaveAccessibleName('Ще: є невирішені повідомлення')
    expect(within(more).getByTestId('nav-attention-dot')).toBeInTheDocument()
    fireEvent.click(more)
    const row = await screen.findByRole('link', { name: UNSETTLED })
    expect(within(row).getByTestId('nav-attention-dot')).toBeInTheDocument()
  })

  it('«Ще» without news has no mark, and a count takes the place of the dot', async () => {
    listHeight = 2 * ROW_PX
    renderRail()
    const more = await screen.findByTestId('rail-more')
    expect(within(more).queryByTestId('nav-attention-dot')).toBeNull()
    pendingMine = [{ id: '1' }, { id: '2' }]
    act(() => putWrite(CLOSED_WRITE))
    expect(more).toHaveAccessibleName('Ще, 2 нові: є невирішені повідомлення')
    expect(within(more).queryByTestId('nav-attention-dot')).toBeNull()
  })

  it('the avatar menu links to the profile and signs out', async () => {
    const { router } = renderRail()
    const trigger = await screen.findByRole('button', { name: 'Меню профілю' })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    const profile = await screen.findByTestId('header-user-menu-profile')
    expect(profile).toHaveAttribute('href', '/profile')
    fireEvent.click(profile)
    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Меню профілю' }), {
      button: 0,
      ctrlKey: false,
    })
    fireEvent.click(await screen.findByTestId('header-user-menu-logout'))
    expect(logout).toHaveBeenCalled()
  })

  it('passes the avatar document by default, null when disabled or absent', async () => {
    const withDoc = { ...testUser, avatarDocumentId: 'doc-1' } as SessionUser
    const first = renderRail('/finance', { user: withDoc })
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('doc-1')
    first.unmount()
    const second = renderRail('/finance', { user: withDoc, avatarEnabled: false })
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('null')
    second.unmount()
    renderRail('/finance', { user: testUser })
    expect((await screen.findByTestId('avatar')).dataset['doc']).toBe('null')
  })

  // OD-7 (DES-MED-1): one line at the default size, never «…»; the short label is the foundation's.
  it('labels every rail row on one line, with the short rail label and the full accessible name', async () => {
    renderRail()
    await screen.findByTestId('tablet-rail')
    const pending = within(railNav()).getByRole('link', { name: 'Чекають рішення' })
    expect(within(pending).getByText('Рішення')).toBeInTheDocument()
    const queue = within(railNav()).getByRole('link', { name: 'Черга зовнішніх вакансій' })
    expect(within(queue).getByText('Черга')).toBeInTheDocument()
    for (const link of within(railNav()).getAllByRole('link')) {
      // eslint-disable-next-line testing-library/no-node-access -- the label is the link's last span, it has no role
      const label = link.lastElementChild
      expect(label).toHaveClass('whitespace-nowrap')
      expect(label?.className).not.toMatch(/line-clamp|truncate/)
    }
  })

  it('shows the full name in a tooltip on a short-labelled row', async () => {
    const user = userEvent.setup()
    renderRail()
    await screen.findByTestId('tablet-rail')
    await user.hover(within(railNav()).getByRole('link', { name: 'Черга зовнішніх вакансій' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Черга зовнішніх вакансій')
  })

  it('draws no tooltip on a row whose label is already the full name', async () => {
    const user = userEvent.setup()
    renderRail()
    await screen.findByTestId('tablet-rail')
    const finance = within(railNav()).getByRole('link', { name: 'Фінанси' })
    await user.hover(finance)
    await user.tab()
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(finance).not.toHaveAttribute('data-state')
  })

  // R10-15 / R3-21 (QA-LOW-2, QA-MED-1): focus moves to the first row, and back to «Ще» on every exit.
  async function openMoreByKeyboard() {
    listHeight = 4 * ROW_PX
    const user = userEvent.setup()
    renderRail()
    const more = await screen.findByTestId('rail-more')
    more.focus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Ще' })
    return { user, more, dialog }
  }

  it('moves focus to the first row when «Ще» opens', async () => {
    const { dialog } = await openMoreByKeyboard()
    await waitFor(() => expect(within(dialog).getAllByRole('link')[0]).toHaveFocus())
  })

  it('returns focus to «Ще» on Esc', async () => {
    const { user, more } = await openMoreByKeyboard()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(more).toHaveFocus()
  })

  it('returns focus to «Ще» on ✕', async () => {
    const { user, more, dialog } = await openMoreByKeyboard()
    await user.click(within(dialog).getByRole('button', { name: 'Закрити' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(more).toHaveFocus()
  })

  it('returns focus to «Ще» on a press outside the dialog', async () => {
    const { user, more, dialog } = await openMoreByKeyboard()
    // The scrim is a sibling of the dialog in the portal, with no role of its own.
    // eslint-disable-next-line testing-library/no-node-access -- the scrim has no role or name
    const scrim = dialog.parentElement?.querySelector('.fixed.inset-0')
    expect(scrim).toBeTruthy()
    await user.click(scrim!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(more).toHaveFocus()
  })

  // DES-LOW-3: anchored beside the rail with the group overlines (tablet-rail-more-768).
  it('anchors the «Ще» dialog beside the rail and heads its rows with the groups', async () => {
    const { dialog } = await openMoreByKeyboard()
    expect(dialog).toHaveClass('left-24', 'bottom-6', 'translate-x-0', 'translate-y-0')
    expect(dialog).not.toHaveClass('left-[50%]')
    expect(dialog).not.toHaveClass('top-[50%]')
    const hidden = rail.slice(3)
    const groups = NAV_GROUPS.filter((g) => hidden.some((i) => i.group === g.id))
    const sections = within(dialog).getAllByRole('region')
    expect(sections.map((sec) => sec.getAttribute('aria-label'))).toEqual(
      groups.map((g) => g.label.message),
    )
    for (const [index, g] of groups.entries()) {
      const section = sections[index]!
      expect(within(section).getByText(g.label.message ?? '')).toBeInTheDocument()
      expect(
        within(section)
          .getAllByRole('link')
          .map((l) => l.getAttribute('href')),
      ).toEqual(hidden.filter((i) => i.group === g.id).map((i) => i.to))
    }
  })
})
