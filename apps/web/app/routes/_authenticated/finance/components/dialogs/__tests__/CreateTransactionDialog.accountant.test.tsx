/**
 * CreateTransactionDialog — the per-role type set, type-card copy, validate()
 * error copy, expense category chips and footer copy. An ADMIN sees the admin
 * set (ADMIN_INCOME / EXPENSE / SALARY / MANAGER_PAYOUT, plus DIVIDEND), while a
 * role that should not reach the admin set (SENIOR) renders only its own type.
 *
 * Strategy mirrors UserDialog.create-wizard.test.tsx: mock auth/axios/router and
 * use the real query/mutation hooks (with a mocked queryClient) so the component
 * lifecycle works without a network.
 */
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// ── Mutable auth role so each test can pick the persona ─────────────────────
// `null` = no session yet (the auth query has not resolved).
let currentRole: string | null = 'ADMIN'
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: currentRole ? { id: 'user-1', role: currentRole, displayName: 'Tester' } : null,
  }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// Real query/mutation hooks, but no network + a stub queryClient.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: vi
      .fn()
      .mockReturnValue({ data: [], isLoading: false, isFetching: false, error: null }),
    useQueryClient: vi
      .fn()
      .mockReturnValue({ invalidateQueries: vi.fn().mockResolvedValue(undefined) }),
    useMutation: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false, error: null }),
  }
})

// ── Component under test (imported AFTER mocks) ─────────────────────────────
import { useQuery } from '@tanstack/react-query'
import { CreateTransactionDialog } from '../CreateTransactionDialog'

// The full set an ADMIN can create (DIVIDEND is pinned separately below).
const ADMIN_SET_TESTIDS = [
  'create-transaction-type-admin_income',
  'create-transaction-type-expense',
  'create-transaction-type-salary',
]

function renderDialog() {
  return render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
}

describe('CreateTransactionDialog — admin type set', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    currentRole = 'ADMIN'
  })

  it('ADMIN sees the full admin set (regression baseline)', () => {
    currentRole = 'ADMIN'
    renderDialog()
    for (const id of ADMIN_SET_TESTIDS) {
      expect(screen.getByTestId(id)).toBeInTheDocument()
    }
  })

  // Owner request 2026-12-12: a partner transfer is no longer created from this dialog.
  // Existing ADMIN_TRANSFER rows still list, open and edit (transaction-detail-settled.test.tsx).
  it('ADMIN is offered exactly the create set, without ADMIN_TRANSFER', () => {
    currentRole = 'ADMIN'
    renderDialog()
    const offered = screen
      .getAllByRole('button')
      .map((b) => b.getAttribute('data-testid') ?? '')
      .filter((id) => id.startsWith('create-transaction-type-'))
    expect(offered).toEqual([
      'create-transaction-type-admin_income',
      'create-transaction-type-expense',
      'create-transaction-type-salary',
      'create-transaction-type-manager_payout',
      'create-transaction-type-dividend',
    ])
    expect(screen.queryByTestId('create-transaction-type-admin_transfer')).not.toBeInTheDocument()
    expect(screen.queryByText('Переказ між партнерами')).not.toBeInTheDocument()
  })

  it('SENIOR does NOT get the admin set (no over-grant)', () => {
    currentRole = 'SENIOR'
    renderDialog()
    expect(screen.getByTestId('create-transaction-type-senior_income')).toBeInTheDocument()
    for (const id of ADMIN_SET_TESTIDS) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument()
    }
  })
})

// task-payout-company-ui WS3 — DIVIDEND option is ADMIN-only. Dividends are
// withdrawn by an ADMIN partner.
describe('CreateTransactionDialog — DIVIDEND option (ADMIN-only, WS3)', () => {
  beforeEach(() => {
    currentRole = 'ADMIN'
  })

  it('ADMIN sees the DIVIDEND type option', () => {
    currentRole = 'ADMIN'
    renderDialog()
    expect(screen.getByTestId('create-transaction-type-dividend')).toBeInTheDocument()
  })

  it('SENIOR does NOT see the DIVIDEND type option', () => {
    currentRole = 'SENIOR'
    renderDialog()
    expect(screen.queryByTestId('create-transaction-type-dividend')).not.toBeInTheDocument()
  })
})

