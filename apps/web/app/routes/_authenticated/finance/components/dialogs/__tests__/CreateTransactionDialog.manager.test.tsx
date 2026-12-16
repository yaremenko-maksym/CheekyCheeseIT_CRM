/**
 * Manager-role plan PR 7b (item 5): a MANAGER reaches the two create forms the API now allows
 * him from this dialog — ADMIN_INCOME (receiver himself or an active ADMIN since manager finance
 * parity D-INCOME, on a USDT project too since the D2 override of 2026-12-15; own non-USDT
 * projects, and any of his USDT projects since G5) and SALARY (his scoped `/users`). Everything else stays hidden: EXPENSE (no
 * project-scope field yet) and ADMIN_TRANSFER (no ADMIN directory for him). The company account
 * and its DIVIDEND type left the CRM, so he never queries it.
 */
import { render, screen, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

let currentRole = 'MANAGER'
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'manager-1', role: currentRole, displayName: 'Менеджер' } }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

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

import { useQuery } from '@tanstack/react-query'
import { CreateTransactionDialog } from '../CreateTransactionDialog'

function renderDialog() {
  return render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
}

// The last `enabled` the dialog passed for a query key.
function enabledFor(key: string): unknown {
  const calls = vi
    .mocked(useQuery)
    .mock.calls.filter(([opts]) => (opts as { queryKey: unknown[] }).queryKey[0] === key)
  return (calls.at(-1)?.[0] as { enabled?: unknown } | undefined)?.enabled
}

function withData(byKey: Record<string, unknown[]>) {
  vi.mocked(useQuery).mockImplementation(((opts: { queryKey: unknown[] }) => ({
    data: byKey[opts.queryKey[0] as string] ?? [],
    isLoading: false,
    isFetching: false,
    error: null,
  })) as never)
}

beforeEach(async () => {
  await loadCatalog('uk')
  currentRole = 'MANAGER'
  vi.mocked(useQuery)
    .mockReset()
    .mockReturnValue({ data: [], isLoading: false, isFetching: false, error: null } as never)
})

