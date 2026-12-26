/**
 * `useGuardedUnarchive`: one restore per user for every control that offers it. The write and the
 * list refetch are both deferred here, so each phase of the guard is observable.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { msg } from '@lingui/core/macro'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { api } from '@/lib/axios'
import { clearSnackbars, undoToast, useVisibleFeedback } from '@/lib/undo-toast'
import { dropWrite, findWrite } from '@/lib/user-writes'
import { said } from '@/test/feedback'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'
import { useGuardedUnarchive, useUnarchiveUser } from '../use-user-profile'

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
  const restore = useGuardedUnarchive(userId, { name: `Ім’я ${userId}` })
  return (
    <button data-testid={id} aria-busy={restore.isPending} onClick={restore.mutate}>
      restore
    </button>
  )
}

/** The mounted Users list: an active `users-admin` query the restore has to wait for. */
type Row = { id: string; archivedAt: string | null }
const archivedRow = (id: string): Row => ({ id, archivedAt: '2026-03-05T10:00:00.000Z' })
function List({
  fetchList,
  archived = 'true',
}: {
  fetchList: () => Promise<Row[]>
  archived?: 'true' | 'all'
}) {
  const { data } = useQuery({ queryKey: ['users-admin', { archived }], queryFn: fetchList })
  return (
    <p data-testid={`list-${archived}`}>
      {(data ?? []).map((row) => `${row.id}:${row.archivedAt ? 'archived' : 'active'}`).join(',')}
    </p>
  )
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

const REFUSED = { response: { status: 409, data: {} } }
const post = api.post as ReturnType<typeof vi.fn>
/** Lets every started mutation reach its request. */
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)))
const busy = (id: string) => screen.getByTestId(id).getAttribute('aria-busy')

beforeEach(async () => {
  for (const id of ['u-1', 'u-2']) dropWrite(`restore-${id}`)
  await loadCatalog('uk')
  vi.clearAllMocks()
  act(() => clearSnackbars())
})

function ProfileControl({ userId }: { userId: string }) {
  const restore = useUnarchiveUser(userId, 'HR')
  return (
    <button data-testid="profile" aria-busy={restore.isPending} onClick={() => restore.mutate()}>
      restore
    </button>
  )
}

// The profile menu's hook keeps the behaviour it has on main: pending for the write alone.
describe('useUnarchiveUser (profile menu)', () => {
  it('is no longer pending once the write is done, while a mounted Users list still refetches', async () => {
    const write = deferred<{ data: unknown }>()
    post.mockReturnValue(write.promise)
    const fetchList = vi
      .fn<() => Promise<Row[]>>()
      .mockResolvedValueOnce([archivedRow('u-1')])
      .mockReturnValue(new Promise<Row[]>(() => {}))
    setup(
      <>
        <List fetchList={fetchList} />
        <ProfileControl userId="u-1" />
      </>,
    )
    await waitFor(() => expect(screen.getByTestId('list-true')).toHaveTextContent('u-1'))
    fireEvent.click(screen.getByTestId('profile'))
    await waitFor(() => expect(busy('profile')).toBe('true'))
    await act(async () => write.resolve({ data: {} }))
    await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2))
    expect(busy('profile')).toBe('false')
    // The cached list is the server's to change: this hook does not rewrite it.
    expect(screen.getByTestId('list-true')).toHaveTextContent(/^u-1:archived$/)
  })
})