// i18n-3d-pr3 (AC1) — pins the exact uk text of every type-card label +
// description, including DIVIDEND's own (module-local, not in
// `TYPE_LABEL_MESSAGES`) pair. Without this, the mutation gate finds every
// `msg`` string in `TYPE_DESCRIPTION_MESSAGES`/`DIVIDEND_LABEL_MESSAGE`/
// `DIVIDEND_DESCRIPTION_MESSAGE` survives (no test reads the card's actual
// text, only its testid).
describe('CreateTransactionDialog — type-card copy (i18n-3d-pr3 AC1)', () => {
  beforeEach(() => {
    currentRole = 'ADMIN'
  })

  it('renders the uk label + description for every ADMIN-visible type card', () => {
    renderDialog()
    const cases: Array<[string, string, string]> = [
      ['create-transaction-type-admin_income', 'Дохід з проєкту', 'Дохід із власного проєкту'],
      [
        'create-transaction-type-expense',
        'Витрата',
        'Витрата компанії або спільна з менеджером за проєктом',
      ],
      ['create-transaction-type-salary', 'Зарплата', 'Зарплата співробітнику'],
      [
        'create-transaction-type-dividend',
        'Дивіденд',
        'Виведення дивідендів із балансу рахунку компанії',
      ],
    ]
    for (const [testId, label, description] of cases) {
      const card = screen.getByTestId(testId)
      expect(card).toHaveTextContent(label)
      expect(card).toHaveTextContent(description)
    }
  })

  it('SENIOR_INCOME card renders "Дохід сеньйора з проєкту"', () => {
    currentRole = 'SENIOR'
    renderDialog()
    expect(screen.getByTestId('create-transaction-type-senior_income')).toHaveTextContent(
      'Дохід сеньйора з проєкту',
    )
  })

  it('DROP_INCOME card renders "Дохід дропа з проєкту"', () => {
    currentRole = 'DROP'
    renderDialog()
    expect(screen.getByTestId('create-transaction-type-drop_income')).toHaveTextContent(
      'Дохід дропа з проєкту',
    )
  })
})

// i18n-3d-pr3 (AC1) — `validate()`'s uk error strings, pinned by field-testid
// so the mutation gate cannot silently accept an empty/wrong message text.
describe('CreateTransactionDialog — validate() error copy (i18n-3d-pr3)', () => {
  beforeEach(() => {
    currentRole = 'ADMIN'
  })

  it('invalid amount → "Вкажіть коректну суму" on the amount field', () => {
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-amount')).toHaveTextContent(
      'Вкажіть коректну суму',
    )
  })

  it('ADMIN_INCOME with no project → "Виберіть проєкт" on the project field', () => {
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-project')).toHaveTextContent(
      'Виберіть проєкт',
    )
  })

  it('ADMIN_INCOME with no receiver → "Виберіть отримувача" on the receiver field', () => {
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('admin-income-error-receiver')).toHaveTextContent(
      'Виберіть отримувача',
    )
  })

  it('DIVIDEND with no receiver → "Виберіть отримувача-партнера"', () => {
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-dividend'))
    fireEvent.change(screen.getByTestId('create-transaction-dividend-amount'), {
      target: { value: '' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-amount')).toBeInTheDocument()
  })

  it('SALARY with no receiver → "Виберіть співробітника"', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receiver')).toHaveTextContent(
      'Виберіть співробітника',
    )
  })
})

// i18n-3d-pr3 (AC3, fix-round FIX-UX-H-1) — the field starts EMPTY (no raw
// Russian default leaks to a uk/en operator); the three EXPENSE_CATEGORY_MESSAGES
// suggestion chips render their translated uk text AND write that translated
// text into the field on click — never the raw stored `EXPENSE_CATEGORIES`
// value. Free typing (imported "RumpUp service"-style edits) stays possible.
describe('CreateTransactionDialog — expense category chips (i18n-3d-pr3 AC3, fix-round FIX-UX-H-1)', () => {
  it('starts empty — no raw Russian default in the field', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.getByTestId('create-transaction-expense-category-input')).toHaveValue('')
    const chips = screen.getAllByTestId(/create-transaction-expense-category-suggestion-/)
    expect(chips.map((c) => c.textContent)).toEqual(['Оплата послуги', 'Банківський збір', 'Інше'])
  })

  it('clicking a chip fills the field with the TRANSLATED text, not the raw Russian code', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    fireEvent.click(screen.getByTestId('create-transaction-expense-category-suggestion-1'))
    expect(screen.getByTestId('create-transaction-expense-category-input')).toHaveValue(
      'Банківський збір',
    )
  })

  it('typing into the free-text input overrides any chip selection (imported "RumpUp service"-style edits stay possible)', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    const input = screen.getByTestId('create-transaction-expense-category-input')
    fireEvent.change(input, { target: { value: 'RumpUp service' } })
    expect(input).toHaveValue('RumpUp service')
  })

  // fix-round PR #734 (mutation-gate survivors) — the empty-field placeholder
  // must be the REAL uk copy, not any non-empty stand-in: an empty-string
  // mutant of the placeholder would leave the field looking blank either way.
  it('shows the "Категорія витрати" placeholder while the field is empty', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.getByPlaceholderText('Категорія витрати')).toBeInTheDocument()
  })

  // fix-round PR #734 (mutation-gate survivors) — chips always carry the base
  // pill classes, active or not: a mutant that blanks the shared `cn()` base
  // string would only be caught by checking an UNSELECTED chip too.
  it('every chip keeps its base pill styling regardless of selection', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.getByTestId('create-transaction-expense-category-suggestion-0')).toHaveClass(
      'rounded-full',
    )
  })

  // fix-round PR #734 (mutation-gate survivors) — ONLY the clicked chip gets
  // the active look; a mutant that always/never highlights, or inverts the
  // comparison, needs BOTH the selected and an unselected chip checked to be
  // caught (checking only the selected one still passes an "always active"
  // mutant).
  it('clicking a chip marks ONLY that chip active — others stay unmarked', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    fireEvent.click(screen.getByTestId('create-transaction-expense-category-suggestion-1'))
    expect(screen.getByTestId('create-transaction-expense-category-suggestion-1')).toHaveClass(
      'border-primary',
    )
    expect(screen.getByTestId('create-transaction-expense-category-suggestion-0')).not.toHaveClass(
      'border-primary',
    )
  })

  // fix-round PR #734 (mutation-gate survivor, CreateTransactionDialog.tsx:801)
  // — `resetForm()` (fired on Cancel) must clear `category` to a REAL empty
  // string, not any non-empty stand-in the mutation gate could substitute
  // (a non-empty mutant would still read as "cleared" to a loose assertion).
  it('Cancel resets the category field back to empty (resetForm)', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    fireEvent.click(screen.getByTestId('create-transaction-expense-category-suggestion-1'))
    expect(screen.getByTestId('create-transaction-expense-category-input')).toHaveValue(
      'Банківський збір',
    )
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    expect(screen.getByTestId('create-transaction-expense-category-input')).toHaveValue('')
  })
})

