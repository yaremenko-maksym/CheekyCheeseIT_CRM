import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { loadCatalog } from '@/test/i18n'
import type { DeviceClass } from '@/hooks/use-device-class'
import { TopBar, type TopBarSlots } from '../TopBar'
import { renderInRouter } from './shell-test-utils'

let standalone = false
vi.mock('@/hooks/use-standalone', () => ({ useStandalone: () => standalone }))
vi.mock('@/components/layout/notifications-bell', () => ({
  NotificationsBell: ({ enabled }: { enabled: boolean }) => (
    <button type="button" data-enabled={String(enabled)}>
      bell
    </button>
  ),
}))

const PATHS = [
  '/',
  '/finance',
  '/projects',
  '/projects/$projectId',
  '/admin',
  '/admin/tos',
  '/admin/tos/new',
  '/profile',
  '/elsewhere',
  '/elsewhere/$id',
  '/elsewhere/new',
]

function renderVariant(
  variant: DeviceClass,
  entries: string[],
  props: { slots?: TopBarSlots; bellEnabled?: boolean } = {},
) {
  return renderInRouter(
    (outlet) => (
      <>
        <TopBar variant={variant} {...props} />
        {outlet}
      </>
    ),
    { paths: PATHS, entries },
  )
}

const SLOTS: TopBarSlots = {
  uploads: <button type="button">uploads</button>,
  palette: <button type="button">palette</button>,
  shortcuts: <button type="button">shortcuts</button>,
  quickAdd: <button type="button">quick-add</button>,
}
const SLOT_NAMES = ['uploads', 'palette', 'shortcuts', 'quick-add']

// React reports a handler's exception as a window error event, not as a throw from click().
function clickCollectingErrors(el: HTMLElement): unknown[] {
  const errors: unknown[] = []
  const onError = (e: ErrorEvent) => {
    errors.push(e.error)
    e.preventDefault()
  }
  window.addEventListener('error', onError)
  fireEvent.click(el)
  window.removeEventListener('error', onError)
  return errors
}

function renderBar(entries: string[]) {
  return renderInRouter(
    (outlet) => (
      <>
        <TopBar variant="mobile" />
        {outlet}
      </>
    ),
    { paths: PATHS, entries },
  )
}

beforeEach(async () => {
  standalone = false
  await loadCatalog('uk')
})

