/**
 * PR #1629 mutation follow-up: the EXPENSE scope picker shows only for an EXPENSE, typing a
 * category clears its error, and the validator scopes the project / manager requirement to an
 * EXPENSE only. Mocks and fixtures mirror `CreateTransactionDialog.expense-scope.test.tsx`.
 */
import { render, renderHook, screen, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { ReceiptState } from '../../ReceiptInput'
import { useCreateTransactionValidator } from '../create-transaction/useCreateTransactionValidator'

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useBlocker: () => ({ status: 'idle' }),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin User' } }),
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
    useQuery: vi.fn(),
    useQueryClient: vi
      .fn()
      .mockReturnValue({ invalidateQueries: vi.fn().mockResolvedValue(undefined) }),
    useMutation: vi.fn().mockReturnValue({ mutate: vi.fn(), isPending: false, error: null }),
  }
})

import { useMutation, useQuery } from '@tanstack/react-query'
import { api } from '@/lib/axios'
import { CreateTransactionDialog } from '../CreateTransactionDialog'
import { pickKind } from './pick-kind'

const USERS = [
  { id: 'admin-1', displayName: 'Admin User', role: 'ADMIN' },
  { id: 'mgr-1', displayName: 'Kostya', role: 'MANAGER' },
  { id: 'jr-1', displayName: 'Junior User', role: 'JUNIOR' },
]

const PROJECTS = [
  { id: 'proj-active', name: 'Active Project', seniorId: 's-1', status: 'ACTIVE' },
  { id: 'proj-draft', name: 'Draft Project', seniorId: 's-1', status: 'DRAFT' },
  {
    id: 'proj-usdt',
    name: 'Usdt Project',
    seniorId: 's-1',
    status: 'ACTIVE',
    paymentType: 'USDT',
  },
]

beforeEach(async () => {
  localStorage.clear()
  await loadCatalog('uk')
  vi.mocked(useQuery)
    .mockReset()
    .mockImplementation(((opts: { queryKey: unknown[] }) => ({
      data:
        opts.queryKey[0] === 'users-all'
          ? USERS
          : opts.queryKey[0] === 'projects'
            ? PROJECTS
            : undefined,
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
    })) as never)
  vi.mocked(api.post).mockClear()
  vi.mocked(useMutation)
    .mockReset()
    .mockImplementation(((opts: { mutationFn: (variables: unknown) => Promise<unknown> }) => ({
      mutate: (variables: unknown) => void opts.mutationFn(variables).catch(() => {}),
      isPending: false,
      error: null,
    })) as never)
})

function openExpense() {
  render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
  pickKind('expense')
}

function fillValidExpense() {
  fireEvent.change(screen.getByTestId('amount-currency-amount-input'), { target: { value: '40' } })
  fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
    target: { value: 'Комісія банку' },
  })
  fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
    target: { value: 'https://example.com/receipt.png' },
  })
}

describe('CreateTransactionDialog — EXPENSE-only fields', () => {
  it('a non-EXPENSE type shows no expense scope picker', () => {
    render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
    pickKind('admin_income')
    expect(screen.queryByTestId('create-transaction-expense-scope-trigger')).not.toBeInTheDocument()
    pickKind('expense')
    expect(screen.getByTestId('create-transaction-expense-scope-trigger')).toBeInTheDocument()
  })

  it('typing a category clears the missing-category error', () => {
    openExpense()
    fillValidExpense()
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: '' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-category')).toHaveTextContent(
      'Вкажіть категорію витрати',
    )
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Б' },
    })
    expect(screen.queryByTestId('create-transaction-error-category')).not.toBeInTheDocument()
    expect(vi.mocked(api.post).mock.calls.some(([url]) => url === '/transactions/expense')).toBe(
      false,
    )
  })
})

const FILE_RECEIPT: ReceiptState = {
  mode: 'file',
  documentId: 'doc-1',
  externalUrl: '',
  fileName: '',
  previewUrl: null,
  mimeType: '',
}

type Args = Parameters<typeof useCreateTransactionValidator>[0]

function validate(over: Partial<Args>): Record<string, string> {
  const args: Args = {
    amount: '100',
    receipt: FILE_RECEIPT,
    type: 'EXPENSE',
    projectId: '',
    showReceipt: true,
    effectiveCurrency: 'EUR',
    isAdmin: true,
    receiverId: '',
    expenseScope: 'GENERAL',
    category: 'Банк',
    projectsLoading: false,
    usersLoading: false,
    lacksBackdateReason: false,
    ...over,
  }
  const { result } = renderHook(() => useCreateTransactionValidator(args), {
    wrapper: I18nTestProvider,
  })
  return result.current()
}

describe('useCreateTransactionValidator — expense scope targets are EXPENSE-only', () => {
  it('a GENERAL expense needs neither a project nor a manager', () => {
    expect(validate({})).toEqual({})
  })

  it('a non-EXPENSE type with a PROJECT scope does not require a project', () => {
    expect(validate({ type: 'SALARY', receiverId: 'emp-1', expenseScope: 'PROJECT' })).toEqual({})
  })

  it('a non-EXPENSE type with a MANAGER_SETTLEMENT scope does not require a manager', () => {
    expect(
      validate({ type: 'SALARY', receiverId: 'emp-1', expenseScope: 'MANAGER_SETTLEMENT' }),
    ).toEqual({})
  })
})