// Spec §2.9.1: the control may be gone with its row, so a failure waits above the list.
describe('a restore that did not go through', () => {
  const press = async () => {
    setup(<Control id="row" userId="u-1" />)
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(findWrite('restore-u-1')).toBeDefined())
    return findWrite('restore-u-1')
  }

  it.each([
    ['refused', REFUSED, 'failed'],
    ['no answer', new Error('Network Error'), 'unknown'],
  ])('%s', async (_, error, state) => {
    post.mockRejectedValue(error)
    expect(await press()).toMatchObject({
      kind: 'restore',
      state,
      userId: 'u-1',
      name: 'Ім’я u-1',
      open: false,
      holdsValues: false,
    })
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('offline it fails at once and is not sent after a reconnect (H-4)', async () => {
    onlineManager.setOnline(false)
    try {
      post.mockRejectedValue(new Error('Network Error'))
      expect(await press()).toMatchObject({ state: 'unknown' })
      onlineManager.setOnline(true)
      await settle()
      expect(post).toHaveBeenCalledTimes(1)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('is sent again from there, and a success ends it', async () => {
    post.mockRejectedValueOnce(REFUSED).mockResolvedValue({ data: {} })
    const write = await press()
    act(() => write?.onRetry?.())
    expect(findWrite('restore-u-1')).toBeUndefined()
    await waitFor(() => expect(said()).toEqual(['Користувача відновлено: Ім’я u-1']))
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('a success from any control ends a waiting failure', async () => {
    post.mockRejectedValueOnce(REFUSED).mockResolvedValue({ data: {} })
    await press()
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(findWrite('restore-u-1')).toBeUndefined())
  })

  it('leaves nothing for another account', async () => {
    const write = deferred<{ data: unknown }>()
    post.mockReturnValue(write.promise)
    setup(<Control id="row" userId="u-1" />)
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(post).toHaveBeenCalled())
    act(() => clearSnackbars())
    await act(async () => write.reject(REFUSED))
    await settle()
    expect(findWrite('restore-u-1')).toBeUndefined()
  })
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
    const refetch = deferred<Row[]>()
    post.mockReturnValue(write.promise)
    const fetchList = vi
      .fn<() => Promise<Row[]>>()
      .mockResolvedValueOnce([archivedRow('u-1'), archivedRow('u-2')])
      .mockReturnValueOnce(refetch.promise)
    const fetchOther = vi.fn<() => Promise<string>>().mockResolvedValue('other')
    setup(
      <>
        <List fetchList={fetchList} />
        <Other fetchOther={fetchOther} />
        <Control id="row" userId="u-1" />
      </>,
    )
    await waitFor(() => expect(screen.getByTestId('list-true')).toHaveTextContent('u-1'))
    await waitFor(() => expect(screen.getByTestId('other-query')).toHaveTextContent('other'))

    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(busy('row')).toBe('true'))
    await act(async () => write.resolve({ data: {} }))
    // The write is done and the list is being refetched: the control is still held.
    await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2))
    expect(busy('row')).toBe('true')
    fireEvent.click(screen.getByTestId('row'))
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    // Only the Users list is refetched for the wait, not every query on the page.
    expect(fetchOther).toHaveBeenCalledTimes(1)

    await act(async () => refetch.resolve([archivedRow('u-2')]))
    await waitFor(() => expect(busy('row')).toBe('false'))
    expect(screen.getByTestId('list-true')).toHaveTextContent(/^u-2:archived$/)
  })

  // SOL-U3-M-1: the server said the user is active, so the cached lists say it too, whatever
  // happens to the refetch.
  it('takes the restored status into the cached lists when the refetch fails', async () => {
    post.mockResolvedValue({ data: {} })
    const fetchArchive = vi
      .fn<() => Promise<Row[]>>()
      .mockResolvedValueOnce([archivedRow('u-1'), archivedRow('u-2')])
      .mockRejectedValue(new Error('offline'))
    const fetchAll = vi
      .fn<() => Promise<Row[]>>()
      .mockResolvedValueOnce([
        archivedRow('u-1'),
        archivedRow('u-2'),
        { id: 'u-3', archivedAt: null },
      ])
      .mockRejectedValue(new Error('offline'))
    const { qc } = setup(
      <>
        <List fetchList={fetchArchive} />
        <List fetchList={fetchAll} archived="all" />
        <Control id="row" userId="u-1" />
      </>,
    )
    await waitFor(() => expect(screen.getByTestId('list-true')).toHaveTextContent('u-1'))
    await waitFor(() => expect(screen.getByTestId('list-all')).toHaveTextContent('u-1'))
    // A Users list cached without a status filter, and a list of some other screen.
    qc.setQueryData(['users-admin'], [archivedRow('u-1')])
    qc.setQueryData(['somewhere-else'], [archivedRow('u-1')])

    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(fetchArchive).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(busy('row')).toBe('false'))
    // Gone from the archive, active under «Усі»; the other rows untouched.
    expect(screen.getByTestId('list-true')).toHaveTextContent(/^u-2:archived$/)
    expect(screen.getByTestId('list-all')).toHaveTextContent(/^u-1:active,u-2:archived,u-3:active$/)
    expect(qc.getQueryData(['users-admin'])).toEqual([{ id: 'u-1', archivedAt: null }])
    expect(qc.getQueryData(['somewhere-else'])).toEqual([archivedRow('u-1')])
  })

  it('saved, but the answer is unavailable: the catalog text, the row leaves the archive (#1880)', async () => {
    post.mockRejectedValue(SAVED_VIEW_ERROR)
    const fetchList = vi
      .fn<() => Promise<Row[]>>()
      .mockResolvedValueOnce([archivedRow('u-1'), archivedRow('u-2')])
      .mockRejectedValue(new Error('offline'))
    setup(
      <>
        <List fetchList={fetchList} />
        <Control id="row" userId="u-1" />
      </>,
    )
    await waitFor(() => expect(screen.getByTestId('list-true')).toHaveTextContent('u-1'))
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(busy('row')).toBe('false'))
    expect(screen.getByTestId('list-true')).toHaveTextContent(/^u-2:archived$/)
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
    expect(said()).toEqual([])
    expect(findWrite('restore-u-1')).toBeUndefined()
  })

  it('leaves a cache entry that holds no list alone', async () => {
    post.mockResolvedValue({ data: {} })
    const { qc } = setup(<Control id="row" userId="u-1" />)
    qc.setQueryData(['users-admin', { archived: 'true' }], { notAList: true })
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(busy('row')).toBe('false'))
    expect(qc.getQueryData(['users-admin', { archived: 'true' }])).toEqual({ notAList: true })
    // The restore went through: its success is announced, nothing failed on the odd entry.
    expect(said()).toHaveLength(1)
    expect(toast.error).not.toHaveBeenCalled()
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

// The archive snackbar still offers «Відновити» when the person is restored from a row or the
// profile: that offer is spent, a second restore would only fail.
describe('a restore from elsewhere spends the archive undo', () => {
  function Offers() {
    return (
      <p data-testid="offers">
        {useVisibleFeedback()
          .map((e) => e.subject)
          .join(',')}
      </p>
    )
  }
  beforeEach(() => {
    clearSnackbars()
    for (const subject of ['u-1', 'u-2'])
      undoToast({ message: msg`Архівовано`, undo: () => Promise.resolve(), subject })
  })

  it.each([
    ['row', <Control key="c" id="row" userId="u-1" />],
    ['profile', <ProfileControl key="p" userId="u-1" />],
  ])('from the %s, at its start and for good, even if it fails', async (id, control) => {
    const write = deferred<{ data: unknown }>()
    post.mockReturnValue(write.promise)
    setup(
      <>
        <Offers />
        {control}
      </>,
    )
    expect(screen.getByTestId('offers')).toHaveTextContent('u-1,u-2')
    fireEvent.click(screen.getByTestId(id))
    await waitFor(() => expect(screen.getByTestId('offers')).toHaveTextContent(/^u-2$/))
    await act(async () => write.reject({}))
    await settle()
    expect(screen.getByTestId('offers')).toHaveTextContent(/^u-2$/)
  })
})

describe('one restore per person across the profile menu and the Users list', () => {
  it.each([
    ['row', 'profile'],
    ['profile', 'row'],
  ])('a restore pending from the %s is not sent again from the %s', async (first, second) => {
    const write = deferred<{ data: unknown }>()
    post.mockReturnValue(write.promise)
    setup(
      <>
        <Control id="row" userId="u-1" />
        <ProfileControl userId="u-1" />
      </>,
    )
    fireEvent.click(screen.getByTestId(first))
    await waitFor(() => expect(busy(second)).toBe('true'))
    fireEvent.click(screen.getByTestId(second))
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    await act(async () => write.resolve({ data: {} }))
    await waitFor(() => expect(busy(second)).toBe('false'))
  })
})

describe('a restore from a list', () => {
  it('a late answer says nothing to another account', async () => {
    const write = deferred<{ data: unknown }>()
    post.mockReturnValue(write.promise)
    setup(<Control id="row" userId="u-1" />)
    fireEvent.click(screen.getByTestId('row'))
    await waitFor(() => expect(post).toHaveBeenCalledOnce())
    // What `auth.tsx` does on a changed account.
    act(() => clearSnackbars())
    await act(async () => write.resolve({ data: {} }))
    await waitFor(() => expect(busy('row')).toBe('false'))
    expect(said()).toEqual([])
  })

  it.each([
    ['SENIOR', 'Сеньйора та команду відновлено: Анна Лис'],
    ['DROP', 'Дропа та команду відновлено: Анна Лис'],
    ['HR', 'Користувача відновлено: Анна Лис'],
  ] as const)('%s: names the person, the row is told only of a success', async (role, text) => {
    const onRestored = vi.fn()
    function Row() {
      const restore = useGuardedUnarchive('u-1', { name: 'Анна Лис', role, onRestored })
      return <button onClick={restore.mutate}>restore</button>
    }
    post.mockRejectedValueOnce(REFUSED).mockResolvedValue({ data: {} })
    setup(<Row />)
    fireEvent.click(screen.getByText('restore'))
    await waitFor(() => expect(findWrite('restore-u-1')?.state).toBe('failed'))
    expect(onRestored).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('restore'))
    await waitFor(() => expect(said()).toEqual([text]))
    expect(onRestored).toHaveBeenCalledOnce()
  })
})
