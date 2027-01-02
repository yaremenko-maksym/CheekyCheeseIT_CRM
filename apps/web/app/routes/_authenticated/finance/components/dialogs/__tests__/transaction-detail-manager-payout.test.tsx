/**
 * Owner 2026-12-12: a MANAGER_PAYOUT row names its parties in the detail dialog too —
 * the company alias as the sender (never the paying admin) and the manager as the receiver.
 * Before, the dialog wired no block for this type and showed no participant at all.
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
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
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

const PAYOUT = {
  id: '99999999-9999-4999-8999-999999999999',
  type: 'MANAGER_PAYOUT',
  status: 'PAID',
  amount: '500.000000',
  currency: 'USDT',
  senderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  senderLabel: null,
  senderName: 'Адмін Власник',
  receiverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  receiverLabel: null,
  receiverName: 'Марія Менеджер',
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

function renderDetail(
  tx: TransactionDto,
  user: Record<string, unknown> = { id: 'viewer-id', role: 'ADMIN' },
) {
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

describe('TransactionDetailDialog — MANAGER_PAYOUT parties', () => {
  it('shows CheekyCheeseIT as the sender and the manager as the receiver', async () => {
    renderDetail(PAYOUT)
    expect(await screen.findByText('Платник')).toBeInTheDocument()
    expect(screen.getAllByText('CheekyCheeseIT').length).toBeGreaterThan(0)
    expect(screen.getByText('Отримувач')).toBeInTheDocument()
    expect(screen.getAllByText('Марія Менеджер').length).toBeGreaterThan(0)
    expect(screen.queryByText('Адмін Власник')).toBeNull()
  })

  // PR #1629 QA-MED-1: the MANAGER's DTO masks the receiver; the API returns only his own payouts.
  it('names the MANAGER himself as the receiver of his masked payout', async () => {
    const masked = {
      ...PAYOUT,
      senderId: null,
      senderName: null,
      receiverId: null,
      receiverName: null,
    } as TransactionDto
    renderDetail(masked, {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      role: 'MANAGER',
      displayName: 'Марія Менеджер',
    })
    expect(await screen.findByText('Отримувач')).toBeInTheDocument()
    expect(screen.getAllByText('CheekyCheeseIT').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Марія Менеджер').length).toBeGreaterThan(0)
  })
})
