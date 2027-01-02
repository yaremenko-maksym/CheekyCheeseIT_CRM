/**
 * What the three edits of an existing transaction do between opening and closing: validation, the
 * confirms, each outcome of the save, the way out. The fields and requests per kind are in
 * `edit-requests.test.tsx`; the plan of a paid amount in `cascade-impact-panel.test.tsx`.
 */
import { createRef, type ReactNode } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import {
  ENTERED_AMOUNTS,
  enterAmount,
  expectAmountSent,
  expectHalfTypedAmountRefused,
} from '@/test/enter-amount'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { i18n } from '@/lib/i18n'

const send = vi.hoisted(() => ({
  adminUpdateTransaction: vi.fn(),
  updateSeniorIncome: vi.fn(),
  attachReceipt: vi.fn(),
  getEditCascadePreview: vi.fn(),
  getTransaction: vi.fn(),
}))
const auth = vi.hoisted(() => ({ user: { id: 'u1', role: 'ADMIN' } }))
const guard = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'blocked',
  reset: vi.fn(),
  on: vi.fn((_isOn: boolean) => {}),
}))
const feedback = vi.hoisted(() => ({ snackbar: vi.fn(), undoToast: vi.fn() }))
const media = vi.hoisted(() => ({ fine: true, device: 'desktop' }))
const upload = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-leave-guard', () => ({
  useLeaveGuard: (isOn: boolean) => {
    guard.on(isOn)
    return { status: isOn ? guard.status : 'idle', reset: guard.reset }
  },
}))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => media.device,
}))
vi.mock('@/hooks/use-media-query', async (orig) => ({
  ...(await orig<object>()),
  useMediaQuery: () => media.fine,
}))
vi.mock('@/lib/undo-toast', () => feedback)
vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: (p: {
    value: string
    onChange: (v: string) => void
    disabled?: boolean
    'aria-describedby'?: string
    'aria-invalid'?: boolean
  }) => (
    <input
      data-testid="admin-edit-tx-date"
      aria-describedby={p['aria-describedby']}
      aria-invalid={p['aria-invalid']}
      value={p.value}
      disabled={p.disabled}
      onChange={(e) => p.onChange(e.target.value)}
    />
  ),
}))
vi.mock('@/components/ui/month-picker', () => ({
  MonthPickerField: (p: {
    value: string
    onChange: (v: string) => void
    disabled?: boolean
    'aria-describedby'?: string
    'data-testid'?: string
  }) => (
    <input
      data-testid={p['data-testid']}
      aria-describedby={p['aria-describedby']}
      value={p.value}
      disabled={p.disabled}
      onChange={(e) => p.onChange(e.target.value)}
    />
  ),
}))
vi.mock('../create-transaction/receipt-upload', async (original) => {
  const actual = await original<typeof import('../create-transaction/receipt-upload')>()
  return { ...actual, dropReceiptUpload: vi.fn(actual.dropReceiptUpload) }
})
vi.mock('@/context/auth', () => ({ useAuth: () => auth }))
vi.mock('@/hooks/use-documents', async (original) => ({
  ...(await original<typeof import('@/hooks/use-documents')>()),
  uploadDocument: upload,
}))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockResolvedValue({ data: [] }) } }))
vi.mock('../../../api', () => ({ financeApi: send }))

import { toast } from 'sonner'
import { setSessionCheck } from '@/lib/session-check'
import { getEdit, resetEdits } from '../../../edit-writes'
import { clearSavedRow, useSavedRowRequest } from '../../../open-saved-row'
import { getRowWrite, resetRowWrites, RowWriteHeldError } from '../../../row-writes'
import { AdminEditTransactionDialog } from '../AdminEditTransactionDialog'
import { AttachReceiptSheet } from '../AttachReceiptSheet'
import type { LeaveSheet } from '../CreateTransactionDialog'
import { dropReceiptUpload } from '../create-transaction/receipt-upload'
import { EditSeniorIncomeDialog } from '../EditSeniorIncomeDialog'

const DOC = '11111111-1111-4111-8111-111111111111'
const LINK = 'https://drive.google.com/file/receipt'
const OTHER_LINK = 'https://drive.google.com/file/other'
const BAD_LINK = 'https://etherscan.io/tx/0x12'

const row = (over: Partial<TransactionDto> = {}) =>
  ({
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PENDING',
    amount: '1200.000000',
    currency: 'USD',
    notes: 'Старий опис',
    receiverLabel: 'Оренда',
    salaryMonth: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    payoutRequestId: null,
    projectName: 'Альфа',
    rejectionReason: null,
    txDate: '2026-11-09T00:00:00.000Z',
    createdAt: '2026-11-09T10:00:00.000Z',
    updatedAt: 't1',
    ...over,
  }) as TransactionDto
const income = (over: Partial<TransactionDto> = {}) =>
  row({ type: 'SENIOR_INCOME', status: 'REJECTED', receiverLabel: null, ...over })

type Form = (p: { tx: TransactionDto | null; onClose: () => void }) => ReactNode
interface Kind {
  name: string
  Form: Form
  tx: TransactionDto
  call: Mock
  submit: string
  sheet: string
}
const ADMIN: Kind = {
  name: 'admin',
  Form: AdminEditTransactionDialog,
  tx: row(),
  call: send.adminUpdateTransaction,
  submit: 'admin-edit-save',
  sheet: 'admin-edit',
}
const SENIOR: Kind = {
  name: 'senior',
  Form: EditSeniorIncomeDialog,
  tx: income(),
  call: send.updateSeniorIncome,
  submit: 'edit-senior-income-resubmit',
  sheet: 'edit-senior-income',
}
const RECEIPT: Kind = {
  name: 'receipt',
  Form: AttachReceiptSheet,
  tx: row(),
  call: send.attachReceipt,
  submit: 'attach-receipt-sheet-submit',
  sheet: 'attach-receipt-sheet',
}
const EDITS = [ADMIN, SENIOR]
const ALL = [ADMIN, SENIOR, RECEIPT]

function open({ Form }: Pick<Kind, 'Form'>, tx: TransactionDto | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onClose = vi.fn()
  const at = (next: TransactionDto | null) => (
    <QueryClientProvider client={client}>
      <Form tx={next} onClose={onClose} />
    </QueryClientProvider>
  )
  const view = render(at(tx), { wrapper: I18nTestProvider })
  return { client, onClose, show: (next: TransactionDto | null) => view.rerender(at(next)) }
}

const press = (id: string) => fireEvent.click(screen.getByTestId(id))
const fill = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const amount = () => screen.getByTestId<HTMLInputElement>('amount-currency-amount-input')
const notes = () => screen.getByLabelText<HTMLTextAreaElement>('Опис')
const link = () => screen.getByTestId<HTMLInputElement>('receipt-input-url-field')
const typeLink = (value: string) => {
  press('receipt-input-mode-url')
  fill(link(), value)
}
const tick = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
/** One change that saves without a confirm. */
const change = (kind: Kind, value = 'Новий опис') =>
  kind === RECEIPT ? typeLink(value === 'Новий опис' ? LINK : value) : fill(notes(), value)

const refused = (code?: string, status = 400) =>
  Object.assign(new Error('raw server text'), {
    isAxiosError: true,
    response: { status, data: { statusCode: status, code, message: 'raw server text' } },
  })
const lost = () => Object.assign(new Error('Network Error'), { isAxiosError: true })
function pending() {
  let settle = { resolve: (_: TransactionDto) => {}, reject: (_: unknown) => {} }
  const promise = new Promise<TransactionDto>((resolve, reject) => (settle = { resolve, reject }))
  return { promise, resolve: settle.resolve, reject: settle.reject }
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  resetRowWrites()
  resetEdits()
  auth.user = { id: 'u1', role: 'ADMIN' }
  guard.status = 'idle'
  media.fine = true
  media.device = 'desktop'
  upload.mockReset()
  setSessionCheck({ confirmUserId: () => Promise.resolve('u1'), knownUserId: () => 'u1' })
  for (const kind of ALL) kind.call.mockResolvedValue({ ...kind.tx, updatedAt: 't2' })
  send.getTransaction.mockResolvedValue(row())
})
afterEach(() => vi.restoreAllMocks())

describe('the heading', () => {
  it('names the kind and the amount the row had', () => {
    open(ADMIN, row())
    const sheet = screen.getByTestId('admin-edit')
    expect(within(sheet).getByRole('heading', { name: 'Редагування' })).toBeInTheDocument()
    expect(sheet).toHaveTextContent('Витрата')
    expect(sheet).toHaveTextContent(/було −1\s200,00\sUSD/)
  })

  it('a rejected income says what a save does and why it was rejected', () => {
    open(SENIOR, income({ rejectionReason: 'Немає чека' }))
    expect(screen.getByRole('heading', { name: 'Виправити дохід' })).toBeInTheDocument()
    expect(screen.getByTestId('edit-senior-income-rejection-panel')).toHaveTextContent(
      'Дохід відхилено. Після збереження він знову піде на валідацію.',
    )
    expect(screen.getByTestId('edit-senior-income-rejection-reason')).toHaveTextContent(
      'Немає чека',
    )
    expect(screen.getByText('Альфа')).toBeInTheDocument()
    expect(screen.getByTestId('edit-senior-income-resubmit')).toHaveTextContent(
      'Зберегти й надіслати',
    )
  })

  it('no reason and no project: neither is named', () => {
    open(SENIOR, income({ projectName: null }))
    expect(screen.queryByText('Причина відмови:')).toBeNull()
    expect(screen.queryByText('Проєкт')).toBeNull()
  })

  it('an income that is not rejected any more is only read', () => {
    open(SENIOR, income({ status: 'PENDING' }))
    expect(screen.getByTestId('edit-senior-income-not-editable')).toBeInTheDocument()
    expect(screen.queryByTestId('edit-senior-income-resubmit')).toBeNull()
    expect(screen.getByTestId('edit-senior-income-cancel')).toHaveTextContent('Закрити')
    expect(screen.getByTestId('detail-facts')).toHaveTextContent('Дохід сеньйора')
  })

  it('its facts wait for no rate and leave out what was booked for the company', () => {
    open(SENIOR, income({ status: 'PENDING', currency: 'UAH', originalAmount: '777' }))
    expect(screen.getByTestId('detail-facts')).not.toHaveTextContent(/Курс|Нараховано/)
  })

  it.each([
    [{ payoutRequestId: DOC }, 'вона прив’язана до заявки на виплату'],
    [{ type: 'PAYOUT_CONFIRMED' as const }, 'Суму виплати підтверджено виконаним переказом'],
  ])('a row that cannot be edited says why: %o', (over, text) => {
    open(ADMIN, row(over))
    expect(screen.getByTestId('admin-edit-not-editable')).toHaveTextContent(text)
    // What it holds stands under the reason, read from the row itself.
    expect(screen.getByTestId('detail-facts')).toHaveTextContent('ВалютаUSD')
  })

  it('the facts under that reason wait for no rate and no payout request', () => {
    const paidOut = { type: 'SENIOR_INCOME', payoutRequestId: DOC } as const
    open(ADMIN, row({ ...paidOut, currency: 'UAH', originalAmount: '777' }))
    expect(screen.getByTestId('detail-facts')).toHaveTextContent('ВалютаUAH')
    expect(screen.getByTestId('detail-facts')).not.toHaveTextContent(/Курс|Частка/)
  })

  it('the facts of a payout under that reason promise no sums to come', () => {
    open(ADMIN, row({ type: 'PAYOUT', payoutRequestId: DOC }))
    expect(screen.getByTestId('admin-edit-not-editable')).toBeInTheDocument()
    expect(screen.getByTestId('detail-facts')).toHaveTextContent('ВалютаUSD')
    expect(screen.getByTestId('detail-facts')).not.toHaveTextContent(/Дохід сеньйора|Частка/)
  })

  it('an edit is nothing while no row is chosen', () => {
    open(ADMIN, null)
    expect(screen.queryByTestId('admin-edit')).toBeNull()
  })
})

