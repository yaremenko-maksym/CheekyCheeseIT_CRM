import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { loadCatalog } from '@/test/i18n'
import { AppShell } from '../AppShell'
import { ShellLoading } from '../ShellLoading'
import { installMatchMedia, renderInRouter, testUser } from './shell-test-utils'

vi.mock('@/hooks/use-pending-items', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-pending-items')>()),
  usePendingItems: () => ({ mine: [] }),
}))
vi.mock('@/hooks/use-active-team', () => ({
  useActiveTeam: () => ({ team: null, isTeamless: false, isLoading: false }),
}))
vi.mock('@/components/layout/notifications-bell', () => ({
  NotificationsBell: () => <button type="button">bell</button>,
}))

interface Geometry {
  chrome: string[]
  content: string
}

/** The class strings that decide where the chrome sits and where the content area starts. */
async function loadedGeometry(width: number): Promise<Geometry> {
  installMatchMedia(width)
  renderInRouter(
    (outlet) => (
      <AppShell user={testUser} onboardingComplete={false}>
        {outlet}
      </AppShell>
    ),
    { paths: ['/finance'], entries: ['/finance'] },
  )
  const content = (await screen.findByTestId('app-content')).className
  const chrome =
    width < 640
      ? [screen.getByRole('banner').className, screen.getByTestId('mobile-tab-bar').className]
      : width < 1024
        ? [screen.getByRole('banner').className, screen.getByTestId('tablet-rail').className]
        : [screen.getByRole('banner').className, screen.getByTestId('desktop-sidebar').className]
  cleanup()
  return { chrome, content }
}

function loadingGeometry(width: number): Geometry {
  installMatchMedia(width)
  render(<ShellLoading />)
  const content = screen.getByTestId('loading-content').className
  const chrome =
    width < 640
      ? [
          screen.getByTestId('loading-top-bar').className,
          screen.getByTestId('loading-tab-bar').className,
        ]
      : width < 1024
        ? [
            screen.getByTestId('loading-top-bar').className,
            screen.getByTestId('loading-rail').className,
          ]
        : [
            screen.getByTestId('loading-top-bar').className,
            screen.getByTestId('loading-sidebar').className,
          ]
  cleanup()
  return { chrome, content }
}

beforeEach(async () => {
  localStorage.clear()
  await loadCatalog('uk')
})

// SPEC-L-3 / OD-4: the placeholder drawn while the session loads has the loaded shell's geometry on
// every device class, so nothing moves when the session resolves.
describe('ShellLoading', () => {
  it.each([375, 768, 1440])(
    'matches the loaded shell chrome and content offset at %i',
    async (w) => {
      const loaded = await loadedGeometry(w)
      const loading = loadingGeometry(w)
      expect(loading.chrome).toEqual(loaded.chrome)
      expect(loading.content).toEqual(loaded.content)
    },
  )

  // The shared classes themselves: the geometry both sides draw (shell-v2 §2 / foundation §4.2).
  it.each([
    [375, ['h-[calc(44px+var(--safe-top))]'], ['fixed', 'bottom-0', 'pb-[var(--safe-bottom)]']],
    [768, ['h-[calc(56px+var(--safe-top))]'], ['w-20', 'h-full', 'border-r']],
    [1440, ['h-[calc(56px+var(--safe-top))]'], ['w-[248px]', 'h-full', 'border-r']],
  ])('at %i the chrome sits at the v2 geometry', (w, bar, chrome) => {
    const { chrome: classes, content } = loadingGeometry(w)
    for (const token of bar) expect(classes[0]!.split(' ')).toContain(token)
    for (const token of chrome) expect(classes[1]!.split(' ')).toContain(token)
    expect(content.split(' ')).toEqual(
      expect.arrayContaining([
        'overflow-y-auto',
        'sm:pl-0',
        'pb-[calc(var(--mobile-tab-height)+16px+var(--safe-bottom))]',
        'sm:pb-[var(--safe-bottom)]',
      ]),
    )
  })

  it('the phone tab-bar row is 49 px high', () => {
    installMatchMedia(375)
    render(<ShellLoading />)
    expect(screen.getByTestId('loading-tab-row')).toHaveClass('h-[49px]')
  })

  it('keeps a collapsed desktop sidebar collapsed', async () => {
    localStorage.setItem('sidebar-collapsed', 'true')
    const loaded = await loadedGeometry(1440)
    const loading = loadingGeometry(1440)
    expect(loading.chrome[1]).toContain('w-16')
    expect(loading.chrome).toEqual(loaded.chrome)
  })

  // The placeholder rows stand where the loaded chrome's rows will be (5 phone tabs incl. «Ще»).
  it.each([
    [375, 'loading-tab', 5],
    [768, 'loading-rail-item', 6],
    [1440, 'loading-sidebar-item', 8],
  ])('at %i draws the chrome rows (%s × %i)', (w, id, n) => {
    installMatchMedia(w)
    render(<ShellLoading />)
    expect(screen.getAllByTestId(id)).toHaveLength(n)
  })

  // the loaded shell pins its banners under the bar too, so they do not move either
  it.each([375, 768, 1440])('at %i pins a banner right under the top bar', (w) => {
    installMatchMedia(w)
    render(<ShellLoading banners={<p>banner</p>} />)
    const banner = screen.getByText('banner')
    const follows = Node.DOCUMENT_POSITION_FOLLOWING
    expect(screen.getByTestId('loading-top-bar').compareDocumentPosition(banner)).toBe(follows)
    expect(banner.compareDocumentPosition(screen.getByTestId('loading-content'))).toBe(follows)
  })

  it('draws no v1 chrome', () => {
    installMatchMedia(1440)
    render(<ShellLoading />)
    expect(screen.getByTestId('loading-sidebar')).not.toHaveClass('w-52')
    expect(screen.queryByRole('banner')).toBeNull()
  })
})
