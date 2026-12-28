import type { ReactNode } from 'react'
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLoadError } from './use-load-error'

const KEY = ['list']
const FIRST = new Error('first')
const SECOND = new Error('second')

/** A real query in a dialog that stays mounted while it is closed; the test settles every load. */
function openDialog(earlier?: string[], initialOpen = true) {
  let settle!: { resolve: (list: string[]) => void; reject: (reason: Error) => void }
  const load = vi.fn(
    () => new Promise<string[]>((resolve, reject) => (settle = { resolve, reject })),
  )
  // The app's `staleTime`: a list that came is not asked for again within a minute.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })
  if (earlier) qc.setQueryData(KEY, earlier)
  const { result, rerender } = renderHook(
    ({ open }) => {
      const query = useQuery({ queryKey: KEY, queryFn: load, enabled: open })
      // Read here, because react-query renders again only for the fields a render has read.
      const running = query.fetchStatus !== 'idle'
      return { query, running, error: useLoadError(query, open) }
    },
    {
      initialProps: { open: initialOpen },
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    },
  )
  const seen = (running: boolean) => waitFor(() => expect(result.current.running).toBe(running))
  return {
    load,
    error: () => result.current.error,
    query: () => result.current.query,
    retry: () => {
      void result.current.query.refetch()
      return seen(true)
    },
    fail: (reason: Error) => {
      settle.reject(reason)
      return seen(false)
    },
    succeed: () => {
      settle.resolve([])
      return seen(false)
    },
    setOpen: (open: boolean) => rerender({ open }),
  }
}

afterEach(() => onlineManager.setOnline(true))

describe('useLoadError', () => {
  it('nothing: before the first answer, and after a list that came', async () => {
    const d = openDialog()
    expect(d.error()).toBeNull()
    await d.succeed()
    expect(d.query().isSuccess).toBe(true)
    expect(d.error()).toBeNull()
  })

  it('nothing: a dialog that was never opened', () => {
    const d = openDialog(undefined, false)
    expect(d.load).not.toHaveBeenCalled()
    expect(d.error()).toBeNull()
  })

  it('the same error through a retry, where react-query has none; a list that comes clears it', async () => {
    const d = openDialog()
    await d.fail(FIRST)
    expect(d.error()).toBe(FIRST)

    await d.retry()
    expect(d.query()).toMatchObject({ isFetching: true, error: null })
    expect(d.error()).toBe(FIRST)

    await d.succeed()
    expect(d.error()).toBeNull()
  })

  it('the newer error after a second failure', async () => {
    const d = openDialog()
    await d.fail(FIRST)
    await d.retry()
    await d.fail(SECOND)
    expect(d.error()).toBe(SECOND)
  })

  it('stays while a retry waits for the connection', async () => {
    const d = openDialog()
    await d.fail(FIRST)
    onlineManager.setOnline(false)
    await d.retry()
    expect(d.query()).toMatchObject({ fetchStatus: 'paused', error: null })
    expect(d.error()).toBe(FIRST)
  })

  it('a failed refresh of a list that is on screen is reported', async () => {
    const d = openDialog(['earlier'])
    await d.retry()
    await d.fail(FIRST)
    expect(d.query().data).toEqual(['earlier'])
    expect(d.error()).toBe(FIRST)
  })

  it.each([
    ['no list', undefined],
    ['an earlier list, whose error react-query keeps while it loads', ['earlier']],
  ])('a new opening starts without the failure of the last one: %s', async (_, earlier) => {
    const d = openDialog(earlier)
    if (earlier) await d.retry()
    await d.fail(FIRST)
    d.setOpen(false)
    expect(d.query().error).toBe(FIRST)

    const loads = d.load.mock.calls.length
    d.setOpen(true)
    expect(d.load).toHaveBeenCalledTimes(loads + 1)
    expect(d.query()).toMatchObject({ isFetching: true, error: earlier ? FIRST : null })
    expect(d.error()).toBeNull()

    await d.fail(SECOND)
    expect(d.error()).toBe(SECOND)
  })

  it('a closing dialog keeps its error, whatever its retry brings', async () => {
    const d = openDialog()
    await d.fail(FIRST)
    d.setOpen(false)
    expect(d.error()).toBe(FIRST)

    d.setOpen(true)
    await d.fail(FIRST)
    await d.retry()
    d.setOpen(false)
    await d.succeed()
    expect(d.query().isSuccess).toBe(true)
    expect(d.error()).toBe(FIRST)

    d.setOpen(true)
    expect(d.error()).toBeNull()
  })

  it('a closing dialog shows no error that comes too late', async () => {
    const d = openDialog()
    d.setOpen(false)
    await d.fail(FIRST)
    expect(d.query().error).toBe(FIRST)
    expect(d.error()).toBeNull()
  })
})
