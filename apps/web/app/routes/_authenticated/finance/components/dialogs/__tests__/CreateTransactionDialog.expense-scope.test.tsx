/**
 * Owner 2026-12-12: "I don't understand how to register expenses that are split between the
 * owner and the manager." The ADMIN EXPENSE form asks who carries the expense — the company
 * (owner only) or shared with one manager (addendum: "pick a manager here, not a project") — and
 * posts exactly the fields `refineExpenseScope` accepts for that choice.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { spyOnScroll } from '@/test/scroll-spy'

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
    .mockImplementation(((opts: { mutationFn: (variables: unknown) => Promise<unknown> }) => ({
      mutateAsync: (variables: unknown) => opts.mutationFn(variables),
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
  // The closed select gives its trigger the focus back in a later task.
  await waitFor(() => expect(screen.getByTestId(triggerTestId)).toHaveFocus())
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

describe('CreateTransactionDialog: a refused submit', () => {
  it('moves the focus to the wrong amount', async () => {
    openExpense()
    fillValidExpense()
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '600000' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(screen.getByPlaceholderText('0.00')).toHaveFocus())
    expect(screen.getByText('Сума не може перевищувати 500 000')).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('moves the focus to the empty category and scrolls to it when nothing else is wrong', async () => {
    const scrolled = spyOnScroll()
    openExpense()
    fillValidExpense()
    const category = screen.getByTestId('create-transaction-expense-category-input')
    fireEvent.change(category, { target: { value: '' } })
    const submit = screen.getByTestId('create-transaction-submit')
    submit.focus()
    await scrolled()
    fireEvent.click(submit)
    expect(await scrolled()).toEqual([[category, { block: 'center' }]])
    expect(category).toHaveFocus()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('the amount, its currency, the date and the manager are 44 px high on a phone', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
    const fields = [
      screen.getByTestId('amount-currency-amount-input'),
      screen.getByRole('button', { name: /20\d\d/ }),
      screen.getByTestId('manager-payout-receiver-trigger'),
    ]
    for (const field of fields) expect(field).toHaveClass('min-h-[44px]', 'sm:min-h-0', 'text-sm')
  })

  it('ties the category error to its field and announces it', () => {
    openExpense()
    fillValidExpense()
    const category = screen.getByTestId('create-transaction-expense-category-input')
    expect(category).not.toHaveAttribute('aria-invalid')
    expect(category).not.toHaveAttribute('aria-describedby')
    fireEvent.change(category, { target: { value: ' ' } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(category).toBeInvalid()
    expect(category).toHaveAccessibleDescription('Вкажіть категорію витрати')
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть категорію витрати')
  })

  // Every other field is empty too; the first one on the form is a select.
  it.each([
    {
      form: 'an income without a project',
      trigger: 'create-transaction-project-trigger',
      error: 'Виберіть проєкт',
      open: () => fireEvent.click(screen.getByTestId('create-transaction-type-admin_income')),
    },
    {
      form: 'an income on a project without a receiver',
      trigger: 'admin-income-receiver-trigger',
      error: 'Виберіть отримувача',
      open: () => {
        fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
        return pickOption('create-transaction-project-trigger', 'Usdt Project')
      },
    },
    {
      form: 'a salary without an employee',
      trigger: 'create-transaction-receiver-trigger',
      error: 'Виберіть співробітника',
      open: () => fireEvent.click(screen.getByTestId('create-transaction-type-salary')),
    },
    {
      form: 'a shared expense without a manager',
      trigger: 'manager-payout-receiver-trigger',
      error: 'Виберіть менеджера',
      open: () => pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером'),
    },
  ])('moves the focus to the select of $form', async ({ trigger, error, open }) => {
    openExpense()
    await open()
    const select = screen.getByTestId(trigger)
    expect(select).not.toHaveAttribute('aria-invalid')
    expect(select).not.toHaveAttribute('aria-describedby')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(select).toHaveFocus())
    expect(select).toHaveAccessibleDescription(error)
  })
})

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

  it('ADMIN is offered the company and the shared scope, never a project', async () => {
    openExpense()
    fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
    await screen.findByRole('option', { name: 'Спільно з менеджером' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Компанія (лише власник)',
      'Спільно з менеджером',
    ])
    expect(
      screen.queryByRole('option', { name: 'Проєкт (спільно з менеджером)' }),
    ).not.toBeInTheDocument()
  })

  it('the shared scope shows a managers-only picker and the expense kind, no project', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
    expect(screen.getByTestId('create-transaction-expense-kind-trigger')).toHaveTextContent('Інше')
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('manager-payout-receiver-trigger'))
    expect(await screen.findByRole('option', { name: 'Kostya' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Junior User' })).not.toBeInTheDocument()
  })

  it('the shared scope names its kind «Вид витрати» and explains the split', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
    expect(screen.getByTestId('create-transaction-expense-kind-trigger')).toHaveAccessibleName(
      'Вид витрати',
    )
    expect(screen.getByRole('textbox', { name: 'Категорія' })).toBe(
      screen.getByTestId('create-transaction-expense-category-input'),
    )
    expect(screen.queryByText('Тип витрати на розрахунок')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'Витрата ділиться з обраним менеджером за його часткою.',
    )
    fireEvent.click(screen.getByTestId('create-transaction-expense-kind-trigger'))
    expect(await screen.findByRole('option', { name: 'Збір за переказ' })).toBeInTheDocument()
  })

  it('switching scope resets the settlement kind to OTHER', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
    await pickOption('create-transaction-expense-kind-trigger', 'Податок')
    await pickOption('create-transaction-expense-scope-trigger', 'Компанія (лише власник)')
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
    expect(screen.getByTestId('create-transaction-expense-kind-trigger')).toHaveTextContent('Інше')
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
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receiver')).toHaveTextContent(
      'Виберіть менеджера',
    )
  })

  it('GENERAL posts the scope and no manager, even after a manager was picked', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
    await pickOption('manager-payout-receiver-trigger', 'Kostya')
    await pickOption('create-transaction-expense-scope-trigger', 'Компанія (лише власник)')
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(postedExpense()).toMatchObject({ expenseScope: 'GENERAL' }))
    expect(postedExpense()).not.toHaveProperty('projectId')
    expect(postedExpense()).not.toHaveProperty('managerId')
    expect(postedExpense()).not.toHaveProperty('expenseCategory')
  })

  it('the shared scope posts MANAGER_SETTLEMENT, the manager and the picked kind', async () => {
    openExpense()
    await pickOption('create-transaction-expense-scope-trigger', 'Спільно з менеджером')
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
