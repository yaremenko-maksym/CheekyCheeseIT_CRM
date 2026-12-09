/**
 * SO3-L-1: a MANAGER reads a SENIOR_INCOME row of his project through the allowlist mapper, which
 * strips `receiverId` / `receiverName`. The detail dialog then must not render a "Сеньйор" row
 * holding only "—"; a row with a receiver keeps it.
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

const ADMIN_SHAPED = {
  id: '99999999-9999-4999-8999-999999999999',
  type: 'SENIOR_INCOME',
  status: 'VALIDATED',
  amount: '1000.000000',
  currency: 'USDT',
  senderId: null,
  senderLabel: null,
  senderName: null,
  receiverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  receiverLabel: null,
  receiverName: 'Іван Петренко',
  projectId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  projectName: 'Проєкт А',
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

function renderDetail(tx: TransactionDto, role: string) {
  currentTx = tx
  mockUser.mockReturnValue({ id: 'viewer-id', role })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TransactionDetailDialog tx={tx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('TransactionDetailDialog — SENIOR_INCOME person row (SO3-L-1)', () => {
  it('ADMIN-shaped row (receiver present): the senior row is shown with his name', async () => {
    renderDetail(ADMIN_SHAPED, 'ADMIN')
    expect(await screen.findByText('Проєкт А')).toBeInTheDocument()
    expect(screen.getByText('Сеньйор')).toBeInTheDocument()
    expect(screen.getAllByText('Іван Петренко').length).toBeGreaterThan(0)
  })

  it('MANAGER-shaped row (receiver stripped): no senior row, the project row stays', async () => {
    renderDetail(
      { ...ADMIN_SHAPED, receiverId: null, receiverName: null } as unknown as TransactionDto,
      'MANAGER',
    )
    expect(await screen.findByText('Проєкт А')).toBeInTheDocument()
    expect(screen.queryByText('Сеньйор')).toBeNull()
  })
})

// CR-L-8 / SPEC-L-5: a MANAGER's own project income reads the neutral label; ADMIN is unchanged.
describe('TransactionDetailDialog — ADMIN_INCOME badge per viewer', () => {
  const INCOME = { ...ADMIN_SHAPED, type: 'ADMIN_INCOME' } as unknown as TransactionDto

  it('MANAGER sees "Дохід з проєкту", never "Дохід адміна"', async () => {
    renderDetail(INCOME, 'MANAGER')
    expect(await screen.findByText('Дохід з проєкту')).toBeInTheDocument()
    expect(screen.queryByText('Дохід адміна')).toBeNull()
  })

  it('ADMIN keeps "Дохід адміна"', async () => {
    renderDetail(INCOME, 'ADMIN')
    expect(await screen.findByText('Дохід адміна')).toBeInTheDocument()
    expect(screen.queryByText('Дохід з проєкту')).toBeNull()
  })
})
