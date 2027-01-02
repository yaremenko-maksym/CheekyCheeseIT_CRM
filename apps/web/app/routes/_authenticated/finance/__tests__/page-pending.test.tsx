/**
 * /finance through the REAL page (mocked at the boundaries only: auth, router, axios, same as
 * `page-rbac.test.tsx`): the route-pending phases of every role view, the HR/JUNIOR empty
 * payouts state, and the ADMIN-only table wiring (show-deleted toggle, restore action).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SessionUser, TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

const { viewer, transactions } = vi.hoisted(() => ({
  viewer: { role: 'ADMIN' as string },
  transactions: { reply: null as Promise<{ data: unknown }> | null },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))

// The page keeps its filters in the URL (§6.1): a tiny search store stands in for the router,
// so `navigate({ search })` re-renders `useSearch()` the way the real router does.
const url = vi.hoisted(() => {
  let search: Record<string, unknown> = {}
  const listeners = new Set<() => void>()
  return {
    get: () => search,
    set: (next: Record<string, unknown>) => {
      search = next
      listeners.forEach((l) => l())
    },
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    reset: () => {
      search = {}
    },
  }
})

vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  const { useSyncExternalStore } = await import('react')
  return {
    ...real,
    useBlocker: () => ({ status: 'idle' }),
    useNavigate: () => (opts: { search: Record<string, unknown> }) => url.set(opts.search),
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => useSyncExternalStore(url.subscribe, url.get),
    }),
  }
})

const apiGet = vi.fn((url: string, _config?: unknown) =>
  url === '/transactions' && transactions.reply
    ? transactions.reply
    : Promise.resolve({ data: [] }),
)
vi.mock('@/lib/axios', () => ({
  api: {
    get: (url: string, config?: unknown) => apiGet(url, config),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { Route } from '../index'

function renderPage(role: SessionUser['role']) {
  viewer.role = role
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const DELETED_TX = {
  id: '7a1c3c1e-0000-4000-8000-000000000001',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '560',
  currency: 'USDT',
  senderId: null,
  senderLabel: 'CLIENT',
  senderName: null,
  receiverId: 'other-1',
  receiverLabel: null,
  receiverName: null,
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  seniorSharePercent: null,
  seniorSharePercentSource: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  txFromAddress: null,
  validatedBy: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  salaryMonth: null,
  txDate: null,
  recipientId: 'other-1',
  createdBy: 'other-1',
  createdAt: '2026-06-01T10:00:00.000Z',
  updatedAt: '2026-06-01T10:00:00.000Z',
  deletedAt: '2026-10-04T18:00:00.000Z',
} as TransactionDto

beforeEach(async () => {
  url.reset()
  transactions.reply = null
  apiGet.mockClear()
  await loadCatalog('uk')
})

describe('/finance — transactions loading', () => {
  it.each<SessionUser['role']>(['ADMIN', 'HR', 'JUNIOR'])(
    '%s: no skeleton before the pending delay, then the skeleton',
    async (role) => {
      transactions.reply = new Promise(() => {})
      renderPage(role)
      await expectRoutePendingPhases()
      expect(screen.queryByText('Зарплат ще немає')).toBeNull()
    },
  )
})

describe('/finance — loaded', () => {
  it.each<SessionUser['role']>(['HR', 'JUNIOR'])(
    '%s with no salaries sees the empty payouts state',
    async (role) => {
      renderPage(role)
      expect(await screen.findByText('Зарплат ще немає')).toBeInTheDocument()
    },
  )

  it('ADMIN can widen the table to deleted rows, and the toggle reloads it with them', async () => {
    renderPage('ADMIN')
    const toggle = await screen.findByTestId('finance-toggle-show-deleted')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)
    // The widened query starts from scratch, so the table goes through its pending phases first.
    await waitFor(
      () =>
        expect(screen.getByTestId('finance-toggle-show-deleted')).toHaveAttribute(
          'aria-pressed',
          'true',
        ),
      { timeout: 3000 },
    )
    expect(apiGet).toHaveBeenCalledWith('/transactions', {
      params: { includeDeleted: 'true' },
    })
  })

  it('ADMIN gets the restore action on a deleted row', async () => {
    transactions.reply = Promise.resolve({ data: [DELETED_TX] })
    renderPage('ADMIN')
    await userEvent.setup().click(await screen.findByTestId(`tx-row-menu-${DELETED_TX.id}`))
    expect(await screen.findByTestId(`tx-row-restore-${DELETED_TX.id}`)).toBeInTheDocument()
  })
})
