/** ConfirmPayoutDialog with a real mutation (mutation round 4): submit, failure text, unknown close. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { API_ERROR_MESSAGES, type TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { resetRowWrites } from '@/routes/_authenticated/finance/row-writes'

const confirmPayout = vi.hoisted(() => vi.fn())
vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: {
    confirmPayout,
    getCashParties: () => Promise.resolve([{ id: 'admin-a', displayName: 'Адмін А' }]),
  },
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'admin-a', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({ value, onChange }: { value: string; onChange: (day: string) => void }) => (
    <input
      data-testid="confirm-payout-txdate"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}))

import { toast } from 'sonner'
import { ConfirmPayoutDialog } from '../ConfirmPayoutDialog'

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => {
  resetRowWrites()
  confirmPayout.mockReset()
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

async function submitCash() {
  const select = screen.getByTestId('confirm-payout-admin-select')
  await waitFor(() => expect(select).not.toBeDisabled())
  fireEvent.click(select)
  fireEvent.click(await screen.findByTestId('confirm-payout-admin-option-admin-a'))
  fireEvent.click(screen.getByTestId('confirm-payout-method-cash'))
  fireEvent.click(screen.getByTestId('confirm-payout-submit'))
}

async function setup() {
  const onClose = vi.fn()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ConfirmPayoutDialog tx={TX} onClose={onClose} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await submitCash()
  return onClose
}
const axiosFail = (data: unknown) =>
  new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 400,
    data,
  } as AxiosResponse)
const FALLBACK = 'Не вдалося підтвердити оплату'

describe('ConfirmPayoutDialog outcomes', () => {
  // QA-LOW-1 (#1689): the API's `message` is the English fallback of `code`.
  it('a refusal shows the translated reason inline, no toast, and keeps the dialog', async () => {
    const message = 'The specified transaction hash is invalid'
    confirmPayout.mockRejectedValue(
      axiosFail({ statusCode: 400, code: 'FINANCE_TX_HASH_INVALID', message }),
    )
    const onClose = await setup()
    const error = await screen.findByTestId('confirm-payout-error')
    expect(error).toHaveTextContent(API_ERROR_MESSAGES.FINANCE_TX_HASH_INVALID.message!)
    expect(error).toHaveAttribute('role', 'alert')
    expect(toast.error).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('another day takes the reason of a refusal away', async () => {
    confirmPayout.mockRejectedValue(axiosFail(undefined))
    await setup()
    expect(await screen.findByTestId('confirm-payout-error')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('confirm-payout-txdate'), {
      target: { value: '2026-12-01' },
    })
    await waitFor(() =>
      expect(screen.queryByTestId('confirm-payout-error')).not.toBeInTheDocument(),
    )
  })

  it('another day while the answer is on its way does not free the button', async () => {
    confirmPayout.mockReturnValue(new Promise(() => {}))
    await setup()
    const submit = screen.getByTestId('confirm-payout-submit')
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    fireEvent.change(screen.getByTestId('confirm-payout-txdate'), {
      target: { value: '2026-12-01' },
    })
    await act(async () => {})
    expect(submit).toHaveAttribute('aria-busy', 'true')
  })

  it('a refusal with no readable reason falls back to the generic text', async () => {
    confirmPayout.mockRejectedValue({ response: { status: 400 } })
    await setup()
    expect(await screen.findByTestId('confirm-payout-error')).toHaveTextContent(FALLBACK)
  })

  it('an unknown outcome closes the dialog without an error', async () => {
    confirmPayout.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const onClose = await setup()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByTestId('confirm-payout-error')).toBeNull()
  })

  it('an unknown outcome of a payout the dialog no longer shows does not close it', async () => {
    let reject: (e: unknown) => void = () => {}
    confirmPayout.mockReturnValue(new Promise((_, r) => (reject = r)))
    const onClose = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (t: TransactionDto) => (
      <QueryClientProvider client={qc}>
        <ConfirmPayoutDialog tx={t} onClose={onClose} />
      </QueryClientProvider>
    )
    const view = render(ui(TX), { wrapper: I18nTestProvider })
    await submitCash()
    await waitFor(() => expect(confirmPayout).toHaveBeenCalled())
    view.rerender(ui({ ...TX, id: 'tx-2', payoutRequestId: 'pr-2' } as TransactionDto))
    reject(Object.assign(new Error('x'), { response: { status: 504 } }))
    await new Promise((r) => setTimeout(r, 30))
    expect(onClose).not.toHaveBeenCalled()
  })
})
