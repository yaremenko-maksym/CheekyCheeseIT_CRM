/**
 * The two dialogs that PATCH an existing transaction send only what the person changed. The server
 * reads a missing field as "unchanged", so a field sent untouched from a form opened earlier puts
 * back the value somebody else has replaced since. Payloads are compared whole for that reason.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'senior-1', role: 'SENIOR' } }) }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn().mockResolvedValue({ data: [] }) } }))

const adminUpdateTransaction = vi.fn()
const updateSeniorIncome = vi.fn()
const getEditCascadePreview = vi.fn()
vi.mock('../../../api', () => ({
  financeApi: {
    adminUpdateTransaction: (...args: unknown[]) => adminUpdateTransaction(...args),
    updateSeniorIncome: (...args: unknown[]) => updateSeniorIncome(...args),
    getEditCascadePreview: (...args: unknown[]) => getEditCascadePreview(...args),
  },
}))

import { api } from '@/lib/axios'
import { AdminEditTransactionDialog } from '../AdminEditTransactionDialog'
import { EditSeniorIncomeDialog } from '../EditSeniorIncomeDialog'

const ROW = {
  id: 'tx-1',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '500.000000',
  currency: 'USD',
  receiptDocumentId: null,
  receiptExternalUrl: 'https://files.example/old.pdf',
  notes: 'old note',
  receiverLabel: null,
  salaryMonth: null,
  payoutRequestId: null,
  txDate: '2026-10-20T00:00:00.000Z',
  createdAt: '2026-10-20T08:00:00.000Z',
} as unknown as TransactionDto

/** The same row after another person's edit. */
const EDITED_ELSEWHERE = {
  ...ROW,
  amount: '750.000000',
  currency: 'EUR',
  notes: 'new note',
  receiptExternalUrl: 'https://files.example/new.pdf',
  txDate: '2026-10-22T00:00:00.000Z',
} as unknown as TransactionDto

const amountField = () => screen.getByTestId('amount-currency-amount-input')
const notesField = () => screen.getByPlaceholderText('Додаткова інформація…')
const linkField = () => screen.getByTestId('receipt-input-url-field')
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })

async function pickCurrency(code: string) {
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('option', { name: code }))
}

beforeEach(async () => {
  await loadCatalog('uk')
  Element.prototype.scrollIntoView = vi.fn()
  adminUpdateTransaction.mockReset().mockResolvedValue({})
  updateSeniorIncome.mockReset().mockResolvedValue({})
  getEditCascadePreview.mockReset()
})

type EditDialog = typeof AdminEditTransactionDialog | typeof EditSeniorIncomeDialog

/**
 * Opens the dialog on a row; the returned function hands it another one, or `null` to close it. The
 * finance page never swaps the row of an open dialog: it passes the row as it was at the click.
 */
function open(Dialog: EditDialog, tx: TransactionDto) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = (row: TransactionDto | null) => (
    <QueryClientProvider client={qc}>
      <Dialog tx={row} onClose={() => {}} />
    </QueryClientProvider>
  )
  const { rerender } = render(page(tx), { wrapper: I18nTestProvider })
  return (row: TransactionDto | null) => rerender(page(row))
}

async function saved(
  send: typeof adminUpdateTransaction,
  button: string,
  id = 'tx-1',
): Promise<unknown> {
  fireEvent.click(screen.getByTestId(button))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0]?.[0]).toBe(id)
  return send.mock.calls[0]?.[1]
}
const adminSaved = (id?: string) => saved(adminUpdateTransaction, 'admin-edit-save', id)
const seniorSaved = (id?: string) => saved(updateSeniorIncome, 'edit-senior-income-resubmit', id)

