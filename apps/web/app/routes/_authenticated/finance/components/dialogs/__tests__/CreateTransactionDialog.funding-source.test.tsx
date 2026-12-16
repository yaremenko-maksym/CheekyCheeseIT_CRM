/**
 * task-salary-company-account / task-salary-pay-flow — funding source selector tests.
 *
 * Pins the AC (post-rework):
 * 1. SALARY no longer shows a funding-source section — a manual salary is a
 *    neutral PENDING reminder; the funding source + currency are chosen at pay
 *    time (PaySalaryDialog), NOT at creation.
 * 2. The company account is gone: no type shows a funding-source section or a
 *    company balance hint (EXPENSE always sends ADMIN_PERSONAL; its payload is
 *    pinned in CreateTransactionDialog.usdt-income.test.tsx).
 * 3. ADMIN_INCOME uses the flat receiver Select, never a company option.
 * 4. Non-funding types (SENIOR_INCOME, MANAGER_PAYOUT) never show the section.
 *
 * Strategy mirrors CreateTransactionDialog.accountant.test.tsx:
 * mock auth/axios/router and stub TanStack hooks so the component mounts
 * without a network call.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// ── Mutable auth role ────────────────────────────────────────────────────────
let currentRole = 'ADMIN'
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', role: currentRole, displayName: 'Admin User' },
  }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// Stub TanStack Query hooks — return realistic empty/default values.
// useQuery is called multiple times (projects, users, company-account, exchange-rate);
// we return a discriminated mock so the company-account query yields a balance.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi.fn().mockImplementation(({ queryKey }: { queryKey: unknown[] }) => {
      // company-account query — return a stub balance so the hint renders.
      if (Array.isArray(queryKey) && queryKey[0] === 'company-account') {
        return {
          data: { balance: 1234.56, walletAddress: '0xABC', confirmationThreshold: 12 },
          isLoading: false,
          isFetching: false,
          error: null,
        }
      }
      // users-all — return one admin so the user pools have an option.
      if (Array.isArray(queryKey) && queryKey[0] === 'users-all') {
        return {
          data: [
            { id: 'admin-1', displayName: 'Admin User', role: 'ADMIN' },
            { id: 'junior-1', displayName: 'Junior User', role: 'JUNIOR' },
          ],
          isLoading: false,
          isFetching: false,
          error: null,
        }
      }
      return { data: [], isLoading: false, isFetching: false, error: null }
    }),
    useQueryClient: vi
      .fn()
      .mockReturnValue({ invalidateQueries: vi.fn().mockResolvedValue(undefined) }),
    useMutation: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false, error: null }),
  }
})

// ── Component ────────────────────────────────────────────────────────────────
import { CreateTransactionDialog } from '../CreateTransactionDialog'

// The salary month is now two selects (month name + year), not a native month input.
function expectSalaryMonth(month: string, year: string) {
  expect(screen.getByTestId('create-transaction-salary-month-select')).toHaveTextContent(month)
  expect(screen.getByTestId('create-transaction-salary-year-select')).toHaveTextContent(year)
}

beforeEach(async () => {
  await loadCatalog('uk')
})

function renderDialog() {
  return render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function clickTypeCard(testId: string) {
  fireEvent.click(screen.getByTestId(testId))
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('CreateTransactionDialog — SALARY no longer has a funding selector', () => {
  beforeEach(() => {
    currentRole = 'ADMIN'
  })

  it('SALARY does NOT show the funding-source section (chosen at pay time)', () => {
    renderDialog()
    clickTypeCard('create-transaction-type-salary')
    expect(
      screen.queryByTestId('create-transaction-funding-source-section'),
    ).not.toBeInTheDocument()
  })

  it('SALARY shows no company balance hint and no payer-admin selector', () => {
    renderDialog()
    clickTypeCard('create-transaction-type-salary')
    expect(screen.queryByTestId('create-transaction-company-balance-hint')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-payer-admin-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-funding-personal')).not.toBeInTheDocument()
  })

  it('SALARY still shows the receiver + month fields (neutral reminder)', () => {
    renderDialog()
    clickTypeCard('create-transaction-type-salary')
    expect(screen.getByTestId('create-transaction-receiver-trigger')).toBeInTheDocument()
  })

  it('defaults a manual salary to the previous calendar month across a year boundary', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-15T12:00:00Z'))

    try {
      renderDialog()
      clickTypeCard('create-transaction-type-salary')
      expectSalaryMonth('Грудень', '2025')
    } finally {
      vi.useRealTimers()
    }
  })

  it('derives the default salary month from the KYIV clock, not the UTC/browser one', () => {
    vi.useFakeTimers()
    // 22:30Z on 31 Oct is already 1 Nov in Kyiv (UTC+2), so "previous month" is October,
    // whereas the UTC / Los Angeles day (31 Oct) would give September.
    vi.setSystemTime(new Date('2026-10-31T22:30:00Z'))

    try {
      renderDialog()
      clickTypeCard('create-transaction-type-salary')
      expectSalaryMonth('Жовтень', '2026')
    } finally {
      vi.useRealTimers()
    }
  })

  it('zero-pads a single-digit previous salary month', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-15T12:00:00Z'))

    try {
      renderDialog()
      clickTypeCard('create-transaction-type-salary')
      expectSalaryMonth('Лютий', '2026')
    } finally {
      vi.useRealTimers()
    }
  })

  it('prefills employee/month/currency when opened via add-part action', () => {
    render(
      <CreateTransactionDialog
        open
        onClose={() => {}}
        salaryPrefill={{ receiverId: 'junior-1', salaryMonth: '2026-04', currency: 'USD' }}
      />,
      { wrapper: I18nTestProvider },
    )

    expect(screen.getByTestId('create-transaction-dialog-title')).toHaveTextContent(
      'Додати частину зарплати',
    )
    expectSalaryMonth('Квітень', '2026')
    expect(screen.getByTestId('create-transaction-receiver-trigger')).toHaveTextContent(
      'Junior User',
    )
  })

  it('re-applies a changed add-part prefill and clears a stale typed amount', async () => {
    const { rerender } = render(
      <CreateTransactionDialog
        open
        onClose={() => {}}
        salaryPrefill={{ receiverId: 'junior-1', salaryMonth: '2026-04', currency: 'USD' }}
      />,
      { wrapper: I18nTestProvider },
    )

    const amountInput = screen.getByTestId('amount-currency-amount-input')
    expect(amountInput).toHaveValue('')
    fireEvent.change(amountInput, { target: { value: '250' } })
    expect(amountInput).toHaveValue('250')

    rerender(
      <CreateTransactionDialog
        open
        onClose={() => {}}
        salaryPrefill={{ receiverId: 'admin-1', salaryMonth: '2026-05', currency: 'EUR' }}
      />,
    )

    await waitFor(() => {
      expectSalaryMonth('Травень', '2026')
      expect(screen.getByTestId('amount-currency-amount-input')).toHaveValue('')
    })
  })

  // CR-M-2 (PR #1093 round 1): when the prefill currency cannot be resolved
  // (undefined), the form must fall back to the default currency instead of
  // keeping the one left over from the previous add-part open.
  it('an add-part prefill with no resolvable currency resets to the default USD, not the previous EUR', async () => {
    const { rerender } = render(
      <CreateTransactionDialog
        open
        onClose={() => {}}
        salaryPrefill={{ receiverId: 'junior-1', salaryMonth: '2026-04', currency: 'EUR' }}
      />,
      { wrapper: I18nTestProvider },
    )
    const currencyTexts = () =>
      screen.getAllByRole('combobox').map((el) => el.textContent?.trim() ?? '')
    await waitFor(() => expect(currencyTexts()).toContain('EUR'))

    rerender(
      <CreateTransactionDialog
        open
        onClose={() => {}}
        salaryPrefill={{ receiverId: 'admin-1', salaryMonth: '2026-05', currency: undefined }}
      />,
    )

    await waitFor(() => {
      expectSalaryMonth('Травень', '2026')
      expect(currencyTexts()).toContain('USD')
      expect(currencyTexts()).not.toContain('EUR')
    })
  })
})

describe('CreateTransactionDialog — EXPENSE has no funding-source section', () => {
  beforeEach(() => {
    currentRole = 'ADMIN'
  })

  it('EXPENSE shows no funding-source toggle and no company balance hint', () => {
    renderDialog()
    clickTypeCard('create-transaction-type-expense')
    expect(
      screen.queryByTestId('create-transaction-funding-source-section'),
    ).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-funding-company')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-company-balance-hint')).not.toBeInTheDocument()
  })
})

// task-admin-income-unified (§2, owner decision 2026-08-12): ADMIN's old
// binary "Источник средств" toggle for ADMIN_INCOME is REPLACED by the flat
// "Счёт получателя" receiver Select (any active admin + «Счёт компании») —
// same Select the USDT route uses.
describe('CreateTransactionDialog — ADMIN_INCOME receiver Select replaces the funding-source toggle for ADMIN (§2)', () => {
  beforeEach(() => {
    currentRole = 'ADMIN'
  })

  it('ADMIN gets the flat receiver Select, NOT the old funding-source section', () => {
    renderDialog()
    // ADMIN_INCOME is the first type in availableTypes for ADMIN — already selected.
    expect(
      screen.queryByTestId('create-transaction-funding-source-section'),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('admin-income-receiver-trigger')).toBeInTheDocument()
  })

  it('no balance hint before a receiver is chosen', () => {
    renderDialog()
    expect(screen.queryByTestId('create-transaction-company-balance-hint')).not.toBeInTheDocument()
  })

  it('the receiver Select offers no company account', async () => {
    renderDialog()
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    expect(await screen.findByRole('option', { name: 'Admin User' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Рахунок компанії' })).not.toBeInTheDocument()
  })
})

describe('CreateTransactionDialog — funding source not shown for non-admin types', () => {
  it('SENIOR_INCOME does NOT show funding-source section', () => {
    currentRole = 'SENIOR'
    renderDialog()
    expect(
      screen.queryByTestId('create-transaction-funding-source-section'),
    ).not.toBeInTheDocument()
  })

  it('MANAGER_PAYOUT does NOT show funding-source section', () => {
    currentRole = 'ADMIN'
    renderDialog()
    clickTypeCard('create-transaction-type-manager_payout')
    expect(
      screen.queryByTestId('create-transaction-funding-source-section'),
    ).not.toBeInTheDocument()
  })
})
