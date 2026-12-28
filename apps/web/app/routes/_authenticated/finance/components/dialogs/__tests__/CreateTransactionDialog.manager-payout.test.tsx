/**
 * Manager-role plan PR 9b (`docs/design/partner-accounts.md` §7): an ADMIN records a payout to a
 * manager from the ADMIN's own funds. The form picks a MANAGER only, and the manager's partner balance
 * shows as a warning under the amount — a warning, never a block.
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
  { id: 'admin-2', displayName: 'Second Admin', role: 'ADMIN' },
  { id: 'mgr-1', displayName: 'Kostya', role: 'MANAGER' },
  { id: 'mgr-2', displayName: 'Olya', role: 'MANAGER' },
  { id: 'jr-1', displayName: 'Junior User', role: 'JUNIOR' },
]

const NEGATIVE_KOSTYA = {
  userId: 'mgr-1',
  displayName: 'Kostya',
  legacy: 0,
  earned: 10,
  inHand: 50,
  balance: -40,
  negative: true,
  stale: false,
  archived: false,
  drilldown: [],
  legacyBreakdown: null,
}

const FINE_OLYA = {
  ...NEGATIVE_KOSTYA,
  userId: 'mgr-2',
  displayName: 'Olya',
  balance: 5,
  negative: false,
}

let partnerAccounts: { data?: unknown; isError: boolean }
const mutate = vi.fn()

beforeEach(async () => {
  await loadCatalog('uk')
  partnerAccounts = {
    data: { accounts: [NEGATIVE_KOSTYA, FINE_OLYA], owners: [] },
    isError: false,
  }
  vi.mocked(useQuery)
    .mockReset()
    .mockImplementation(((opts: { queryKey: unknown[] }) => {
      if (opts.queryKey[0] === 'finance-summary' && opts.queryKey[1] === 'partner-accounts') {
        return { ...partnerAccounts, isLoading: false, isFetching: false, error: null }
      }
      return {
        data: opts.queryKey[0] === 'users-all' ? USERS : [],
        isLoading: false,
        isFetching: false,
        error: null,
      }
    }) as never)
  // `mutate` runs the dialog's real `mutationFn`, so a submit reaches the (mocked) HTTP layer.
  mutate.mockReset()
  vi.mocked(api.post).mockClear()
  vi.mocked(useMutation)
    .mockReset()
    .mockImplementation(((opts: { mutationFn: (variables: unknown) => Promise<unknown> }) => ({
      // Each hook call keeps its own `mutationFn` (the receipt upload has one too).
      mutateAsync: (variables: unknown) => {
        mutate()
        return opts.mutationFn(variables)
      },
      isPending: false,
      error: null,
    })) as never)
})

function openManagerPayout() {
  render(<CreateTransactionDialog open onClose={() => {}} />, { wrapper: I18nTestProvider })
  fireEvent.click(screen.getByTestId('create-transaction-type-manager_payout'))
}

async function pickKostya() {
  fireEvent.click(screen.getByTestId('manager-payout-receiver-trigger'))
  fireEvent.click(await screen.findByRole('option', { name: 'Kostya' }))
}

// The last `enabled` the dialog passed for the partner-accounts query.
function partnerQueryEnabled(): unknown {
  const calls = vi
    .mocked(useQuery)
    .mock.calls.filter(
      ([opts]) => (opts as { queryKey: unknown[] }).queryKey[1] === 'partner-accounts',
    )
  return (calls.at(-1)?.[0] as { enabled?: unknown } | undefined)?.enabled
}

describe('CreateTransactionDialog — MANAGER_PAYOUT (PR 9b)', () => {
  it('the picker lists managers only', async () => {
    openManagerPayout()
    const trigger = screen.getByTestId('manager-payout-receiver-trigger')
    expect(trigger).toHaveAttribute('aria-label', 'Менеджер')
    expect(trigger).toHaveTextContent('Виберіть менеджера')
    expect(screen.getByTestId('create-transaction-type-manager_payout')).toHaveTextContent(
      'Виплата менеджеру з власних коштів',
    )
    fireEvent.click(trigger)
    expect(await screen.findByRole('option', { name: 'Kostya' })).toBeInTheDocument()
    for (const other of ['Admin User', 'Second Admin', 'Junior User']) {
      expect(screen.queryByRole('option', { name: other })).not.toBeInTheDocument()
    }
  })

  it('no manager picked: no warning and the balance is not fetched', () => {
    openManagerPayout()
    expect(screen.queryByTestId('manager-payout-balance-warning')).not.toBeInTheDocument()
    expect(partnerQueryEnabled()).toBe(false)
  })

  it('a negative manager balance warns, and submit stays enabled', async () => {
    openManagerPayout()
    await pickKostya()
    expect(partnerQueryEnabled()).toBe(true)
    expect(screen.getByTestId('manager-payout-balance-warning')).toHaveTextContent(
      'Баланс Kostya від’ємний',
    )
    expect(screen.getByTestId('create-transaction-submit')).toBeEnabled()
  })

  it('a failed balance load says it was not checked, and submit stays enabled', async () => {
    partnerAccounts = { data: undefined, isError: true }
    openManagerPayout()
    await pickKostya()
    expect(screen.getByTestId('manager-payout-balance-warning')).toHaveTextContent(
      'Не вдалося перевірити баланс Kostya',
    )
    expect(screen.getByTestId('create-transaction-submit')).toBeEnabled()
  })

  it('submitting without a manager flags the receiver', () => {
    openManagerPayout()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(screen.getByTestId('create-transaction-error-receiver')).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('create-transaction-error-receiver')).toHaveTextContent(
      'Виберіть менеджера',
    )
    // A payout carries a receipt like every other money-moving type.
    expect(screen.getByTestId('create-transaction-error-receipt')).toBeInTheDocument()
    expect(screen.getByTestId('manager-payout-receiver-trigger')).toHaveClass('border-destructive')
  })

  it('picking a manager clears the receiver error', async () => {
    openManagerPayout()
    expect(screen.getByTestId('manager-payout-receiver-trigger')).not.toHaveClass(
      'border-destructive',
    )
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    await pickKostya()
    expect(screen.queryByTestId('create-transaction-error-receiver')).not.toBeInTheDocument()
    expect(screen.getByTestId('manager-payout-receiver-trigger')).not.toHaveClass(
      'border-destructive',
    )
  })

  it('warns about the picked manager only, not about another one in the list', async () => {
    openManagerPayout()
    fireEvent.click(screen.getByTestId('manager-payout-receiver-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Olya' }))
    expect(screen.queryByTestId('manager-payout-balance-warning')).not.toBeInTheDocument()
  })

  it('while the balances are still loading, a picked manager shows no warning yet', async () => {
    partnerAccounts = { data: undefined, isError: false }
    openManagerPayout()
    await pickKostya()
    expect(screen.queryByTestId('manager-payout-balance-warning')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-transaction-submit')).toBeEnabled()
  })

  it('loaded balances survive a failed background refetch', async () => {
    partnerAccounts = { ...partnerAccounts, isError: true }
    openManagerPayout()
    await pickKostya()
    expect(screen.getByTestId('manager-payout-balance-warning')).toHaveTextContent(
      'Баланс Kostya від’ємний',
    )
  })

  it('a picked manager missing from the loaded list says the balance was not checked', async () => {
    partnerAccounts = { data: { accounts: [FINE_OLYA], owners: [] }, isError: false }
    openManagerPayout()
    await pickKostya()
    expect(screen.getByTestId('manager-payout-balance-warning')).toHaveTextContent(
      'Не вдалося перевірити баланс Kostya',
    )
  })

  it('the warning never blocks: submit posts the payout with the picked receiver', async () => {
    openManagerPayout()
    await pickKostya()
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '25' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    expect(screen.getByTestId('manager-payout-balance-warning')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(mutate).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/transactions/manager-payout',
        expect.objectContaining({ receiverId: 'mgr-1', amount: 25 }),
      ),
    )
  })
})
