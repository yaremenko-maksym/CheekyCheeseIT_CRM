import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { financeApi } from '@/routes/_authenticated/finance/api'
import { useInProgress } from '../use-in-progress'

afterEach(() => vi.restoreAllMocks())

it('the payout window: closed at first, opened with its rows, closing keeps them and loads everything again', async () => {
  vi.spyOn(financeApi, 'getTransactions').mockResolvedValue([])
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const { result } = renderHook(() => useInProgress('DROP_INCOME', ['drop', 'summary']), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  // Before the first answer.
  expect(result.current.rows).toEqual([])
  expect(result.current.payoutModal).toMatchObject({ open: false, preselectedTxIds: [] })
  await waitFor(() => expect(result.current.query.isSuccess).toBe(true))

  act(() => result.current.openPayout(['a']))
  expect(result.current.payoutModal).toMatchObject({ open: true, preselectedTxIds: ['a'] })

  // The rows stay while the window fades out.
  act(() => result.current.payoutModal.onClose())
  expect(result.current.payoutModal).toMatchObject({ open: false, preselectedTxIds: ['a'] })
  expect(invalidate.mock.calls).toEqual([
    [{ queryKey: ['transactions'] }],
    [{ queryKey: ['payout-requests'] }],
    [{ queryKey: ['drop', 'summary'] }],
  ])
})
