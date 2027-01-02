/** SOL5-M-2: the payout payment writes follow §9.2 (never queued offline, one write per row). */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { acknowledgeRowWrite, getRowWrite, resetRowWrites, trackRowWrite } from '../../row-writes'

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
const payout = {
  id: 'payout-1',
  status: 'PENDING',
  transactions: [income, payoutRow],
  createdAt: '2026-01-02T00:00:00.000Z',
}

function setup(onAutoClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <I18nTestProvider>{children}</I18nTestProvider>
    </QueryClientProvider>
  )
  const view = renderHook(() => usePayoutPaymentForm('payout-1', true, { onAutoClose }), {
    wrapper,
  })
  return { ...view, qc, onAutoClose }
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
  it('offline: the pay is refused and never sent on reconnect', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onlineManager.setOnline(false)
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.payMutation.isError).toBe(true))
    vi.restoreAllMocks()
    onlineManager.setOnline(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(payPayoutRequest).not.toHaveBeenCalled()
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

  it.each([
    ['submitPayment', payPayoutRequest],
    ['submitManual', manualConfirmPayout],
  ] as const)(
    '%s without an answer: «Зрозуміло» on the payout row lets the next one go',
    async (submit, send) => {
      const lost = Object.assign(new Error('x'), { response: { status: 504 } })
      await trackRowWrite({ ...income, id: 'other' }, () => Promise.reject(lost)).catch(
        () => undefined,
      )
      send.mockRejectedValue(lost)
      const { result, onAutoClose } = setup()
      await waitFor(() => expect(result.current.payout).toBeDefined())
      act(() => result.current[submit]())
      await waitFor(() => expect(onAutoClose).toHaveBeenCalledTimes(1))
      act(() => acknowledgeRowWrite('pay-1'))
      act(() => result.current[submit]())
      await waitFor(() => expect(onAutoClose).toHaveBeenCalledTimes(2))
      expect(send).toHaveBeenCalledTimes(2)
      // The mark of another action stays.
      expect(getRowWrite('other')?.phase).toBe('unknown')
    },
  )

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
  it('pay, pay', async () => {
    getPayoutRequest.mockResolvedValue({ ...payout, transactions: undefined })
    payPayoutRequest.mockReturnValue(new Promise(() => {}))
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(payPayoutRequest).toHaveBeenCalledOnce())
    act(() => result.current.submitPayment())
    await act(async () => {})
    expect(payPayoutRequest).toHaveBeenCalledOnce()
    expect(toast.error).not.toHaveBeenCalled()
  })
})

const definite = () => Object.assign(new Error('x'), { response: { status: 400, data: {} } })

describe('usePayoutPaymentForm payloads and outcomes', () => {
  it('while the payment is checked the form says so; then all that shows it is read again', async () => {
    let answer = (_: unknown) => {}
    payPayoutRequest.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const read = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    const { result } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    expect(result.current.onChainStatus).toBe('idle')
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.onChainStatus).toBe('validating'))
    expect(read).not.toHaveBeenCalled()
    await act(async () => answer({}))
    expect(read.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([
      ['transactions'],
      ['transaction'],
      ['drop'],
      ['admin', 'summary'],
      ['profile-transactions'],
      ['profile-total-earned'],
      ['payout-requests'],
      ['payout-request'],
      ['pending-obligations'],
      ['finance-summary'],
      ['documents'],
      ['invoices'],
      ['notifications'],
    ])
    // The payout on the screen itself.
    await waitFor(() => expect(getPayoutRequest).toHaveBeenCalledTimes(2))
  })

  it.each([
    ['closed', 'payout-1', false],
    ['open before its payout is made', null, true],
  ])('a form that is %s asks for no payout', async (_name, id, isActive) => {
    const qc = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    renderHook(() => usePayoutPaymentForm(id, isActive), { wrapper })
    await act(async () => {})
    expect(getPayoutRequest).not.toHaveBeenCalled()
  })

  it('before its payout is made the form confirms nothing', async () => {
    const qc = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    const { result } = renderHook(() => usePayoutPaymentForm(null, true), { wrapper })
    act(() => result.current.setManualMethod('CASH'))
    await act(async () => result.current.submitManual())
    expect(manualConfirmPayout).not.toHaveBeenCalled()
  })

  it('a payout that did not load: the next opening loads it again without the old failure', async () => {
    getPayoutRequest.mockRejectedValue(definite())
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    const { result, rerender } = renderHook(
      ({ active }) => usePayoutPaymentForm('payout-1', active),
      { wrapper, initialProps: { active: true } },
    )
    await waitFor(() => expect(result.current.hasPayoutFailed).toBe(true))
    rerender({ active: false })
    getPayoutRequest.mockReturnValue(new Promise(() => {}))
    rerender({ active: true })
    await waitFor(() => expect(result.current.payoutQuery.isFetching).toBe(true))
    expect(result.current.hasPayoutFailed).toBe(false)
  })

  it('a confirmed payment needs no one to close', async () => {
    payPayoutRequest.mockResolvedValue({})
    const later = vi.spyOn(globalThis, 'setTimeout')
    const qc = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    )
    const { result } = renderHook(() => usePayoutPaymentForm('payout-1', true), { wrapper })
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.onChainStatus).toBe('confirmed'))
    const close = later.mock.calls.find(([, ms]) => ms === 1500)![0] as () => void
    expect(close).not.toThrow()
  })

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

  it('a definite pay failure stands in the form, without a toast, and keeps the dialog open', async () => {
    payPayoutRequest.mockRejectedValue(definite())
    const { result, onAutoClose } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(result.current.onChainStatus).toBe('rejected'))
    expect(result.current.payError).not.toBeNull()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onAutoClose).not.toHaveBeenCalled()
  })
})

