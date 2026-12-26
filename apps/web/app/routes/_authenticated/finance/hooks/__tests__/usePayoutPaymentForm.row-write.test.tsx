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
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: '00000000-0000-4000-8000-000000000001', role: 'ADMIN' } }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { setSessionCheck } from '@/lib/session-check'
import { resetRowFailures, useRowFailures } from '../../row-failures'
import { usePayoutPaymentForm } from '../usePayoutPaymentForm'

const HASH = `0x${'ab'.repeat(32)}`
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
    act(() => result.current.submitManual())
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
    act(() => result.current.submitPayment())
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
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.payMutation.isError).toBe(true))
    expect(payPayoutRequest).not.toHaveBeenCalled()
    expect(result.current.payError).toBe('Недоступно: результат попередньої дії ще невідомий')
  })

  it('a payout with no linked rows leaves no hold: an unknown pay does not refuse the next one', async () => {
    getPayoutRequest.mockResolvedValue({ ...payout, transactions: undefined })
    payPayoutRequest.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(onAutoClose).toHaveBeenCalledTimes(1))
    act(() => result.current.submitPayment())
    await waitFor(() => expect(onAutoClose).toHaveBeenCalledTimes(2))
    expect(payPayoutRequest).toHaveBeenCalledTimes(2)
  })
})

describe('a payout with no linked rows: its own pending state holds the second submit', () => {
  it.each([
    ['pay, pay', ['submitPayment', 'submitPayment']],
    ['manual, manual', ['submitManual', 'submitManual']],
    ['pay, manual', ['submitPayment', 'submitManual']],
    ['manual, pay', ['submitManual', 'submitPayment']],
  ] as const)('%s', async (_, [first, second]) => {
    getPayoutRequest.mockResolvedValue({ ...payout, transactions: undefined })
    payPayoutRequest.mockReturnValue(new Promise(() => {}))
    manualConfirmPayout.mockReturnValue(new Promise(() => {}))
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current[first]())
    const calls = () =>
      payPayoutRequest.mock.calls.length + manualConfirmPayout.mock.calls.length
    await waitFor(() => expect(calls()).toBe(1))
    act(() => result.current[second]())
    await act(async () => {})
    expect(calls()).toBe(1)
    expect(toast.error).not.toHaveBeenCalled()
  })
})

const definite = () => Object.assign(new Error('x'), { response: { status: 400, data: {} } })