describe.each(EDITS)('the amount in the $name edit', (kind) => {
  it('one mouse click names a half-typed amount', async () => {
    open(kind, kind.tx)
    await expectHalfTypedAmountRefused(amount(), screen.getByTestId(kind.submit), kind.call)
  })

  it.each(ENTERED_AMOUNTS)('%s, %s: sends %s', async (text, how, sent) => {
    open(kind, kind.tx)
    await enterAmount(amount(), text, how)
    press(kind.submit)
    if (sent !== null) fireEvent.click(await screen.findByTestId('edit-confirm-money-save'))
    await expectAmountSent(kind.call, 'amount', sent)
  })

  it.each([
    ['', 'Вкажіть коректну суму'],
    ['600000', 'Сума не може перевищувати 500 000'],
    ['1.1234567', 'Не більше 6 знаків після коми. Інакше суму буде округлено'],
  ])('"%s" is refused on its field, and the error goes with the first edit', (text, message) => {
    open(kind, kind.tx)
    fill(amount(), text)
    expect(screen.queryByText(message)).toBeNull()
    press(kind.submit)
    expect(amount()).toHaveAccessibleDescription(message)
    expect(amount()).toHaveFocus()
    expect(kind.call).not.toHaveBeenCalled()
    fill(amount(), '500000')
    expect(screen.queryByText(message)).toBeNull()
  })

  it('a stored amount with a fraction opens readable and is not sent again', async () => {
    open(kind, { ...kind.tx, amount: '45.125000' })
    expect(amount()).toHaveValue('45.1250')
    change(kind)
    press(kind.submit)
    await waitFor(() => expect(kind.call).toHaveBeenCalledTimes(1))
    expect(kind.call.mock.calls[0]).toEqual(['tx-1', { notes: 'Новий опис' }])
  })

  it('new money is asked about first, and sent once', async () => {
    open(kind, kind.tx)
    fill(amount(), '1250.5')
    press(kind.submit)
    const confirm = screen.getByTestId('edit-confirm-money')
    const sign = kind === ADMIN ? '−' : '\\+'
    expect(confirm).toHaveTextContent('Старий опис')
    expect(confirm).toHaveTextContent('09 лист. 2026')
    expect(confirm).toHaveTextContent(new RegExp(`Було${sign}1\\s200,00\\sUSD`))
    expect(confirm).toHaveTextContent(new RegExp(`Стане${sign}1\\s250,50\\sUSD`))
    expect(confirm).toHaveTextContent(new RegExp(`Різниця${sign}50,50\\sUSD`))
    expect(kind.call).not.toHaveBeenCalled()

    press('edit-confirm-money-back')
    await waitFor(() => expect(screen.queryByTestId('edit-confirm-money')).toBeNull())
    expect(amount()).toHaveValue('1250.5')
    expect(kind.call).not.toHaveBeenCalled()

    press(kind.submit)
    press('edit-confirm-money-save')
    await waitFor(() => expect(kind.call).toHaveBeenCalledTimes(1))
    expect(kind.call).toHaveBeenCalledWith('tx-1', { amount: 1250.5, currency: 'USD' })
  })
})

it('two currencies have no difference; a row without a text is named by its kind', async () => {
  open(ADMIN, row({ notes: null, currency: 'USDT' }))
  await userEvent.click(screen.getByRole('combobox', { name: /Валюта/ }))
  await userEvent.click(await screen.findByRole('option', { name: /EUR/ }))
  press('admin-edit-save')
  const confirm = screen.getByTestId('edit-confirm-money')
  expect(within(confirm).getByRole('heading')).toHaveTextContent('Витрата')
  expect(confirm).not.toHaveTextContent('Різниця')
  press('edit-confirm-money-save')
  await waitFor(() =>
    expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', {
      amount: 1200,
      currency: 'EUR',
    }),
  )
})

describe('the category of an expense', () => {
  const category = () => screen.getByTestId<HTMLInputElement>('admin-edit-expense-category-input')
  it('keeps an imported text as it is, and a chip fills in its translated one', () => {
    open(ADMIN, row({ receiverLabel: 'RumpUp service' }))
    expect(category()).toHaveValue('RumpUp service')
    press('admin-edit-expense-category-suggestion-0')
    expect(category().value).not.toBe('RumpUp service')
    expect(category()).toHaveValue(
      screen.getByTestId('admin-edit-expense-category-suggestion-0').textContent!,
    )
  })
  it('a category that was there cannot be emptied', () => {
    open(ADMIN, row())
    fill(category(), ' ')
    press('admin-edit-save')
    expect(category()).toHaveAccessibleDescription('Вкажіть категорію витрати')
    expect(category()).toHaveFocus()
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
  })
  it('one that never was does not stop another change', async () => {
    open(ADMIN, row({ receiverLabel: null }))
    expect(category()).toHaveValue('')
    fill(notes(), '')
    press('admin-edit-save')
    await waitFor(() =>
      expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', { notes: null }),
    )
  })
})

describe('the date', () => {
  const date = () => screen.getByTestId<HTMLInputElement>('admin-edit-tx-date')
  const reason = () => screen.getByTestId<HTMLInputElement>('admin-edit-tx-date-reason-input')
  const NEEDS_REASON = 'Вкажіть причину зміни дати'

  it('another day asks for a reason only when it is older than the window', async () => {
    open(ADMIN, row())
    expect(date()).toHaveValue('2026-11-09')
    expect(screen.queryByTestId('admin-edit-tx-date-reason')).toBeNull()
    fill(date(), '2020-01-01')
    press('admin-edit-save')
    expect(reason()).toHaveAccessibleDescription(NEEDS_REASON)
    expect(reason()).toHaveFocus()
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
    fill(reason(), '  Пізня виписка ')
    expect(screen.queryByText(NEEDS_REASON)).toBeNull()
    press('admin-edit-save')
    await waitFor(() =>
      expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', {
        txDate: '2020-01-01',
        backdateReason: 'Пізня виписка',
      }),
    )
  })

  it('a recent day goes without one', async () => {
    const today = new Date().toISOString().slice(0, 10)
    open(ADMIN, row())
    fill(date(), today)
    press('admin-edit-save')
    await waitFor(() =>
      expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', { txDate: today }),
    )
  })

  it('the server may ask for a reason this device did not: the field says so, once', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(
      refused('FINANCE_TX_DATE_EDIT_REASON_REQUIRED'),
    )
    open(ADMIN, row())
    fill(date(), new Date().toISOString().slice(0, 10))
    press('admin-edit-save')
    await waitFor(() => expect(reason()).toHaveAccessibleDescription(NEEDS_REASON))
    expect(reason()).toHaveFocus()
    expect(screen.queryByTestId('edit-outcome')).toBeNull()
    fill(reason(), 'Пізня виписка')
    expect(screen.queryByText(NEEDS_REASON)).toBeNull()
    expect(screen.queryByTestId('edit-outcome')).toBeNull()
  })

  it('a refusal of the day itself stands under the day too, until another one is picked (RF-L-4)', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(refused('FINANCE_TX_DATE_IN_FUTURE'))
    open(ADMIN, row())
    const today = new Date().toISOString().slice(0, 10)
    fill(date(), today)
    press('admin-edit-save')
    const said = await screen.findByTestId('admin-edit-tx-date-error')
    expect(date()).toHaveAttribute('aria-invalid', 'true')
    expect(date()).toHaveAttribute('aria-describedby', said.id)
    expect(screen.getByTestId('edit-outcome')).toHaveTextContent(said.textContent!)
    fill(date(), '2026-12-01')
    expect(screen.queryByTestId('admin-edit-tx-date-error')).not.toBeInTheDocument()
    expect(date()).not.toHaveAttribute('aria-invalid')
  })

  it('another refusal marks no day', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(refused('GENERIC'))
    open(ADMIN, row())
    fill(date(), new Date().toISOString().slice(0, 10))
    press('admin-edit-save')
    await screen.findByTestId('edit-outcome')
    expect(screen.queryByTestId('admin-edit-tx-date-error')).not.toBeInTheDocument()
  })

  it('a locked one cannot be changed', () => {
    open(ADMIN, row({ isDateLocked: true }))
    expect(date()).toBeDisabled()
  })
})

