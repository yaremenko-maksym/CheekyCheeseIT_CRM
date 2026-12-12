/**
 * Owner 2026-12-12: "Make sure the manager can also register expenses that are shared with the
 * admin." The API takes a MANAGER expense only as a PROJECT expense of one of his live projects,
 * paid by himself (no company funding). The dialog fixes the scope and posts exactly that.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'mgr-1', role: 'MANAGER', displayName: 'Kostya' } }),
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
  { id: 'mgr-1', displayName: 'Kostya', role: 'MANAGER' },
  { id: 'jr-1', displayName: 'Junior User', role: 'JUNIOR' },
]

// `GET /projects` for a MANAGER already returns only his live projects (`managerId = me`).
const PROJECTS = [
  {
    id: 'proj-managed',
    name: 'Managed Project',
    seniorId: 's-1',
    managerId: 'mgr-1',
    status: 'ACTIVE',
  },
  {
    id: 'proj-draft',
    name: 'Draft Project',
    seniorId: 'mgr-1',
    managerId: 'mgr-1',
    status: 'DRAFT',
  },
]

let projectsData: unknown[] = PROJECTS

beforeEach(async () => {
  await loadCatalog('uk')
  projectsData = PROJECTS
  vi.mocked(useQuery)
    .mockReset()
    .mockImplementation(((opts: { queryKey: unknown[] }) => ({
      data:
        opts.queryKey[0] === 'users-all'
          ? USERS
          : opts.queryKey[0] === 'projects'
            ? projectsData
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
  fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
}

function fillValidExpense() {
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '40' } })
  fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
    target: { value: 'Комісія банку' },
  })
  // A MANAGER's create-time receipt is URL-only (owner D-RECEIPT, PR 7b): no mode toggle.
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
    target: { value: 'https://example.com/receipt.png' },
  })
}

describe('CreateTransactionDialog — MANAGER EXPENSE (owner 2026-12-12)', () => {
  it('offers EXPENSE with the scope fixed to his project and a CheekyCheeseIT split hint', async () => {
    openExpense()
    expect(screen.queryByTestId('create-transaction-expense-scope-trigger')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'CheekyCheeseIT',
    )
    // Company funding is ADMIN-only on the API.
    expect(
      screen.queryByTestId('create-transaction-funding-source-section'),
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    expect(await screen.findByRole('option', { name: 'Managed Project' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Draft Project' })).not.toBeInTheDocument()
  })

  it('describes the EXPENSE card as a project expense, without the ADMIN-only manager split', () => {
    openExpense()
    const card = screen.getByTestId('create-transaction-type-expense')
    expect(within(card).getByText('Витрата за вашим проєктом')).toBeInTheDocument()
    expect(card).not.toHaveTextContent('Витрата компанії або спільна з менеджером')
  })

  it('explains an empty project list when he has no ACTIVE managed project', () => {
    projectsData = PROJECTS.filter((p) => p.status !== 'ACTIVE')
    openExpense()
    expect(screen.getByTestId('manager-expense-no-projects-hint')).toHaveTextContent(
      'У вас немає активного проєкту, за яким можна внести витрату.',
    )
  })

  it('shows no empty-list hint while he has an ACTIVE managed project', () => {
    openExpense()
    expect(screen.queryByTestId('manager-expense-no-projects-hint')).not.toBeInTheDocument()
  })

  it('submitting without a project flags the project and posts nothing', () => {
    openExpense()
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-project')).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('posts expenseScope PROJECT + his projectId and no other scope field', async () => {
    openExpense()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Managed Project' }))
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/transactions/expense', expect.anything()),
    )
    const call = vi.mocked(api.post).mock.calls.find(([url]) => url === '/transactions/expense')
    const body = call![1] as Record<string, unknown>
    expect(body).toMatchObject({ expenseScope: 'PROJECT', projectId: 'proj-managed' })
    expect(body).not.toHaveProperty('managerId')
    expect(body).not.toHaveProperty('expenseCategory')
    expect(body).not.toHaveProperty('fundingSource')
  })
})
