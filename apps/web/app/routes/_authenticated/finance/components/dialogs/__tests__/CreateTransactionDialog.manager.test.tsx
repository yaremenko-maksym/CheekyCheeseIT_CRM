/**
 * Manager-role plan PR 7b (item 5): a MANAGER reaches the two create forms the API now allows
 * him from this dialog — ADMIN_INCOME (receiver pinned to himself server-side, own non-USDT
 * projects) and SALARY (his scoped `/users`). Everything else stays hidden: EXPENSE (no
 * project-scope field yet), ADMIN_TRANSFER (no ADMIN directory for him), DIVIDEND, and the
 * company-account balance he cannot read.
 */
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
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

beforeEach(async () => {
  await loadCatalog('uk')
  currentRole = 'MANAGER'
  vi.mocked(useQuery)
    .mockReset()
    .mockReturnValue({ data: [], isLoading: false, isFetching: false, error: null } as never)
})

describe('CreateTransactionDialog — MANAGER create forms (PR 7b)', () => {
  it('offers ADMIN_INCOME and SALARY only', () => {
    renderDialog()
    expect(screen.getByTestId('create-transaction-type-admin_income')).toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-type-salary')).toBeInTheDocument()
    for (const hidden of ['expense', 'admin_transfer', 'dividend', 'senior_income']) {
      expect(screen.queryByTestId(`create-transaction-type-${hidden}`)).not.toBeInTheDocument()
    }
  })

  it('reads his projects and his scoped users, never the company account', () => {
    renderDialog()
    expect(enabledFor('projects')).toBe(true)
    expect(enabledFor('users-all')).toBe(true)
    expect(enabledFor('company-account')).toBe(false)
  })

  it('ADMIN_INCOME shows no receiver picker (the server pins the receiver to him)', () => {
    renderDialog()
    expect(screen.queryByTestId('admin-income-receiver-trigger')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-project-trigger')).toBeInTheDocument()
  })

  it('ADMIN_INCOME lists only his own non-USDT projects (createAdminIncome rule)', async () => {
    const projects = [
      { id: 'p-own', name: 'Own Fiat', seniorId: 'manager-1', paymentType: 'BANK' },
      { id: 'p-usdt', name: 'Own USDT', seniorId: 'manager-1', paymentType: 'USDT' },
      { id: 'p-other', name: 'Other Senior', seniorId: 'senior-9', paymentType: 'BANK' },
    ]
    vi.mocked(useQuery).mockImplementation(((opts: { queryKey: unknown[] }) => ({
      data: opts.queryKey[0] === 'projects' ? projects : [],
      isLoading: false,
      isFetching: false,
      error: null,
    })) as never)
    renderDialog()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    expect(await screen.findByRole('option', { name: 'Own Fiat' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Own USDT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Other Senior' })).not.toBeInTheDocument()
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