describe('the receipt in an edit form', () => {
  const stored = { receiptDocumentId: DOC }
  it.each(EDITS)('$name: a stored one stays unless it is replaced', async (kind) => {
    open(kind, { ...kind.tx, ...stored })
    expect(screen.getByTestId('current-receipt')).toHaveTextContent('Поточний чек')
    press('current-receipt-replace')
    expect(screen.getByTestId('receipt-pick')).toHaveFocus()
    expect(screen.getByTestId('current-receipt')).not.toHaveTextContent('буде замінено')
    typeLink(LINK)
    expect(screen.getByTestId('current-receipt')).toHaveTextContent('буде замінено')
    press('current-receipt-keep')
    expect(screen.getByTestId('current-receipt-replace')).toHaveFocus()
    expect(screen.queryByTestId('receipt-block')).toBeNull()
    press('current-receipt-replace')
    typeLink(OTHER_LINK)
    press(kind.submit)
    await waitFor(() =>
      expect(kind.call).toHaveBeenCalledWith('tx-1', {
        receiptDocumentId: null,
        receiptExternalUrl: OTHER_LINK,
      }),
    )
  })

  it.each(EDITS)('$name: is taken away only by its own button', async (kind) => {
    open(kind, { ...kind.tx, ...stored })
    press('current-receipt-remove')
    expect(screen.getByTestId('current-receipt')).toHaveTextContent('буде видалено')
    expect(screen.getByTestId('current-receipt-keep')).toHaveFocus()
    press(kind.submit)
    await waitFor(() =>
      expect(kind.call).toHaveBeenCalledWith('tx-1', {
        receiptDocumentId: null,
        receiptExternalUrl: null,
      }),
    )
  })

  it.each(ALL)('$name: a wrong link is refused on its field by the first click', (kind) => {
    open(kind, kind.tx)
    typeLink(BAD_LINK)
    // The press leaves the focus in the field (`keepFieldFocus`), so the click is not lost.
    expect(fireEvent.mouseDown(screen.getByTestId(kind.submit))).toBe(false)
    press(kind.submit)
    expect(link()).toHaveAttribute('aria-invalid', 'true')
    expect(link()).toHaveFocus()
    expect(kind.call).not.toHaveBeenCalled()
  })

  it('receipt: a link to another site is refused on a USDT row before the request', () => {
    open(RECEIPT, row({ currency: 'USDT' }))
    fireEvent.change(link(), { target: { value: OTHER_LINK } })
    press(RECEIPT.submit)
    expect(link()).toHaveAccessibleDescription(/Посилання має вести на etherscan.io/)
    expect(RECEIPT.call).not.toHaveBeenCalled()
  })

  it.each(ALL)('$name: a new http:// link is refused on its field', (kind) => {
    open(kind, kind.tx)
    typeLink('http://not-https.example/receipt.jpg')
    press(kind.submit)
    expect(link()).toHaveAttribute('aria-invalid', 'true')
    expect(
      screen.getByText('Введіть повне посилання, яке починається з https://'),
    ).toBeInTheDocument()
    expect(kind.call).not.toHaveBeenCalled()
  })

  it('a stored http:// link never stops another change', async () => {
    open(ADMIN, row({ receiptExternalUrl: 'http://old.example/receipt' }))
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() =>
      expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', { notes: 'Новий опис' }),
    )
  })

  it('a file still on its way is waited for, then sent as a document of this row', async () => {
    let done = (_: { id: string }) => {}
    upload.mockReturnValue(new Promise((resolve) => (done = resolve)))
    open(ADMIN, row())
    const file = new File(['x'], 'чек.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('receipt-input-file'), { target: { files: [file] } })
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ file, transactionId: 'tx-1' }))
    press('admin-edit-save')
    expect(screen.getByText('Чек ще завантажується')).toBeInTheDocument()
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
    await act(async () => done({ id: DOC }))
    press('admin-edit-save')
    await waitFor(() =>
      expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', {
        receiptDocumentId: DOC,
        receiptExternalUrl: null,
      }),
    )
  })
})

describe('attach a receipt', () => {
  it('nothing chosen: the block says what is missing', () => {
    open(RECEIPT, row())
    expect(screen.getByRole('heading', { name: 'Прикріпити чек' })).toBeInTheDocument()
    expect(screen.getByTestId('attach-receipt-sheet')).toHaveTextContent('Альфа')
    expect(screen.getByTestId('attach-receipt-sheet')).toHaveTextContent('09 лист. 2026')
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toHaveTextContent('Прикріпити')
    press('attach-receipt-sheet-submit')
    expect(
      screen.getByText('Прикріпіть чек або вкажіть посилання на підтвердження'),
    ).toBeInTheDocument()
    expect(send.attachReceipt).not.toHaveBeenCalled()
  })

  it.each([
    [{ projectName: null }, 'Старий опис'],
    [{ projectName: null, notes: null }, 'Витрата'],
  ])('the summary names the row by what it has: %o', (over, text) => {
    open(RECEIPT, row(over))
    expect(screen.getByTestId('attach-receipt-sheet')).toHaveTextContent(text)
  })

  it('only a link for USDT', () => {
    open(RECEIPT, row({ currency: 'USDT' }))
    expect(link()).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-file')).toBeNull()
  })

  it('a stored receipt is replaced after a question, and never removed here', async () => {
    open(RECEIPT, row({ receiptDocumentId: DOC }))
    expect(screen.getByRole('heading', { name: 'Замінити чек' })).toBeInTheDocument()
    expect(screen.queryByTestId('current-receipt-remove')).toBeNull()
    expect(screen.queryByTestId('current-receipt-replace')).toBeNull()
    typeLink(LINK)
    press('attach-receipt-sheet-submit')
    expect(screen.getByTestId('attach-receipt-confirm')).toHaveTextContent(
      'Старий файл або посилання буде видалено без можливості відновлення.',
    )
    press('attach-receipt-confirm-safe')
    expect(send.attachReceipt).not.toHaveBeenCalled()
    press('attach-receipt-sheet-submit')
    press('attach-receipt-confirm-act')
    await waitFor(() => expect(send.attachReceipt).toHaveBeenCalledTimes(1))
    expect(send.attachReceipt).toHaveBeenCalledWith('tx-1', {
      receiptDocumentId: null,
      receiptExternalUrl: LINK,
    })
    expect(feedback.snackbar.mock.lastCall![0].message.message).toMatch(/^Чек замінено/)
  })

  it('a wrong link is refused before the question', () => {
    open(RECEIPT, row({ receiptDocumentId: DOC }))
    typeLink(BAD_LINK)
    press('attach-receipt-sheet-submit')
    expect(screen.queryByTestId('attach-receipt-confirm')).toBeNull()
    expect(link()).toHaveFocus()
  })

  it('a stored receipt waits for a change: nothing chosen, or the stored link again', () => {
    const { onClose } = open(RECEIPT, row({ receiptExternalUrl: LINK }))
    const hint = 'Щоб замінити чек, виберіть інший файл або вкажіть інше посилання.'
    const submit = screen.getByTestId('attach-receipt-sheet-submit')
    const waits = () => {
      expect(submit).toHaveAttribute('aria-disabled', 'true')
      expect(submit).toHaveAccessibleDescription(hint)
      press('attach-receipt-sheet-submit')
      expect(screen.queryByTestId('attach-receipt-confirm')).toBeNull()
      expect(screen.queryByText('Прикріпіть чек або вкажіть посилання на підтвердження')).toBeNull()
    }
    waits()
    typeLink(LINK)
    waits()
    fill(link(), OTHER_LINK)
    expect(submit).toHaveAttribute('aria-disabled', 'false')
    expect(screen.queryByText(hint)).toBeNull()
    fill(link(), '')
    waits()
    expect(onClose).not.toHaveBeenCalled()
    expect(send.attachReceipt).not.toHaveBeenCalled()
  })

  it('a first receipt has nothing to change: no hint', () => {
    open(RECEIPT, row())
    expect(screen.queryByText(/^Щоб замінити чек/)).toBeNull()
    expect(screen.getByTestId('attach-receipt-sheet-submit')).toHaveAttribute(
      'aria-disabled',
      'false',
    )
  })

  it('a file that replaces the stored one is waited for, without the hint', () => {
    upload.mockReturnValue(new Promise(() => {}))
    open(RECEIPT, row({ receiptDocumentId: DOC }))
    fireEvent.change(screen.getByTestId('receipt-input-file'), {
      target: { files: [new File(['x'], 'чек.png', { type: 'image/png' })] },
    })
    expect(screen.queryByText(/^Щоб замінити чек/)).toBeNull()
    press('attach-receipt-sheet-submit')
    expect(screen.getByText('Чек ще завантажується')).toBeInTheDocument()
    expect(send.attachReceipt).not.toHaveBeenCalled()
  })
})

