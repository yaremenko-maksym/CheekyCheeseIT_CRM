/**
 * A save during the preparation of a picked file sent the receipt from before the pick. From the
 * pick until the file is stored, every form that uses `ReceiptInput` refuses the save, and a file
 * that failed gives the form back what it held.
 */
import type { ReactElement } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { installFakePreviewWorker, pendingReplies } from '@/test/fake-preview-worker'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin One' } }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const post = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    get: (url: string) => {
      if (url.startsWith('/finance/exchange-rate')) {
        const usdUah = url.endsWith('date=20260805') ? '40.00' : '41.50'
        return Promise.resolve({
          data: { usdUah, usdtUah: usdUah, eurUah: '44.80', date: '20260801' },
        })
      }
      if (url.startsWith('/documents'))
        return Promise.resolve({ data: { url: 'https://cdn.example.com/receipt.png' } })
      return Promise.resolve({ data: [] })
    },
    post: (...args: unknown[]) => post(...args),
  },
}))

const send = vi.fn()
vi.mock('../../../api', () => {
  const save = (...args: unknown[]) => send(...args)
  return {
    financeApi: {
      createExpense: save,
      adminUpdateTransaction: save,
      updateSeniorIncome: save,
      paySalary: save,
      settleSeniorPayoutFromTransaction: save,
      attachReceipt: save,
      getEditCascadePreview: vi.fn(),
      getCashParties: () =>
        Promise.resolve([
          { id: 'maksym-id', displayName: 'Максим' },
          { id: 'kostya-id', displayName: 'Костя' },
        ]),
    },
  }
})

vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: (props: {
    value: string
    onChange: (value: string) => void
    'data-testid'?: string
  }) => (
    <input
      type="date"
      value={props.value}
      data-testid={props['data-testid']}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}))

import { AdminEditTransactionDialog } from '../AdminEditTransactionDialog'
import { AttachReceiptSheet } from '../AttachReceiptSheet'
import { CreateTransactionDialog } from '../CreateTransactionDialog'
import { EditSeniorIncomeDialog } from '../EditSeniorIncomeDialog'
import { PaySalaryDialog } from '../PaySalaryDialog'
import { SettleSeniorPayoutDialog } from '../SettleSeniorPayoutDialog'

const ROW = {
  id: 'tx-1',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '500',
  currency: 'USD',
  receiptDocumentId: null,
  receiptExternalUrl: null,
  notes: null,
  receiverLabel: null,
  salaryMonth: null,
  payoutRequestId: null,
  txDate: '2026-08-01T00:00:00.000Z',
  createdAt: '2026-08-01T00:00:00.000Z',
} as unknown as TransactionDto

const close = () => {}
const photo = (name: string) => new File([new Uint8Array(8)], name, { type: 'image/jpeg' })
const fileInput = () => screen.getByTestId('receipt-input-file')
const pick = (name: string) => fireEvent.change(fileInput(), { target: { files: [photo(name)] } })
const stored = (id: string) => ({ data: { id, name: `${id}.jpg`, mimeType: 'image/jpeg' } })

function open(dialog: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{dialog}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
}

async function openCreate() {
  open(<CreateTransactionDialog open onClose={close} />)
  fireEvent.click(await screen.findByTestId('create-transaction-type-expense'))
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '100' } })
  fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
    target: { value: 'Hosting' },
  })
}

