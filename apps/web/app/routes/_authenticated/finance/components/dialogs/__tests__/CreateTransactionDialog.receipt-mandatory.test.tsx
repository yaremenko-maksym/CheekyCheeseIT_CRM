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

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useBlocker: () => ({ status: 'idle' }),
}))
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
import { pickKind } from './pick-kind'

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

beforeEach(async () => {
  localStorage.clear()
  await loadCatalog('uk')
})

describe('CreateTransactionDialog — ADMIN_INCOME mandatory receipt (legacy funding)', () => {
  beforeEach(() => {
    createAdminIncomeMock.mockClear()
  })

  it('blocks submit without a receipt', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-kind-trigger')
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '500' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    // fix-round 2 (CI-5/CR-H-2/SR-M-7): presence alone leaves
    // `translateZodMessage(receiptError) ?? receiptError` unobserved — a
    // mutant flipping `??` to `&&` renders the raw `zod.RECEIPT_REQUIRED`
    // key instead of translated text. Pin the actual translated uk text.
    expect(screen.getByTestId('create-transaction-error-receipt')).toHaveTextContent(
      'Чек обов’язковий: додайте файл або посилання',
    )
    expect(createAdminIncomeMock).not.toHaveBeenCalled()
  })

  // task-admin-income-unified (§2): ADMIN now ALWAYS picks an explicit
  // receiver — the flat "Счёт получателя" Select replaces the old implicit
  // "always credits self" default.
  // The currency decides which receipt is taken.
  it('another currency takes the message of the receipt away until the next submit', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-kind-trigger')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: /Валюта/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'USDT' }))
    expect(screen.queryByTestId('create-transaction-error-receipt')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
  })

  it('submits with a plain url receipt (non-explorer, currency=USD default)', async () => {
    renderDialog()
    await screen.findByTestId('create-transaction-kind-trigger')
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByText('Admin Project'))
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    fireEvent.click(await screen.findByText('Admin One'))
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '500' },
    })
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
    pickKind('expense')
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '120' },
    })
    // The press leaves the focus in the field (`keepFieldFocus`), so the click is not lost.
    expect(fireEvent.mouseDown(screen.getByTestId('create-transaction-submit'))).toBe(false)
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
    expect(createExpenseMock).not.toHaveBeenCalled()
  })

  it('a change of the receipt takes its error away until the next submit', () => {
    renderDialog()
    pickKind('expense')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    expect(screen.queryByTestId('create-transaction-error-receipt')).not.toBeInTheDocument()
  })

  it('submits with a receipt', async () => {
    renderDialog()
    pickKind('expense')
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '120' },
    })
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

  it('another currency removes the error of the old receipt rule', async () => {
    renderDialog()
    pickKind('expense')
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

  it('every press brings the receipt into view once the amount, above it, is right', async () => {
    const scrolled = spyOnScroll()
    renderDialog()
    pickKind('expense')
    await scrolled()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    const amount = screen.getByTestId('amount-currency-amount-input')
    expect(await scrolled()).toEqual([[amount, { block: 'center' }]])

    fireEvent.change(amount, { target: { value: '120' } })
    const picker = screen.getByRole('button', { name: /^Додати чек/ })
    for (const _press of [1, 2]) {
      fireEvent.click(screen.getByTestId('create-transaction-submit'))
      expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
      expect(await scrolled()).toEqual([[picker, { block: 'center' }]])
      expect(picker).toHaveFocus()
    }
  })
})
