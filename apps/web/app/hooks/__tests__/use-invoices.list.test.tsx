/**
 * use-invoices.ts's useInvoiceList (issue #1615 group 5): the MANAGER INVOICE tab feed.
 * Pins the endpoint, the params and the `enabled` switch.
 */
import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn() },
}))

import { api } from '@/lib/axios'
import { useInvoiceList } from '../use-invoices'

const get = api.get as ReturnType<typeof vi.fn>
const rows = [{ transactionId: 'tx-1' }]

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

beforeEach(() => {
  get.mockReset()
  get.mockResolvedValue({ data: rows })
})

describe('useInvoiceList', () => {
  it('reads GET /invoices with the filters as params and returns the rows', async () => {
    const { result } = renderHook(() => useInvoiceList({ status: 'PENDING' }), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(get).toHaveBeenCalledWith('/invoices', { params: { status: 'PENDING' } })
    expect(result.current.data).toEqual(rows)
  })

  it('enabled: true fetches', async () => {
    const { result } = renderHook(() => useInvoiceList({}, { enabled: true }), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('enabled: false never fetches', async () => {
    const { result } = renderHook(() => useInvoiceList({}, { enabled: false }), { wrapper })
    await new Promise((r) => setTimeout(r, 20))
    expect(get).not.toHaveBeenCalled()
    expect(result.current.fetchStatus).toBe('idle')
  })
})
