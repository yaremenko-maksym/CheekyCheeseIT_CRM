/** ConfirmPayoutDialog with a real mutation (mutation round 4): submit, failure text, unknown close. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { resetRowWrites } from '@/routes/_authenticated/finance/row-writes'

const manualConfirmPayout = vi.hoisted(() => vi.fn())
vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: { manualConfirmPayout, confirmPayout: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({ value }: { value: string }) => <input readOnly value={value} />,
}))

import { ConfirmPayoutDialog } from '../ConfirmPayoutDialog'

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => {
  resetRowWrites()
  manualConfirmPayout.mockReset()
})

const TX = {
  id: 'tx-1',
  type: 'PAYOUT',
  status: 'PENDING_PAYMENT',
  amount: '1000',
  currency: 'USDT',
  senderId: 'user-senior',
  senderName: 'Senior One',
  senderLabel: null,
  receiverId: null,
  receiverLabel: 'CheekyCheeseIT',
  receiverName: null,
  projectId: 'proj-1',
  projectName: 'Project X',
  payoutRequestId: 'pr-1',
  payoutRequest: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  notes: null,
  deletedAt: null,
  txDate: null,
  createdAt: '2026-11-30T09:00:00.000Z',
} as unknown as TransactionDto

function setup() {
  const onClose = vi.fn()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ConfirmPayoutDialog tx={TX} onClose={onClose} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  fireEvent.click(screen.getByTestId('confirm-payout-method-company_account'))
  fireEvent.click(screen.getByTestId('confirm-payout-submit'))
  return onClose
}
const axiosFail = (data: unknown) =>
  new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 400,
    data,
  } as AxiosResponse)
const FALLBACK = 'Не вдалося підтвердити оплату'

describe('ConfirmPayoutDialog outcomes', () => {
  it('shows the backend message verbatim and keeps the dialog', async () => {
    manualConfirmPayout.mockRejectedValue(axiosFail({ message: 'Вже підтверджено' }))
    const onClose = setup()
    expect(await screen.findByTestId('confirm-payout-error')).toHaveTextContent('Вже підтверджено')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('an empty backend message falls back', async () => {
    manualConfirmPayout.mockRejectedValue(axiosFail({ message: '' }))
    setup()
    expect(await screen.findByTestId('confirm-payout-error')).toHaveTextContent(FALLBACK)
  })

  it('a list of messages shows the first one', async () => {
    manualConfirmPayout.mockRejectedValue(axiosFail({ message: ['Перше', 'Друге'] }))
    setup()
    expect(await screen.findByTestId('confirm-payout-error')).toHaveTextContent(/^Перше$/)
  })

  it('an empty list falls back', async () => {
    manualConfirmPayout.mockRejectedValue(axiosFail({ message: [] }))
    setup()
    expect(await screen.findByTestId('confirm-payout-error')).toHaveTextContent(FALLBACK)
  })

  it('a non-axios error never shows its body', async () => {
    manualConfirmPayout.mockRejectedValue(
      Object.assign(new Error('x'), { response: { status: 400, data: { message: 'Сире' } } }),
    )
    setup()
    expect(await screen.findByTestId('confirm-payout-error')).toHaveTextContent(FALLBACK)
  })

  it('an unknown outcome closes the dialog without an error', async () => {
    manualConfirmPayout.mockRejectedValue(
      Object.assign(new Error('x'), { response: { status: 504 } }),
    )
    const onClose = setup()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByTestId('confirm-payout-error')).toBeNull()
  })

  it('a body without a message falls back', async () => {
    manualConfirmPayout.mockRejectedValue(axiosFail({}))
    setup()
    expect(await screen.findByTestId('confirm-payout-error')).toHaveTextContent(FALLBACK)
  })

  it('an unknown outcome of a payout the dialog no longer shows does not close it', async () => {
    let reject: (e: unknown) => void = () => {}
    manualConfirmPayout.mockReturnValue(new Promise((_, r) => (reject = r)))
    const onClose = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (t: TransactionDto) => (
      <QueryClientProvider client={qc}>
        <ConfirmPayoutDialog tx={t} onClose={onClose} />
      </QueryClientProvider>
    )
    const view = render(ui(TX), { wrapper: I18nTestProvider })
    fireEvent.click(screen.getByTestId('confirm-payout-method-company_account'))
    fireEvent.click(screen.getByTestId('confirm-payout-submit'))
    await waitFor(() => expect(manualConfirmPayout).toHaveBeenCalled())
    view.rerender(ui({ ...TX, id: 'tx-2', payoutRequestId: 'pr-2' } as TransactionDto))
    reject(Object.assign(new Error('x'), { response: { status: 504 } }))
    await new Promise((r) => setTimeout(r, 30))
    expect(onClose).not.toHaveBeenCalled()
  })
})