describe.each(ALL)('a save of the $name edit', (kind) => {
  it('two presses before the next render send one request (#1906)', async () => {
    kind.call.mockReturnValue(pending().promise)
    open(kind, kind.tx)
    change(kind)
    const submit = screen.getByTestId(kind.submit)
    act(() => {
      submit.click()
      submit.click()
    })
    await tick()
    expect(kind.call).toHaveBeenCalledTimes(1)
    expect(submit).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a stored link typed away and back shows no error, a changed one does (#1906)', () => {
    open(kind, { ...kind.tx, receiptExternalUrl: BAD_LINK })
    if (kind !== RECEIPT) press('current-receipt-replace')
    typeLink(`${BAD_LINK}34`)
    fireEvent.blur(link())
    expect(link()).toHaveAttribute('aria-invalid', 'true')
    fill(link(), BAD_LINK)
    fireEvent.blur(link())
    expect(link()).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('one press is one request; the form keeps its place, locked', async () => {
    const answer = pending()
    kind.call.mockReturnValue(answer.promise)
    const { onClose } = open(kind, kind.tx)
    change(kind)
    const label = screen.getByTestId(kind.submit).textContent
    press(kind.submit)
    press(kind.submit)
    await tick()
    press(kind.submit)
    expect(kind.call).toHaveBeenCalledTimes(1)
    const submit = screen.getByTestId(kind.submit)
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    expect(submit).toHaveAttribute('aria-busy', 'true')
    expect(submit).toBeEnabled()
    expect(submit.textContent).toBe(label)
    expect(screen.getByTestId('edit-spinner')).toBeInTheDocument()
    expect(within(screen.getByTestId(kind.sheet)).getByText('Зберігаємо')).toBeInTheDocument()
    expect(kind === RECEIPT ? link() : notes()).toBeDisabled()
    expect(screen.getByTestId(`${kind.sheet}-cancel`)).toHaveTextContent('Закрити')
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => answer.resolve({ ...kind.tx, updatedAt: 't2' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a refusal keeps the values and says why; the next press sends them again', async () => {
    kind.call.mockRejectedValueOnce(refused('FINANCE_EDIT_REJECTED_ONLY'))
    const { onClose } = open(kind, kind.tx)
    change(kind)
    press(kind.submit)
    const alert = await screen.findByTestId('edit-outcome')
    expect(alert).toHaveAttribute('data-phase', 'failed')
    expect(alert).toHaveTextContent('Зміни не збережено')
    expect(alert).toHaveTextContent('Редагувати можна лише відхилені транзакції')
    expect(alert).not.toHaveTextContent('raw server text')
    expect(getRowWrite('tx-1')).toBeUndefined()
    expect(onClose).not.toHaveBeenCalled()
    press(kind.submit)
    await waitFor(() => expect(kind.call).toHaveBeenCalledTimes(2))
    expect(kind.call.mock.calls[1]).toEqual(kind.call.mock.calls[0])
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('offline nothing is sent, and it says so', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    open(kind, kind.tx)
    change(kind)
    press(kind.submit)
    expect(await screen.findByTestId('edit-outcome')).toHaveTextContent(
      'Немає з’єднання. Нічого не змінено, дані у формі залишились.',
    )
    expect(kind.call).not.toHaveBeenCalled()
  })

  it('a sign-in that could not be checked: nothing is sent again', async () => {
    kind.call.mockRejectedValueOnce(refused())
    open(kind, kind.tx)
    change(kind)
    press(kind.submit)
    await screen.findByTestId('edit-outcome')
    setSessionCheck({
      confirmUserId: () => Promise.resolve(undefined),
      knownUserId: () => undefined,
    })
    press(kind.submit)
    expect(await screen.findByText(/Не вдалося перевірити вхід/)).toBeInTheDocument()
    expect(kind.call).toHaveBeenCalledTimes(1)
  })

  it('no answer: the form closes, the row stays marked and a second save is not sent', async () => {
    kind.call.mockRejectedValueOnce(lost())
    send.getTransaction.mockRejectedValue(lost())
    const { onClose, show } = open(kind, kind.tx)
    change(kind)
    press(kind.submit)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(getRowWrite('tx-1')?.phase).toBe('unknown')
    show(null)
    show(kind.tx)
    const alert = await screen.findByTestId('edit-outcome')
    expect(alert).toHaveTextContent('Невідомо, чи збережено зміни')
    expect(alert).toHaveTextContent('Не вдалося перевірити, що збережено.')
    press(kind.submit)
    await tick()
    expect(kind.call).toHaveBeenCalledTimes(1)
    const before = send.getTransaction.mock.calls.length
    send.getTransaction.mockResolvedValue(kind.tx)
    press('edit-check')
    await tick()
    expect(send.getTransaction).toHaveBeenCalledTimes(before + 1)
    expect(alert).toHaveTextContent('Перевіряємо, що збережено.')
  })

  it.each([
    ['a refusal', () => refused()],
    ['a stale plan', () => refused('FINANCE_CASCADE_PREVIEW_STALE', 409)],
    ['no answer', lost],
  ])('%s for the first row leaves the form of the second alone', async (_, error) => {
    const answer = pending()
    kind.call.mockReturnValueOnce(answer.promise)
    const { onClose, show } = open(kind, kind.tx)
    change(kind)
    press(kind.submit)
    show({ ...kind.tx, id: 'tx-2' })
    await act(async () => answer.reject(error()))
    await tick()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByTestId('edit-outcome')).toBeNull()
    expect(screen.getByTestId(kind.submit)).toHaveAttribute('aria-disabled', 'false')
  })

  it('no answer does not close the same row opened again: it says what is known', async () => {
    const answer = pending()
    kind.call.mockReturnValueOnce(answer.promise)
    send.getTransaction.mockRejectedValue(lost())
    const { onClose, show } = open(kind, kind.tx)
    change(kind)
    press(kind.submit)
    show(null)
    show(kind.tx)
    expect(screen.getByTestId(kind.submit)).toHaveAttribute('aria-busy', 'true')
    await act(async () => answer.reject(lost()))
    await tick()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('edit-outcome')).toHaveAttribute('data-phase', 'unknown')
  })

  it('an answer for the first row never touches the form of the second', async () => {
    const answer = pending()
    kind.call.mockReturnValueOnce(answer.promise)
    const { onClose, show } = open(kind, kind.tx)
    change(kind)
    press(kind.submit)
    show({ ...kind.tx, id: 'tx-2' })
    change(kind, kind === RECEIPT ? OTHER_LINK : 'Для другої')
    await act(async () => answer.resolve({ ...kind.tx, updatedAt: 't2' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(kind === RECEIPT ? link() : notes()).toHaveValue(
      kind === RECEIPT ? OTHER_LINK : 'Для другої',
    )
    press(kind.submit)
    await waitFor(() => expect(kind.call).toHaveBeenCalledTimes(2))
    expect(kind.call.mock.calls[1]![0]).toBe('tx-2')
  })
})

describe('after a check', () => {
  const settle = (phase: 'check' | 'unchanged', now: TransactionDto) =>
    act(async () => {
      vi.setSystemTime(Date.now() + 80_000)
      send.getTransaction.mockResolvedValue(now)
      press('edit-check')
      await Promise.resolve()
      expect(['check', 'unchanged']).toContain(phase)
    })
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-11-11T12:00:00.000Z')
    send.adminUpdateTransaction.mockRejectedValueOnce(lost())
    send.getTransaction.mockRejectedValue(lost())
  })
  afterEach(() => vi.useRealTimers())

  async function lose(request: () => void, tx = row()) {
    const { show, onClose } = open(ADMIN, tx)
    request()
    press('admin-edit-save')
    const confirm = screen.queryByTestId('edit-confirm-money-save')
    if (confirm) fireEvent.click(confirm)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    show(null)
    show(tx)
  }

  it('somebody took the row into a payout request: «Перевірити ще раз» shows it, only to be read', async () => {
    await lose(() => fill(notes(), 'Новий опис'))
    await settle('check', row({ notes: 'Чуже', payoutRequestId: 'pr-1', updatedAt: 't9' }))
    expect(await screen.findByTestId('admin-edit-not-editable')).toHaveTextContent(
      'вона прив’язана до заявки на виплату',
    )
    expect(screen.getByTestId('edit-outcome')).toHaveTextContent('Перевірте транзакцію')
    expect(screen.getByTestId('edit-entered')).toHaveTextContent('Новий опис')
    expect(screen.queryByTestId('admin-edit-save')).toBeNull()
    expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1)
  })

  it('nothing was saved: what was typed is still there and can be saved', async () => {
    await lose(() => fill(notes(), 'Новий опис'))
    await settle('unchanged', row())
    await waitFor(() =>
      expect(screen.getByTestId('edit-outcome')).toHaveTextContent(
        'Транзакцію перевірено: змін у ній немає. Введене залишилось. Збережіть ще раз.',
      ),
    )
    expect(notes()).toHaveValue('Новий опис')
    press('admin-edit-save')
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(2))
  })

  it('another state: the form shows it beside what was typed, and starts from it', async () => {
    await lose(() => fill(notes(), 'Новий опис'))
    await settle('check', row({ notes: 'Їхній опис', updatedAt: 't3' }))
    await waitFor(() => expect(notes()).toHaveValue('Їхній опис'))
    expect(screen.getByTestId('edit-outcome')).toHaveTextContent('Перевірте транзакцію')
    expect(screen.getByTestId('edit-entered')).toHaveTextContent('Ви вводили:ОписНовий опис')
    expect(screen.getByTestId('edit-outcome')).toHaveTextContent(
      'Частину змін могли зберегти, або транзакцію змінили. Звірте значення, перш ніж зберігати ще раз.',
    )
    expect(screen.queryByTestId('edit-check')).toBeNull()
    fill(notes(), 'Разом')
    press('admin-edit-save')
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(2))
    expect(send.adminUpdateTransaction).toHaveBeenLastCalledWith('tx-1', { notes: 'Разом' })
  })

  it.each([
    [row(), () => fill(notes(), ''), 'ОписБез опису'],
    [
      row(),
      () => {
        fill(amount(), '1300,5')
        fill(screen.getByTestId('admin-edit-expense-category-input'), 'Офіс')
        fill(screen.getByTestId('admin-edit-tx-date'), '2026-11-08')
      },
      'Сума1300,5ВалютаUSDКатегоріяОфісДата08.11.2026',
    ],
    [
      row({ type: 'SALARY', salaryMonth: '2026-10' }),
      () => fill(screen.getByTestId('admin-edit-salary-month'), '2026-09'),
      'Місяцьвересень 2026 р.',
    ],
  ])('every value that was typed is named: %#', async (tx, type, text) => {
    await lose(type, tx)
    await settle('check', { ...tx, notes: 'Їхній опис', updatedAt: 't3' })
    await waitFor(() =>
      expect(screen.getByTestId('edit-entered')).toHaveTextContent(`Ви вводили:${text}`),
    )
  })

  it('the currency too', async () => {
    const user = userEvent.setup()
    const { show, onClose } = open(ADMIN, row())
    await user.click(screen.getByRole('combobox', { name: /Валюта/ }))
    await user.click(await screen.findByRole('option', { name: 'EUR' }))
    press('admin-edit-save')
    press('edit-confirm-money-save')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    show(null)
    show(row())
    await settle('check', row({ updatedAt: 't3' }))
    expect(await screen.findByTestId('edit-entered')).toHaveTextContent('Сума1200ВалютаEUR')
  })

  it('a removed receipt is no value to list', async () => {
    await lose(() => typeLink(LINK))
    await settle('check', row({ updatedAt: 't3' }))
    await waitFor(() =>
      expect(screen.getByTestId('edit-outcome')).toHaveAttribute('data-phase', 'check'),
    )
    expect(screen.queryByTestId('edit-entered')).toBeNull()
  })
})

describe('a saved edit', () => {
  it('is in the lists at once, and everything it touches is asked again', async () => {
    const { client } = open(ADMIN, row())
    client.setQueryData(['transactions', { page: 1 }], [row(), row({ id: 'tx-2' })])
    client.setQueryData(['transactions', 'count'], 2)
    const asked = vi.spyOn(client, 'invalidateQueries')
    send.adminUpdateTransaction.mockResolvedValue(row({ notes: 'Новий опис', updatedAt: 't2' }))
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(asked).toHaveBeenCalled())
    const rows = client.getQueryData<TransactionDto[]>(['transactions', { page: 1 }])!
    expect(rows.map((r) => r.notes)).toEqual(['Новий опис', 'Старий опис'])
    expect(client.getQueryData(['transactions', 'count'])).toBe(2)
    expect(client.getQueryData(['transaction', 'tx-1'])).toMatchObject({ updatedAt: 't2' })
    expect(asked.mock.calls.map(([filter]) => filter!.queryKey)).toEqual([
      ['transactions'],
      ['transaction', 'tx-1'],
      ['finance-summary'],
      ['invoices'],
      ['documents'],
      ['admin', 'summary'],
    ])
  })

  it.each([
    [
      SENIOR,
      [['transactions'], ['transaction', 'tx-1'], ['finance-summary'], ['senior', 'summary']],
    ],
    [RECEIPT, [['transactions'], ['transaction', 'tx-1']]],
  ])('$name asks only for what it can change', async (kind, keys) => {
    const { client } = open(kind, kind.tx)
    const asked = vi.spyOn(client, 'invalidateQueries')
    change(kind)
    press(kind.submit)
    await waitFor(() => expect(asked).toHaveBeenCalled())
    expect(asked.mock.calls.map(([filter]) => filter!.queryKey)).toEqual(keys)
  })

  it('the first save goes out at once, also when nobody can say who is signed in', async () => {
    setSessionCheck({
      confirmUserId: () => Promise.resolve(undefined),
      knownUserId: () => 'u1',
    })
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1))
  })

  it('details can be taken back: the undo is one more edit, of these fields only', async () => {
    open(ADMIN, row())
    send.adminUpdateTransaction.mockResolvedValue(row({ notes: 'Новий опис', updatedAt: 't2' }))
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    const confirm = vi.fn(() => Promise.resolve('u1'))
    setSessionCheck({ confirmUserId: confirm, knownUserId: () => 'u1' })
    send.getTransaction.mockResolvedValue(row({ notes: 'Новий опис', receiverLabel: 'Оренда' }))
    await act(() => feedback.undoToast.mock.lastCall![0].undo())
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(send.adminUpdateTransaction).toHaveBeenLastCalledWith('tx-1', { notes: 'Старий опис' })
    expect(feedback.snackbar.mock.lastCall![0].message.message).toMatch(/^Зміни скасовано/)
  })

  it('an undo under another sign-in is not sent', async () => {
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    setSessionCheck({ confirmUserId: () => Promise.resolve('u2'), knownUserId: () => 'u1' })
    await act(() => feedback.undoToast.mock.lastCall![0].undo())
    expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1)
  })

  it('an undo that failed keeps the old values ready to be sent again', async () => {
    open(ADMIN, row())
    send.adminUpdateTransaction.mockResolvedValueOnce(row({ notes: 'Новий опис', updatedAt: 't2' }))
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    send.adminUpdateTransaction.mockRejectedValueOnce(refused())
    send.getTransaction.mockResolvedValue(row({ notes: 'Новий опис', receiverLabel: 'Оренда' }))
    await act(() => feedback.undoToast.mock.lastCall![0].undo())
    expect(getEdit('tx-1')).toMatchObject({
      phase: 'failed',
      form: { notes: 'Старий опис', category: 'Оренда' },
    })
  })

  it('new money has no undo, but a way to the row', async () => {
    open(SENIOR, income())
    fill(amount(), '10')
    press('edit-senior-income-resubmit')
    press('edit-confirm-money-save')
    await waitFor(() => expect(feedback.snackbar).toHaveBeenCalledTimes(1))
    expect(feedback.undoToast).not.toHaveBeenCalled()
    expect(feedback.snackbar.mock.lastCall![0]).toMatchObject({
      action: { label: { message: 'Відкрити' } },
    })
  })
})