describe.each([
  { name: 'admin edit', Dialog: AdminEditTransactionDialog, save: adminSaved },
  { name: 'senior resubmit', Dialog: EditSeniorIncomeDialog, save: seniorSaved },
])('$name sends only the changed fields', ({ Dialog, save }) => {
  it('a note alone', async () => {
    open(Dialog, ROW)
    type(notesField(), 'mine')
    expect(await save()).toStrictEqual({ notes: 'mine' })
  })

  it('a cleared note as null', async () => {
    open(Dialog, ROW)
    type(notesField(), '')
    expect(await save()).toStrictEqual({ notes: null })
  })

  it('an amount together with its currency', async () => {
    open(Dialog, ROW)
    type(amountField(), '600')
    expect(await save()).toStrictEqual({ amount: 600, currency: 'USD' })
  })

  it('a currency together with its amount', async () => {
    open(Dialog, ROW)
    await pickCurrency('EUR')
    expect(await save()).toStrictEqual({ amount: 500, currency: 'EUR' })
  })

  it('a receipt as its whole pair', async () => {
    open(Dialog, ROW)
    type(linkField(), 'https://files.example/mine.pdf')
    expect(await save()).toStrictEqual({
      receiptDocumentId: null,
      receiptExternalUrl: 'https://files.example/mine.pdf',
    })
  })

  it('nothing for fields changed and changed back', async () => {
    open(Dialog, ROW)
    type(amountField(), '600')
    type(amountField(), '500')
    await pickCurrency('EUR')
    await pickCurrency('USD')
    type(notesField(), 'mine')
    type(notesField(), 'old note')
    type(linkField(), 'https://files.example/mine.pdf')
    type(linkField(), 'https://files.example/old.pdf')
    expect(await save()).toStrictEqual({})
  })

  it('nothing for the stored amount written another way', async () => {
    open(Dialog, ROW)
    type(amountField(), '500.00')
    expect(await save()).toStrictEqual({})
  })

  it.each([
    ['120.000000', '120'],
    ['33.333333', '33.333333'],
    ['0.000001', '0.000001'],
    ['45.125000', '45.1250'],
  ])('nothing for the untouched amount %s, shown as %s', async (amount, shown) => {
    open(Dialog, { ...ROW, amount })
    expect(amountField()).toHaveValue(shown)
    expect(await save()).toStrictEqual({})
  })

  it('nothing for an untouched row that has no note', async () => {
    open(Dialog, { ...ROW, notes: null })
    expect(await save()).toStrictEqual({})
  })

  it('the typed note alone when the row changes under the open form', async () => {
    const show = open(Dialog, ROW)
    type(notesField(), 'mine')
    show(EDITED_ELSEWHERE)
    expect(notesField()).toHaveValue('mine')
    expect(await save()).toStrictEqual({ notes: 'mine' })
  })

  it('a change against the newer row once the form is closed and opened again', async () => {
    const show = open(Dialog, ROW)
    type(notesField(), 'mine')
    show(null)
    show(EDITED_ELSEWHERE)
    expect(notesField()).toHaveValue('new note')
    type(notesField(), 'old note')
    expect(await save()).toStrictEqual({ notes: 'old note' })
  })

  it('a change against the next row when the form goes straight to another one', async () => {
    const show = open(Dialog, ROW)
    type(notesField(), 'mine')
    show({ ...EDITED_ELSEWHERE, id: 'tx-2' })
    expect(notesField()).toHaveValue('new note')
    expect(Number((amountField() as HTMLInputElement).value)).toBe(750)
    type(notesField(), 'old note')
    expect(await save('tx-2')).toStrictEqual({ notes: 'old note' })
  })
})

