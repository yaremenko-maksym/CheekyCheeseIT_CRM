/**
 * Owner 2026-12-12: "Make sure the manager can also register expenses that are shared with the
 * admin." The API takes a MANAGER expense as a PROJECT expense of one of his live projects, or
 * (manager finance parity, D-EXP) a MANAGER_SETTLEMENT locked to himself; always ADMIN_PERSONAL funding.
 * The payer is himself or an active ADMIN (`payerAdminId`, sent only for an ADMIN payer).
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { kyivToday } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useBlocker: () => ({ status: 'idle' }),
}))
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
import { pickKind } from './pick-kind'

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
  localStorage.clear()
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
            : opts.queryKey[0] === 'finance-cash-parties'
              ? [{ id: 'adm-1', displayName: 'Максим' }]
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
  pickKind('expense')
}

function fillValidExpense() {
  fireEvent.change(screen.getByTestId('amount-currency-amount-input'), { target: { value: '40' } })
  fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
    target: { value: 'Комісія банку' },
  })
  // A MANAGER's create-time receipt is URL-only (owner D-RECEIPT, PR 7b): no mode toggle.
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
    target: { value: 'https://example.com/receipt.png' },
  })
}

describe('CreateTransactionDialog — MANAGER EXPENSE (owner 2026-12-12)', () => {
  it('offers EXPENSE with his project scope by default and a CheekyCheeseIT split hint', async () => {
    openExpense()
    expect(screen.getByTestId('create-transaction-expense-scope-trigger')).toHaveTextContent(
      'Мій проєкт',
    )
    expect(screen.getByTestId('create-transaction-expense-scope-hint')).toHaveTextContent(
      'CheekyCheeseIT',
    )
    // The company account is gone: no funding-source choice for anyone.
    expect(
      screen.queryByTestId('create-transaction-funding-source-section'),
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    expect(await screen.findByRole('option', { name: 'Managed Project' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Draft Project' })).not.toBeInTheDocument()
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

  it('posts the full body: PROJECT scope, his projectId, ADMIN_PERSONAL funding', async () => {
    openExpense()
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Managed Project' }))
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/transactions/expense',
        expect.anything(),
        expect.anything(),
      ),
    )
    const call = vi.mocked(api.post).mock.calls.find(([url]) => url === '/transactions/expense')
    // The full body: no managerId / expenseCategory / payerAdminId (paid by himself, the
    // default), and the company account is gone, so the funding is always ADMIN_PERSONAL.
    expect(call![1]).toEqual({
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      amount: 40,
      currency: 'USD',
      category: 'Комісія банку',
      notes: null,
      receiptDocumentId: null,
      receiptExternalUrl: 'https://example.com/receipt.png',
      txDate: kyivToday(),
      fundingSource: 'ADMIN_PERSONAL',
      expenseScope: 'PROJECT',
      projectId: 'proj-managed',
    })
  })

  async function postedExpenseBody() {
    fillValidExpense()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/transactions/expense',
        expect.anything(),
        expect.anything(),
      ),
    )
    const call = vi.mocked(api.post).mock.calls.find(([url]) => url === '/transactions/expense')
    return call![1] as Record<string, unknown>
  }

  async function pickProject() {
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Managed Project' }))
  }

  it('an ADMIN payer sends payerAdminId', async () => {
    openExpense()
    await pickProject()
    fireEvent.click(screen.getByTestId('create-transaction-expense-payer-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Максим' }))
    const body = await postedExpenseBody()
    expect(body).toMatchObject({ expenseScope: 'PROJECT', payerAdminId: 'adm-1' })
  })

  it('the payer of one expense does not pass into the next form', async () => {
    const dialog = (open: boolean) => <CreateTransactionDialog open={open} onClose={() => {}} />
    const view = render(dialog(true), { wrapper: I18nTestProvider })
    pickKind('expense')
    await pickProject()
    fireEvent.click(screen.getByTestId('create-transaction-expense-payer-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Максим' }))
    expect(await postedExpenseBody()).toMatchObject({ payerAdminId: 'adm-1' })
    view.rerender(dialog(false))
    await waitFor(() =>
      expect(screen.queryByTestId('create-transaction-dialog')).not.toBeInTheDocument(),
    )
    vi.mocked(api.post).mockClear()

    view.rerender(dialog(true))
    pickKind('expense')
    expect(screen.getByTestId('create-transaction-expense-payer-trigger')).toHaveTextContent(
      'Я (Kostya)',
    )
    await pickProject()
    expect(await postedExpenseBody()).not.toHaveProperty('payerAdminId')
  })

  it('picking himself back as payer omits payerAdminId', async () => {
    openExpense()
    await pickProject()
    fireEvent.click(screen.getByTestId('create-transaction-expense-payer-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Максим' }))
    fireEvent.click(screen.getByTestId('create-transaction-expense-payer-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Я (Kostya)' }))
    const body = await postedExpenseBody()
    expect(body).not.toHaveProperty('payerAdminId')
  })

  it('a settlement sends managerId = himself and no project', async () => {
    openExpense()
    fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Без проєкту' }))
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
    expect(screen.queryByTestId('manager-payout-receiver-trigger')).not.toBeInTheDocument()
    const body = await postedExpenseBody()
    expect(body).toMatchObject({
      expenseScope: 'MANAGER_SETTLEMENT',
      managerId: 'mgr-1',
      expenseCategory: 'OTHER',
    })
    expect(body).not.toHaveProperty('projectId')
    expect(body).not.toHaveProperty('payerAdminId')
  })
})

// Manager finance parity (D-INCOME): his non-USDT income may name an active ADMIN as receiver;
// himself (the default) leaves the request unchanged (no `receiverId`).
describe('CreateTransactionDialog — MANAGER ADMIN_INCOME receiver', () => {
  const INCOME_PROJECT = {
    id: 'proj-income',
    name: 'Own Fiat',
    seniorId: 'mgr-1',
    managerId: 'mgr-1',
    paymentType: 'BANK',
    status: 'ACTIVE',
  }

  async function postedIncomeBody(receiverName?: string) {
    projectsData = [INCOME_PROJECT]
    render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
    fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Own Fiat' }))
    if (receiverName) {
      fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
      fireEvent.click(await screen.findByRole('option', { name: receiverName }))
    }
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '100' },
    })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    return vi.mocked(api.post).mock.calls[0]!
  }

  it('an ADMIN receiver is sent as receiverId', async () => {
    const [url, body] = await postedIncomeBody('Максим')
    expect(url).not.toContain('usdt')
    expect(body).toMatchObject({ projectId: 'proj-income', receiverId: 'adm-1' })
  })

  it('himself (the default) sends no receiverId', async () => {
    const [, body] = await postedIncomeBody()
    expect(body).not.toHaveProperty('receiverId')
  })
})

// Fix round 1 (CR-H-1): `/finance/cash-parties` is read only while a MANAGER's dialog is open.
describe('CreateTransactionDialog — MANAGER cash-parties query gate', () => {
  const cashPartiesEnabled = () =>
    vi
      .mocked(useQuery)
      .mock.calls.filter(
        ([opts]) => (opts as { queryKey: unknown[] }).queryKey[0] === 'finance-cash-parties',
      )
      .map(([opts]) => (opts as { enabled?: boolean }).enabled)

  it('a closed dialog never enables the cash-parties query', () => {
    render(<CreateTransactionDialog open={false} onClose={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    const enabled = cashPartiesEnabled()
    expect(enabled.length).toBeGreaterThan(0)
    expect(enabled.every((e) => e === false)).toBe(true)
  })

  it('an open MANAGER dialog enables the cash-parties query', () => {
    openExpense()
    const enabled = cashPartiesEnabled()
    expect(enabled.length).toBeGreaterThan(0)
    expect(enabled.every((e) => e === true)).toBe(true)
  })
})

// MQA-2 (fix round 3): a failed `/finance/cash-parties` never passes silently for "only me".
// `useQuery` is mocked in this file, so the retry is pinned as the query's `refetch`.
describe('CreateTransactionDialog — MANAGER sees a failed party list and can retry (MQA-2)', () => {
  let failed = true
  const network = new Error('network')
  const refetch = vi.fn(() => {
    failed = false
    return Promise.resolve()
  })

  beforeEach(() => {
    failed = true
    refetch.mockClear()
    const base = vi.mocked(useQuery).getMockImplementation()!
    vi.mocked(useQuery).mockImplementation(((opts: { queryKey: unknown[] }) =>
      opts.queryKey[0] === 'finance-cash-parties'
        ? {
            data: failed ? undefined : [{ id: 'adm-1', displayName: 'Максим' }],
            isLoading: false,
            isFetching: false,
            isError: failed,
            isSuccess: !failed,
            error: failed ? network : null,
            refetch,
          }
        : base(opts as never)) as never)
  })

  it('EXPENSE payer: shows the load error, retries, and clears it once the list loads', () => {
    const view = render(<CreateTransactionDialog open onClose={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    pickKind('expense')
    const alert = screen.getByTestId('create-transaction-expense-payers-error')
    expect(alert).toHaveTextContent('Не вдалося завантажити список платників.')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
    view.rerender(<CreateTransactionDialog open onClose={() => {}} />)
    expect(screen.queryByTestId('create-transaction-expense-payers-error')).not.toBeInTheDocument()
  })

  it('ADMIN_INCOME receiver: shows the recipients load error, retries, and clears it', () => {
    const view = render(<CreateTransactionDialog open onClose={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    const alert = screen.getByTestId('create-transaction-admin-income-parties-error')
    expect(alert).toHaveTextContent('Не вдалося завантажити список отримувачів.')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(refetch).toHaveBeenCalledTimes(1)
    view.rerender(<CreateTransactionDialog open onClose={() => {}} />)
    expect(
      screen.queryByTestId('create-transaction-admin-income-parties-error'),
    ).not.toBeInTheDocument()
  })
})
