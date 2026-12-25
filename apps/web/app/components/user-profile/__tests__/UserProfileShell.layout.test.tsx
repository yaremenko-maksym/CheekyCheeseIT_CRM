/**
 * The page around the sections: which of them opens where on a phone and on a desktop, the states
 * of the load, and that a change of the width neither remounts a section nor asks again.
 */
import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { get, navigate, device, gate, sectionMounts, team } = vi.hoisted(() => ({
  gate: { isComplete: true, isError: false },
  team: { isTeamless: false },
  get: vi.fn(),
  navigate: vi.fn(),
  device: { now: 'desktop', set: (_next: string) => {} },
  sectionMounts: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search }: { children: ReactNode; to: string; search?: object }) => (
    <a href={to + (search ? JSON.stringify(search) : '')}>{children}</a>
  ),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => navigate,
}))
let viewer = { id: 'admin-1', role: 'ADMIN' }
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => gate,
}))
vi.mock('@/hooks/use-active-team', () => ({ useActiveTeam: () => team }))
vi.mock('@/components/users/RejoinTeamDialog', () => ({
  RejoinTeamDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>приєднання</button> : null,
}))
vi.mock('@/hooks/use-device-class', () => ({
  useDeviceClass: () => {
    const [now, setNow] = useState(device.now)
    device.set = setNow
    return now
  },
}))
vi.mock('@/lib/axios', () => ({ api: { get } }))
vi.mock('../tabs/OverviewTab', () => ({
  OverviewTab: ({ children, mode }: { children?: ReactNode; mode: string }) => (
    <div data-testid="overview" data-mode={mode}>
      {children}
    </div>
  ),
}))
vi.mock('../tabs/FinanceTab', () => ({
  FinanceTab: () => {
    useEffect(() => void sectionMounts(), [])
    return <div data-testid="finance" />
  },
}))
vi.mock('../admin-actions/AdminActionsMenu', () => ({
  AdminActionsMenu: () => <input data-testid="menu" />,
}))

import { UserProfileShell } from '../UserProfileShell'

const OLEH = {
  user: {
    id: 'u1',
    displayName: 'Олег Ткач',
    role: 'SENIOR',
    avatarDocumentId: null,
    avatarUrl: null,
  },
  permissions: { tabs: ['overview', 'finance', 'team'], actions: ['set-note'], fields: {} },
  data: {},
}
const failWith = (status: number) =>
  Object.assign(new Error('refused'), { isAxiosError: true, response: { status } })

const onTabChange = vi.fn()
function Page({ start = 'overview', mode = 'view' }: { start?: string; mode?: 'self' | 'view' }) {
  const [tab, setTab] = useState(start)
  onTabChange.mockImplementation(setTab)
  return <UserProfileShell mode={mode} userId="u1" tab={tab} onTabChange={onTabChange} />
}
const open = (start?: string, mode?: 'self' | 'view') =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page {...(start && { start })} {...(mode && { mode })} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
const sections = () => screen.findByRole('navigation', { name: 'Розділи профілю' })

beforeEach(async () => {
  vi.clearAllMocks()
  viewer = { id: 'admin-1', role: 'ADMIN' }
  device.now = 'desktop'
  gate.isComplete = true
  team.isTeamless = false
  get.mockResolvedValue({ data: OLEH })
  await loadCatalog('uk')
})
afterEach(() => onlineManager.setOnline(true))

it('on a phone, back from a section whose row is gone, the page stays up', async () => {
  device.now = 'mobile'
  open('finance')
  expect(await screen.findByTestId('finance')).toBeInTheDocument()
  const all = Reflect.get(HTMLElement.prototype, 'querySelector')
  const none = vi.spyOn(HTMLElement.prototype, 'querySelector').mockImplementation(function (
    this: HTMLElement,
    selector: string,
  ) {
    return selector.includes('data-section') ? null : all.call(this, selector)
  })
  act(() => void onTabChange('overview'))
  expect(await screen.findByTestId('overview')).toBeInTheDocument()
  expect(none).toHaveBeenCalledWith('[data-section="finance"]')
  none.mockRestore()
})