describe('admin edit: fields only this dialog has', () => {
  const EXPENSE = { ...ROW, type: 'EXPENSE', receiverLabel: 'Hosting' } as TransactionDto
  const category = () => screen.getByTestId('admin-edit-expense-category-input')

  it('sends a changed expense category alone', async () => {
    open(AdminEditTransactionDialog, EXPENSE)
    type(category(), 'Taxes')
    expect(await adminSaved()).toStrictEqual({ category: 'Taxes' })
  })

  it.each([
    {
      name: 'sends a new name without them',
      stored: 'Hosting',
      typed: ' Ads ',
      sent: { category: 'Ads' },
    },
    {
      name: 'typed around the stored name are no change',
      stored: 'Hosting',
      typed: ' Hosting ',
      sent: {},
    },
    {
      name: 'alone on an expense that has no category are no change',
      stored: null,
      typed: '   ',
      sent: {},
    },
    {
      name: 'removed from a stored name are a change',
      stored: 'Ads ',
      typed: 'Ads',
      sent: { category: 'Ads' },
    },
  ])('outer spaces of the category: $name', async ({ stored, typed, sent }) => {
    open(AdminEditTransactionDialog, { ...EXPENSE, receiverLabel: stored })
    type(category(), typed)
    expect(await adminSaved()).toStrictEqual(sent)
  })

  it('does not send a stored category that has outer spaces when nobody touched it', async () => {
    open(AdminEditTransactionDialog, { ...EXPENSE, receiverLabel: ' Ads ' })
    type(notesField(), 'mine')
    expect(await adminSaved()).toStrictEqual({ notes: 'mine' })
  })

  it('leaves out a category changed and changed back', async () => {
    open(AdminEditTransactionDialog, EXPENSE)
    type(category(), 'Taxes')
    type(category(), 'Hosting')
    expect(await adminSaved()).toStrictEqual({})
  })

  it('edits an expense that has no category without sending the empty one', async () => {
    open(AdminEditTransactionDialog, { ...EXPENSE, receiverLabel: null })
    type(notesField(), 'mine')
    expect(await adminSaved()).toStrictEqual({ notes: 'mine' })
  })

  it('leaves out a category typed and erased on an expense that has none', async () => {
    open(AdminEditTransactionDialog, { ...EXPENSE, receiverLabel: null })
    type(category(), 'Taxes')
    type(category(), '')
    expect(await adminSaved()).toStrictEqual({})
  })

  it.each([
    { name: 'cleared', typed: '' },
    { name: 'replaced with spaces', typed: '   ' },
  ])('refuses an empty category at its field: $name', async ({ typed }) => {
    open(AdminEditTransactionDialog, EXPENSE)
    type(category(), typed)
    expect(category()).not.toHaveAttribute('aria-invalid')
    expect(category()).not.toHaveAttribute('aria-describedby')
    expect(category()).not.toHaveClass('border-destructive')
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    expect(screen.getByRole('alert')).toHaveTextContent(/^Вкажіть категорію витрати$/)
    expect(category()).toHaveAttribute('aria-invalid', 'true')
    expect(category()).toHaveAccessibleDescription('Вкажіть категорію витрати')
    expect(category()).toHaveClass('max-lg:min-h-11', 'text-sm', 'border-destructive')
    await waitFor(() => expect(category()).toHaveFocus())
    expect(adminUpdateTransaction).not.toHaveBeenCalled()

    type(category(), 'Taxes')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(await adminSaved()).toStrictEqual({ category: 'Taxes' })
  })

  it('shows a wrong amount and an empty category together', () => {
    open(AdminEditTransactionDialog, EXPENSE)
    type(amountField(), '')
    type(category(), '')
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    expect(amountField()).toHaveAttribute('aria-invalid', 'true')
    expect(category()).toHaveAttribute('aria-invalid', 'true')
    expect(adminUpdateTransaction).not.toHaveBeenCalled()
  })

  it('never sends the label of a row that is not an expense', async () => {
    open(AdminEditTransactionDialog, { ...ROW, type: 'ADMIN_INCOME', receiverLabel: 'Hosting' })
    type(notesField(), 'mine')
    expect(await adminSaved()).toStrictEqual({ notes: 'mine' })
  })

  it('sends a changed salary month alone', async () => {
    open(AdminEditTransactionDialog, { ...ROW, type: 'SALARY', salaryMonth: '2026-09' })
    type(screen.getByPlaceholderText('2025-03'), '2026-10')
    expect(await adminSaved()).toStrictEqual({ salaryMonth: '2026-10' })
  })
})

