import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useContext, useState } from 'react'
import { loadCatalog } from '@/test/i18n'
import { moreItemsFor, tabItemsFor } from '@/lib/nav-model'
import { ROUTE_PENDING_DELAY } from '@/hooks/use-route-pending'
import { NotFound } from '@/components/not-found'
import { StateFrameContext } from '@/components/state-block'
import { AppShell } from '../AppShell'
import { installMatchMedia, renderInRouter, setViewport, testUser } from './shell-test-utils'

let pendingMine: unknown[] = []
vi.mock('@/hooks/use-pending-items', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-pending-items')>()),
  usePendingItems: () => ({ mine: pendingMine }),
}))
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: false, isLoading: false }),
}))
let standalone = false
vi.mock('@/hooks/use-standalone', () => ({ useStandalone: () => standalone }))
const swipeEnabled: boolean[] = []
vi.mock('../use-edge-swipe-back', () => ({
  useEdgeSwipeBack: (enabled: boolean) => {
    swipeEnabled.push(enabled)
  },
}))
vi.mock('@/components/layout/notifications-bell', () => ({
  NotificationsBell: () => <button type="button">bell</button>,
}))

function TypedPage() {
  const [value, setValue] = useState('')
  return (
    <label>
      Нотатка
      <input value={value} onChange={(e) => setValue(e.target.value)} />
    </label>
  )
}

function renderShell(width: number, entry = '/finance') {
  installMatchMedia(width)
  return renderInRouter(
    (outlet) => (
      <AppShell user={testUser} onboardingComplete={false}>
        {outlet}
      </AppShell>
    ),
    {
      paths: ['/', '/finance', '/users', '/stats', '/admin', '/pending', '/profile'],
      page: () => <TypedPage />,
      entries: [entry],
    },
  )
}

const originalMatchMedia = window.matchMedia

beforeEach(async () => {
  pendingMine = []
  standalone = false
  swipeEnabled.length = 0
  localStorage.clear()
  await loadCatalog('uk')
})

afterEach(() => {
  vi.useRealTimers()
  window.matchMedia = originalMatchMedia
})