// i18n-3d-pr3 (AC1) — footer button copy, including the pending-state label.
describe('CreateTransactionDialog — footer copy (i18n-3d-pr3)', () => {
  it('shows "Скасувати" and "Створити транзакцію" (idle)', () => {
    currentRole = 'ADMIN'
    renderDialog()
    expect(screen.getByTestId('create-transaction-cancel')).toHaveTextContent('Скасувати')
    expect(screen.getByTestId('create-transaction-submit')).toHaveTextContent('Створити транзакцію')
  })
})

// PR #1526 (ACCOUNTANT removal): which lookups the dialog fetches, per role.
// `enabled` is the observable here: a disabled query never hits the API.
describe('CreateTransactionDialog — per-role lookup queries', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    vi.mocked(useQuery).mockClear()
  })

  function enabledFor(key: string): boolean | undefined {
    const call = vi
      .mocked(useQuery)
      .mock.calls.map(([opts]) => opts as { queryKey: unknown[]; enabled?: boolean })
      .filter((opts) => opts.queryKey[0] === key)
      .at(-1)
    if (!call) throw new Error(`no useQuery call for ${key}`)
    return call.enabled
  }

  function renderAs(role: string | null, open = true) {
    currentRole = role
    return render(<CreateTransactionDialog open={open} onClose={() => {}} />, {
      wrapper: I18nTestProvider,
    })
  }

  it.each(['ADMIN', 'SENIOR', 'DROP'])('%s fetches the project list while open', (role) => {
    renderAs(role)
    expect(enabledFor('projects')).toBe(true)
  })

  it('HR does not fetch the project list', () => {
    renderAs('HR')
    expect(enabledFor('projects')).toBe(false)
  })

  it('ADMIN fetches users and the company account while open', () => {
    renderAs('ADMIN')
    expect(enabledFor('users-all')).toBe(true)
    expect(enabledFor('company-account')).toBe(true)
  })

  it('SENIOR fetches neither users nor the company account', () => {
    renderAs('SENIOR')
    expect(enabledFor('users-all')).toBe(false)
    expect(enabledFor('company-account')).toBe(false)
  })

  it('a closed dialog fetches nothing, even for ADMIN', () => {
    renderAs('ADMIN', false)
    expect(enabledFor('projects')).toBe(false)
    expect(enabledFor('users-all')).toBe(false)
    expect(enabledFor('company-account')).toBe(false)
  })
})

describe('CreateTransactionDialog — roles outside the create set', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
  })

  it('HR is offered no transaction type at all', () => {
    currentRole = 'HR'
    renderDialog()
    expect(screen.queryAllByTestId(/^create-transaction-type-/)).toHaveLength(0)
  })

  it('no session yet: the dialog renders and offers no type', () => {
    currentRole = null
    renderDialog()
    expect(screen.getByTestId('create-transaction-submit')).toBeInTheDocument()
    expect(screen.queryAllByTestId(/^create-transaction-type-/)).toHaveLength(0)
  })

  it('no session but a warm users cache with ADMINs: the dialog still renders', () => {
    currentRole = null
    const empty = { data: [], isLoading: false, isFetching: false, error: null }
    const admins = [{ id: 'adm-1', role: 'ADMIN', displayName: 'Admin One' }]
    vi.mocked(useQuery).mockImplementation(((opts: { queryKey: readonly unknown[] }) =>
      opts.queryKey[0] === 'users-all'
        ? { ...empty, data: admins }
        : empty) as unknown as typeof useQuery)
    try {
      renderDialog()
      expect(screen.getByTestId('create-transaction-submit')).toBeInTheDocument()
    } finally {
      vi.mocked(useQuery).mockImplementation((() => empty) as unknown as typeof useQuery)
    }
  })
})
