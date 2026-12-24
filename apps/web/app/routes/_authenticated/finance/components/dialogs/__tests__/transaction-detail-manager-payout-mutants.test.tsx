/**
 * PR #1629 mutation pass: pins the MANAGER_PAYOUT receiver fallback in the detail dialog.
 * Only a MANAGER viewer stands in for a masked receiver; a DTO receiver always wins; a missing
 * session user or a non-MANAGER viewer falls back to the dash; notes show only when present.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

import { TransactionDetailDialog } from '../TransactionDetailDialog'

beforeAll(async () => {
  await loadCatalog('uk')
})

const mockUser = vi.fn()
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: mockUser() }) }))
// The link resolves its route params into an href so a test can read which user id it targets.
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode
    to: string
    params?: Record<string, string>
  }) => <a href={to.replace(/\$(\w+)/g, (_m, k: string) => params?.[k] ?? '')}>{children}</a>,
}))

const RATES = { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-08-01' }
let currentTx: TransactionDto | null = null
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({ data: url.includes('exchange-rate') ? RATES : currentTx }),
    ),
  },
}))

const MASKED_PAYOUT = {
  id: '99999999-9999-4999-8999-999999999999',
  type: 'MANAGER_PAYOUT',
  status: 'PAID',
  amount: '500.000000',
  currency: 'USDT',
  senderId: null,
  senderLabel: null,
  senderName: null,
  receiverId: null,
  receiverLabel: null,
  receiverName: null,
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  seniorSharePercent: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  validatedBy: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  salaryMonth: null,
  txDate: null,
  createdBy: null,
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-01T00:00:00.000Z',
} as unknown as TransactionDto

const MANAGER = { id: 'mgr-1', role: 'MANAGER', displayName: 'Марія Менеджер' }
const ADMIN = { id: 'admin-1', role: 'ADMIN', displayName: 'Адмін Власник' }

function renderDetail(tx: TransactionDto, user: Record<string, unknown> | null) {
  currentTx = tx
  mockUser.mockReturnValue(user)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TransactionDetailDialog tx={tx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('TransactionDetailDialog — MANAGER_PAYOUT receiver fallback (mutants)', () => {
  it('never names a non-MANAGER viewer as the receiver of a masked payout', async () => {
    renderDetail(MASKED_PAYOUT, ADMIN)
    expect(await screen.findByText('Отримувач')).toBeInTheDocument()
    expect(screen.queryByText('Адмін Власник')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Адмін Власник' })).toBeNull()
    expect(screen.getAllByText('Не вказано').length).toBeGreaterThan(0)
  })

  it('renders the dash receiver when there is no session user', async () => {
    renderDetail(MASKED_PAYOUT, null)
    expect(await screen.findByText('Отримувач')).toBeInTheDocument()
    expect(screen.getByText('CheekyCheeseIT')).toBeInTheDocument()
    expect(screen.getAllByText('Не вказано').length).toBeGreaterThan(0)
  })

  it('keeps the DTO receiver id over the MANAGER viewer id', async () => {
    renderDetail({ ...MASKED_PAYOUT, receiverId: 'mgr-2', receiverName: 'Other' }, MANAGER)
    const link = await screen.findByRole('link', { name: 'Other' })
    expect(link).toHaveAttribute('href', '/profile/mgr-2')
    expect(screen.queryByText('Марія Менеджер')).toBeNull()
  })

  it('links the MANAGER himself on his masked payout', async () => {
    renderDetail(MASKED_PAYOUT, MANAGER)
    const link = await screen.findByRole('link', { name: 'Марія Менеджер' })
    expect(link).toHaveAttribute('href', '/profile/mgr-1')
  })

  it('shows the notes row with its text when the payout has notes', async () => {
    renderDetail({ ...MASKED_PAYOUT, notes: 'Some note' }, MANAGER)
    expect(await screen.findByText('Примітки')).toBeInTheDocument()
    expect(screen.getByText('Some note')).toBeInTheDocument()
  })

  it('omits the notes row when the payout has no notes', async () => {
    renderDetail(MASKED_PAYOUT, MANAGER)
    expect(await screen.findByText('Отримувач')).toBeInTheDocument()
    expect(screen.queryByText('Примітки')).toBeNull()
  })
})
