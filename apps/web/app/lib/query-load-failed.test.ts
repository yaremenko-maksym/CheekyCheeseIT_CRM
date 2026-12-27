import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { hasLoadFailed } from './query-load-failed'

const KEY = ['list']

/** A real query whose answers the test gives; `failed()` reads it next to react-query's `isError`. */
function observe(earlier?: string[]) {
  const load = vi.fn<() => Promise<string[]>>()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (earlier) qc.setQueryData(KEY, earlier)
  const observer = new QueryObserver(qc, { queryKey: KEY, queryFn: load, enabled: false })
  observer.subscribe(() => {})
  const failed = () => {
    const query = observer.getCurrentResult()
    return { failed: hasLoadFailed(query), isError: query.isError }
  }
  return { load, observer, failed }
}

describe('hasLoadFailed', () => {
  it('no: before the first answer, and after a list that came', async () => {
    const { load, observer, failed } = observe()
    expect(failed().failed).toBe(false)
    load.mockResolvedValueOnce([])
    await observer.refetch()
    expect(failed().failed).toBe(false)
  })

  it('stays through a retry with no earlier answer, where `isError` does not', async () => {
    const { load, observer, failed } = observe()
    load.mockRejectedValueOnce(new Error('offline'))
    await observer.refetch()
    expect(failed()).toEqual({ failed: true, isError: true })

    load.mockResolvedValueOnce([])
    const retry = observer.refetch()
    expect(failed()).toEqual({ failed: true, isError: false })
    await retry
    expect(failed()).toEqual({ failed: false, isError: false })
  })

  it('reports a failed refresh of a list that is on screen, as `isError` does', async () => {
    const { load, observer, failed } = observe(['earlier'])
    load.mockRejectedValueOnce(new Error('offline'))
    await observer.refetch()
    expect(failed()).toEqual({ failed: true, isError: true })
  })
})
