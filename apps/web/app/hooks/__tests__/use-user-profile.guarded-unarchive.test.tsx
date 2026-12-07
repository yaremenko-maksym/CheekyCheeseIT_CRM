/**
 * `useGuardedUnarchive`: one restore per user for every control that offers it. The write and the
 * list refetch are both deferred here, so each phase of the guard is observable.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from '@/lib/axios'
import { useGuardedUnarchive } from '../use-user-profile'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function Control({ id, userId }: { id: string; userId: string }) {
  const restore = useGuardedUnarchive(userId)
  return (
    <button data-testid={id} aria-busy={restore.isPending} onClick={restore.mutate}>
      restore
    </button>
  )
}

/** The mounted Users list: an active `users-admin` query the restore has to wait for. */
function List({ fetchList }: { fetchList: () => Promise<string[]> }) {
  const { data } = useQuery({ queryKey: ['users-admin', { archived: 'true' }], queryFn: fetchList })
  return <p data-testid="list">{(data ?? []).join(',')}</p>
}

/** A mounted query that has nothing to do with the Users list. */
function Other({ fetchOther }: { fetchOther: () => Promise<string> }) {
  const { data } = useQuery({ queryKey: ['unrelated'], queryFn: fetchOther })
  return <p data-testid="other-query">{data}</p>
}

function setup(ui: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </I18nTestProvider>,
  )
  return { qc, ...view }
}

const post = api.post as ReturnType<typeof vi.fn>
/** Lets every started mutation reach its request. */
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)))
const busy = (id: string) => screen.getByTestId(id).getAttribute('aria-busy')

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

describe('useGuardedUnarchive', () => {
  it('shares one pending write between two controls of the same user and sends it once', async () => {
    const write = deferred<{ data: unknown }>()
    post.mockReturnValue(write.promise)
    setup(
      <>
        <Control id="desk" userId="u-1" />
        <Control id="sheet" userId="u-1" />
        <Control id="other" userId="u-2" />
      </>,
    )
    expect(busy('desk')).toBe('false')

    fireEvent.click(screen.getByTestId('desk'))
    await waitFor(() => expect(busy('sheet')).toBe('true'))
    expect(busy('desk')).toBe('true')
    // Another user's control is not held.
    expect(busy('other')).toBe('false')

    // The second control of the same user sends nothing while the first write is pending.
    fireEvent.click(screen.getByTestId('sheet'))
    fireEvent.click(screen.getByTestId('desk'))
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/users/u-1/unarchive')
    // Another user's restore is not held back by this one.
    fireEvent.click(screen.getByTestId('other'))
    await settle()
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenLastCalledWith('/users/u-2/unarchive')

    await act(async () => write.resolve({ data: {} }))
    await waitFor(() => expect(busy('desk')).toBe('false'))
    expect(busy('sheet')).toBe('false')
  })

  it('a control that mounts while the write is pending starts pending and cannot resend', async () => {
    const write = deferred<{ data: unknown }>()
    post.mockReturnValue(write.promise)
    const { rerender, qc } = setup(<Control id="row" userId="u-1" />)
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(busy('row')).toBe('true'))

    // The row is filtered out and back in: a new mount of the same user's control.
    const wrap = (ui: React.ReactNode) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
      </I18nTestProvider>
    )
    rerender(wrap(null))
    rerender(wrap(<Control id="row-again" userId="u-1" />))
    expect(busy('row-again')).toBe('true')
    fireEvent.click(screen.getByTestId('row-again'))
    await settle()
    expect(post).toHaveBeenCalledTimes(1)

    await act(async () => write.resolve({ data: {} }))
    await waitFor(() => expect(busy('row-again')).toBe('false'))
  })

  it('stays pending after the write succeeds until the Users list has refetched', async () => {
    const write = deferred<{ data: unknown }>()
    const refetch = deferred<string[]>()
    post.mockReturnValue(write.promise)
    const fetchList = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(['u-1'])
      .mockReturnValueOnce(refetch.promise)
    const fetchOther = vi.fn<() => Promise<string>>().mockResolvedValue('other')
    setup(
      <>
        <List fetchList={fetchList} />
        <Other fetchOther={fetchOther} />
        <Control id="row" userId="u-1" />
      </>,
    )
    await waitFor(() => expect(screen.getByTestId('list')).toHaveTextContent('u-1'))
    await waitFor(() => expect(screen.getByTestId('other-query')).toHaveTextContent('other'))

    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(busy('row')).toBe('true'))
    await act(async () => write.resolve({ data: {} }))
    // The write is done, the list still shows the user as archived: the control is still held.
    await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('list')).toHaveTextContent('u-1')
    expect(busy('row')).toBe('true')
    fireEvent.click(screen.getByTestId('row'))
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    // Only the Users list is refetched for the wait, not every query on the page.
    expect(fetchOther).toHaveBeenCalledTimes(1)

    await act(async () => refetch.resolve([]))
    await waitFor(() => expect(busy('row')).toBe('false'))
    expect(screen.getByTestId('list')).toHaveTextContent('')
  })

  it('releases the control when the write fails, so the restore can be tried again', async () => {
    post.mockRejectedValueOnce({}).mockResolvedValueOnce({ data: {} })
    setup(<Control id="row" userId="u-1" />)
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(busy('row')).toBe('false'))
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  })
})
