/**
 * A slow connection: the form of row A is sent and closed, and row B is open when the answer comes.
 * The answer belongs to A: it must not close B or keep B's button disabled, and it names A.
 */
import type { ComponentType } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'manager-id', displayName: 'Менеджер', role: 'MANAGER' } }),
}))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockResolvedValue({ data: [] }) } }))

const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('../../../api', () => ({
  financeApi: {
    deleteTransaction: send,
    restoreTransaction: send,
    validateTransaction: send,
    settleSeniorPayoutFromTransaction: send,
    paySalary: send,
    attachReceipt: send,
    updateSeniorIncome: send,
    adminUpdateTransaction: send,
    confirmPayout: send,
    getCashParties: () => Promise.resolve([{ id: 'admin-a', displayName: 'Адмін А' }]),
  },
}))

import { ConfirmPayoutDialog } from '@/components/finance/ConfirmPayoutDialog'
import { AdminEditTransactionDialog } from '../AdminEditTransactionDialog'
import { AttachReceiptSheet } from '../AttachReceiptSheet'
import { DeleteTransactionDialog } from '../DeleteTransactionDialog'
import { EditSeniorIncomeDialog } from '../EditSeniorIncomeDialog'
import { PaySalaryDialog } from '../PaySalaryDialog'
import { RestoreTransactionDialog } from '../RestoreTransactionDialog'
import { SettleSeniorPayoutDialog } from '../SettleSeniorPayoutDialog'
import { ValidateDialog } from '../ValidateDialog'
import { txName } from '../../../utils/late-answer'

type DialogOfRow = ComponentType<{ tx: TransactionDto | null; onClose: () => void }>

const ROW = {
  id: 'row-a',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '500',
  currency: 'USD',
  notes: null,
  salaryMonth: null,
  payoutRequestId: null,
  receiverLabel: null,
  receiverName: null,
  senderName: 'Senior One',
  senderLabel: null,
  projectId: 'project-1',
  projectName: 'Project X',
  receiptDocumentId: null,
  receiptExternalUrl: null,
  payKeepsReceipt: true,
  txDate: null,
  createdAt: '2026-12-01T09:00:00.000Z',
}

const click = (testId: string) => fireEvent.click(screen.getByTestId(testId))
const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })

const onAdvance = vi.fn()
const Validate: DialogOfRow = (props) => (
  <ValidateDialog {...props} queue={props.tx ? [props.tx] : []} onAdvance={onAdvance} />
)

interface Case {
  Dialog: DialogOfRow
  row?: Record<string, unknown>
  /** Fills the form and presses its button. */
  press: () => unknown
  button: string
  /** What a success says; the rest of the dialogs say nothing. */
  says?: string
  /** What only a late success says: on the screen the closed form is the answer. */
  saysLate?: string
  /** A refusal of the row on the screen is a toast here; the other dialogs show it in the form. */
  toastsOwnRefusal?: true
}

const CASES: Record<string, Case> = {
  delete: {
    Dialog: DeleteTransactionDialog,
    press: () => {
      type('delete-tx-reason-input', 'Створена помилково')
      click('delete-tx-confirm-button')
    },
    button: 'delete-tx-confirm-button',
    toastsOwnRefusal: true,
  },
  restore: {
    Dialog: RestoreTransactionDialog,
    press: () => {
      type('restore-tx-reason-input', 'Видалена помилково')
      click('restore-tx-confirm-button')
    },
    button: 'restore-tx-confirm-button',
    toastsOwnRefusal: true,
  },
  validate: {
    Dialog: Validate,
    press: () => {
      click('validate-transaction-confirm')
      click('validate-confirm-ok')
    },
    button: 'validate-transaction-confirm',
  },
  settle: {
    Dialog: SettleSeniorPayoutDialog,
    row: { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT', currency: 'USDT' },
    press: () => click('settle-senior-submit'),
    button: 'settle-senior-submit',
    says: 'Розрахунок із сеньйором проведено',
    toastsOwnRefusal: true,
  },
  'pay a salary': {
    Dialog: PaySalaryDialog,
    row: { type: 'SALARY', status: 'PENDING', currency: 'USDT' },
    press: async () => {
      const amount = screen.getByTestId('pay-salary-amount-field')
      await waitFor(() => expect(within(amount).getByRole('textbox')).toHaveValue('500.00'))
      await screen.findByTestId('pay-salary-account-admin-manager-id')
      click('pay-salary-submit')
    },
    button: 'pay-salary-submit',
    saysLate: 'Оплату підтверджено',
  },
  attach: {
    Dialog: AttachReceiptSheet,
    press: () => {
      click('receipt-input-mode-url')
      type('receipt-input-url-field', 'https://example.com/receipt.png')
      click('attach-receipt-sheet-submit')
    },
    button: 'attach-receipt-sheet-submit',
    says: 'Чек прикріплено',
  },
  'edit of a rejected income': {
    Dialog: EditSeniorIncomeDialog,
    row: { status: 'REJECTED', receiptExternalUrl: 'https://example.com/receipt.png' },
    press: () => click('edit-senior-income-resubmit'),
    button: 'edit-senior-income-resubmit',
  },
  'ADMIN edit': {
    Dialog: AdminEditTransactionDialog,
    row: { type: 'ADMIN_INCOME', receiptExternalUrl: 'https://example.com/receipt.png' },
    press: () => click('admin-edit-save'),
    button: 'admin-edit-save',
  },
  'confirm payout': {
    Dialog: ConfirmPayoutDialog,
    row: { type: 'PAYOUT', status: 'PENDING_PAYMENT', currency: 'USDT' },
    press: async () => {
      click('confirm-payout-method-cash')
      const recipient = screen.getByTestId('confirm-payout-admin-select')
      await waitFor(() => expect(recipient).toBeEnabled())
      fireEvent.keyDown(recipient, { key: 'Enter' })
      fireEvent.click(await screen.findByTestId('confirm-payout-admin-option-manager-id'))
      click('confirm-payout-submit')
    },
    button: 'confirm-payout-submit',
    says: 'Оплату підтверджено',
    toastsOwnRefusal: true,
  },
}

let answer: { resolve: (data: unknown) => void; reject: (error: Error) => void }

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  send.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        answer = { resolve, reject }
      }),
  )
})

