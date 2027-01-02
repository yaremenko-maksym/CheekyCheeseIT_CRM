import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { SessionUser } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { moreItemsFor, tabItemsFor } from '@/lib/nav-model'
import { MobileTabBar } from '../MobileTabBar'
import { SHELL_CONTENT_ID } from '../shell-ids'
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
vi.mock('@/lib/use-logout', () => ({ useLogout: () => vi.fn() }))
vi.mock('@/components/ui/responsive-sheet', () => ({
  ResponsiveSheet: ({
    open,
    title,
    children,
  }: {
    open: boolean
    title: string
    children: ReactNode
  }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}))

const tabs = tabItemsFor('ADMIN', { isTeamless: false })
const more = moreItemsFor('ADMIN', { isTeamless: false })
const scrollTo = vi.fn()

function renderBar(entry: string, props: { quickAdd?: ReactNode; uploads?: ReactNode } = {}) {
  return renderInRouter(
    (outlet) => (
      <>
        <div
          id={SHELL_CONTENT_ID}
          ref={(el) => {
            if (el) el.scrollTo = scrollTo
          }}
        >
          {outlet}
        </div>
        <MobileTabBar user={testUser as SessionUser} {...props} />
      </>
    ),
    {
      paths: [...tabs, ...more].map((i): string => i.to).concat('/elsewhere'),
      page: (path) => <p>page {path}</p>,
      entries: [entry],
    },
  )
}

const bar = () => screen.getByTestId('mobile-tab-bar')

beforeEach(async () => {
  dropWrite('w')
  pendingMine = []
  scrollTo.mockClear()
  await loadCatalog('uk')
})

describe('MobileTabBar', () => {
  it('re-tapping the active tab scrolls the content to the top', async () => {
    renderBar(tabs[0]!.to)
    await screen.findByTestId('mobile-tab-bar')
    fireEvent.click(within(bar()).getAllByRole('link')[0]!)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  })

  it('tapping another tab navigates without scrolling', async () => {
    const { router } = renderBar(tabs[0]!.to)
    await screen.findByTestId('mobile-tab-bar')
    fireEvent.click(within(bar()).getAllByRole('link')[1]!)
    await waitFor(() => expect(router.state.location.pathname).toBe(tabs[1]!.to))
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('re-tapping the active tab with no content element mounted does not throw', async () => {
    renderInRouter(
      (outlet) => (
        <>
          {outlet}
          <MobileTabBar user={testUser} />
        </>
      ),
      { paths: tabs.map((i) => i.to), entries: [tabs[0]!.to] },
    )
    const link = within(await screen.findByTestId('mobile-tab-bar')).getAllByRole('link')[0]!
    // React reports a handler's exception as a window error event, not as a throw from click().
    const errors: unknown[] = []
    const onError = (e: ErrorEvent) => {
      errors.push(e.error)
      e.preventDefault()
    }
    window.addEventListener('error', onError)
    fireEvent.click(link)
    window.removeEventListener('error', onError)
    expect(errors).toEqual([])
  })

  it('tapping a tab from a route outside the nav just navigates', async () => {
    const { router } = renderBar('/elsewhere')
    await screen.findByTestId('mobile-tab-bar')
    fireEvent.click(within(bar()).getAllByRole('link')[0]!)
    await waitFor(() => expect(router.state.location.pathname).toBe(tabs[0]!.to))
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('«Ще» is named and labelled «Ще», and is the current page only on a route it holds', async () => {
    const hiddenRoute = more.find((i) => i.to !== '/' && i.group !== null)!.to
    const { unmount } = renderBar(hiddenRoute)
    const moreBtn = await screen.findByTestId('tab-more')
    expect(moreBtn).toHaveAccessibleName('Ще')
    expect(within(moreBtn).getByText('Ще')).toBeInTheDocument()
    expect(moreBtn).toHaveAttribute('aria-current', 'page')
    unmount()
    renderBar(tabs[0]!.to)
    expect(await screen.findByTestId('tab-more')).not.toHaveAttribute('aria-current')
  })

  it('an unsettled write of the Users screen marks its tab', async () => {
    putWrite(CLOSED_WRITE)
    renderBar(tabs[0]!.to)
    const tab = await screen.findByRole('link', { name: 'Користувачі: є невирішені повідомлення' })
    expect(within(tab).getByTestId('nav-attention-dot')).toBeInTheDocument()
    expect(screen.getAllByTestId('nav-attention-dot')).toHaveLength(1)
    // The visible label names the others.
    expect(screen.getAllByRole('link').filter((link) => link.hasAttribute('aria-label'))).toEqual([
      tab,
    ])
    // A count would be said too: «Користувачі, 2 нові: є невирішені повідомлення».
    expect(screen.getByTestId('tab-more')).toHaveAccessibleName('Ще')
  })

  it('a badged tab shows its count; «Ще» opens the sheet', async () => {
    pendingMine = [{ id: '1' }, { id: '2' }]
    renderBar(tabs[0]!.to)
    const moreBtn = await screen.findByTestId('tab-more')
    expect(within(moreBtn).getByText('2')).toBeInTheDocument()
    expect(moreBtn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(moreBtn)
    expect(await screen.findByRole('dialog', { name: 'Ще' })).toBeInTheDocument()
    expect(moreBtn).toHaveAttribute('aria-expanded', 'true')
  })

  it.each([
    ['quick-add', { quickAdd: <button type="button">quick-add</button> }],
    ['uploads', { uploads: <button type="button">uploads</button> }],
  ] as const)('mounts the floating %s slot above the bar', async (name, props) => {
    renderBar(tabs[0]!.to, props)
    expect(await screen.findByRole('button', { name })).toBeInTheDocument()
  })

  it('renders no floating layer when both slots are empty', async () => {
    renderBar(tabs[0]!.to)
    await screen.findByTestId('mobile-tab-bar')
    // eslint-disable-next-line testing-library/no-node-access -- the empty floating layer has no role or name
    expect(document.querySelector('.pointer-events-none.fixed')).toBeNull()
  })
})