describe('leaving', () => {
  it('an untouched form closes at once', () => {
    const { onClose } = open(ADMIN, row())
    press('admin-edit-cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a changed one asks first, by its button and by Escape', async () => {
    const { onClose } = open(ADMIN, row())
    change(ADMIN)
    expect(guard.on).toHaveBeenLastCalledWith(true)
    press('admin-edit-cancel')
    expect(screen.getByTestId('edit-dirty-close')).toHaveTextContent('Введені зміни не збережуться')
    press('edit-dirty-close-safe')
    await waitFor(() => expect(screen.queryByTestId('edit-dirty-close')).toBeNull())
    expect(notes()).toHaveValue('Новий опис')
    fireEvent.keyDown(notes(), { key: 'Escape' })
    press('edit-dirty-close-act')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a navigation is held by the same question', () => {
    guard.status = 'blocked'
    const { onClose } = open(ADMIN, row())
    expect(screen.queryByTestId('edit-dirty-close')).toBeNull()
    change(ADMIN)
    press('edit-dirty-close-safe')
    expect(guard.reset).toHaveBeenCalledTimes(1)
    press('edit-dirty-close-act')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a failed edit that is let go of is gone', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(refused())
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await screen.findByTestId('edit-outcome')
    press('admin-edit-cancel')
    press('edit-dirty-close-act')
    expect(getEdit('tx-1')).toBeUndefined()
  })

  it('a save on its way can be left without a question and goes on', async () => {
    const answer = pending()
    send.adminUpdateTransaction.mockReturnValue(answer.promise)
    const { onClose, show } = open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await tick()
    expect(guard.on).toHaveBeenLastCalledWith(false)
    press('admin-edit-cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
    show(null)
    await act(async () => answer.resolve(row({ updatedAt: 't2' })))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(feedback.undoToast).toHaveBeenCalledTimes(1)
  })

  it('the same row opened again starts from the row; another person sees nothing of it', () => {
    const { show } = open(ADMIN, row())
    change(ADMIN)
    show(null)
    show(row())
    expect(notes()).toHaveValue('Старий опис')
    change(ADMIN)
    auth.user = { id: 'u2', role: 'ADMIN' }
    show(row())
    expect(notes()).toHaveValue('Старий опис')
  })

  it('a list that reads the row again does not touch what is typed', () => {
    const { show } = open(ADMIN, row())
    change(ADMIN)
    show(row({ notes: 'Їхній опис', updatedAt: 't3' }))
    expect(notes()).toHaveValue('Новий опис')
  })
})

describe('the keyboard', () => {
  it('Enter in a field saves with a mouse at hand, Cmd+Enter from anywhere', async () => {
    open(ADMIN, row())
    change(ADMIN)
    fireEvent.keyDown(notes(), { key: 'Enter' })
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
    fireEvent.keyDown(notes(), { key: 'Enter', metaKey: true })
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1))
  })
  it('Enter in the amount saves', async () => {
    open(ADMIN, row())
    change(ADMIN)
    fireEvent.keyDown(amount(), { key: 'Enter' })
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1))
  })
  it('on touch Enter only closes the keyboard', () => {
    media.fine = false
    open(ADMIN, row())
    change(ADMIN)
    act(() => amount().focus())
    fireEvent.keyDown(amount(), { key: 'Enter' })
    expect(amount()).not.toHaveFocus()
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
    fireEvent.keyDown(amount(), { key: 'Enter', isComposing: true, ctrlKey: true })
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
  })
})

describe('a form that is held or refused', () => {
  const file = new File(['x'], 'чек.png', { type: 'image/png' })
  const pick = () => {
    fireEvent.change(screen.getByTestId('receipt-input-file'), { target: { files: [file] } })
    // The field itself lets go of what it held before.
    vi.mocked(dropReceiptUpload).mockClear()
  }
  const dropped = () => vi.mocked(dropReceiptUpload)

  it('the alert is shown for an outcome only, and is scrolled to', async () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const answer = pending()
    send.adminUpdateTransaction.mockReturnValueOnce(answer.promise)
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    expect(screen.queryByTestId('edit-outcome')).toBeNull()
    const wordless = { isAxiosError: true, response: { status: 400, data: {} } }
    await act(async () => answer.reject(wordless))
    expect(await screen.findByTestId('edit-outcome')).toHaveTextContent(
      'Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.',
    )
    expect(screen.queryByTestId('edit-entered')).toBeNull()
    expect(screen.queryByTestId('edit-check')).toBeNull()
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('another write holds the row: the text of that refusal is said as it is', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(new RowWriteHeldError('pending'))
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    expect(await screen.findByTestId('edit-outcome')).toHaveTextContent(
      new RowWriteHeldError('pending').message,
    )
  })

  it('no answer: the fields are closed, and a press on the save asks nothing', async () => {
    send.getTransaction.mockRejectedValue(lost())
    send.updateSeniorIncome.mockRejectedValueOnce(lost())
    const { show, onClose } = open(SENIOR, income())
    fill(amount(), '10')
    press(SENIOR.submit)
    press('edit-confirm-money-save')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    show(null)
    show(income())
    expect(notes()).toBeDisabled()
    expect(screen.getByText('Виправити дохід')).toHaveFocus()
    press(SENIOR.submit)
    expect(screen.queryByTestId('edit-confirm-money')).toBeNull()
  })

  it('a failed edit of one kind is not the start of another kind', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(refused())
    const { show } = open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await screen.findByTestId('edit-outcome')
    show(null)
    open(RECEIPT, row())
    expect(within(screen.getByTestId(RECEIPT.sheet)).queryByTestId('edit-outcome')).toBeNull()
  })

  it('a failed edit whose values are put back closes without a question and is gone', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(refused())
    const { onClose } = open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await screen.findByTestId('edit-outcome')
    fill(notes(), 'Старий опис')
    press('admin-edit-cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(getEdit('tx-1')).toBeUndefined()
  })

  it('a file goes with its form, unless a save on its way holds it', async () => {
    upload.mockResolvedValue({ id: DOC })
    send.adminUpdateTransaction.mockReturnValue(new Promise(() => {}))
    open(ADMIN, row())
    pick()
    await tick()
    press('admin-edit-save')
    press('admin-edit-cancel')
    cleanup()
    expect(dropped()).not.toHaveBeenCalled()

    resetEdits()
    resetRowWrites()
    open(ADMIN, row())
    pick()
    press('admin-edit-cancel')
    expect(dropped()).not.toHaveBeenCalled()
    press('edit-dirty-close-act')
    expect(dropped()).toHaveBeenCalledTimes(1)
  })

  it('the page is left: a file no save holds is not sent any further', () => {
    upload.mockReturnValue(new Promise(() => {}))
    open(ADMIN, row())
    pick()
    cleanup()
    expect(dropped()).toHaveBeenCalledTimes(1)
  })

  it('a removed receipt has no upload to stop', () => {
    open(ADMIN, row({ receiptExternalUrl: LINK }))
    expect(screen.getByRole('button', { name: 'Видалити чек' })).toBe(
      screen.getByTestId('current-receipt-remove'),
    )
    press('current-receipt-remove')
    press('current-receipt-keep')
    press('current-receipt-remove')
    press('admin-edit-cancel')
    press('edit-dirty-close-act')
    expect(dropped()).not.toHaveBeenCalled()
  })
})