describe('AppShell', () => {
  it('tells its page that it is inside the shell', async () => {
    const Probe = () => <p>{useContext(StateFrameContext) === 'shell' ? 'in shell' : 'outside'}</p>
    renderInRouter(
      () => (
        <>
          <Probe />
          <AppShell user={testUser} onboardingComplete={false}>
            <Probe />
          </AppShell>
        </>
      ),
      { paths: ['/finance'], entries: ['/finance'] },
    )
    expect(await screen.findByText('outside')).toBeInTheDocument()
    expect(screen.getByTestId('app-page')).toHaveTextContent('in shell')
  })

  it('the route content survives a class change', async () => {
    renderShell(375)
    const input = await screen.findByRole('textbox', { name: 'Нотатка' })
    fireEvent.change(input, { target: { value: 'half-typed' } })
    expect(screen.getByTestId('mobile-tab-bar')).toHaveAccessibleName('Основна навігація')

    act(() => setViewport(1024))

    expect(screen.queryByTestId('mobile-tab-bar')).toBeNull()
    expect(screen.getByTestId('desktop-sidebar')).toBeInTheDocument()
    // Same element, same state: the Outlet is outside every ByDevice branch.
    expect(screen.getByRole('textbox', { name: 'Нотатка' })).toBe(input)
    expect(input).toHaveValue('half-typed')
  })

  it('the content container takes programmatic focus but is no Tab stop', async () => {
    renderShell(375)
    await screen.findByRole('textbox', { name: 'Нотатка' })
    expect(screen.getByTestId('app-content')).toHaveAttribute('tabindex', '-1')
  })

  it('mounts one set of chrome per class', async () => {
    renderShell(768)
    await screen.findByTestId('tablet-rail')
    expect(screen.queryByTestId('mobile-tab-bar')).toBeNull()
    expect(screen.queryByTestId('desktop-sidebar')).toBeNull()
    expect(screen.getAllByRole('navigation', { name: 'Основна навігація' })).toHaveLength(1)
  })

  it('the phone tab bar shows the role tabs, and «Ще» carries the badge of what it hides', async () => {
    pendingMine = [{ id: '1' }, { id: '2' }, { id: '3' }]
    renderShell(375)
    const bar = await screen.findByTestId('mobile-tab-bar')
    const tabs = tabItemsFor('ADMIN', { isTeamless: false })
    expect(within(bar).getAllByRole('link')).toHaveLength(tabs.length)
    // /pending sits in «Ще» for ADMIN, so its count moves to «Ще».
    expect(within(bar).getByRole('button', { name: 'Ще, 3 нові' })).toBeInTheDocument()
  })

  it('«Ще» lists every destination the tabs do not hold, plus sign-out', async () => {
    renderShell(375)
    fireEvent.click(await screen.findByTestId('tab-more'))
    const sheet = await screen.findByTestId('more-sheet')
    const more = moreItemsFor('ADMIN', { isTeamless: false })
    expect(within(sheet).getAllByRole('link')).toHaveLength(more.length)
    expect(within(sheet).getByRole('button', { name: 'Вийти з акаунта' })).toBeInTheDocument()
  })

  // OD-1: name on line 1, role on line 2 (more-sheet-admin-375); no «·» in text or names.
  it('«Ще» profile row: name, then role, and no middle dot', async () => {
    renderShell(375)
    fireEvent.click(await screen.findByTestId('tab-more'))
    const sheet = await screen.findByTestId('more-sheet')
    const row = within(sheet).getByTestId('more-profile-row')
    const lines = within(row).getAllByText(/./, { selector: '[data-line]' })
    expect(lines.map((l) => l.textContent)).toEqual([testUser.displayName, 'Адміністратор'])
    expect(row).toHaveAccessibleName(`${testUser.displayName}, Адміністратор, Профіль`)
    expect(sheet.textContent).not.toContain('·')
    for (const el of [
      ...within(sheet).getAllByRole('link'),
      ...within(sheet).getAllByRole('button'),
    ]) {
      expect(el.getAttribute('aria-label') ?? '').not.toContain('·')
    }
  })

  // viewport-fit=cover + a translucent status bar: in an installed PWA the chrome draws under the
  // status bar, so the tablet and desktop chrome pad by --safe-top like the rail and the phone bar.
  it('tablet and desktop chrome inset by the top safe area', async () => {
    renderShell(768)
    await screen.findByTestId('tablet-rail')
    expect(screen.getByRole('banner')).toHaveClass('pt-[var(--safe-top)]')

    act(() => setViewport(1440))
    expect(screen.getByTestId('desktop-sidebar')).toHaveClass('pt-[var(--safe-top)]')
    expect(screen.getByRole('banner')).toHaveClass('pt-[var(--safe-top)]')
  })

  it.each([
    [true, 375, true],
    [true, 768, false],
    [false, 375, false],
  ])('edge swipe back: standalone=%s at %ipx → %s', async (isStandalone, width, expected) => {
    standalone = isStandalone
    renderShell(width)
    await screen.findByRole('main')
    expect(swipeEnabled.at(-1)).toBe(expected)
  })

  it('the desktop toggle collapses the sidebar and remembers it', async () => {
    renderShell(1440)
    fireEvent.click(await screen.findByRole('button', { name: 'Згорнути' }))
    expect(screen.getByRole('button', { name: 'Розгорнути' })).toBeInTheDocument()
    expect(localStorage.getItem('sidebar-collapsed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Розгорнути' }))
    expect(screen.getByRole('button', { name: 'Згорнути' })).toBeInTheDocument()
    expect(localStorage.getItem('sidebar-collapsed')).toBe('false')
  })

  it('the phone gets the phone top bar (44 px)', async () => {
    renderShell(375)
    expect(await screen.findByRole('banner')).toHaveClass('h-[calc(44px+var(--safe-top))]')
  })

  it('each class gets its own top bar: breadcrumb on desktop, a title on tablet', async () => {
    renderShell(1440)
    expect(await screen.findByRole('navigation', { name: 'Шлях' })).toBeInTheDocument()
    act(() => setViewport(768))
    expect(screen.queryByRole('navigation', { name: 'Шлях' })).toBeNull()
    expect(screen.getByTestId('topbar-title')).toHaveTextContent('Фінанси')
  })

  // A scrollbar appearing on a long page must not shift the content sideways.
  it('the content container reserves a stable scrollbar gutter', async () => {
    renderShell(1440)
    expect(await screen.findByRole('main')).toHaveAttribute(
      'style',
      expect.stringContaining('scrollbar-gutter: stable'),
    )
  })

  it('re-tapping the active phone tab scrolls the shell content to the top', async () => {
    renderShell(375)
    const main = await screen.findByRole('main')
    const scrollTo = vi.fn()
    main.scrollTo = scrollTo
    fireEvent.click(
      within(screen.getByTestId('mobile-tab-bar')).getByRole('link', { name: 'Фінанси' }),
    )
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  })
})