describe('admin edit of a paid row: the preview and the save describe one change', () => {
  const PAID = { ...ROW, type: 'ADMIN_INCOME', status: 'PAID' } as TransactionDto

  beforeEach(() => {
    getEditCascadePreview.mockResolvedValue({
      editable: true,
      blockedReason: null,
      plan: {
        sourceId: 'tx-1',
        sourceAmountChanged: true,
        oldSourceAmount: 500,
        newSourceAmount: 600,
        sourceCurrency: 'USD',
        derivatives: [],
        sourceWarnings: [],
      },
      version: 'plan-1',
    })
  })

  const saveEnabled = () =>
    waitFor(() => expect(screen.getByTestId('admin-edit-save')).toBeEnabled())

  async function typePreviewedAmount() {
    type(amountField(), '600')
    await waitFor(() => expect(getEditCascadePreview).toHaveBeenCalledWith('tx-1', 600))
    await saveEnabled()
  }

  it('saves the previewed amount with the version of its plan', async () => {
    open(AdminEditTransactionDialog, PAID)
    await typePreviewedAmount()
    expect(await adminSaved()).toStrictEqual({
      amount: 600,
      currency: 'USD',
      cascadeVersion: 'plan-1',
    })
  })

  it('sends neither an amount nor a version after the amount is changed back', async () => {
    open(AdminEditTransactionDialog, PAID)
    await typePreviewedAmount()
    type(amountField(), '500')
    await saveEnabled()
    expect(await adminSaved()).toStrictEqual({})
  })

  it('neither previews nor sends the stored amount written another way', async () => {
    open(AdminEditTransactionDialog, PAID)
    type(amountField(), '500.00')
    type(notesField(), 'mine')
    expect(await adminSaved()).toStrictEqual({ notes: 'mine' })
    expect(getEditCascadePreview).not.toHaveBeenCalled()
  })

  it('compares the amount with the opened row, not with another person’s newer one', async () => {
    const show = open(AdminEditTransactionDialog, PAID)
    type(notesField(), 'mine')
    show({ ...PAID, amount: '600.000000' })
    expect(await adminSaved()).toStrictEqual({ notes: 'mine' })
    expect(getEditCascadePreview).not.toHaveBeenCalled()
  })
})

const EDITS = [
  {
    name: 'admin edit',
    Dialog: AdminEditTransactionDialog,
    send: adminUpdateTransaction,
    button: 'admin-edit-save',
  },
  {
    name: 'senior resubmit',
    Dialog: EditSeniorIncomeDialog,
    send: updateSeniorIncome,
    button: 'edit-senior-income-resubmit',
  },
]

describe.each(EDITS)('$name takes a Tron link by the same rules', ({ Dialog, send, button }) => {
  const TRON = 'https://tronscan.org/#/transaction/'
  const HASH = 'ab'.repeat(32)

  it('a link with a whole hash is sent', async () => {
    open(Dialog, ROW)
    type(linkField(), `${TRON}${HASH}`)
    expect(await saved(send, button)).toStrictEqual({
      receiptDocumentId: null,
      receiptExternalUrl: `${TRON}${HASH}`,
    })
  })

  it.each([
    ['a cut hash', `${TRON}abc123`, 'Вкажіть повне посилання на транзакцію'],
    ['a bare hash', HASH, 'Вкажіть повне посилання на транзакцію'],
    [
      'two transfers',
      `https://tronscan.org/?x=${'cd'.repeat(32)}#/transaction/${HASH}`,
      'Посилання вказує на два перекази',
    ],
  ])('%s is refused at the field, on leaving it and on a save', async (_name, link, text) => {
    open(Dialog, ROW)
    type(linkField(), link)
    fireEvent.blur(linkField())
    expect(screen.getByTestId('receipt-input-error')).toHaveTextContent(text)
    fireEvent.click(screen.getByTestId(button))
    expect(screen.getByTestId('receipt-input-error')).toHaveTextContent(text)
    await waitFor(() => expect(linkField()).toHaveFocus())
    expect(send).not.toHaveBeenCalled()
  })

  it('a stored link with a cut hash stays with the row when another field changes', async () => {
    open(Dialog, { ...ROW, receiptExternalUrl: `${TRON}abc123` })
    type(notesField(), 'mine')
    expect(await saved(send, button)).toStrictEqual({ notes: 'mine' })
  })
})