describe('the fields', () => {
  it('a stored amount no form would take does not stop another change', async () => {
    open(ADMIN, row({ amount: '0.000000' }))
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1))
  })

  it('an error leaves with any change of its field, also to another wrong value', () => {
    open(ADMIN, row())
    const category = screen.getByTestId('admin-edit-expense-category-input')
    fill(category, ' ')
    press('admin-edit-save')
    expect(category).toHaveAttribute('aria-invalid', 'true')
    fill(category, '  ')
    expect(category).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('a reason of spaces is no reason', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-11-11T12:00:00.000Z')
    open(ADMIN, row())
    fill(screen.getByTestId('admin-edit-tx-date'), '2026-09-01')
    fill(screen.getByTestId('admin-edit-tx-date-reason-input'), '   ')
    press('admin-edit-save')
    expect(screen.getByTestId('admin-edit-tx-date-reason-error')).toHaveTextContent(
      'Вкажіть причину зміни дати',
    )
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('the month of a salary is changed; a paid one says why it cannot be', async () => {
    const salary = row({ type: 'SALARY', receiverLabel: null, salaryMonth: '2026-10' })
    open(ADMIN, salary)
    expect(screen.getByTestId('admin-edit-salary-month')).not.toHaveAccessibleDescription()
    fill(screen.getByTestId('admin-edit-salary-month'), '2026-09')
    press('admin-edit-save')
    await waitFor(() =>
      expect(send.adminUpdateTransaction).toHaveBeenCalledWith('tx-1', { salaryMonth: '2026-09' }),
    )
    cleanup()
    resetEdits()
    open(ADMIN, { ...salary, status: 'PAID' })
    expect(screen.getByTestId('admin-edit-salary-month')).toHaveAccessibleDescription(
      /Місяць зарплати в оплаченому рядку не можна змінити/,
    )
  })

  it.each([
    ['ADMIN', ADMIN, row],
    ['SENIOR', SENIOR, income],
  ] as const)(
    '%s: a stored amount is checked once it goes with another currency',
    async (_, kind, of) => {
      const user = userEvent.setup()
      open(kind, of({ amount: '600000' }))
      await user.click(screen.getByRole('combobox', { name: /Валюта/ }))
      await user.click(await screen.findByRole('option', { name: /EUR/ }))
      press(kind.submit)
      expect(amount()).toHaveAccessibleDescription('Сума не може перевищувати 500 000')
      expect(screen.queryByTestId('edit-confirm-money')).toBeNull()
      expect(kind.call).not.toHaveBeenCalled()
    },
  )

  it('an income takes another currency', async () => {
    const user = userEvent.setup()
    open(SENIOR, income())
    await user.click(screen.getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'EUR' }))
    press(SENIOR.submit)
    press('edit-confirm-money-save')
    await waitFor(() =>
      expect(send.updateSeniorIncome).toHaveBeenCalledWith('tx-1', {
        amount: 1200,
        currency: 'EUR',
      }),
    )
  })

  it('the reason of a refusal stands apart from its label; the description has a hint', () => {
    open(SENIOR, income({ rejectionReason: 'Немає чека' }))
    expect(screen.getByTestId('edit-senior-income-rejection-panel').textContent).toContain(
      'Причина відмови: Немає чека',
    )
    expect(notes()).toHaveAttribute('placeholder', 'Додаткова інформація')
  })
})

describe('the current receipt', () => {
  const stored = { receiptExternalUrl: LINK }

  it('a picked file takes its place too', () => {
    upload.mockReturnValue(new Promise(() => {}))
    open(ADMIN, row(stored))
    press('current-receipt-replace')
    fireEvent.change(screen.getByTestId('receipt-input-file'), {
      target: { files: [new File(['x'], 'чек.png', { type: 'image/png' })] },
    })
    expect(screen.getByTestId('current-receipt')).toHaveTextContent('буде замінено')
  })

  it.each(
    ['desktop', 'tablet', 'mobile'].flatMap((device) => [
      [device, 'attach', null],
      [device, 'replace', DOC],
    ]),
  )('%s, %s: the focus starts on the receipt', async (device, _, receiptDocumentId) => {
    media.device = device!
    open(RECEIPT, row({ receiptDocumentId }))
    await waitFor(() => expect(screen.getByTestId('receipt-pick')).toHaveFocus())
  })

  it('opening the form leaves the focus on its first field', () => {
    open(ADMIN, row(stored))
    expect(screen.queryByTestId('edit-spinner')).toBeNull()
    expect(screen.getByTestId(ADMIN.submit)).toHaveAttribute('aria-busy', 'false')
    expect(amount()).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Видалити чек' })).toBeInTheDocument()
  })

  it('says that it will be replaced once there is something to replace it with', () => {
    open(ADMIN, row(stored))
    press('current-receipt-replace')
    expect(screen.getByTestId('receipt-pick')).toHaveFocus()
    expect(screen.getByTestId('current-receipt')).not.toHaveTextContent('буде')
    typeLink(OTHER_LINK)
    expect(screen.getByTestId('current-receipt')).toHaveTextContent('буде замінено')
    // The step has given the focus once; typing elsewhere keeps it there.
    notes().focus()
    change(ADMIN)
    expect(notes()).toHaveFocus()
    vi.mocked(dropReceiptUpload).mockClear()
    press('current-receipt-keep')
    expect(vi.mocked(dropReceiptUpload)).toHaveBeenCalledTimes(1)
  })

  it('the stored link typed again is no mistake, though a new one like it would be', () => {
    open(ADMIN, row({ receiptExternalUrl: BAD_LINK }))
    press('current-receipt-replace')
    typeLink(BAD_LINK)
    press('admin-edit-save')
    expect(link()).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('attach: an emptied link is nothing chosen; a file on its way is waited for', () => {
    upload.mockReturnValue(new Promise(() => {}))
    const missing = 'Прикріпіть чек або вкажіть посилання на підтвердження'
    open(RECEIPT, row())
    typeLink(LINK)
    fill(link(), '')
    press(RECEIPT.submit)
    expect(screen.getByText(missing)).toBeInTheDocument()
    press('receipt-input-mode-file')
    fireEvent.change(screen.getByTestId('receipt-input-file'), {
      target: { files: [new File(['x'], 'чек.png', { type: 'image/png' })] },
    })
    press(RECEIPT.submit)
    expect(screen.getByText('Чек ще завантажується')).toBeInTheDocument()
    expect(screen.queryByText(missing)).toBeNull()
  })

  it('replacing can be called off at the question', () => {
    open(RECEIPT, row(stored))
    typeLink(OTHER_LINK)
    press(RECEIPT.submit)
    press('attach-receipt-confirm-safe')
    expect(screen.queryByTestId('attach-receipt-confirm')).toBeNull()
    expect(send.attachReceipt).not.toHaveBeenCalled()
  })
})

describe('what is said about a save', () => {
  const said = (from: Mock) => i18n._(from.mock.lastCall![0].message).replace(/\s/g, ' ')

  it('an income: a text with the row, a way to it and no undo, also for its description', async () => {
    open(SENIOR, income())
    change(SENIOR)
    press(SENIOR.submit)
    await waitFor(() => expect(feedback.snackbar).toHaveBeenCalledTimes(1))
    expect(feedback.undoToast).not.toHaveBeenCalled()
    expect(said(feedback.snackbar)).toBe('Зміни збережено. Дохід сеньйора +1 200,00 USD')
    const { result } = renderHook(() => useSavedRowRequest())
    act(() => feedback.snackbar.mock.lastCall![0].action.run())
    expect(result.current).toBe('tx-1')
    act(() => clearSavedRow())
  })

  it('details with an undo, and a first receipt', async () => {
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    expect(said(feedback.undoToast)).toBe('Зміни збережено. Витрата −1 200,00 USD')
    cleanup()
    open(RECEIPT, row())
    change(RECEIPT)
    press(RECEIPT.submit)
    await waitFor(() => expect(feedback.snackbar).toHaveBeenCalledTimes(1))
    expect(said(feedback.snackbar)).toBe('Чек прикріплено. Витрата −1 200,00 USD')
  })

  it('a failed undo brings back its own field and leaves what the row holds now', async () => {
    open(ADMIN, row())
    send.adminUpdateTransaction.mockResolvedValueOnce(
      row({ notes: 'Новий опис', receiverLabel: 'Офіс', updatedAt: 't2' }),
    )
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    send.adminUpdateTransaction.mockRejectedValueOnce(refused())
    send.getTransaction.mockResolvedValue(row({ notes: 'Новий опис', receiverLabel: 'Офіс' }))
    await act(() => feedback.undoToast.mock.lastCall![0].undo())
    expect(getEdit('tx-1')!.form).toMatchObject({ notes: 'Старий опис', category: 'Офіс' })
  })

  it('only the lists of transactions take the saved row; a row that is gone changes none', async () => {
    const { client } = open(ADMIN, row())
    client.setQueryData(['transactions', 'all'], [row()])
    client.setQueryData(['projects'], [{ id: 'tx-1' }])
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    expect(client.getQueryData(['projects'])).toEqual([{ id: 'tx-1' }])

    cleanup()
    const second = open(ADMIN, row())
    second.client.setQueryData(['transactions', 'all'], [row()])
    send.adminUpdateTransaction.mockRejectedValueOnce(lost())
    send.getTransaction.mockRejectedValue(refused(undefined, 404))
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(second.onClose).toHaveBeenCalledTimes(1))
    await tick()
    expect(getEdit('tx-1')).toBeUndefined()
    expect(second.client.getQueryState(['transaction', 'tx-1'])?.data).toBeUndefined()
  })

  it.each([
    ['no answer', () => lost(), 'Невідомо, чи збережено зміни.'],
    ['a refusal', () => refused('FINANCE_EDIT_REJECTED_ONLY'), 'Зміни не збережено.'],
  ])(
    '%s, and the row is gone: one message names the row and the outcome',
    async (_, error, says) => {
      const warning = vi.spyOn(toast, 'warning')
      open(ADMIN, row())
      send.adminUpdateTransaction.mockRejectedValueOnce(error())
      send.getTransaction.mockRejectedValue(refused(undefined, 404))
      change(ADMIN)
      press('admin-edit-save')
      await waitFor(() => expect(getEdit('tx-1')).toBeUndefined())
      await waitFor(() => expect(warning).toHaveBeenCalledTimes(1))
      expect(String(warning.mock.lastCall![0]).replace(/\s/g, ' ')).toBe(
        `Транзакція більше недоступна. ${says} Витрата −1 200,00 USD`,
      )
      expect(warning.mock.lastCall![1]).toEqual({ duration: 10_000 })
      expect(feedback.snackbar).not.toHaveBeenCalled()
      warning.mockRestore()
    },
  )

  it('an undo without an answer, and the row is gone: the same message', async () => {
    const warning = vi.spyOn(toast, 'warning')
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-save')
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    send.adminUpdateTransaction.mockRejectedValueOnce(lost())
    send.getTransaction
      .mockResolvedValueOnce(row({ notes: 'Новий опис', receiverLabel: 'Оренда' }))
      .mockRejectedValue(refused(undefined, 403))
    await act(() => feedback.undoToast.mock.lastCall![0].undo())
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(1))
    expect(warning.mock.lastCall![0]).toContain('Невідомо, чи збережено зміни.')
    warning.mockRestore()
  })
})