async function openSalary() {
  open(<PaySalaryDialog tx={{ ...ROW, type: 'SALARY' }} onClose={close} />)
  fireEvent.click(await screen.findByTestId('pay-salary-account-admin-kostya-id'))
  // USDT takes a link only; any other currency takes a file.
  const amount = within(screen.getByTestId('pay-salary-amount-field'))
  fireEvent.keyDown(amount.getByRole('combobox'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('option', { name: 'UAH' }))
}

const FORMS = [
  { form: 'create', button: 'create-transaction-submit', openForm: openCreate },
  {
    form: 'admin edit',
    button: 'admin-edit-save',
    edits: true,
    openForm: async () => open(<AdminEditTransactionDialog tx={ROW} onClose={close} />),
  },
  {
    form: 'senior resubmit',
    button: 'edit-senior-income-resubmit',
    edits: true,
    openForm: async () => open(<EditSeniorIncomeDialog tx={ROW} onClose={close} />),
  },
  {
    form: 'pay salary',
    button: 'pay-salary-submit',
    openForm: openSalary,
  },
  {
    form: 'settle',
    button: 'settle-senior-submit',
    openForm: async () => {
      open(
        <SettleSeniorPayoutDialog
          tx={{ ...ROW, type: 'DROP_PENDING_PAYOUT', amount: '4150', currency: 'UAH' }}
          onClose={close}
        />,
      )
      fireEvent.click(await screen.findByTestId('settle-senior-account-admin-maksym-id'))
      await waitFor(() =>
        expect(screen.getByTestId('amount-currency-amount-input')).toHaveValue('4150.00'),
      )
    },
  },
  {
    form: 'attach sheet',
    button: 'attach-receipt-sheet-submit',
    openForm: async () => open(<AttachReceiptSheet tx={ROW} onClose={close} />),
  },
]

beforeEach(async () => {
  await loadCatalog('uk')
  Element.prototype.scrollIntoView = vi.fn()
  send.mockReset().mockResolvedValue({})
  post.mockReset()
  pendingReplies.length = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Attaches doc-a, then holds the preview of the next pick. */
async function attachFirst() {
  installFakePreviewWorker(photo('a.jpg'))
  post.mockResolvedValue(stored('doc-a'))
  fireEvent.click(screen.getByTestId('receipt-input-mode-file'))
  pick('a.jpg')
  await screen.findByRole('button', { name: 'Видалити файл' })
  installFakePreviewWorker(photo('b.jpg'), 'manual')
}

async function finishPreview() {
  await act(async () => {
    pendingReplies.splice(0).forEach((reply) => reply())
    await Promise.resolve()
  })
}

describe.each(FORMS)('$form: a save while a file is on its way', ({ button, openForm, edits }) => {
  const press = () => fireEvent.click(screen.getByTestId(button))
  /** An edit form sends the receipt pair alone; the others send their whole form. */
  function expectSent(receiptDocumentId: string) {
    const payload = send.mock.calls[0]?.at(-1)
    if (edits) expect(payload).toStrictEqual({ receiptDocumentId, receiptExternalUrl: null })
    else expect(payload).toMatchObject({ receiptDocumentId })
  }

  it('is refused from the pick on, and sends the new file once it is stored', async () => {
    await openForm()
    await attachFirst()
    let store!: (answer: unknown) => void
    post.mockReset().mockReturnValue(new Promise((resolve) => (store = resolve)))

    pick('b.jpg')
    press()
    expect(send).not.toHaveBeenCalled()
    await finishPreview()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    press()
    expect(send).not.toHaveBeenCalled()

    await act(async () => store(stored('doc-b')))
    await waitFor(() => expect(fileInput()).toBeEnabled())
    press()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expectSent('doc-b')
  })

  it('sends the earlier file again after the new one failed, with the failure in view', async () => {
    await openForm()
    await attachFirst()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    post.mockReset().mockRejectedValue(new Error('network'))

    pick('b.jpg')
    press()
    expect(send).not.toHaveBeenCalled()
    await finishPreview()

    await waitFor(() => expect(fileInput()).toBeEnabled())
    expect(screen.getByTestId('receipt-input-progress')).toHaveTextContent('network')
    press()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expectSent('doc-a')
  })

  it('is not refused after the file window was closed without a file', async () => {
    await openForm()
    await attachFirst()
    fireEvent.change(fileInput(), { target: { files: [] } })
    press()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expectSent('doc-a')
  })
})

describe.each(FORMS.filter(({ form }) => form !== 'attach sheet'))(
  '$form: the reason a save is refused while a file is on its way',
  ({ button, openForm }) => {
    const press = () => fireEvent.click(screen.getByTestId(button))
    const refusal = () =>
      screen.queryByText('Файл ще завантажується. Дочекайтеся завершення і спробуйте ще раз')

    it.each<[string, string[]]>([
      ['stored', []],
      ['failed', [expect.stringContaining('network')]],
    ])('names the upload until it is %s', async (end, alerts) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await openForm()
      await attachFirst()
      let settle!: { store: (answer: unknown) => void; fail: (error: Error) => void }
      post.mockReset().mockReturnValue(new Promise((store, fail) => (settle = { store, fail })))

      pick('b.jpg')
      expect(refusal()).toBeNull()
      press()
      expect(screen.getByRole('alert')).toBe(refusal())
      // The preview reaches the form, which drops its error; the upload still runs.
      await finishPreview()
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
      expect(refusal()).toBeInTheDocument()

      await act(async () =>
        end === 'stored' ? settle.store(stored('doc-b')) : settle.fail(new Error('network')),
      )
      await waitFor(() => expect(fileInput()).toBeEnabled())
      expect(screen.queryAllByRole('alert').map((alert) => alert.textContent)).toEqual(alerts)

      // The next pick starts clean, and a press during its upload is answered too.
      post.mockReset().mockReturnValue(new Promise(() => {}))
      pick('c.jpg')
      await finishPreview()
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
      expect(refusal()).toBeNull()
      press()
      expect(refusal()).toBeInTheDocument()
    })
  },
)

const LINK = `https://etherscan.io/tx/0x${'ab'.repeat(32)}`
const linkField = () => screen.getByTestId('receipt-input-url-field')
const tab = (mode: 'file' | 'url') =>
  fireEvent.click(screen.getByTestId(`receipt-input-mode-${mode}`))
const press = (button: string) => fireEvent.click(screen.getByTestId(button))

async function sent() {
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  return send.mock.calls[0]?.at(-1)
}

async function pickCurrency(code: string) {
  const [currency] = screen
    .getAllByRole('combobox')
    .filter((box) => /^(USD|UAH|USDT|EUR)/.test(box.textContent ?? ''))
  fireEvent.keyDown(currency!, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('option', { name: code }))
}

/** What each form sends around the receipt pair; the edit forms and the sheet send the pair alone. */
const REST: Record<string, object> = {
  create: {
    idempotencyKey: expect.any(String),
    amount: 100,
    currency: 'USD',
    category: 'Hosting',
    notes: null,
    txDate: expect.any(String),
    fundingSource: 'ADMIN_PERSONAL',
    expenseScope: 'GENERAL',
  },
  'pay salary': {
    fundingSource: 'ADMIN_PERSONAL',
    payerAdminId: 'kostya-id',
    currency: 'UAH',
    paidAmount: 20750,
    txDate: expect.any(String),
    notes: null,
  },
  settle: {
    fundingSource: 'ADMIN_PERSONAL',
    payerAdminId: 'maksym-id',
    currency: 'UAH',
    txDate: '2026-08-01',
  },
}
const REST_USDT: Record<string, object> = {
  create: { ...REST.create, currency: 'USDT' },
  'pay salary': { ...REST['pay salary'], currency: 'USDT', paidAmount: 500 },
  settle: { ...REST.settle, currency: 'USDT' },
}

describe.each(FORMS)('$form: an uploaded file after a look at Link', (formCase) => {
  it('is shown again and sent', async () => {
    await formCase.openForm()
    await attachFirst()
    tab('url')
    expect(linkField()).toHaveValue('')
    tab('file')
    expect(screen.getByRole('button', { name: 'Видалити файл' })).toBeInTheDocument()
    press(formCase.button)
    expect(await sent()).toStrictEqual({
      ...REST[formCase.form],
      receiptDocumentId: 'doc-a',
      receiptExternalUrl: null,
    })
  })
})

describe.each(FORMS.filter(({ form }) => ['create', 'pay salary', 'settle'].includes(form)))(
  '$form: an uploaded file after the currency became USDT',
  (formCase) => {
    it('is not sent, alone or with the link, and is back with the earlier currency', async () => {
      await formCase.openForm()
      await attachFirst()
      await pickCurrency('USDT')
      expect(linkField()).toHaveValue('')
      press(formCase.button)
      expect(send).not.toHaveBeenCalled()

      await pickCurrency('UAH')
      tab('file')
      expect(screen.getByRole('button', { name: 'Видалити файл' })).toBeInTheDocument()

      await pickCurrency('USDT')
      fireEvent.change(linkField(), { target: { value: LINK } })
      press(formCase.button)
      expect(await sent()).toStrictEqual({
        ...REST_USDT[formCase.form],
        receiptDocumentId: null,
        receiptExternalUrl: LINK,
      })
    })
  },
)

describe.each([
  { form: 'admin edit', Dialog: AdminEditTransactionDialog, first: 'Видалити файл', sends: [{}] },
  { form: 'senior resubmit', Dialog: EditSeniorIncomeDialog, first: 'Замінити', sends: [{}] },
  // The sheet has nothing to save without a new receipt.
  { form: 'attach sheet', Dialog: AttachReceiptSheet, first: 'Видалити файл', sends: [] },
])('$form: a file picked over the stored one', ({ form, Dialog, first, sends }) => {
  const { button } = FORMS.find((row) => row.form === form)!
  // The sheet has a submit button with the same name as the replace button.
  const named = (name: string) =>
    screen.getAllByRole('button', { name }).find((found) => found.dataset.testid !== button)!
  const WITH_FILE = { ...ROW, receiptDocumentId: 'doc-1' } as TransactionDto

  it('is discarded: the stored file is back, nothing to send, no error, and the focus is on it', async () => {
    open(<Dialog tx={WITH_FILE} onClose={close} />)
    installFakePreviewWorker(photo('b.jpg'))
    post.mockResolvedValue(stored('doc-b'))
    named('Замінити').focus()
    pick('b.jpg')
    await waitFor(() => expect(named('Замінити')).toHaveFocus())
    fireEvent.click(named('Скасувати заміну файлу'))
    expect(named(first)).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Скасувати заміну файлу' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId(button).matches(':disabled')).toBe(sends.length === 0)
    press(button)
    await waitFor(() => expect(send.mock.calls.map((call) => call.at(-1))).toStrictEqual(sends))
  })
})

it('create: a save during the preparation of the very first file names the upload', async () => {
  await openCreate()
  pick('a.jpg')
  fireEvent.click(screen.getByTestId('create-transaction-submit'))
  expect(screen.getByTestId('create-transaction-error-receipt')).toHaveTextContent(
    'Файл ще завантажується',
  )
  expect(post).not.toHaveBeenCalled()
})

it('create: an emptied field asks for a receipt while the cancelled upload still runs', async () => {
  await openCreate()
  await attachFirst()
  post.mockReset().mockReturnValue(new Promise(() => {}))
  pick('b.jpg')
  await finishPreview()
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByTestId('create-transaction-submit'))
  expect(screen.getByTestId('create-transaction-error-receipt')).toHaveTextContent(
    'Файл ще завантажується',
  )
  fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
  fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
  fireEvent.click(screen.getByTestId('create-transaction-submit'))
  expect(screen.getByTestId('create-transaction-error-receipt')).not.toHaveTextContent(
    'Файл ще завантажується',
  )
})

it('create: a switch to salary and back during the preparation leaves an empty field that works', async () => {
  await openCreate()
  await attachFirst()
  pick('b.jpg')
  fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
  fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
  await finishPreview()
  expect(screen.getByText('Натисніть, щоб вибрати файл')).toBeInTheDocument()

  post.mockReset().mockResolvedValue(stored('doc-c'))
  pick('c.jpg')
  await finishPreview()
  await screen.findByRole('button', { name: 'Видалити файл' })
  // The switch may have reset the other fields; only the receipt matters here.
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '100' } })
  fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
    target: { value: 'Hosting' },
  })
  fireEvent.click(screen.getByTestId('create-transaction-submit'))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0]?.[0]).toMatchObject({ receiptDocumentId: 'doc-c' })
})