const WITH_FILE = { ...ROW, receiptDocumentId: 'doc-1', receiptExternalUrl: null }
const openTab = (mode: 'file' | 'url') =>
  fireEvent.click(screen.getByTestId(`receipt-input-mode-${mode}`))

describe.each(EDITS)(
  '$name requires a receipt where the row has one',
  ({ Dialog, send, button }) => {
    const REQUIRED = 'Чек обов’язковий — додайте файл або посилання'
    const fileButton = () => screen.getByRole('button', { name: /Натисніть, щоб вибрати файл/ })

    async function expectRefusedAt(field: () => HTMLElement) {
      fireEvent.click(screen.getByTestId(button))
      expect(screen.getByTestId('receipt-input-error')).toHaveTextContent(REQUIRED)
      await waitFor(() => expect(field()).toHaveFocus())
      expect(send).not.toHaveBeenCalled()
    }

    it('the amount and its currency are 44 px high below 1024 px', () => {
      open(Dialog, ROW)
      expect(amountField()).toHaveClass('max-lg:min-h-11')
      expect(screen.getAllByRole('combobox')[0]).toHaveClass('max-lg:min-h-11')
    })

    it('File without a file', async () => {
      open(Dialog, ROW)
      openTab('file')
      await expectRefusedAt(fileButton)
      // The refusal belongs to that choice alone.
      openTab('url')
      expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
    })

    it('Link without a link', async () => {
      open(Dialog, WITH_FILE)
      openTab('url')
      await expectRefusedAt(linkField)
    })

    it.each(['file', 'url'] as const)('not where the row has none (%s)', async (mode) => {
      open(Dialog, { ...ROW, receiptExternalUrl: null })
      openTab('url')
      openTab(mode)
      expect(await saved(send, button)).toStrictEqual({})
    })

    it('a look at File and back keeps the stored link', async () => {
      open(Dialog, ROW)
      openTab('file')
      openTab('url')
      expect(linkField()).toHaveValue('https://files.example/old.pdf')
      expect(await saved(send, button)).toStrictEqual({})
    })

    it('a look at File and back keeps the typed link', async () => {
      open(Dialog, ROW)
      type(linkField(), 'https://files.example/mine.pdf')
      openTab('file')
      openTab('url')
      expect(await saved(send, button)).toStrictEqual({
        receiptDocumentId: null,
        receiptExternalUrl: 'https://files.example/mine.pdf',
      })
    })

    it('a link emptied by hand stays empty after a look at File', () => {
      open(Dialog, ROW)
      type(linkField(), '')
      openTab('file')
      openTab('url')
      expect(linkField()).toHaveValue('')
    })

    it.each(['', 'https://files.example/mine.pdf'])(
      'a look at Link and back keeps the stored file (typed there: "%s")',
      async (link) => {
        open(Dialog, WITH_FILE)
        openTab('url')
        type(linkField(), link)
        openTab('file')
        expect(screen.getByRole('button', { name: 'Замінити' })).toBeInTheDocument()
        expect(await saved(send, button)).toStrictEqual({})
      },
    )

    it('a link typed on the Link tab replaces the stored file', async () => {
      open(Dialog, WITH_FILE)
      openTab('url')
      type(linkField(), 'https://files.example/mine.pdf')
      expect(await saved(send, button)).toStrictEqual({
        receiptDocumentId: null,
        receiptExternalUrl: 'https://files.example/mine.pdf',
      })
    })

    it('a link does not follow into the next row', () => {
      const show = open(Dialog, ROW)
      openTab('file')
      show(null)
      show({ ...WITH_FILE, id: 'tx-2' })
      openTab('url')
      expect(linkField()).toHaveValue('')
    })
  },
)

const WILL_GO = 'Чек буде видалено після збереження.'