describe('the sheet by device', () => {
  it('a press on the way out leaves the focus in the field, so an error line cannot lose the click', () => {
    open(ADMIN, row())
    expect(fireEvent.mouseDown(screen.getByTestId('admin-edit-cancel'))).toBe(false)
  })

  it('a mouse at hand: key hints, the first field; without it: neither', () => {
    open(ADMIN, row())
    expect(screen.getByTestId('admin-edit-cancel')).toHaveTextContent('Esc')
    expect(screen.getByTestId('admin-edit-save')).toHaveTextContent('⌘↵')
    expect(amount()).toHaveFocus()
    cleanup()
    media.fine = false
    media.device = 'tablet'
    open(ADMIN, row())
    expect(screen.getByTestId('admin-edit-cancel')).toHaveTextContent(/^Скасувати$/)
    expect(screen.getByTestId('admin-edit-save')).toHaveTextContent(/^Зберегти зміни$/)
    const title = screen.getByText('Редагування')
    expect(title).toHaveFocus()
    expect(title).toHaveAttribute('tabindex', '-1')
  })

  it('stands beside the list only where the page can ask it to leave', () => {
    const leaveRef = createRef<LeaveSheet>()
    open(ADMIN, row())
    expect(screen.getByTestId('admin-edit')).not.toHaveAttribute('data-docked')
    cleanup()
    open({ Form: (p) => <AdminEditTransactionDialog {...p} leaveRef={leaveRef} /> }, row())
    expect(screen.getByTestId('admin-edit')).toHaveAttribute('data-docked')
  })

  it('Enter in the description is a new line; the keys of a question are its own', async () => {
    open(ADMIN, row())
    change(ADMIN)
    expect(fireEvent.keyDown(notes(), { key: 'Enter' })).toBe(true)
    press('admin-edit-cancel')
    const safe = screen.getByTestId('edit-dirty-close-safe')
    // In its first moments the question takes no key at all.
    await act(() => new Promise<void>((done) => setTimeout(done, 550)))
    fireEvent.keyDown(safe, { key: 'Enter', metaKey: true })
    // A save starts a moment after its key.
    await act(() => new Promise<void>((done) => setTimeout(done)))
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
  })

  it('«Залишитися» works also where there is no navigation to call off', () => {
    open(ADMIN, row())
    change(ADMIN)
    press('admin-edit-cancel')
    const { reset } = guard
    Object.assign(guard, { reset: undefined })
    press('edit-dirty-close-safe')
    Object.assign(guard, { reset })
    expect(screen.queryByTestId('edit-dirty-close')).toBeNull()
  })
})

