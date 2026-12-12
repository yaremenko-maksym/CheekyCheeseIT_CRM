/**
 * Manager-role plan PR 7b (item 5): a MANAGER reaches the two create forms the API now allows
 * him from this dialog — ADMIN_INCOME (receiver pinned to himself server-side, own non-USDT
 * projects) and SALARY (his scoped `/users`). Everything else stays hidden: EXPENSE (no
 * project-scope field yet), ADMIN_TRANSFER (no ADMIN directory for him), DIVIDEND, and the
 * company-account balance he cannot read.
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
    expect(enabledFor('company-account')).toBe(false)
  })

  // D-RECEIPT: the API scopes his receipt upload by an existing cash row in his scope; a new row
  // has none yet, so he gets the link field only.
  it('offers a receipt link only, never a file upload', () => {
    renderDialog()
    expect(screen.getByTestId('receipt-input-url-field')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
  })

  it('ADMIN_INCOME shows no receiver picker (the server pins the receiver to him)', () => {
    renderDialog()
    expect(screen.queryByTestId('admin-income-receiver-trigger')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-project-trigger')).toBeInTheDocument()
  })

  // createAdminIncome keeps the own-projects rule for a MANAGER (`project.seniorId === caller`,
  // else FINANCE_INCOME_OWN_PROJECTS_ONLY): the pool is his manager-owned, non-USDT projects only.
  it('ADMIN_INCOME lists only the non-USDT projects he is the senior of (createAdminIncome rule)', async () => {
    const projects = [
      { id: 'p-own', name: 'Own Fiat', seniorId: 'manager-1', paymentType: 'BANK' },
      { id: 'p-usdt', name: 'Own USDT', seniorId: 'manager-1', paymentType: 'USDT' },
      { id: 'p-team', name: 'Team Fiat', seniorId: 'senior-9', paymentType: 'BANK' },
    ]
    withData({ projects })
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    expect(await screen.findByRole('option', { name: 'Own Fiat' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Own USDT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Team Fiat' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-income-no-projects-hint')).not.toBeInTheDocument()
  })

  it('ADMIN_INCOME explains an empty project list instead of an empty select', () => {
    withData({
      projects: [
        { id: 'p-usdt', name: 'Own USDT', seniorId: 'manager-1', paymentType: 'USDT' },
        { id: 'p-team', name: 'Team Fiat', seniorId: 'senior-9', paymentType: 'BANK' },
      ],
    })
    renderDialog()
    const hint = screen.getByTestId('manager-income-no-projects-hint')
    expect(hint).toHaveTextContent('У вас немає активного проєкту, на який можна внести дохід.')
    // CPY-1 (owner Q3): a MANAGER may declare USDT income too, so the hint never says an admin
    // records it; it states which projects this form takes.
    expect(hint).toHaveTextContent(
      'Тут можна внести дохід лише за вашими активними проєктами, оплата яких не в USDT.',
    )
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
