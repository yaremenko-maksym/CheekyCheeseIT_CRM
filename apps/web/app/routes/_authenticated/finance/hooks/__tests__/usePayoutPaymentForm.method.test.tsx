/**
 * usePayoutPaymentForm — ADMIN manual-confirm method and request body.
 *
 * The company account is removed from the manual-confirm UI: methods are CASH and
 * ADMIN_USDT only, default ADMIN_USDT (owner decision: payouts go to the single
 * ADMIN's personal USDT wallet). `useMutation` is mocked so `mutate()` runs the
 * real mutationFn and the full `manualConfirmPayout` body can be pinned.
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { kyivToday } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { ReactNode } from 'react'

const invalidateQueriesMock = vi.fn()

const resetMutation = vi.hoisted(() => vi.fn())

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: () => ({ data: undefined, isLoading: false, isError: false }),
    useQueryClient: () => ({ invalidateQueries: invalidateQueriesMock }),
    useMutation: ({
      mutationFn,
      onMutate,
      onSuccess,
    }: {
      mutationFn: () => Promise<unknown>
      onMutate?: () => unknown
      onSuccess?: () => void
    }) => ({
      mutateAsync: () => mutationFn(),
      onMutate,
      onSuccess,
      isPending: false,
      error: null,
      reset: resetMutation,
    }),
  }
})

const manualConfirmPayoutMock = vi.fn().mockResolvedValue({ id: 'payout-1' })

vi.mock('../../api', () => ({
  financeApi: {
    getPayoutRequest: vi.fn(),
    payPayoutRequest: vi.fn(),
    manualConfirmPayout: (...args: unknown[]) => manualConfirmPayoutMock(...args),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { toast } from 'sonner'
import { usePayoutPaymentForm } from '../usePayoutPaymentForm'

const HASH = `0x${'ab'.repeat(32)}`

function wrapper({ children }: { children: ReactNode }) {
  return <I18nTestProvider>{children}</I18nTestProvider>
}

function renderForm() {
  return renderHook(({ active }) => usePayoutPaymentForm('payout-1', active), {
    initialProps: { active: true },
    wrapper,
  })
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

describe('usePayoutPaymentForm — manual confirm method', () => {
  it('defaults to ADMIN_USDT and sends the full body with the trimmed hash and note', () => {
    const { result } = renderForm()
    expect(result.current.manualMethod).toBe('ADMIN_USDT')
    act(() => {
      result.current.setManualTxHash(`  ${HASH}  `)
      result.current.setManualNote('  paid from my wallet  ')
    })
    act(() => result.current.submitManual())
    expect(manualConfirmPayoutMock).toHaveBeenCalledTimes(1)
    expect(manualConfirmPayoutMock.mock.calls[0]).toEqual([
      'payout-1',
      {
        method: 'ADMIN_USDT',
        note: 'paid from my wallet',
        txHash: HASH,
        txDate: kyivToday(),
      },
    ])
  })

  it('ADMIN_USDT without a hash or note sends only method and txDate', () => {
    const { result } = renderForm()
    act(() => result.current.setManualTxHash('   '))
    act(() => result.current.submitManual())
    expect(manualConfirmPayoutMock.mock.calls[0]).toEqual([
      'payout-1',
      { method: 'ADMIN_USDT', txDate: kyivToday() },
    ])
  })

  it('CASH never sends txHash, even when a hash was typed', () => {
    const { result } = renderForm()
    act(() => {
      result.current.setManualTxHash('0xtypedbeforeswitch')
      result.current.setManualMethod('CASH')
    })
    act(() => result.current.submitManual())
    expect(manualConfirmPayoutMock.mock.calls[0]).toEqual([
      'payout-1',
      { method: 'CASH', txDate: kyivToday() },
    ])
  })

  it('an inactive form starts on ADMIN_USDT (the initial state, before any activation reset)', () => {
    // The activation effect overwrites the method only when `active` is true, so
    // starting inactive observes the useState initial value itself.
    const { result } = renderHook(() => usePayoutPaymentForm('payout-1', false), { wrapper })
    expect(result.current.manualMethod).toBe('ADMIN_USDT')
    act(() => result.current.submitManual())
    expect(manualConfirmPayoutMock.mock.calls[0]).toEqual([
      'payout-1',
      { method: 'ADMIN_USDT', txDate: kyivToday() },
    ])
  })

  it('re-activation resets the method to ADMIN_USDT', () => {
    const { result, rerender } = renderForm()
    act(() => result.current.setManualMethod('CASH'))
    expect(result.current.manualMethod).toBe('CASH')
    rerender({ active: false })
    rerender({ active: true })
    expect(result.current.manualMethod).toBe('ADMIN_USDT')
  })

  it('onSuccess invalidates the payout queries (no company account) and shows the PAID toast', () => {
    const { result } = renderForm()
    const { onMutate, onSuccess } = result.current.manualMutation as unknown as {
      onMutate: () => unknown
      onSuccess: (data: unknown, variables: unknown, sent: unknown) => void
    }
    act(() => onSuccess(undefined, undefined, onMutate()))
    expect(invalidateQueriesMock.mock.calls.map((c) => c[0])).toEqual([
      { queryKey: ['transactions'] },
      { queryKey: ['transaction'] },
      { queryKey: ['profile-transactions'] },
      { queryKey: ['profile-total-earned'] },
      { queryKey: ['payout-requests'] },
      { queryKey: ['payout-request'] },
      { queryKey: ['pending-obligations'] },
      { queryKey: ['finance-summary'] },
      { queryKey: ['documents'] },
      { queryKey: ['invoices'] },
      { queryKey: ['notifications'] },
    ])
    expect(toast.success).toHaveBeenCalledWith('Виплату підтверджено вручну', {
      description: 'Виплату переведено в статус «Оплачено».',
    })
  })
})
