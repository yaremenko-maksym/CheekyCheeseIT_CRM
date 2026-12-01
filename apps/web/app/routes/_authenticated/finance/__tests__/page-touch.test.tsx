/**
 * /finance on phone and tablet (§3.1, §3.4): the list replaces the table, and a row's gated
 * actions are reached from its detail, which closes before the action's dialog opens.
 */
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { device, viewer, rows } = vi.hoisted(() => ({
  device: { current: 'mobile' as 'mobile' | 'tablet' | 'desktop', wide: false },
  viewer: { role: 'ADMIN' },
  rows: [] as unknown[],
}))

vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => device.current,
  useMediaQuery: () => device.wide,
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => ({}) }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data: url === '/transactions' ? rows : url.startsWith('/transactions/') ? rows[0] : [],
      }),
    ),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { Route } from '../index'

const PENDING_INCOME = {
  id: 'tx-1',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '4800',
  currency: 'USD',
  senderLabel: 'Клієнт',
  receiverName: 'Олег Демо',
  receiverId: 'senior-1',
  senderId: null,
  projectName: 'Бета',
  payoutRequestId: null,
  deletedAt: null,
  createdBy: 'senior-1',
  txDate: '2026-11-30T00:00:00.000Z',
  createdAt: '2026-11-30T09:00:00.000Z',
} as unknown as TransactionDto

function renderPage() {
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

describe('/finance on touch classes', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    rows.splice(0, rows.length, PENDING_INCOME)
    viewer.role = 'ADMIN'
    device.wide = false
  })

  it.each(['mobile', 'tablet'] as const)('%s mounts the list, not the table', async (cls) => {
    device.current = cls
    renderPage()
    expect(await screen.findByTestId('finance-list')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('desktop keeps the table', async () => {
    device.current = 'desktop'
    renderPage()
    await waitFor(() => expect(screen.getByTestId('finance-page')).toBeInTheDocument())
    expect(screen.queryByTestId('finance-list')).not.toBeInTheDocument()
  })

  it('ADMIN validates from the detail; the detail closes first', async () => {
    device.current = 'mobile'
    renderPage()
    const row = await screen.findByTestId('finance-list-row')
    fireEvent.click(within(row).getByRole('button'))
    const action = await screen.findByTestId('row-action-validate')
    fireEvent.click(action)
    await waitFor(() => expect(screen.queryByTestId('row-action-buttons')).not.toBeInTheDocument())
    expect(await screen.findByTestId('validate-transaction-dialog')).toBeInTheDocument()
  })

  it('SENIOR sees no validate action on the same row', async () => {
    device.current = 'mobile'
    viewer.role = 'SENIOR'
    renderPage()
    const row = await screen.findByTestId('finance-list-row')
    fireEvent.click(within(row).getByRole('button'))
    await screen.findByRole('dialog')
    expect(screen.queryByTestId('row-action-validate')).not.toBeInTheDocument()
  })

  it('tablet ≥ 900 shows list + empty pane; a row opens in the pane, not a dialog', async () => {
    device.current = 'tablet'
    device.wide = true
    renderPage()
    expect(await screen.findByText('Оберіть транзакцію')).toBeInTheDocument()
    const row = await screen.findByTestId('finance-list-row')
    fireEvent.click(within(row).getByRole('button'))
    const pane = await screen.findByTestId('transaction-detail-pane')
    expect(within(pane).getByRole('heading', { name: 'Транзакція' })).toBeInTheDocument()
    expect(within(row).getByRole('button')).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // The pane keeps the row's gated actions; a write opens its own dialog beside the pane.
    fireEvent.click(await within(pane).findByTestId('row-action-validate'))
    expect(await screen.findByTestId('validate-transaction-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('transaction-detail-pane')).toBeInTheDocument()
  })

  it('HR at ≥ 900 keeps one pane', async () => {
    device.current = 'tablet'
    device.wide = true
    viewer.role = 'HR'
    renderPage()
    await screen.findByTestId('salary-list')
    expect(screen.queryByText('Оберіть транзакцію')).not.toBeInTheDocument()
  })

  it.each(['HR', 'JUNIOR'] as const)(
    '%s on a phone sees only their own salaries, with no search',
    async (role) => {
      device.current = 'mobile'
      viewer.role = role
      rows.splice(
        0,
        rows.length,
        {
          ...PENDING_INCOME,
          id: 'own',
          type: 'SALARY',
          receiverId: 'viewer-1',
          salaryMonth: '2026-11',
        },
        {
          ...PENDING_INCOME,
          id: 'other',
          type: 'SALARY',
          receiverId: 'someone',
          salaryMonth: '2026-10',
        },
      )
      renderPage()
      expect(await screen.findAllByTestId('salary-list-row')).toHaveLength(1)
      expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
    },
  )
})