it('create: a switch between two types with a receipt keeps the file on its way', async () => {
  await openCreate()
  await attachFirst()
  post.mockReset().mockResolvedValue(stored('doc-b'))
  pick('b.jpg')
  fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
  await finishPreview()
  await waitFor(() => expect(fileInput()).toBeEnabled())
  expect(post).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'Видалити файл' })).toBeInTheDocument()
})

it('create: a switch to salary and back keeps a file that is already stored', async () => {
  await openCreate()
  await attachFirst()
  fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
  fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
  expect(screen.getByRole('button', { name: 'Видалити файл' })).toBeInTheDocument()
})

it('pay salary: a payout day changed while a new file is on its way re-prices the amount, and both are sent', async () => {
  await openSalary()
  await attachFirst()
  const amount = () => screen.getByTestId('amount-currency-amount-input')
  await waitFor(() => expect(amount()).toHaveValue('20750.00'))
  post.mockReset().mockResolvedValue(stored('doc-b'))
  pick('b.jpg')

  fireEvent.change(screen.getByTestId('pay-salary-txdate'), { target: { value: '2026-08-05' } })
  await waitFor(() => expect(amount()).toHaveValue('20000.00'))
  fireEvent.change(screen.getByTestId('pay-salary-backdate-reason'), {
    target: { value: 'late bank statement' },
  })
  fireEvent.click(screen.getByTestId('pay-salary-submit'))
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByTestId('pay-salary-error-receipt')).toHaveTextContent('Файл ще завантажується')

  await finishPreview()
  await waitFor(() => expect(fileInput()).toBeEnabled())
  fireEvent.click(screen.getByTestId('pay-salary-submit'))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0]?.at(-1)).toMatchObject({
    paidAmount: 20000,
    currency: 'UAH',
    txDate: '2026-08-05',
    receiptDocumentId: 'doc-b',
  })
})