describe('admin edit: the stored receipt may be taken off', () => {
  const NOTHING = { receiptDocumentId: null, receiptExternalUrl: null }
  const takeFileOff = () => fireEvent.click(screen.getByRole('button', { name: 'Видалити файл' }))

  it('a file with its button, and the form says so before the save', async () => {
    open(AdminEditTransactionDialog, WITH_FILE)
    expect(screen.queryByText(WILL_GO)).not.toBeInTheDocument()
    takeFileOff()
    expect(screen.getByText(WILL_GO)).toHaveAttribute('role', 'status')
    expect(
      screen.getByRole('button', { name: /Натисніть, щоб вибрати файл/ }),
    ).toHaveAccessibleDescription(WILL_GO)
    expect(await adminSaved()).toStrictEqual(NOTHING)
  })

  it('a file taken off stays off after a look at Link', async () => {
    open(AdminEditTransactionDialog, WITH_FILE)
    takeFileOff()
    openTab('url')
    expect(screen.queryByText(WILL_GO)).not.toBeInTheDocument()
    openTab('file')
    expect(screen.getByText(WILL_GO)).toBeInTheDocument()
    expect(await adminSaved()).toStrictEqual(NOTHING)
  })

  it('a link by emptying its field, and the form says so before the save', async () => {
    open(AdminEditTransactionDialog, ROW)
    expect(screen.queryByText(WILL_GO)).not.toBeInTheDocument()
    type(linkField(), '')
    expect(linkField()).toHaveAccessibleDescription(WILL_GO)
    expect(await adminSaved()).toStrictEqual(NOTHING)
  })

  it('a link typed instead of the file takes the note away', async () => {
    open(AdminEditTransactionDialog, WITH_FILE)
    takeFileOff()
    openTab('url')
    type(linkField(), 'https://files.example/mine.pdf')
    expect(screen.queryByText(WILL_GO)).not.toBeInTheDocument()
    expect(await adminSaved()).toStrictEqual({
      receiptDocumentId: null,
      receiptExternalUrl: 'https://files.example/mine.pdf',
    })
  })

  it.each(['file', 'url'] as const)('a row without a receipt has no note (%s)', (mode) => {
    open(AdminEditTransactionDialog, { ...ROW, receiptExternalUrl: null })
    openTab('url')
    openTab(mode)
    expect(screen.queryByText(WILL_GO)).not.toBeInTheDocument()
  })
})

it('senior resubmit: a stored file can be replaced and not taken off', async () => {
  open(EditSeniorIncomeDialog, WITH_FILE)
  expect(screen.getByRole('button', { name: 'Замінити' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Видалити файл' })).not.toBeInTheDocument()
  expect(await seniorSaved()).toStrictEqual({})
})

it('senior resubmit: an emptied link is refused, a receipt stays required there', async () => {
  open(EditSeniorIncomeDialog, ROW)
  type(linkField(), '')
  expect(screen.queryByText(WILL_GO)).not.toBeInTheDocument()
  fireEvent.click(screen.getByTestId('edit-senior-income-resubmit'))
  expect(screen.getByTestId('receipt-input-error')).toHaveTextContent('Чек обов’язковий')
  await waitFor(() => expect(linkField()).toHaveFocus())
  expect(updateSeniorIncome).not.toHaveBeenCalled()
})

it('senior resubmit: the rate line uses the day of the row, and an untouched save sends nothing', async () => {
  const get = vi.mocked(api.get)
  get.mockClear()
  get.mockImplementation((url: string) =>
    Promise.resolve({
      data: url.endsWith('/exchange-rate?date=20261020')
        ? { usdUah: '41.50', usdtUah: '41.50', eurUah: '45.00', date: '20261020' }
        : [],
    }),
  )
  open(EditSeniorIncomeDialog, { ...ROW, currency: 'UAH' })
  expect(await screen.findByText('1 USD = 41.50 UAH')).toBeInTheDocument()
  expect(get.mock.calls.map(([url]) => url)).not.toContain('/finance/exchange-rate')
  expect(await seniorSaved()).toStrictEqual({})
})