describe('a refused confirmation by hand and the day', () => {
  async function press() {
    let refuse = (_: unknown) => {}
    manualConfirmPayout.mockReturnValue(new Promise((_done, fail) => (refuse = fail)))
    const { result, qc } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitManual())
    await waitFor(() => expect(manualConfirmPayout).toHaveBeenCalledOnce())
    return { result, qc, refuse: () => act(async () => refuse(definite())) }
  }

  it('another day takes the reason away', async () => {
    const { result, refuse } = await press()
    await refuse()
    await waitFor(() => expect(result.current.manualError).not.toBeNull())
    act(() => result.current.setPayoutDate('2026-01-03'))
    await waitFor(() => expect(result.current.manualError).toBeNull())
    expect(result.current.payoutDate).toBe('2026-01-03')
  })

  it('a payout of a later day, read again, moves the day, and the reason stays', async () => {
    const { result, qc, refuse } = await press()
    await refuse()
    await waitFor(() => expect(result.current.manualError).not.toBeNull())
    const later = { ...payoutRow, txDate: '2099-05-06T00:00:00.000Z' }
    getPayoutRequest.mockResolvedValue({ ...payout, transactions: [income, later] })
    await act(() => qc.invalidateQueries())
    await waitFor(() => expect(result.current.payoutDate).toBe('2099-05-06'))
    await act(async () => {})
    expect(result.current.manualError).not.toBeNull()
  })

  it('a day changed while the answer is on its way does not hide the reason', async () => {
    const { result, refuse } = await press()
    act(() => result.current.setPayoutDate('2026-01-03'))
    expect(result.current.manualMutation.isPending).toBe(true)
    await refuse()
    await waitFor(() => expect(result.current.manualError).not.toBeNull())
  })
})

describe('a refusal that comes after the form was closed', () => {
  const ME = '00000000-0000-4000-8000-000000000001'
  beforeEach(() => {
    resetRowFailures()
    setSessionCheck({ knownUserId: () => ME, confirmUserId: () => Promise.resolve(ME) })
  })

  it('kept for the payout and every row it covers, no toast', async () => {
    let refuse = (_: unknown) => {}
    payPayoutRequest.mockReturnValue(new Promise((_done, fail) => (refuse = fail)))
    const { result, unmount } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(payPayoutRequest).toHaveBeenCalledOnce())
    unmount()
    await act(async () => refuse(definite()))
    const { result: kept } = renderHook(() => useRowFailures())
    expect(kept.current).toEqual([
      expect.objectContaining({ action: 'confirm', rows: [payoutRow, income], userId: ME }),
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['with its rows: no toast', payout.transactions, 0, [[payoutRow, income]]],
    ['without a row to carry it: a toast', undefined, 1, []],
  ])('the manual confirmation, %s', async (_, transactions, toasts, keptRows) => {
    getPayoutRequest.mockResolvedValue({ ...payout, transactions })
    let refuse = (_: unknown) => {}
    manualConfirmPayout.mockReturnValue(new Promise((_done, fail) => (refuse = fail)))
    const { result, unmount } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => {
      result.current.setManualMethod('CASH')
      result.current.setManualNote('Готівка в офісі')
    })
    act(() => result.current.submitManual())
    await waitFor(() => expect(manualConfirmPayout).toHaveBeenCalledOnce())
    unmount()
    await act(async () => refuse(definite()))
    expect(toast.error).toHaveBeenCalledTimes(toasts)
    const { result: kept } = renderHook(() => useRowFailures())
    expect(kept.current).toEqual(
      keptRows.map((rows) => expect.objectContaining({ action: 'confirm', rows, userId: ME })),
    )
  })

  it('of a payout that has not loaded: the toast begins with the reason', async () => {
    getPayoutRequest.mockReturnValue(new Promise(() => {}))
    let refuse = (_: unknown) => {}
    payPayoutRequest.mockReturnValue(new Promise((_done, fail) => (refuse = fail)))
    const { result, unmount } = setup()
    act(() => result.current.submitPayment())
    await waitFor(() => expect(payPayoutRequest).toHaveBeenCalledOnce())
    unmount()
    await act(async () => refuse(definite()))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      description: expect.stringMatching(/^[^:]/),
    })
  })

  it('of a payout without a row to carry it: still a toast', async () => {
    getPayoutRequest.mockResolvedValue({ ...payout, transactions: undefined })
    let refuse = (_: unknown) => {}
    payPayoutRequest.mockReturnValue(new Promise((_done, fail) => (refuse = fail)))
    const { result, unmount } = setup()
    await waitFor(() => expect(result.current.payout).toBeDefined())
    act(() => result.current.submitPayment())
    await waitFor(() => expect(payPayoutRequest).toHaveBeenCalledOnce())
    unmount()
    await act(async () => refuse(definite()))
    expect(toast.error).toHaveBeenCalledOnce()
    const { result: kept } = renderHook(() => useRowFailures())
    expect(kept.current).toEqual([])
  })
})
