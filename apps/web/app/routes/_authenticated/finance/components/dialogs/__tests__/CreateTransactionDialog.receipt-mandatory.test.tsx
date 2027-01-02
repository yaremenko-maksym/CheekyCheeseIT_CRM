/**
 * task-receipts-frontend — CreateTransactionDialog mandatory-receipt AC for
 * ADMIN_INCOME / EXPENSE (the types besides
 * SENIOR_INCOME/DROP_INCOME/USDT_INCOME, which already had their own coverage
 * before this task — USDT_INCOME's new mandatory-receipt case is pinned in
 * `CreateTransactionDialog.usdt-income.test.tsx`).
 *
 * Pins:
 * 1. ADMIN_INCOME (legacy funding, free currency): blocks submit without a
 *    receipt; submits with a plain url receipt (non-explorer, currency=USD).
 * 2. EXPENSE: blocks without a receipt; submits with one.
 * The company account (its «Рахунок компанії» receiver and the DIVIDEND type,
 * both explorer-only) left the CRM, so their cases are gone.
 *
 * Strategy mirrors `CreateTransactionDialog.usdt-income.test.tsx` — real
 * `@tanstack/react-query` hooks (QueryClientProvider), API boundary mocked.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { spyOnScroll } from '@/test/scroll-spy'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin One' } }),
}))

const ADMIN_USERS = [
  { id: 'admin-1', displayName: 'Admin One', role: 'ADMIN' },
  { id: 'admin-2', displayName: 'Admin Two', role: 'ADMIN' },
]

// ADMIN_INCOME requires a project (owned by the calling admin, seniorId=self).
const PROJECTS = [
  { id: 'proj-admin-1', name: 'Admin Project', seniorId: 'admin-1', status: 'ACTIVE' },
]

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockImplementation((url: string) => {
      if (url.startsWith('/users')) return Promise.resolve({ data: ADMIN_USERS })
      if (url.startsWith('/projects')) return Promise.resolve({ data: PROJECTS })
      return Promise.resolve({ data: [] })
    }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const createAdminIncomeMock = vi.fn().mockResolvedValue({})
const createExpenseMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    createAdminIncome: (...args: unknown[]) => createAdminIncomeMock(...args),
    createExpense: (...args: unknown[]) => createExpenseMock(...args),
    createSeniorIncome: vi.fn().mockResolvedValue({}),
    createDropIncome: vi.fn().mockResolvedValue({}),
    createSalary: vi.fn().mockResolvedValue({}),
    declareUsdtProjectIncome: vi.fn().mockResolvedValue({}),
  },
}))

import { CreateTransactionDialog } from '../CreateTransactionDialog'

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <CreateTransactionDialog open onClose={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

function clickTypeCard(testId: string) {
  fireEvent.click(screen.getByTestId(testId))
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('CreateTransactionDialog — ADMIN_INCOME mandatory receipt (legacy funding)', () => {
  beforeEach(() => {
    createAdminIncomeMock.mockClear()
  })

  it('blocks submit without a receipt', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    // fix-round 2 (CI-5/CR-H-2/SR-M-7): presence alone leaves
    // `translateZodMessage(receiptError) ?? receiptError` unobserved — a
    // mutant flipping `??` to `&&` renders the raw `zod.RECEIPT_REQUIRED`
    // key instead of translated text. Pin the actual translated uk text.
    expect(screen.getByTestId('create-transaction-error-receipt')).toHaveTextContent(
      'Чек обов’язковий — додайте файл або посилання',
    )
    expect(createAdminIncomeMock).not.toHaveBeenCalled()
  })

  // task-admin-income-unified (§2): ADMIN now ALWAYS picks an explicit
  // receiver — the flat "Счёт получателя" Select replaces the old implicit
  // "always credits self" default.
  it('submits with a plain url receipt (non-explorer, currency=USD default)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-type-admin_income')
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByText('Admin Project'))
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    fireEvent.click(await screen.findByText('Admin One'))
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createAdminIncomeMock).toHaveBeenCalledTimes(1))
    const [payload] = createAdminIncomeMock.mock.calls[0] as [Record<string, unknown>]
    expect(payload).toMatchObject({
      receiptExternalUrl: 'https://example.com/receipt.png',
      receiverId: 'admin-1',
    })
  })
})

describe('CreateTransactionDialog — EXPENSE mandatory receipt', () => {
  beforeEach(() => {
    createExpenseMock.mockClear()
  })

  it('blocks submit without a receipt', async () => {
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } })
    // The press leaves the focus in the field (`keepFieldFocus`), so the click is not lost.
    expect(fireEvent.mouseDown(screen.getByTestId('create-transaction-submit'))).toBe(false)
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
    expect(createExpenseMock).not.toHaveBeenCalled()
  })

  it('submits with a receipt', async () => {
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/expense.pdf' },
    })
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Хостинг' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(1))
  })

  it('a look at File and back keeps the typed link', async () => {
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } })
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Хостинг' },
    })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/expense.pdf' },
    })
    fireEvent.click(screen.getByTestId('receipt-input-mode-file'))
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(1))
    const [payload] = createExpenseMock.mock.calls[0] as [Record<string, unknown>]
    expect(payload).toMatchObject({ receiptExternalUrl: 'https://example.com/expense.pdf' })
  })

  it('another currency removes the error of the old receipt rule', async () => {
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    const currency = () => screen.getByRole('combobox', { name: /Валюта/ })
    fireEvent.click(currency())
    fireEvent.click(await screen.findByRole('option', { name: 'USDT' }))
    fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
      target: { value: 'https://drive.google.com/file/1' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toHaveTextContent(
      /etherscan\.io/,
    )
    fireEvent.click(currency())
    fireEvent.click(await screen.findByRole('option', { name: 'UAH' }))
    expect(screen.queryByTestId('create-transaction-error-receipt')).not.toBeInTheDocument()
  })

  it('every press moves the focus to the file button, once no field above it is wrong', async () => {
    const scrolled = spyOnScroll()
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } })
    await scrolled()
    // The category is still empty, and it stands above the receipt.
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
    const category = screen.getByTestId('create-transaction-expense-category-input')
    expect(await scrolled()).toEqual([[category, { block: 'center' }]])

    expect(category).toHaveFocus()

    fireEvent.change(category, { target: { value: 'Хостинг' } })
    const submit = screen.getByTestId('create-transaction-submit')
    const file = screen.getByRole('button', { name: /^Натисніть, щоб вибрати файл/ })
    for (const _press of [1, 2]) {
      submit.focus()
      fireEvent.click(submit)
      expect(await scrolled()).toEqual([[file, { block: 'center' }]])
      expect(file).toHaveFocus()
    }
  })

  it('moves the focus to the amount when the amount and the receipt are both wrong', async () => {
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Хостинг' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(screen.getByPlaceholderText('0.00')).toHaveFocus())
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
  })

  it('moves the focus to an empty link, once no other field is wrong', async () => {
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '120' } })
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Хостинг' },
    })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(screen.getByTestId('receipt-input-url-field')).toHaveFocus())
  })
})
