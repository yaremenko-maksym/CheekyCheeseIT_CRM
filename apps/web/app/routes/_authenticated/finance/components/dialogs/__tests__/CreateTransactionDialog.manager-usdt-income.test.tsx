/**
 * Former-partner history G5 (spec §5.4): a MANAGER declares income on his own USDT / drop project.
 * `declareUsdtProjectIncome` already takes a MANAGER (project scoped by `projects.manager_id`) and
 * books the drop IOU; the dialog used to hide every USDT project from him. It now offers them and
 * previews only the cuts the server books (no senior cut on a project he runs himself).
 * D2 override (owner decision 2026-12-15): the receiver is himself (default) or an allowed ADMIN,
 * picked in the same receiver field as his non-USDT income.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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

// `GET /projects` for a MANAGER returns only his projects (`manager_id = me`) and masks
// `managerId` to null, as the API does for every non-ADMIN viewer.
const PROJECTS = [
  {
    // His own drop project: he is its senior, so the server books senior% 0 (owner 2026-12-03).
    id: 'proj-drop',
    name: 'GamingDrop',
    seniorId: 'mgr-1',
    seniorName: 'Kostya',
    managerId: null,
    dropId: 'drop-1',
    dropName: 'Drop Person',
    paymentType: 'USDT',
    status: 'ACTIVE',
    effectiveSeniorSharePercent: 0,
    effectiveSeniorShareSource: null,
    effectiveDropSharePercent: 5,
    effectiveDropShareSource: 'PROJECT',
  },
  {
    // A USDT project of a real senior that he manages: the senior cut is owed.
    id: 'proj-team-usdt',
    name: 'Team USDT',
    seniorId: 'sen-9',
    seniorName: 'Senior Person',
    managerId: null,
    dropId: null,
    paymentType: 'USDT',
    status: 'ACTIVE',
    effectiveSeniorSharePercent: 26,
    effectiveSeniorShareSource: 'USER_DEFAULT',
    effectiveDropSharePercent: null,
  },
]

const CASH_PARTIES = [{ id: 'adm-1', displayName: 'Admin One' }]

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
            : opts.queryKey[0] === 'finance-cash-parties'
              ? CASH_PARTIES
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

function renderDialog() {
  render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
}

async function selectProject(name: string) {
  fireEvent.click(screen.getByTestId('create-transaction-project-trigger'))
  fireEvent.click(await screen.findByRole('option', { name }))
}

describe('CreateTransactionDialog — MANAGER income on his USDT project (G5)', () => {
  it('declares it through /finance/usdt-income with himself as the receiver', async () => {
    renderDialog()
    await selectProject('GamingDrop')
    expect(screen.getByTestId('admin-income-receiver-trigger')).toHaveTextContent('Я (Kostya)')
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '1000' },
    })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/finance/usdt-income',
        expect.anything(),
        expect.anything(),
      ),
    )
    const body = vi.mocked(api.post).mock.calls.find(([url]) => url === '/finance/usdt-income')![1]
    expect(body).toMatchObject({
      projectId: 'proj-drop',
      amount: 1000,
      currency: 'USDT',
      receiverId: 'mgr-1',
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc'.padEnd(64, '0')}`,
    })
    expect(api.post).not.toHaveBeenCalledWith('/transactions/admin-income', expect.anything())
  })

  it('declares it with the ADMIN he picked as the receiver', async () => {
    renderDialog()
    await selectProject('GamingDrop')
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Admin One' }))
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '1000' },
    })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: `https://etherscan.io/tx/0x${'abc'.padEnd(64, '0')}` },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/finance/usdt-income',
        expect.anything(),
        expect.anything(),
      ),
    )
    const body = vi.mocked(api.post).mock.calls.find(([url]) => url === '/finance/usdt-income')![1]
    expect(body).toMatchObject({ projectId: 'proj-drop', currency: 'USDT', receiverId: 'adm-1' })
    expect(api.post).not.toHaveBeenCalledWith('/transactions/admin-income', expect.anything())
  })

  it('previews the drop cut and no senior cut on a project he runs himself', async () => {
    renderDialog()
    await selectProject('GamingDrop')
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '1000' },
    })
    expect(screen.getByTestId('admin-income-obligation-preview-drop')).toHaveTextContent(
      'Drop Person',
    )
    expect(screen.getByTestId('admin-income-obligation-preview-drop')).toHaveTextContent('5%')
    expect(screen.queryByTestId('admin-income-obligation-preview-senior')).not.toBeInTheDocument()
  })

  it('keeps the senior cut in the preview when a real senior runs the project', async () => {
    renderDialog()
    await selectProject('Team USDT')
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '1000' },
    })
    expect(screen.getByTestId('admin-income-obligation-preview-senior')).toHaveTextContent(
      'Senior Person',
    )
    expect(screen.getByTestId('admin-income-obligation-preview-senior')).toHaveTextContent('26%')
  })

  // The USDT route is ADMIN_INCOME only: his PROJECT expense on the same USDT project stays an
  // expense, never a USDT income declaration.
  it('a PROJECT expense on his USDT project posts an expense, not a USDT income', async () => {
    renderDialog()
    pickKind('expense')
    await selectProject('GamingDrop')
    expect(screen.queryByTestId('admin-income-obligation-preview')).not.toBeInTheDocument()
    fireEvent.change(screen.getByTestId('amount-currency-amount-input'), {
      target: { value: '40' },
    })
    fireEvent.change(screen.getByTestId('create-transaction-expense-category-input'), {
      target: { value: 'Комісія банку' },
    })
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/transactions/expense',
        expect.anything(),
        expect.anything(),
      ),
    )
    const body = vi.mocked(api.post).mock.calls.find(([url]) => url === '/transactions/expense')![1]
    expect(body).toMatchObject({ expenseScope: 'PROJECT', projectId: 'proj-drop', currency: 'USD' })
    expect(api.post).not.toHaveBeenCalledWith(
      '/finance/usdt-income',
      expect.anything(),
      expect.anything(),
    )
  })
})
