/** A list that did not load is not an empty one: the bell says so and offers a retry. */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), Link: () => null }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/axios'
import { NotificationsBell } from '../notifications-bell'

const EMPTY = { data: { items: [], unreadCount: 0 } }

async function openBell(enabled?: boolean, retry = 0) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <NotificationsBell {...(enabled === undefined ? {} : { enabled })} />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  await userEvent.click(screen.getByTestId('notifications-bell-trigger'))
  return qc
}

beforeEach(async () => {
  await loadCatalog('uk')
})

afterEach(() => {
  onlineManager.setOnline(true)
})

it('a failed first load is an error, and the retry shows the answer', async () => {
  vi.mocked(api.get).mockRejectedValueOnce(new Error('Network Error')).mockResolvedValue(EMPTY)
  await openBell()

  expect(await screen.findByTestId('notifications-load-error')).toHaveTextContent(
    'Не вдалося завантажити сповіщення',
  )
  expect(screen.queryByTestId('notifications-empty')).toBeNull()

  await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }))
  expect(await screen.findByTestId('notifications-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('notifications-load-error')).toBeNull()
})

it('a first load that still runs is neither an error nor an empty list', async () => {
  vi.mocked(api.get).mockReturnValueOnce(new Promise(() => {}))
  await openBell()

  expect(screen.getByTestId('notifications-bell-dropdown')).toBeInTheDocument()
  expect(screen.queryByTestId('notifications-load-error')).toBeNull()
  expect(screen.queryByTestId('notifications-empty')).toBeNull()
})

it('a retry that fails again keeps the error and the focus', async () => {
  let fail!: () => void
  vi.mocked(api.get)
    .mockRejectedValueOnce(new Error('Network Error'))
    .mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(new Error('again')))))
  await openBell()
  await userEvent.click(await screen.findByRole('button', { name: 'Спробувати ще раз' }))

  expect(await screen.findByRole('button', { name: 'Завантаження…' })).toHaveFocus()
  expect(screen.getByTestId('notifications-load-error')).toBeInTheDocument()
  fail()
  expect(await screen.findByRole('button', { name: 'Спробувати ще раз' })).toHaveFocus()
})

it('a failed refresh keeps the answer that is already there', async () => {
  vi.mocked(api.get).mockResolvedValueOnce(EMPTY).mockRejectedValue(new Error('Network Error'))
  const qc = await openBell()
  expect(await screen.findByTestId('notifications-empty')).toBeInTheDocument()

  await act(() => qc.refetchQueries())
  await waitFor(() => expect(qc.getQueryCache().getAll()[0]?.state.status).toBe('error'))
  expect(screen.getByTestId('notifications-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('notifications-load-error')).toBeNull()
})

it('asks for the ten newest, and for nothing during the onboarding', async () => {
  vi.mocked(api.get).mockResolvedValue(EMPTY)
  await openBell()
  expect(await screen.findByTestId('notifications-empty')).toBeInTheDocument()
  expect(vi.mocked(api.get).mock.calls[0]?.[1]).toMatchObject({ params: { limit: '10' } })
  cleanup()

  vi.mocked(api.get).mockClear()
  await openBell(false)
  expect(api.get).not.toHaveBeenCalled()
})

it('opened offline before the first load, it is an error until the network is back', async () => {
  vi.mocked(api.get).mockClear().mockResolvedValue(EMPTY)
  onlineManager.setOnline(false)
  await openBell()

  expect(screen.getByTestId('notifications-load-error')).toBeInTheDocument()
  expect(screen.queryByTestId('notifications-empty')).toBeNull()
  expect(api.get).not.toHaveBeenCalled()

  act(() => onlineManager.setOnline(true))
  expect(await screen.findByTestId('notifications-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('notifications-load-error')).toBeNull()
})

it('a connection lost during the first load is an error until the network is back', async () => {
  let fail!: () => void
  vi.mocked(api.get)
    .mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(new Error('lost')))))
    .mockResolvedValue(EMPTY)
  const qc = await openBell(undefined, 1)
  expect(screen.queryByTestId('notifications-load-error')).toBeNull()

  act(() => onlineManager.setOnline(false))
  fail()
  expect(await screen.findByTestId('notifications-load-error')).toBeInTheDocument()
  expect(qc.getQueryCache().getAll()[0]?.state).toMatchObject({
    status: 'pending',
    fetchStatus: 'paused',
  })
  expect(screen.queryByTestId('notifications-empty')).toBeNull()

  act(() => onlineManager.setOnline(true))
  expect(await screen.findByTestId('notifications-empty')).toBeInTheDocument()
})

it('after a failed onboarding status the retry asks for the status, then the list loads', async () => {
  let answer!: () => void
  const askStatus = vi
    .fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error('Network Error'))
    .mockReturnValueOnce(new Promise((resolve) => (answer = () => resolve(true))))
  const askOther = vi.fn(() => Promise.resolve(true))
  function Shell() {
    const status = useQuery({ queryKey: ['onboarding-status'], queryFn: askStatus })
    useQuery({ queryKey: ['other'], queryFn: askOther })
    return <NotificationsBell enabled={status.data === true} />
  }
  vi.mocked(api.get).mockClear().mockResolvedValue(EMPTY)
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nTestProvider>
        <Shell />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(askStatus).toHaveBeenCalledTimes(1))
  await userEvent.click(screen.getByTestId('notifications-bell-trigger'))
  expect(screen.queryByTestId('notifications-empty')).toBeNull()

  await userEvent.click(await screen.findByRole('button', { name: 'Спробувати ще раз' }))
  expect(await screen.findByRole('button', { name: 'Завантаження…' })).toHaveFocus()
  expect(askStatus).toHaveBeenCalledTimes(2)
  expect(askOther).toHaveBeenCalledTimes(1)
  expect(api.get).not.toHaveBeenCalled()

  answer()
  expect(await screen.findByTestId('notifications-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('notifications-load-error')).toBeNull()
})
