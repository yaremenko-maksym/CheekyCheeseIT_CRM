/** SOL5-M-2: the payout payment writes follow §9.2 (never queued offline, one write per row). */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { getRowWrite, resetRowWrites, trackRowWrite } from '../../row-writes'

const { getPayoutRequest, payPayoutRequest, manualConfirmPayout } = vi.hoisted(() => ({
  getPayoutRequest: vi.fn(),
  payPayoutRequest: vi.fn(),
  manualConfirmPayout: vi.fn(),
}))
vi.mock('../../api', () => ({
  financeApi: { getPayoutRequest, payPayoutRequest, manualConfirmPayout },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { usePayoutPaymentForm } from '../usePayoutPaymentForm'

const income = { id: 'inc-1', type: 'SENIOR_INCOME', status: 'VALIDATED', deletedAt: null }
const payoutRow = { id: 'pay-1', type: 'PAYOUT', status: 'PENDING_PAYMENT', deletedAt: null }
const payout = { id: 'payout-1', status: 'PENDING', transactions: [income, payoutRow], createdAt: '2026-01-02T00:00:00.000Z' }

function setup(onAutoClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  const view = renderHook(() => usePayoutPaymentForm('payout-1', true, { onAutoClose }), { wrapper })
  return { ...view, onAutoClose }
}

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => {
  resetRowWrites()
  vi.clearAllMocks()
  getPayoutRequest.mockResolvedValue(payout)
})
afterEach(() => {
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
})

describe('usePayoutPaymentForm row writes (SOL5-M-2)', () => {
  it('offline: the manual confirm is refused and never sent on reconnect', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onlineManager.setOnline(false)
    act(() => result.current.manualMutation.mutate())
    await waitFor(() => expect(result.current.manualMutation.isError).toBe(true))
    vi.restoreAllMocks()
    onlineManager.setOnline(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(manualConfirmPayout).not.toHaveBeenCalled()
  })

  it('an unknown pay outcome marks every linked row, closes, and shows no error toast', async () => {
    payPayoutRequest.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.payMutation.mutate())
    await waitFor(() => expect(onAutoClose).toHaveBeenCalled())
    expect(getRowWrite('inc-1')?.phase).toBe('unknown')
    expect(getRowWrite('pay-1')?.phase).toBe('unknown')
    expect(toast.error).not.toHaveBeenCalled()
    expect(result.current.payError).toBeNull()
  })

  it('a linked row already held: the pay is refused and nothing is sent', async () => {
    await trackRowWrite(income, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.payMutation.mutate())
    await waitFor(() => expect(result.current.payMutation.isError).toBe(true))
    expect(payPayoutRequest).not.toHaveBeenCalled()
    expect(result.current.payError).toBe('Недоступно: результат попередньої дії ще невідомий')
  })
})