describe.each(Object.entries(CASES))('%s', (_name, dialogCase) => {
  const { Dialog, row, press, button, says, saysLate = says, toastsOwnRefusal } = dialogCase
  const onClose = vi.fn()
  const rowA = { ...ROW, ...row } as unknown as TransactionDto
  const rowB = { ...rowA, id: 'row-b', amount: '777' } as TransactionDto

  async function sendRowA() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const page = (tx: TransactionDto | null) => (
      <I18nTestProvider>
        <QueryClientProvider client={client}>
          <Dialog tx={tx} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>
    )
    const { rerender } = render(page(rowA))
    await press()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByTestId(button)).toBeDisabled())
    return (tx: TransactionDto | null) => rerender(page(tx))
  }

  it('its own answer closes the form', async () => {
    await sendRowA()
    await act(async () => answer.resolve({}))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.success).mock.calls).toEqual(says ? [[says]] : [])
  })

  it('its own refusal is told once, in the form or as a toast without a name', async () => {
    await sendRowA()
    await act(async () => answer.reject(new Error('Row A refused')))
    await waitFor(() => expect(screen.getByTestId(button)).toBeEnabled())
    // One argument: the text alone, without the name of the row.
    expect(vi.mocked(toast.error).mock.calls.map((args) => args.length)).toEqual(
      toastsOwnRefusal ? [1] : [],
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['over another row leaves that row open', rowB],
    ['after the form was closed closes nothing', null],
  ])('a success that comes %s and names its own', async (_label, next) => {
    const show = await sendRowA()
    show(null)
    show(next)
    await act(async () => answer.resolve({}))
    expect(onClose).not.toHaveBeenCalled()
    expect(onAdvance).not.toHaveBeenCalled()
    expect(vi.mocked(toast.success).mock.calls).toEqual(
      saysLate ? [[saysLate, { description: txName(rowA) }]] : [],
    )
  })

  it('a refusal that comes over another row is told once and not shown in that form', async () => {
    const show = await sendRowA()
    show(null)
    show(rowB)
    await act(async () => answer.reject(new Error('Row A refused')))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      description: txName(rowA),
    })
    expect(screen.queryByText('Row A refused')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

it('a row is named by its type, receiver and amount', () => {
  const tx = { type: 'SALARY', receiverName: 'Іван', amount: '500', currency: 'USD' } as const
  expect(txName(tx)).toBe('Зарплата · Іван · 500,00\u00a0USD')
  expect(txName({ ...tx, receiverName: null })).toBe('Зарплата · 500,00\u00a0USD')
})

it.each([
  ['SELF_REPAIRABLE', 'Рахунок не перевипущено — збережіть транзакцію ще раз'],
  ['MANUAL_CHECK', 'Рахунок розійшовся із сумою — потрібна ручна звірка'],
])('the invoice warning %s names its row when another one is open', async (state, text) => {
  const client = new QueryClient()
  const rowA = { ...ROW, type: 'ADMIN_INCOME' } as unknown as TransactionDto
  const page = (tx: TransactionDto) => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <AdminEditTransactionDialog tx={tx} onClose={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const { rerender } = render(page(rowA))
  click('admin-edit-save')
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  rerender(page({ ...rowA, id: 'row-b' }))
  await act(async () => answer.resolve({ invoiceReissueIncomplete: state }))
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith(text, { description: txName(rowA) })
})

it("the next row's button does not wait for the first answer", async () => {
  const client = new QueryClient()
  const page = (id: string) => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <AdminEditTransactionDialog
          tx={{ ...ROW, type: 'ADMIN_INCOME', id } as unknown as TransactionDto}
          onClose={() => {}}
        />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const { rerender } = render(page('row-a'))
  click('admin-edit-save')
  await waitFor(() => expect(screen.getByTestId('admin-edit-save')).toBeDisabled())
  rerender(page('row-b'))
  expect(screen.getByTestId('admin-edit-save')).toBeEnabled()
})
