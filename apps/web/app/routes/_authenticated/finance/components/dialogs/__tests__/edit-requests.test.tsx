/**
 * Which fields each edit offers and which request it sends, per kind and status. Who may open which
 * edit is pinned in `row-actions.test.ts` and `receipt-permissions.test.ts`.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const send = vi.hoisted(() => ({
  adminUpdateTransaction: vi.fn(),
  updateSeniorIncome: vi.fn(),
  attachReceipt: vi.fn(),
  getEditCascadePreview: vi.fn(),
}))
vi.mock('@/hooks/use-leave-guard', () => ({ useLeaveGuard: () => ({ status: 'idle' }) }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockResolvedValue({ data: [] }) } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'ADMIN' } }) }))
vi.mock('../../../api', () => ({ financeApi: send }))

import { resetRowWrites } from '../../../row-writes'
import { AdminEditTransactionDialog } from '../AdminEditTransactionDialog'
import { AttachReceiptSheet } from '../AttachReceiptSheet'
import { EditSeniorIncomeDialog } from '../EditSeniorIncomeDialog'

const DOC = '11111111-1111-4111-8111-111111111111'
const LINK = 'https://drive.google.com/file/receipt'

const row = (over: Partial<TransactionDto> = {}) =>
  ({
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PENDING',
    amount: '1200.000000',
    currency: 'USD',
    notes: 'Старі примітки',
    receiverLabel: 'Оренда',
    salaryMonth: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    payoutRequestId: null,
    txDate: '2026-11-09T00:00:00.000Z',
    createdAt: '2026-11-09T10:00:00.000Z',
    updatedAt: '2026-11-09T10:00:00.000Z',
    ...over,
  }) as TransactionDto

type Dialog = (p: { tx: TransactionDto; onClose: () => void }) => React.ReactNode
const open = (Form: Dialog, tx: TransactionDto) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Form tx={tx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  resetRowWrites()
  for (const call of Object.values(send)) call.mockResolvedValue(row({ updatedAt: 't2' }))
})

const amount = () => screen.getByTestId('amount-currency-amount-input')
const category = () => screen.queryByTestId('admin-edit-expense-category-input')
const month = () => screen.queryByTestId('admin-edit-salary-month')
const receipt = () => screen.queryByTestId('receipt-input-mode-url')

describe('admin edit: the fields of each kind', () => {
  it.each([
    ['EXPENSE', { category: true, month: false, receipt: true }],
    ['ADMIN_INCOME', { category: false, month: false, receipt: true }],
    ['SENIOR_INCOME', { category: false, month: false, receipt: true }],
    ['SALARY', { category: false, month: true, receipt: false }],
    ['ADMIN_TRANSFER', { category: false, month: false, receipt: false }],
  ] as const)('%s', (type, fields) => {
    open(AdminEditTransactionDialog, row({ type }))
    expect(amount()).toBeEnabled()
    expect(screen.getByTestId('admin-edit-tx-date')).toBeEnabled()
    expect(screen.getByDisplayValue('Старі примітки')).toBeEnabled()
    expect({ category: !!category(), month: !!month(), receipt: !!receipt() }).toEqual(fields)
  })

  it.each(['DROP_INCOME', 'MANAGER_PAYOUT', 'PAYOUT_CONFIRMED', 'SENIOR_PENDING_PAYOUT'] as const)(
    '%s: a banner, no field and no save',
    (type) => {
      open(AdminEditTransactionDialog, row({ type }))
      expect(screen.queryByTestId('amount-currency-amount-input')).toBeNull()
      expect(screen.queryByTestId('admin-edit-save')).toBeNull()
    },
  )

  it('a row in a payout request: a banner, no save', () => {
    open(AdminEditTransactionDialog, row({ payoutRequestId: DOC }))
    expect(screen.queryByTestId('admin-edit-save')).toBeNull()
  })

  it('a paid row: the currency and the month are locked and say why', () => {
    open(
      AdminEditTransactionDialog,
      row({ type: 'SALARY', status: 'PAID', salaryMonth: '2026-10' }),
    )
    expect(amount()).toBeEnabled()
    expect(screen.getByTestId('admin-edit-locked-currency-note')).toBeInTheDocument()
    expect(screen.getByTestId('admin-edit-locked-salary-month-note')).toBeInTheDocument()
  })
})

describe('the request: what the person changed, and nothing else', () => {
  it('admin edit of the notes', async () => {
    open(AdminEditTransactionDialog, row())
    fireEvent.change(screen.getByDisplayValue('Старі примітки'), { target: { value: 'Нові' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1))
    expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', { notes: 'Нові' })
  })

  it('an unchanged row can be saved again: that is how a voided invoice is made anew', async () => {
    open(
      AdminEditTransactionDialog,
      row({ type: 'SALARY', status: 'PAID', salaryMonth: '2026-10' }),
    )
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', {}))
  })

  it('senior edit of the notes', async () => {
    open(EditSeniorIncomeDialog, row({ type: 'SENIOR_INCOME', status: 'REJECTED' }))
    fireEvent.change(screen.getByDisplayValue('Старі примітки'), { target: { value: 'Нові' } })
    fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
    await waitFor(() => expect(send.updateSeniorIncome).toHaveBeenCalledTimes(1))
    expect(send.updateSeniorIncome).toHaveBeenCalledWith('tx-1', { notes: 'Нові' })
  })

  it('attach a link: both receipt fields, one of them null', async () => {
    open(AttachReceiptSheet, row())
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), { target: { value: LINK } })
    fireEvent.click(screen.getByTestId('attach-receipt-sheet-submit'))
    await waitFor(() => expect(send.attachReceipt).toHaveBeenCalledTimes(1))
    expect(send.attachReceipt).toHaveBeenCalledWith('tx-1', {
      receiptDocumentId: null,
      receiptExternalUrl: LINK,
    })
  })
})