describe('at desktop', () => {
  it('another section leaves the focus on the pressed one; only code can focus the page', async () => {
    open()
    const list = within(await sections())
    act(() => list.getByRole('button', { name: 'Фінанси' }).focus())
    fireEvent.click(list.getByRole('button', { name: 'Фінанси' }))
    expect(await screen.findByTestId('finance')).toBeInTheDocument()
    expect(list.getByRole('button', { name: 'Фінанси' })).toHaveFocus()
    expect(screen.getByTestId('profile-page')).toHaveAttribute('tabindex', '-1')
  })

  it('lists every section beside the open one, which is marked', async () => {
    open()
    const list = await sections()
    expect(
      within(list)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['Огляд', 'Фінанси', 'Команда'])
    expect(within(list).getByRole('link', { name: 'Дошка співбесід' })).toHaveAttribute(
      'href',
      '/interviews{"seniorId":"u1"}',
    )
    expect(screen.queryByRole('heading', { name: 'Розділи' })).not.toBeInTheDocument()
    expect(screen.getByTestId('overview')).toHaveAttribute('data-mode', 'view')
    expect(screen.getByTestId('profile-identity')).not.toHaveClass('hidden')
    expect(screen.getByRole('button', { name: 'Огляд' })).toHaveAttribute('aria-current', 'page')
    for (const one of within(list).getAllByRole('button'))
      expect(one).toHaveClass('min-h-10', 'pointer-coarse:min-h-11', 'focus-visible:ring-2')
    expect(screen.getByTestId('overview')).not.toContainElement(list)

    fireEvent.click(screen.getByRole('button', { name: 'Фінанси' }))
    expect(screen.getByRole('region', { name: 'Фінанси' })).toContainElement(
      screen.getByTestId('finance'),
    )
    expect(screen.getByRole('button', { name: 'Фінанси' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Огляд' })).not.toHaveAttribute('aria-current')
    expect(screen.getByTestId('profile-identity')).not.toHaveClass('hidden')
    // The person stays above every section.
    expect(screen.getByRole('heading', { level: 1, name: 'Олег Ткач' })).toBeInTheDocument()
  })

  it('a section the viewer does not get opens the first one he has', async () => {
    open('documents')
    expect(await screen.findByTestId('overview')).toBeInTheDocument()
  })
})

describe.each(['mobile', 'tablet'])('on a %s', (now) => {
  beforeEach(() => {
    device.now = now
  })

  it('the overview ends with the other sections; one opens as a page and leads back', async () => {
    open()
    const list = await sections()
    expect(screen.getByTestId('overview')).toContainElement(list)
    expect(within(list).getByRole('heading', { name: 'Розділи' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Огляд' })).not.toBeInTheDocument()
    expect(screen.getByTestId('profile-identity')).not.toHaveClass('hidden')
    for (const one of within(list).getAllByRole('button'))
      expect(one).toHaveClass('min-h-[52px]', 'cursor-pointer', 'focus-visible:ring-2')
    const page = screen.getByTestId('profile-page')
    // It takes the focus from code only: no ring around the whole page.
    expect(page).toHaveClass('outline-none')
    page.scrollTop = 400
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    expect(
      within(list)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['Фінанси', 'Команда'])

    fireEvent.click(within(list).getByRole('button', { name: 'Фінанси' }))
    const title = screen.getByRole('heading', { level: 1, name: 'Фінанси' })
    expect(title).toHaveFocus()
    expect(title).toHaveAttribute('tabindex', '-1')
    // The jump to the top is ours, not the browser's search for the focus.
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
    focus.mockRestore()
    expect(page.scrollTop).toBe(0)
    expect(screen.getByTestId('profile-identity')).toHaveClass('hidden')
    expect(screen.getByText('Олег Ткач', { selector: 'p' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Розділи профілю' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Огляд' }))
    expect(onTabChange).toHaveBeenLastCalledWith('overview')
    expect(screen.getByTestId('overview')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Фінанси' })).toBeNull()
    // DS-M-3: back to the row it was opened from, not to the page body.
    expect(screen.getByRole('button', { name: 'Фінанси' })).toHaveFocus()
  })
})

it('a section opened by its link takes neither the focus nor the scroll', async () => {
  device.now = 'mobile'
  open('finance')
  expect(await screen.findByRole('heading', { level: 1, name: 'Фінанси' })).not.toHaveFocus()
})

it('on a phone the list is there only when it has something to open', async () => {
  device.now = 'mobile'
  const only = (role: string) => ({
    data: {
      ...OLEH,
      user: { ...OLEH.user, role },
      permissions: { ...OLEH.permissions, tabs: ['overview'] },
    },
  })
  get.mockResolvedValue(only('JUNIOR'))
  const view = open()
  await screen.findByTestId('overview')
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  view.unmount()
  get.mockResolvedValue(only('SENIOR'))
  open()
  expect(within(await sections()).getByRole('link')).toHaveTextContent('Дошка співбесід')
})

describe('the own profile', () => {
  it('waits, and calls nothing failed, until the onboarding is known', () => {
    gate.isComplete = false
    open('overview', 'self')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })

  it('a SENIOR without a team is led to one', async () => {
    team.isTeamless = true
    open('overview', 'self')
    fireEvent.click(await screen.findByTestId('profile-rejoin-button'))
    fireEvent.click(screen.getByRole('button', { name: 'приєднання' }))
    expect(screen.queryByRole('button', { name: 'приєднання' })).not.toBeInTheDocument()
  })
})

it('a DROP refused after the load goes home', async () => {
  viewer = { id: 'drop-1', role: 'DROP' }
  get.mockRejectedValue(failWith(403))
  open()
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/', replace: true }))
})

it('a rotation keeps the open section and what stands in the menu, and asks nothing again', async () => {
  open('finance')
  await screen.findByTestId('finance')
  const menu = screen.getByTestId('menu')
  for (const next of ['mobile', 'tablet', 'desktop']) act(() => device.set(next))
  expect(screen.getByTestId('menu')).toBe(menu)
  expect(sectionMounts).toHaveBeenCalledTimes(1)
  expect(get).toHaveBeenCalledTimes(1)
})

describe('when there is no profile to show', () => {
  it('no access: says so, names nobody and leads home', async () => {
    get.mockRejectedValue(failWith(403))
    open()
    expect(await screen.findByRole('heading', { name: 'Немає доступу до профілю' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'На головну' })).toHaveAttribute('href', '/')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('not found: says so', async () => {
    get.mockRejectedValue(failWith(404))
    open()
    expect(await screen.findByRole('heading', { name: 'Профіль не знайдено' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Повторити' })).toBeNull()
  })

  it('a failure is not "not found": it offers one retry of the same request', async () => {
    get.mockRejectedValueOnce(failWith(500))
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити профіль')
    let answer!: (value: unknown) => void
    get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).not.toHaveAttribute('aria-busy')
    expect(retry).not.toHaveAttribute('aria-disabled')
    expect(retry).toHaveClass('h-11', 'aria-disabled:cursor-default')
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(retry)
    expect(get).toHaveBeenCalledTimes(2)
    answer({ data: OLEH })
    expect(await screen.findByRole('heading', { name: 'Олег Ткач' })).toBeInTheDocument()
  })

  it('a retry that fails too can be pressed again', async () => {
    get.mockRejectedValue(failWith(500))
    open()
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    fireEvent.click(retry)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
    fireEvent.click(retry)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3))
  })

  it('no connection: says that, not that the person is gone', async () => {
    onlineManager.setOnline(false)
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('Немає з’єднання')
    expect(get).not.toHaveBeenCalled()
  })
})

it('a connection lost over a shown profile keeps it readable, with a line that says so', async () => {
  open()
  await sections()
  expect(screen.queryByTestId('profile-offline')).toBeNull()
  act(() => onlineManager.setOnline(false))
  expect(screen.getByTestId('profile-offline')).toHaveTextContent('Немає з’єднання')
  expect(screen.getByTestId('overview')).toBeInTheDocument()
})

it('a slow load is announced once and drawn in the shape of the page', async () => {
  let answer!: (value: unknown) => void
  get.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  open()
  expect(await screen.findByRole('status', { name: 'Завантажуємо профіль' })).toContainElement(
    screen.getByTestId('profile-skeleton'),
  )
  // DS-L-2: the heights of a loaded record row, on a phone and from 640.
  const rows = screen.getAllByTestId('profile-skeleton-row')
  expect(rows).toHaveLength(7)
  for (const row of rows) {
    expect(row).toHaveClass('h-[67px]', 'first:h-[66px]', 'sm:h-[45px]', 'sm:first:h-[45px]')
  }
  // Once drawn it does not blink away.
  await act(async () => {
    answer({ data: OLEH })
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  expect(screen.getByTestId('profile-skeleton')).toBeInTheDocument()
  expect(await screen.findByTestId('overview')).toBeInTheDocument()
})