describe('usePayoutPaymentForm payloads and outcomes', () => {
  it('a real pay sends the trimmed hash and the date, nothing else', async () => {
    payPayoutRequest.mockResolvedValue({})
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.setTxHash(`  ${HASH}  `))
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.onChainStatus).toBe('confirmed'))
    expect(payPayoutRequest.mock.calls[0]).toStrictEqual([
      'payout-1',
      { txHash: HASH, txDate: result.current.payoutDate },
    ])
  })

  it('a simulated pay sends the simulate result and no empty hash', async () => {
    payPayoutRequest.mockResolvedValue({})
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.setSimulateMode('success'))
    act(() => result.current.submitPayment())
    await waitFor(() => expect(payPayoutRequest).toHaveBeenCalled())
    expect(payPayoutRequest.mock.calls[0]).toStrictEqual([
      'payout-1',
      { simulateResult: 'success', txDate: result.current.payoutDate },
    ])
  })

  it('an unknown pay outcome returns the status to idle', async () => {
    payPayoutRequest.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(onAutoClose).toHaveBeenCalled())
    expect(result.current.onChainStatus).toBe('idle')
  })

  it('an unknown pay outcome without a close callback still settles the mutation', async () => {
    payPayoutRequest.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    const { result } = renderHook(() => usePayoutPaymentForm('payout-1', true), { wrapper })
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.payMutation.isError).toBe(true))
    expect(result.current.onChainStatus).toBe('idle')
  })

  it('an unknown manual outcome without a close callback still settles the mutation', async () => {
    manualConfirmPayout.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    const { result } = renderHook(() => usePayoutPaymentForm('payout-1', true), { wrapper })
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitManual())
    await waitFor(() => expect(result.current.manualMutation.isError).toBe(true))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a definite pay failure shows the error and keeps the dialog open', async () => {
    payPayoutRequest.mockRejectedValue(definite())
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.onChainStatus).toBe('rejected'))
    expect(toast.error).toHaveBeenCalledWith('Не вдалося підтвердити оплату', expect.anything())
    expect(onAutoClose).not.toHaveBeenCalled()
  })

  it('a manual confirm sends the method, the trimmed note and hash, and the date', async () => {
    manualConfirmPayout.mockResolvedValue({})
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => {
      result.current.setManualMethod('ADMIN_USDT')
      result.current.setManualNote('  paid by hand  ')
      result.current.setManualTxHash(`  ${HASH}  `)
    })
    act(() => result.current.submitManual())
    await waitFor(() => expect(onAutoClose).toHaveBeenCalled())
    expect(manualConfirmPayout.mock.calls[0]).toStrictEqual([
      'payout-1',
      { method: 'ADMIN_USDT', note: 'paid by hand', txHash: HASH, txDate: result.current.payoutDate },
    ])
  })

  it('a cash manual confirm sends no hash; blank note and hash are left out', async () => {
    manualConfirmPayout.mockResolvedValue({})
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => {
      result.current.setManualMethod('CASH')
      result.current.setManualTxHash('0xhash')
    })
    act(() => result.current.submitManual())
    await waitFor(() => expect(onAutoClose).toHaveBeenCalled())
    expect(manualConfirmPayout.mock.calls[0]).toStrictEqual([
      'payout-1',
      { method: 'CASH', txDate: result.current.payoutDate },
    ])
    act(() => {
      result.current.setManualMethod('ADMIN_USDT')
      result.current.setManualNote('   ')
      result.current.setManualTxHash('   ')
    })
    act(() => result.current.submitManual())
    await waitFor(() => expect(manualConfirmPayout).toHaveBeenCalledTimes(2))
    expect(manualConfirmPayout.mock.calls[1]).toStrictEqual([
      'payout-1',
      { method: 'ADMIN_USDT', txDate: result.current.payoutDate },
    ])
  })

  it('an unknown manual outcome closes without a toast; a definite one shows the error and stays', async () => {
    manualConfirmPayout.mockRejectedValueOnce(
      Object.assign(new Error('x'), { response: { status: 504 } }),
    )
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitManual())
    await waitFor(() => expect(onAutoClose).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
    resetRowWrites()
    manualConfirmPayout.mockRejectedValueOnce(definite())
    act(() => result.current.submitManual())
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося підтвердити вручну', expect.anything()),
    )
    expect(onAutoClose).toHaveBeenCalledTimes(1)
  })
})

describe('a refusal that comes after the form was closed', () => {
  const ME = '00000000-0000-4000-8000-000000000001'
  beforeEach(() => {
    resetRowFailures()
    setSessionCheck({ knownUserId: () => ME, confirmUserId: () => Promise.resolve(ME) })
  })
  const WAYS = [
    ['submitPayment', payPayoutRequest],
    ['submitManual', manualConfirmPayout],
  ] as const

  it.each(WAYS)('%s: kept for the payout and every row it covers, no toast', async (way, send) => {
    let refuse = (_: unknown) => {}
    send.mockReturnValue(new Promise((_done, fail) => (refuse = fail)))
    const { result, unmount } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current[way]())
    await waitFor(() => expect(send).toHaveBeenCalledOnce())
    unmount()
    await act(async () => refuse(definite()))
    const { result: kept } = renderHook(() => useRowFailures())
    expect(kept.current).toEqual([
      expect.objectContaining({ action: 'confirm', rows: [payoutRow, income], userId: ME }),
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each(WAYS)('%s of a payout without a row to carry it: still a toast', async (way, send) => {
    getPayoutRequest.mockResolvedValue({ ...payout, transactions: undefined })
    let refuse = (_: unknown) => {}
    send.mockReturnValue(new Promise((_done, fail) => (refuse = fail)))
    const { result, unmount } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current[way]())
    await waitFor(() => expect(send).toHaveBeenCalledOnce())
    unmount()
    await act(async () => refuse(definite()))
    expect(toast.error).toHaveBeenCalledOnce()
    const { result: kept } = renderHook(() => useRowFailures())
    expect(kept.current).toEqual([])
  })
})