describe('CreateTransactionDialog — MANAGER create forms (PR 7b)', () => {
  // Owner 2026-12-12: EXPENSE joined (a PROJECT expense of his own project).
  it('offers ADMIN_INCOME, EXPENSE and SALARY only', () => {
    renderDialog()
    expect(screen.getByTestId('create-transaction-type-admin_income')).toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-type-expense')).toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-type-salary')).toBeInTheDocument()
    for (const hidden of ['admin_transfer', 'manager_payout', 'dividend', 'senior_income']) {
      expect(screen.queryByTestId(`create-transaction-type-${hidden}`)).not.toBeInTheDocument()
    }
  })

  it('reads his projects and his scoped users, never the company account', () => {
    renderDialog()
    expect(enabledFor('projects')).toBe(true)
    expect(enabledFor('users-all')).toBe(true)
    const keys = vi
      .mocked(useQuery)
      .mock.calls.map(([opts]) => (opts as { queryKey: unknown[] }).queryKey[0])
    expect(keys).not.toContain('company-account')
  })

  // D-RECEIPT: the API scopes his receipt upload by an existing cash row in his scope; a new row
  // has none yet, so he gets the link field only.
  it('offers a receipt link only, never a file upload', () => {
    renderDialog()
    expect(screen.getByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
  })

  // Manager finance parity (D-INCOME): himself (default) or an active ADMIN, never the company.
  it('ADMIN_INCOME receiver lists himself then the active ADMINs, no company account', async () => {
    withData({ 'finance-cash-parties': [{ id: 'adm-1', displayName: 'Максим' }] })
    renderDialog()
    expect(screen.getByTestId('create-transaction-project-trigger')).toBeInTheDocument()
    const trigger = screen.getByTestId('admin-income-receiver-trigger')
    expect(trigger).toHaveTextContent('Я (Менеджер)')
    fireEvent.click(trigger)
    await screen.findByRole('option', { name: 'Максим' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Я (Менеджер)',
      'Максим',
    ])
    expect(screen.queryByRole('option', { name: 'Рахунок компанії' })).not.toBeInTheDocument()
  })

  // D2 override (owner decision 2026-12-15): the USDT project income receiver may be an ADMIN too.
  it('ADMIN_INCOME on his USDT project shows the same receiver picker (himself, then ADMINs)', async () => {
    withData({
      projects: [
        {
          id: 'p-usdt',
          name: 'Own USDT',
          seniorId: 'manager-1',
          paymentType: 'USDT',
          status: 'ACTIVE',
        },
      ],
      'finance-cash-parties': [{ id: 'adm-1', displayName: 'Максим' }],
    })
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Own USDT' }))
    const trigger = screen.getByTestId('admin-income-receiver-trigger')
    expect(trigger).toHaveTextContent('Я (Менеджер)')
    fireEvent.click(trigger)
    await screen.findByRole('option', { name: 'Максим' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Я (Менеджер)',
      'Максим',
    ])
  })

  // His `GET /projects` is already his (`manager_id = me`, server-side). The two income endpoints
  // differ: createAdminIncome (non-USDT) also needs `project.seniorId === caller` (else
  // FINANCE_INCOME_OWN_PROJECTS_ONLY); declareUsdtProjectIncome (USDT) takes any of his projects
  // (G5). Both refuse a project that is not ACTIVE.
  it('ADMIN_INCOME lists his ACTIVE non-USDT projects he is the senior of and his ACTIVE USDT projects', async () => {
    const projects = [
      {
        id: 'p-own',
        name: 'Own Fiat',
        seniorId: 'manager-1',
        paymentType: 'BANK',
        status: 'ACTIVE',
      },
      {
        id: 'p-usdt',
        name: 'Own USDT',
        seniorId: 'manager-1',
        paymentType: 'USDT',
        status: 'ACTIVE',
      },
      {
        id: 'p-usdt-team',
        name: 'Team USDT',
        seniorId: 'senior-9',
        paymentType: 'USDT',
        status: 'ACTIVE',
      },
      {
        id: 'p-team',
        name: 'Team Fiat',
        seniorId: 'senior-9',
        paymentType: 'BANK',
        status: 'ACTIVE',
      },
      {
        id: 'p-draft',
        name: 'Draft USDT',
        seniorId: 'manager-1',
        paymentType: 'USDT',
        status: 'DRAFT',
      },
      {
        id: 'p-own-rejected',
        name: 'Rejected Fiat',
        seniorId: 'manager-1',
        paymentType: 'BANK',
        status: 'REJECTED',
      },
    ]
    withData({ projects })
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    expect(await screen.findByRole('option', { name: 'Own Fiat' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Own USDT' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Team USDT' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Team Fiat' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Draft USDT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Rejected Fiat' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-income-no-projects-hint')).not.toBeInTheDocument()
  })

  it('ADMIN_INCOME explains an empty project list instead of an empty select', () => {
    withData({
      projects: [
        {
          id: 'p-draft',
          name: 'Draft USDT',
          seniorId: 'manager-1',
          paymentType: 'USDT',
          status: 'DRAFT',
        },
        {
          id: 'p-team',
          name: 'Team Fiat',
          seniorId: 'senior-9',
          paymentType: 'BANK',
          status: 'ACTIVE',
        },
      ],
    })
    renderDialog()
    const hint = screen.getByTestId('manager-income-no-projects-hint')
    expect(hint).toHaveTextContent('Немає проєкту, на який ви можете внести дохід.')
    // CPY-1 (owner Q3): the hint never says an admin records it; since G5 a USDT project is his
    // to declare too, so it names USDT as included. PR #1639 COPY-M-1: it states the real filter
    // (ACTIVE, and USDT or the manager is the senior).
    expect(hint).toHaveTextContent('Тут — лише ваші активні проєкти в USDT і ті, де сеньйор — ви.')
    expect(hint).not.toHaveTextContent('адміністратор')
  })

  it('SALARY shows no income hint, even with no project at all', () => {
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
    expect(screen.queryByTestId('manager-income-no-projects-hint')).not.toBeInTheDocument()
  })

  it('ADMIN gets no MANAGER income hint on an empty project list', () => {
    currentRole = 'ADMIN'
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
    expect(screen.queryByTestId('manager-income-no-projects-hint')).not.toBeInTheDocument()
  })

  it('SALARY lists only JUNIORs (the API refuses every other recipient)', async () => {
    withData({
      'users-all': [
        { id: 'u-jun', displayName: 'Junior One', role: 'JUNIOR' },
        { id: 'u-hr', displayName: 'HR One', role: 'HR' },
        { id: 'u-sen', displayName: 'Senior One', role: 'SENIOR' },
      ],
    })
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
    fireEvent.click(screen.getByTestId('create-transaction-receiver-trigger'))
    expect(await screen.findByRole('option', { name: /Junior One/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /HR One/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Senior One/ })).not.toBeInTheDocument()
  })

  it('names his income «Дохід з проєкту», not «Дохід адміна» (QA-LOW-2)', () => {
    renderDialog()
    const tile = screen.getByTestId('create-transaction-type-admin_income')
    expect(tile).toHaveTextContent('Дохід з проєкту')
    expect(tile).not.toHaveTextContent('Дохід адміна')
  })
})

describe('CreateTransactionDialog — MANAGER salary month (QA-LOW-1)', () => {
  afterEach(() => vi.useRealTimers())

  const expectMonth = (name: string, year: string) => {
    expect(screen.getByTestId('create-transaction-salary-month-select')).toHaveTextContent(name)
    expect(screen.getByTestId('create-transaction-salary-year-select')).toHaveTextContent(year)
  }

  it.each([
    ['2026-12-07T10:00:00Z', 'Грудень', '2026'],
    ['2027-02-10T10:00:00Z', 'Січень', '2027'],
  ])('on %s it defaults to %s %s (never a month he cannot write)', (now, name, year) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(now))
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
    expectMonth(name, year)
  })

  it('ADMIN keeps the previous month', () => {
    currentRole = 'ADMIN'
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'))
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-type-salary'))
    expectMonth('Листопад', '2026')
  })
})

describe('CreateTransactionDialog — other non-admin roles stay narrow (PR 7b control)', () => {
  it.each(['HR', 'JUNIOR', 'ACCOUNTANT'])('%s gets no ADMIN_INCOME or SALARY', (role) => {
    currentRole = role
    renderDialog()
    expect(screen.queryByTestId('create-transaction-type-admin_income')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-type-salary')).not.toBeInTheDocument()
    expect(enabledFor('users-all')).toBe(false)
  })
})
