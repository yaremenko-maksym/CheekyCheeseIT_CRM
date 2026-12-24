/**
 * usePayoutPaymentForm — the hash check of the simulated payment in dev, and the reset of both
 * mutations for the next payout. Real query hooks; only the API functions are stubs. The form of
 * the production build is covered by `PayoutDetailDialog.payment.test.tsx`.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { createQueryClient } from '@/lib/query-client'

const { pay, manualConfirm } = vi.hoisted(() => ({ pay: vi.fn(), manualConfirm: vi.fn() }))
vi.mock('../../api', () => ({
  financeApi: {
    getPayoutRequest: vi.fn().mockResolvedValue({ status: 'PENDING', transactions: [] }),
    payPayoutRequest: pay,
    manualConfirmPayout: manualConfirm,
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { usePayoutPaymentForm } from '../usePayoutPaymentForm'

const HASH = `0x${'ab'.repeat(32)}`

function renderForm() {
  const client = createQueryClient()
  return renderHook(({ payoutId }) => usePayoutPaymentForm(payoutId, true), {
    initialProps: { payoutId: 'payout-a' },
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  pay.mockResolvedValue({})
  manualConfirm.mockResolvedValue({})
})

describe('the simulated payment in dev', () => {
  function simulate(hash: string) {
    const view = renderForm()
    act(() => {
      view.result.current.setSimulateMode('success')
      view.result.current.setTxHash(hash)
    })
    expect(view.result.current.submitDisabled).toBe(false)
    act(() => {
      view.result.current.submitPayment()
    })
    return view
  }

  it.each([
    ['no hash', '', {}],
    ['a valid hash', HASH, { txHash: HASH }],
  ])('works with %s', async (_name, hash, sent) => {
    const { result } = simulate(hash)
    await waitFor(() => expect(result.current.onChainStatus).toBe('confirmed'))
    expect(pay).toHaveBeenCalledExactlyOnceWith('payout-a', {
      ...sent,
      simulateResult: 'success',
      txDate: expect.any(String) as string,
    })
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Оплату підтверджено', {
      description: 'Транзакції переведено в статус «Оплачено», рахунки згенеровано.',
    })
  })

  it('refuses a malformed hash, as the server does', async () => {
    const { result } = simulate('0xabc')
    expect(result.current.txHashError).toMatch(/^Некоректний хеш/)
    expect(result.current.onChainStatus).toBe('idle')
    await act(async () => {})
    expect(pay).not.toHaveBeenCalled()
  })

  it('the check in the blockchain stays blocked in dev', () => {
    const { result } = renderForm()
    act(() => {
      result.current.setTxHash(HASH)
    })
    expect(result.current.submitDisabled).toBe(true)
  })
})

it('a manual confirmation succeeds in a form that has no close callback', async () => {
  const { result } = renderForm()
  act(() => {
    result.current.submitManual()
  })
  await waitFor(() => expect(result.current.manualMutation.isIdle).toBe(false))
  await waitFor(() => expect(result.current.manualMutation.isPending).toBe(false))
  expect(result.current.manualMutation.error).toBeNull()
  expect(toast.error).not.toHaveBeenCalled()
})

describe('two presses before the next render', () => {
  it.each([
    ['submitPayment', pay],
    ['submitManual', manualConfirm],
  ] as const)('%s sends one request, and a new one after the answer', async (press, sent) => {
    sent.mockRejectedValue(new Error('refused'))
    const { result } = renderForm()
    act(() => {
      result.current.setSimulateMode('error')
    })
    const twice = () =>
      act(async () => {
        result.current[press]()
        result.current[press]()
      })
    await twice()
    expect(sent).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await twice()
    expect(sent).toHaveBeenCalledTimes(2)
  })

  it('the next payout does not wait for the answer of the one before', async () => {
    pay.mockReturnValue(new Promise(() => {}))
    const { result, rerender } = renderForm()
    act(() => {
      result.current.setSimulateMode('error')
    })
    await act(async () => result.current.submitPayment())
    rerender({ payoutId: 'payout-b' })
    await act(async () => result.current.submitPayment())
    expect(pay.mock.calls.map(([id]) => id as string)).toEqual(['payout-a', 'payout-b'])
  })
})

describe('the next payout starts clean', () => {
  it('drops the error of both mutations', async () => {
    pay.mockRejectedValue(new Error('refused'))
    manualConfirm.mockRejectedValue(new Error('refused'))
    const { result, rerender } = renderForm()
    act(() => {
      result.current.setSimulateMode('error')
    })
    act(() => {
      result.current.submitPayment()
      result.current.submitManual()
    })
    await waitFor(() => {
      expect(result.current.payMutation.error).not.toBeNull()
      expect(result.current.manualMutation.error).not.toBeNull()
    })

    rerender({ payoutId: 'payout-a' })
    expect(result.current.payMutation.error).not.toBeNull()
    expect(result.current.manualMutation.error).not.toBeNull()

    rerender({ payoutId: 'payout-b' })
    await waitFor(() => {
      expect(result.current.payMutation.error).toBeNull()
      expect(result.current.manualMutation.error).toBeNull()
    })
  })
})