describe('a refusal because the row has changed', () => {
  const theirs = { notes: 'Чуже', amount: '1300.000000', updatedAt: 't9' }
  const outcome = () => screen.getByTestId('edit-outcome')

  it('shows what is stored now beside what was typed, and starts from it', async () => {
    send.updateSeniorIncome.mockRejectedValueOnce(refused('FINANCE_EDIT_REJECTED_ONLY'))
    send.getTransaction.mockResolvedValue(income(theirs))
    const { onClose } = open(SENIOR, income())
    change(SENIOR, 'Моє')
    press(SENIOR.submit)
    await waitFor(() => expect(outcome()).toHaveAttribute('data-phase', 'check'))
    expect(outcome()).toHaveTextContent(
      'Транзакцію тим часом змінили, тому ваші зміни не збережено. Звірте значення, перш ніж зберігати ще раз.',
    )
    expect(outcome()).not.toHaveTextContent('Частину змін')
    expect(screen.getByTestId('edit-entered')).toHaveTextContent('ОписМоє')
    expect(notes()).toHaveValue('Чуже')
    expect(amount()).toHaveValue('1300')
    expect(onClose).not.toHaveBeenCalled()
    expect(send.updateSeniorIncome).toHaveBeenCalledTimes(1)
  })

  it('an income taken to validation meanwhile can only be read', async () => {
    send.updateSeniorIncome.mockRejectedValueOnce(refused('FINANCE_EDIT_REJECTED_ONLY'))
    send.getTransaction.mockResolvedValue(income({ ...theirs, status: 'PENDING' }))
    open(SENIOR, income())
    change(SENIOR)
    press(SENIOR.submit)
    expect(await screen.findByTestId('edit-senior-income-not-editable')).toBeInTheDocument()
    expect(outcome()).toHaveAttribute('data-phase', 'check')
  })

  it.each([
    [
      'taken into a payout request',
      'FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
      { payoutRequestId: 'pr-1' },
      'Транзакцію не можна редагувати: вона прив’язана до заявки на виплату.',
    ],
    [
      'deleted',
      'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST',
      { deletedAt: '2026-11-11T10:00:00.000Z' },
      'Відновіть її перед цією дією',
    ],
  ])('an ADMIN, the row was %s meanwhile: it can only be read', async (_, code, now, says) => {
    send.adminUpdateTransaction.mockRejectedValueOnce(refused(code))
    send.getTransaction.mockResolvedValue(row({ ...theirs, ...now }))
    open(ADMIN, row())
    change(ADMIN, 'Моє')
    press(ADMIN.submit)
    expect(await screen.findByTestId('admin-edit-not-editable')).toHaveTextContent(says)
    expect(outcome()).toHaveAttribute('data-phase', 'check')
    expect(screen.getByTestId('edit-entered')).toHaveTextContent('Моє')
    expect(screen.queryByTestId(ADMIN.submit)).toBeNull()
  })

  it.each([
    [
      'paid with a receipt',
      'FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN',
      { status: 'PAID', receiptExternalUrl: 'https://example.com/theirs' } as const,
    ],
    [
      'deleted',
      'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST',
      { deletedAt: '2026-11-11T10:00:00.000Z' },
    ],
  ])('the row was %s meanwhile: no receipt can be attached', async (_, code, now) => {
    auth.user = { id: 'u1', role: 'SENIOR' }
    send.attachReceipt.mockRejectedValueOnce(refused(code))
    send.getTransaction.mockResolvedValue(row({ ...theirs, ...now }))
    open(RECEIPT, row())
    change(RECEIPT)
    press(RECEIPT.submit)
    expect(await screen.findByTestId('attach-receipt-not-editable')).not.toBeEmptyDOMElement()
    expect(outcome()).toHaveAttribute('data-phase', 'check')
    expect(screen.queryByTestId(RECEIPT.submit)).toBeNull()
    expect(screen.queryByText(/Щоб замінити чек/)).toBeNull()
  })

  it.each([
    ['SENIOR', 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'],
    ['MANAGER', 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'],
  ])(
    '%s: the row moved to USDT meanwhile, the form stays and asks for a link',
    async (role, code) => {
      auth.user = { id: 'u1', role }
      send.attachReceipt.mockRejectedValueOnce(refused(code))
      const now = { currency: 'USDT', updatedAt: 't9', canAttachReceipt: true } as const
      send.getTransaction.mockResolvedValue(row(now))
      open(RECEIPT, row({ canAttachReceipt: true }))
      change(RECEIPT)
      press(RECEIPT.submit)
      await waitFor(() => expect(outcome()).toHaveAttribute('data-phase', 'check'))
      expect(screen.queryByTestId('attach-receipt-not-editable')).toBeNull()
      expect(screen.queryByTestId('receipt-input-file')).toBeNull()
      expect(link()).toBeInTheDocument()
      expect(screen.getByTestId(RECEIPT.submit)).toBeInTheDocument()
    },
  )

  it.each([
    ['an ADMIN', ADMIN, row],
    ['a SENIOR', SENIOR, income],
  ])(
    '%s, somebody changed the note meanwhile: it stands beside the typed one',
    async (_, form, of) => {
      form.call.mockRejectedValueOnce(refused('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'))
      send.getTransaction.mockResolvedValue(of({ notes: 'Чуже', updatedAt: 't9' }))
      open(form, of())
      change(form, 'Моє')
      press(form.submit)
      await waitFor(() => expect(outcome()).toHaveAttribute('data-phase', 'check'))
      expect(notes()).toHaveValue('Чуже')
      expect(screen.getByTestId('edit-entered')).toHaveTextContent('Моє')
      expect(screen.getByTestId(form.submit)).toBeInTheDocument()
    },
  )

  it.each([
    ['stopped taking a receipt', {}, 'Немає прав прикріпити чек'],
    [
      'was paid with his receipt',
      { status: 'PAID', receiptExternalUrl: 'https://example.com/his' } as const,
      'Замінити чек після оплати може лише адміністратор',
    ],
  ])('a MANAGER, the row %s meanwhile: no receipt can be attached', async (_, now, says) => {
    auth.user = { id: 'u1', role: 'MANAGER' }
    send.attachReceipt.mockRejectedValueOnce(refused('FINANCE_MANAGER_CASH_OUT_OF_SCOPE'))
    send.getTransaction.mockResolvedValue(row({ ...theirs, ...now, canAttachReceipt: false }))
    open(RECEIPT, row({ canAttachReceipt: true }))
    change(RECEIPT)
    press(RECEIPT.submit)
    expect(await screen.findByTestId('attach-receipt-not-editable')).toHaveTextContent(says)
    expect(outcome()).toHaveAttribute('data-phase', 'check')
    expect(screen.queryByTestId(RECEIPT.submit)).toBeNull()
  })

  it.each([
    ['a receipt, not paid yet', { receiptDocumentId: DOC }],
    ['paid, without a receipt', { status: 'PAID' } as const],
  ])('a SENIOR may still send a receipt for a row that is %s', (_, over) => {
    auth.user = { id: 'u1', role: 'SENIOR' }
    open(RECEIPT, row(over))
    expect(screen.queryByTestId('attach-receipt-not-editable')).toBeNull()
    expect(screen.getByTestId(RECEIPT.submit)).toBeInTheDocument()
  })

  it('an ADMIN replaces the receipt of a paid row', () => {
    open(RECEIPT, row({ status: 'PAID', receiptDocumentId: DOC }))
    expect(screen.queryByTestId('attach-receipt-not-editable')).toBeNull()
    expect(screen.getByTestId(RECEIPT.submit)).toBeInTheDocument()
  })

  it('the row cannot be read: nothing can be sent until it is', async () => {
    send.updateSeniorIncome.mockRejectedValueOnce(refused('FINANCE_EDIT_REJECTED_ONLY'))
    send.getTransaction.mockRejectedValue(lost())
    open(SENIOR, income())
    change(SENIOR, 'Моє')
    press(SENIOR.submit)
    await waitFor(() =>
      expect(outcome()).toHaveTextContent(
        'Не вдалося прочитати транзакцію. Змінити її поки не можна.',
      ),
    )
    expect(outcome()).toHaveTextContent('Зміни не збережено')
    expect(screen.queryByTestId('edit-entered')).toBeNull()
    expect(notes()).toBeDisabled()
    expect(notes()).toHaveValue('Моє')
    press(SENIOR.submit)
    expect(send.updateSeniorIncome).toHaveBeenCalledTimes(1)

    const reading = pending()
    send.getTransaction.mockReturnValueOnce(reading.promise)
    press('edit-check')
    press('edit-check')
    expect(screen.getByTestId('edit-check')).toHaveAttribute('aria-busy', 'true')
    expect(send.getTransaction).toHaveBeenCalledTimes(2)
    await act(async () => reading.resolve(income(theirs)))
    expect(notes()).toHaveValue('Чуже')
    expect(notes()).toBeEnabled()
    expect(screen.getByTestId('edit-entered')).toHaveTextContent('Моє')
  })

  it('the row is as it was: the refusal itself is said and what was typed stays', async () => {
    send.updateSeniorIncome.mockRejectedValueOnce(refused('FINANCE_EDIT_REJECTED_ONLY'))
    send.getTransaction.mockResolvedValue(income())
    open(SENIOR, income())
    change(SENIOR, 'Моє')
    press(SENIOR.submit)
    await waitFor(() => expect(outcome()).toHaveAttribute('data-phase', 'failed'))
    expect(notes()).toHaveValue('Моє')
    expect(notes()).toBeEnabled()
  })

  it('any other refusal reads nothing', async () => {
    send.adminUpdateTransaction.mockRejectedValueOnce(refused(undefined, 409))
    open(ADMIN, row())
    change(ADMIN)
    press(ADMIN.submit)
    await waitFor(() => expect(outcome()).toHaveAttribute('data-phase', 'failed'))
    expect(send.getTransaction).not.toHaveBeenCalled()
  })
})

describe('an undo after someone else', () => {
  const saveNotes = async () => {
    send.adminUpdateTransaction.mockResolvedValueOnce(row({ notes: 'Новий опис', updatedAt: 't2' }))
    open(ADMIN, row())
    change(ADMIN)
    press(ADMIN.submit)
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    return () => act(() => feedback.undoToast.mock.lastCall![0].undo())
  }

  it('the same field was changed again: nothing is sent, both values are shown', async () => {
    const undo = await saveNotes()
    send.getTransaction.mockResolvedValue(row({ notes: 'Чуже', updatedAt: 't3' }))
    await undo()
    expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1)
    expect(feedback.snackbar).not.toHaveBeenCalled()
    expect(getEdit('tx-1')).toMatchObject({ phase: 'check', now: { notes: 'Чуже' } })
    cleanup()
    open(ADMIN, row({ notes: 'Чуже', updatedAt: 't3' }))
    expect(screen.getByTestId('edit-outcome')).toHaveTextContent('Транзакцію тим часом змінили')
    expect(screen.getByTestId('edit-entered')).toHaveTextContent('Старий опис')
    expect(notes()).toHaveValue('Чуже')
  })

  it.each([
    ['at once', 't2'],
    ['with a later stamp', 't3'],
  ])('the answer to the save already held the value of someone else: %s', async (_, updatedAt) => {
    const theirs = row({ notes: 'Чуже', updatedAt: 't2' })
    send.adminUpdateTransaction.mockResolvedValueOnce(theirs)
    open(ADMIN, row())
    change(ADMIN)
    press(ADMIN.submit)
    await waitFor(() => expect(feedback.undoToast).toHaveBeenCalledTimes(1))
    send.getTransaction.mockResolvedValue({ ...theirs, updatedAt })
    await act(() => feedback.undoToast.mock.lastCall![0].undo())
    expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1)
    expect(getEdit('tx-1')).toMatchObject({ phase: 'check', now: { notes: 'Чуже' } })
  })

  it('only another field was changed: the undo goes on', async () => {
    const undo = await saveNotes()
    send.getTransaction.mockResolvedValue(
      row({ notes: 'Новий опис', receiverLabel: 'Офіс', updatedAt: 't3' }),
    )
    await undo()
    expect(send.adminUpdateTransaction).toHaveBeenLastCalledWith('tx-1', { notes: 'Старий опис' })
    expect(feedback.snackbar).toHaveBeenCalledTimes(1)
  })

  it('the row cannot be read: nothing is sent', async () => {
    const undo = await saveNotes()
    send.getTransaction.mockRejectedValue(lost())
    await undo()
    expect(send.adminUpdateTransaction).toHaveBeenCalledTimes(1)
    expect(getEdit('tx-1')).toMatchObject({ phase: 'check', now: null, isCheckFailed: true })
    cleanup()
    open(ADMIN, row({ notes: 'Новий опис', updatedAt: 't2' }))
    send.getTransaction.mockResolvedValue(row({ notes: 'Новий опис', updatedAt: 't2' }))
    press('edit-check')
    await waitFor(() =>
      expect(screen.getByTestId('edit-outcome')).toHaveTextContent(
        'Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.',
      ),
    )
    expect(notes()).toHaveValue('Старий опис')
  })
})

describe('a save of an untouched edit', () => {
  it('sends nothing and closes', () => {
    const { onClose } = open(ADMIN, row({ receiptExternalUrl: LINK }))
    press('current-receipt-replace')
    press(ADMIN.submit)
    expect(send.adminUpdateTransaction).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'a paid salary, whose invoice it may repair',
      ADMIN,
      row({ type: 'SALARY', status: 'PAID' }),
      1,
    ],
    ['a salary that is not paid', ADMIN, row({ type: 'SALARY' }), 0],
    ['a paid expense', ADMIN, row({ status: 'PAID' }), 0],
    ['a rejected income that is sent again', SENIOR, income(), 1],
  ] as const)('%s: sent %#', async (_, kind, tx, times) => {
    open(kind, tx)
    press(kind.submit)
    await tick()
    expect(kind.call).toHaveBeenCalledTimes(times)
    expect(kind.call.mock.calls).toEqual(times ? [['tx-1', {}]] : [])
  })

  it('«Замінити» with nothing chosen is no change to lose', () => {
    const { onClose } = open(ADMIN, row({ receiptExternalUrl: LINK }))
    press('current-receipt-replace')
    press('admin-edit-cancel')
    expect(screen.queryByTestId('edit-dirty-close')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('the money confirm tells the values apart', () => {
  it.each([
    ['100.001', '100.0040', ['−100,001 USD', '−100,004 USD', '−0,003 USD']],
    ['100', '100.000001', ['−100,000000 USD', '−100,000001 USD', '−0,000001 USD']],
    ['100.004', '100.0060', ['−100,004 USD', '−100,006 USD', '−0,002 USD']],
    ['100', '100.5', ['−100,00 USD', '−100,50 USD', '−0,50 USD']],
  ])('%s to %s', (from, to, texts) => {
    open(ADMIN, row({ amount: from }))
    fill(amount(), to)
    press(ADMIN.submit)
    const confirm = screen.getByTestId('edit-confirm-money').textContent!.replace(/\s/g, ' ')
    for (const text of texts) expect(confirm).toContain(text)
  })
})

it('a MANAGER attaches a file to a row that exists', () => {
  auth.user = { id: 'u1', role: 'MANAGER' }
  open(RECEIPT, row({ canAttachReceipt: true }))
  expect(screen.getByTestId('receipt-pick')).toBeInTheDocument()
  expect(screen.getByTestId('receipt-input-mode-url')).toBeInTheDocument()
})