describe('AppShell route pending', () => {
  function renderNavigating(gate?: Promise<void>) {
    installMatchMedia(375)
    return renderInRouter(
      (outlet) => (
        <AppShell user={testUser} onboardingComplete={false}>
          {outlet}
        </AppShell>
      ),
      {
        paths: ['/users', '/stats'],
        entries: ['/users'],
        beforeLoad: (path) => (path === '/stats' ? gate : undefined),
      },
    )
  }

  it('a slow navigation shows the page skeleton instead of the previous page', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { router } = renderNavigating(gate)
    await screen.findByText('/users')

    act(() => {
      void router.navigate({ to: '/stats' })
    })

    expect(await screen.findByTestId('route-pending-skeleton', {}, { timeout: 1000 })).toBeVisible()
    expect(screen.getByTestId('app-page')).not.toBeVisible()
    expect(screen.getByTestId('app-content')).toHaveAttribute('aria-busy', 'true')

    act(() => release())

    // The skeleton holds its minimum time, then the new page replaces it.
    await waitFor(() => expect(screen.queryByTestId('route-pending-skeleton')).toBeNull())
    expect(screen.getByText('/stats')).toBeVisible()
    expect(screen.queryByText('/users')).toBeNull()
    expect(screen.getByTestId('app-content')).not.toHaveAttribute('aria-busy')
  })

  it('a page state that loads behind the skeleton takes the focus once it is shown', async () => {
    // A browser gives no focus to what is hidden; happy-dom does.
    const focus = HTMLElement.prototype.focus
    const onHidden = vi.fn()
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, o) {
      const page = screen.queryByTestId('app-page')
      if (page?.hidden && page.contains(this)) onHidden()
      else focus.call(this, o)
    })
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    installMatchMedia(1280)
    const { router } = renderInRouter(
      (outlet) => (
        <AppShell user={testUser} onboardingComplete={false}>
          {outlet}
        </AppShell>
      ),
      {
        paths: ['/users', '/stats'],
        page: (path) => (path === '/stats' ? <NotFound /> : <p>{path}</p>),
        entries: ['/users'],
        beforeLoad: (path) => (path === '/stats' ? gate : undefined),
      },
    )
    await screen.findByText('/users')
    act(() => {
      void router.navigate({ to: '/stats' })
    })
    await screen.findByTestId('route-pending-skeleton', {}, { timeout: 1000 })
    act(() => release())

    const title = await screen.findByRole('heading', { level: 1, name: 'Сторінку не знайдено' })
    await waitFor(() => expect(title).toHaveFocus())
    expect(screen.queryByTestId('route-pending-skeleton')).toBeNull()
    expect(onHidden).not.toHaveBeenCalled()
    vi.mocked(HTMLElement.prototype.focus).mockRestore()
  })

  it('a fast navigation never shows the skeleton', async () => {
    vi.useFakeTimers()
    const { router } = renderNavigating()
    await vi.waitFor(() => expect(screen.getByText('/users')).toBeVisible())
    const seen = vi.fn()
    // Judge what the records ADDED, not the DOM at delivery: a skeleton mounted and removed inside
    // one timer advance is gone by the time the callback runs.
    const addedSkeleton = (records: MutationRecord[]) =>
      records.some((r) =>
        Array.from(r.addedNodes).some(
          (n) =>
            n instanceof Element &&
            (n.matches('[data-testid="route-pending-skeleton"]') ||
              // eslint-disable-next-line testing-library/no-node-access -- a mutation record's added node is detached from screen; only node access can inspect it
              n.querySelector('[data-testid="route-pending-skeleton"]') !== null),
        ),
      )
    const observer = new MutationObserver((records) => {
      if (addedSkeleton(records)) seen()
    })
    observer.observe(document.body, { childList: true, subtree: true })

    act(() => {
      void router.navigate({ to: '/stats' })
    })

    await vi.waitFor(() => expect(screen.getByText('/stats')).toBeVisible())
    // Well past the pending delay: a skeleton that was scheduled would be on screen by now.
    act(() => {
      vi.advanceTimersByTime(ROUTE_PENDING_DELAY * 3)
    })
    // Records still queued at disconnect are never delivered to the callback: read them first.
    if (addedSkeleton(observer.takeRecords())) seen()
    observer.disconnect()
    expect(seen).not.toHaveBeenCalled()
    expect(screen.queryByTestId('route-pending-skeleton')).toBeNull()
  })

  it('a slow search-only change keeps the current page instead of the skeleton', async () => {
    vi.useFakeTimers()
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let loads = 0
    installMatchMedia(375)
    const { router } = renderInRouter(
      (outlet) => (
        <AppShell user={testUser} onboardingComplete={false}>
          {outlet}
        </AppShell>
      ),
      {
        paths: ['/users'],
        entries: ['/users'],
        beforeLoad: () => (loads++ === 0 ? undefined : gate),
      },
    )
    await vi.waitFor(() => expect(screen.getByText('/users')).toBeVisible())

    act(() => {
      void router.navigate({ href: '/users?q=x' })
    })

    await vi.waitFor(() => expect(loads).toBe(2))
    // The search change is still pending; advance past the delay and check nothing replaced the page.
    act(() => {
      vi.advanceTimersByTime(ROUTE_PENDING_DELAY * 3)
    })
    expect(screen.queryByTestId('route-pending-skeleton')).toBeNull()
    expect(screen.getByText('/users')).toBeVisible()

    act(() => release())
    await vi.waitFor(() => expect(router.state.status).toBe('idle'))
    expect(screen.getByText('/users')).toBeVisible()
  })
})
