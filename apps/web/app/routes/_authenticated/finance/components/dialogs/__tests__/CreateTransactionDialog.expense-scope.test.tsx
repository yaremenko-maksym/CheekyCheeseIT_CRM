/**
 * Owner 2026-12-12: "I don't understand how to register expenses that are split between the
 * owner and the manager." The ADMIN EXPENSE form asks who carries the expense — the company
 * (owner only), one project (split with its manager), or a settlement with one manager — and
 * posts exactly the fields `refineExpenseScope` accepts for that choice.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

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
    .mockImplementation(((opts: { mutationFn: () => Promise<unknown> }) => ({
      mutate: () => void opts.mutationFn().catch(() => {}),
      isPending: false,
      error: null,
    })) as never)
})

function openExpense() {
  render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
  fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
}

async function pickOption(triggerTestId: string, name: string) {
  fireEvent.click(screen.getByTestId(triggerTestId))
  fireEvent.click(await screen.findByRole('option', { name }))
}

function fillValidExpense() {
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '40' } })
  fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
    target: { value: 'Комісія банку' },
  })
  fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
    target: { value: 'https://example.com/receipt.png' },
  })
}

function postedExpense(): Record<string, unknown> {
  const call = vi.mocked(api.post).mock.calls.find(([url]) => url === '/transactions/expense')
  return call![1] as Record<string, unknown>
}

describe('CreateTransactionDialog — EXPENSE scope (owner 2026-12-12)', () => {
  it('defaults to the company, explains it, and shows no project or manager picker', () => {
    openExpense()
    expect(screen.getByTestId('create-transaction-expense-scope-trigger')).toHaveTextContent(
      'Компанія (лише власник)',
    )
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'Витрату несе лише власник',
    )
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-payout-receiver-trigger')).not.toBeInTheDocument()
    expect(screen.queryByTestId('create-transaction-expense-kind-trigger')).not.toBeInTheDocument()
  })

  it('PROJECT shows a project picker with ACTIVE projects only', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'ділиться з менеджером за його часткою',
    )
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    expect(await screen.findByRole('option', { name: 'Active Project' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Draft Project' })).not.toBeInTheDocument()
  })

  it('ADMIN gets no MANAGER empty-project hint on a PROJECT expense', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    expect(screen.queryByTestId('manager-expense-no-projects-hint')).not.toBeInTheDocument()
  })

  it('MANAGER_SETTLEMENT shows a managers-only picker and the expense kind', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Розрахунок з менеджером')
    expect(screen.getByTestId('create-transaction-expense-kind-trigger')).toHaveTextContent('Інше')
    fireEvent.click(screen.getByTestId('manager-payout-receiver-trigger'))
    expect(await screen.findByRole('option', { name: 'Kostya' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Junior User' })).not.toBeInTheDocument()
  })

  it('MANAGER_SETTLEMENT labels its kind apart from the free-text category', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Розрахунок з менеджером')
    expect(screen.getByText('Тип витрати на розрахунок')).toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'Конвертація, збір чи податок під час розрахунку з менеджером',
    )
    fireEvent.click(screen.getByTestId('create-transaction-expense-kind-trigger'))
    expect(await screen.findByRole('option', { name: 'Збір за переказ' })).toBeInTheDocument()
  })

  it('switching scope resets the settlement kind to OTHER', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Розрахунок з менеджером')
    await pickOption('create-transaction-expense-kind-trigger', 'Податок')
    await pickOption('create-transaction-expense-scope-trigger', 'Компанія (лише власник)')
    await pickOption('create-transaction-expense-scope-trigger', 'Розрахунок з менеджером')
    expect(screen.getByTestId('create-transaction-expense-kind-trigger')).toHaveTextContent('Інше')
  })

  it('submitting PROJECT without a project flags the project', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-project')).toHaveTextContent(
      'Виберіть проєкт',
    )
  })

  // PR #1629 QA-LOW-1: an empty category used to reach the API and show its raw 400.
  it('submitting without a category flags the category and posts nothing', () => {
    openExpense()
    fillValidExpense()
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: '  ' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-category')).toHaveTextContent(
      'Вкажіть категорію витрати',
    )
    expect(vi.mocked(api.post).mock.calls.some(([url]) => url === '/transactions/expense')).toBe(
      false,
    )
  })

  it('submitting MANAGER_SETTLEMENT without a manager flags the receiver', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Розрахунок з менеджером')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receiver')).toHaveTextContent(
      'Виберіть менеджера',
    )
  })

  it('switching scope clears the picked project and its error', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-project')).toBeInTheDocument()
    await pickOption('create-transaction-expense-scope-trigger', 'Компанія (лише власник)')
    expect(screen.queryByTestId('create-transaction-error-project')).not.toBeInTheDocument()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    expect(screen.getByTestId('create-transaction-project-trigger')).not.toHaveTextContent(
      'Active Project',
    )
  })

  it('GENERAL posts the scope and no project, even after a project was picked', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    await pickOption('create-transaction-project-trigger', 'Active Project')
    await pickOption('create-transaction-expense-scope-trigger', 'Компанія (лише власник)')
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(postedExpense()).toMatchObject({ expenseScope: 'GENERAL' }))
    expect(postedExpense()).not.toHaveProperty('projectId')
    expect(postedExpense()).not.toHaveProperty('managerId')
    expect(postedExpense()).not.toHaveProperty('expenseCategory')
  })

  it('PROJECT posts the picked project', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    await pickOption('create-transaction-project-trigger', 'Active Project')
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(postedExpense()).toMatchObject({ expenseScope: 'PROJECT', projectId: 'proj-active' }),
    )
    expect(postedExpense()).not.toHaveProperty('managerId')
  })

  // The USDT-income route keys off the picked project only for ADMIN_INCOME; a USDT project on a
  // PROJECT expense must not lock the currency or reroute the submit.
  it('a USDT project on a PROJECT expense keeps the chosen currency', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Проєкт (спільно з менеджером)')
    await pickOption('create-transaction-project-trigger', 'Usdt Project')
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(postedExpense()).toMatchObject({ projectId: 'proj-usdt', currency: 'USD' }),
    )
  })

  it('MANAGER_SETTLEMENT posts the manager and the picked expense kind', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Розрахунок з менеджером')
    await pickOption('manager-payout-receiver-trigger', 'Kostya')
    await pickOption('create-transaction-expense-kind-trigger', 'Податок')
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(postedExpense()).toMatchObject({
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: 'mgr-1',
        expenseCategory: 'TAX',
      }),
    )
    expect(postedExpense()).not.toHaveProperty('projectId')
  })
})
