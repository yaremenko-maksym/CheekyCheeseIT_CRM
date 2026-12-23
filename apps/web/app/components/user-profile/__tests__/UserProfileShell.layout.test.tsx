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

const { get, navigate, device, sectionMounts } = vi.hoisted(() => ({
  get: vi.fn(),
  navigate: vi.fn(),
  device: { now: 'desktop', set: (_next: string) => {} },
  sectionMounts: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => navigate,
}))
let viewer = { id: 'admin-1', role: 'ADMIN' }
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false }),
}))
vi.mock('@/hooks/use-active-team', () => ({ useActiveTeam: () => ({ isTeamless: false }) }))
vi.mock('@/hooks/use-device-class', () => ({
  useDeviceClass: () => {
    const [now, setNow] = useState(device.now)
    device.set = setNow
    return now
  },
}))
vi.mock('@/lib/axios', () => ({ api: { get } }))
vi.mock('../tabs/OverviewTab', () => ({
  OverviewTab: ({ children }: { children?: ReactNode }) => (
    <div data-testid="overview">{children}</div>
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

function Page({ start = 'overview' }: { start?: string }) {
  const [tab, setTab] = useState(start)
  return <UserProfileShell mode="view" userId="u1" tab={tab} onTabChange={setTab} />
}
const open = (start?: string) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page {...(start && { start })} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
const sections = () => screen.findByRole('navigation', { name: 'Розділи профілю' })

beforeEach(async () => {
  vi.clearAllMocks()
  viewer = { id: 'admin-1', role: 'ADMIN' }
  device.now = 'desktop'
  get.mockResolvedValue({ data: OLEH })
  await loadCatalog('uk')
})
afterEach(() => onlineManager.setOnline(true))

describe('at desktop', () => {
  it('lists every section beside the open one, which is marked', async () => {
    open()
    const list = await sections()
    expect(
      within(list)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['Огляд', 'Фінанси', 'Команда'])
    expect(within(list).getByRole('link', { name: 'Дошка співбесід' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Огляд' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('overview')).not.toContainElement(list)

    fireEvent.click(screen.getByRole('button', { name: 'Фінанси' }))
    expect(screen.getByRole('region', { name: 'Фінанси' })).toContainElement(
      screen.getByTestId('finance'),
    )
    expect(screen.getByRole('button', { name: 'Фінанси' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Огляд' })).not.toHaveAttribute('aria-current')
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
    expect(
      within(list)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['Фінанси', 'Команда'])

    fireEvent.click(within(list).getByRole('button', { name: 'Фінанси' }))
    const title = screen.getByRole('heading', { level: 1, name: 'Фінанси' })
    expect(title).toHaveFocus()
    expect(screen.getByText('Олег Ткач', { selector: 'p' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Розділи профілю' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Огляд' }))
    expect(screen.getByTestId('overview')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Фінанси' })).toBeNull()
  })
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
    expect(screen.queryByRole('button', { name: 'Спробувати ще раз' })).toBeNull()
  })

  it('a failure is not "not found": it offers one retry of the same request', async () => {
    get.mockRejectedValueOnce(failWith(500))
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити профіль')
    let answer!: (value: unknown) => void
    get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const retry = screen.getByRole('button', { name: 'Спробувати ще раз' })
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    fireEvent.click(retry)
    expect(get).toHaveBeenCalledTimes(2)
    answer({ data: OLEH })
    expect(await screen.findByRole('heading', { name: 'Олег Ткач' })).toBeInTheDocument()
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
  get.mockReturnValue(new Promise(() => {}))
  open()
  expect(await screen.findByRole('status', { name: 'Завантажуємо профіль' })).toContainElement(
    screen.getByTestId('profile-skeleton'),
  )
})