describe('TopBar — standalone back button on a tab root shows only when there is history', () => {
  it('standalone + history → back button on a tab root', async () => {
    standalone = true
    renderBar(['/', '/finance'])
    await screen.findByText('/finance', { selector: 'p' })
    expect(screen.getByRole('button', { name: 'Назад' })).toBeInTheDocument()
  })

  it('standalone + history, on an admin page with a link back of its own → no back button', async () => {
    standalone = true
    renderVariant('tablet', ['/', '/admin/tos/new'])
    await screen.findByText('/admin/tos/new', { selector: 'p' })
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull()
  })

  it.each([
    ['a tab root of the admin', '/admin/tos', '/admin/tos'],
    ['a pushed page outside the menu', '/elsewhere/7', '/elsewhere/$id'],
  ])('standalone + history on a tablet, %s → back button', async (_name, address, route) => {
    standalone = true
    renderVariant('tablet', ['/', address])
    await screen.findByText(route, { selector: 'p' })
    expect(screen.getByRole('button', { name: 'Назад' })).toBeInTheDocument()
  })

  it('standalone without history → no back button', async () => {
    standalone = true
    renderBar(['/finance'])
    await screen.findByText('/finance', { selector: 'p' })
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull()
  })

  it('history in a browser tab (not standalone) → no back button', async () => {
    renderBar(['/', '/finance'])
    await screen.findByText('/finance', { selector: 'p' })
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull()
  })

  it('a pushed screen always has its back chevron, standalone or not, history or not', async () => {
    renderBar(['/projects/42'])
    await screen.findByText('/projects/$projectId', { selector: 'p' })
    expect(screen.getByRole('button', { name: 'Назад' })).toBeInTheDocument()
  })

  it('a page for a new thing is a pushed screen too', async () => {
    renderBar(['/elsewhere', '/elsewhere/new'])
    await screen.findByText('/elsewhere/new', { selector: 'p' })
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    expect(await screen.findByText('/elsewhere', { selector: 'p' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull()
  })

  it('titles the bar with the nav label of the route', async () => {
    renderBar(['/finance'])
    expect(await screen.findByTestId('topbar-title')).toHaveTextContent('Фінанси')
  })
})

describe('TopBar — variants, slots and back navigation', () => {
  // The bar geometry is per class: 44 px on the phone (iOS nav bar), 56 px on tablet and desktop.
  it('the phone bar is 44 px tall, the wide bar 56 px', async () => {
    const { unmount } = renderVariant('mobile', ['/finance'])
    expect(await screen.findByRole('banner')).toHaveClass('h-[calc(44px+var(--safe-top))]')
    unmount()
    renderVariant('tablet', ['/finance'])
    expect(await screen.findByRole('banner')).toHaveClass('h-[calc(56px+var(--safe-top))]')
  })

  it('desktop shows a breadcrumb: the group, then the current page', async () => {
    renderVariant('desktop', ['/finance'])
    const crumbs = await screen.findByRole('navigation', { name: 'Шлях' })
    const items = within(crumbs).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Гроші')
    expect(within(crumbs).getByText('Фінанси')).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByTestId('topbar-title')).toBeNull()
  })

  // iOS: the phone title is centred on the whole bar, not in the space the back button leaves.
  it('the phone title is centred on the bar; the wide title flows from the start', async () => {
    const { unmount } = renderVariant('mobile', ['/finance'])
    expect(await screen.findByTestId('topbar-title')).toHaveClass('absolute', 'justify-center')
    unmount()
    renderVariant('tablet', ['/finance'])
    expect(await screen.findByTestId('topbar-title')).not.toHaveClass('absolute')
  })

  it('desktop on a route without a group shows a plain title', async () => {
    renderVariant('desktop', ['/profile'])
    expect(await screen.findByTestId('topbar-title')).toHaveTextContent('Профіль')
    expect(screen.queryByRole('navigation', { name: 'Шлях' })).toBeNull()
  })

  it('tablet shows a plain title, never a breadcrumb', async () => {
    renderVariant('tablet', ['/finance'])
    expect(await screen.findByTestId('topbar-title')).toHaveTextContent('Фінанси')
    expect(screen.queryByRole('navigation', { name: 'Шлях' })).toBeNull()
  })

  it('a route outside the nav has an empty title', async () => {
    renderVariant('mobile', ['/elsewhere'])
    await screen.findByText('/elsewhere', { selector: 'p' })
    expect(screen.getByTestId('topbar-title')).toHaveTextContent(/^$/)
  })

  it('tablet mounts every slot', async () => {
    renderVariant('tablet', ['/finance'], { slots: SLOTS })
    for (const name of SLOT_NAMES) {
      expect(await screen.findByRole('button', { name })).toBeInTheDocument()
    }
  })

  // #1547: desktop mounts the palette in the sidebar; a second mount would bind ⌘K twice.
  it('desktop mounts every slot except the palette', async () => {
    renderVariant('desktop', ['/finance'], { slots: SLOTS })
    for (const name of SLOT_NAMES.filter((slot) => slot !== 'palette')) {
      expect(await screen.findByRole('button', { name })).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: 'palette' })).toBeNull()
  })

  it('mobile mounts no slot (they float above the tab bar instead)', async () => {
    renderVariant('mobile', ['/finance'], { slots: SLOTS })
    await screen.findByText('/finance', { selector: 'p' })
    for (const name of SLOT_NAMES) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })

  it('the bell is enabled by default and can be disabled', async () => {
    const { unmount } = renderVariant('mobile', ['/finance'])
    expect(await screen.findByRole('button', { name: 'bell' })).toHaveAttribute(
      'data-enabled',
      'true',
    )
    unmount()
    renderVariant('mobile', ['/finance'], { bellEnabled: false })
    expect(await screen.findByRole('button', { name: 'bell' })).toHaveAttribute(
      'data-enabled',
      'false',
    )
  })

  it('back with history goes back', async () => {
    standalone = true
    const { router } = renderVariant('mobile', ['/', '/finance'])
    fireEvent.click(await screen.findByRole('button', { name: 'Назад' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  })

  it.each([
    ['/projects/42', '/projects'],
    // A list of a section, not the root of the section.
    ['/admin/tos/new', '/admin/tos'],
  ])('back on a pushed screen without history goes up: %s', async (from, to) => {
    const { router } = renderVariant('mobile', [from])
    fireEvent.click(await screen.findByRole('button', { name: 'Назад' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(to))
  })

  it('back on a pushed screen outside the nav, without history, stays put', async () => {
    const { router } = renderVariant('mobile', ['/elsewhere/7'])
    const back = await screen.findByRole('button', { name: 'Назад' })
    expect(clickCollectingErrors(back)).toEqual([])
    expect(router.state.location.pathname).toBe('/elsewhere/7')
  })
})
