/**
 * The control that opens the manual confirmation of a payout (owner, 2026-12-27): an ADMIN sees it
 * in the details of a payout the endpoint accepts, and nobody else sees it.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState, type ReactNode } from 'react'

import type { TransactionDto } from '@crm/shared'
import { FinanceTab } from '@/components/user-profile/tabs/FinanceTab'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

import { TransactionDetailDialog } from '../TransactionDetailDialog'
import { MANAGER_DTO } from '../../__tests__/__fixtures__/manager-mapped-dtos'

let role = 'ADMIN'
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  useNavigate: () => vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const REQUEST = '00000000-0000-4000-8000-0000000000aa'
const PAYOUT_REQUEST = {
  id: REQUEST,
  seniorName: 'Senior',
  incomeAmount: '5000',
  payableAmount: '1300',
  contractAddress: null,
  txHash: null,
  status: 'PENDING',
  transactions: [],
  createdAt: '2026-06-20T00:00:00.000Z',
}
let currentTx: TransactionDto
/** The payout is paid on the server: by the press of the test, or by somebody else before it. */
let paid = false
let refused = false
const serverTx = () => (paid ? { ...currentTx, status: 'PAID' } : currentTx)
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) => {
      if (url === `/payout-requests/${REQUEST}`)
        return Promise.resolve({ data: { ...PAYOUT_REQUEST, status: paid ? 'PAID' : 'PENDING' } })
      if (url === `/transactions/${currentTx.id}`) return Promise.resolve({ data: serverTx() })
      if (url === '/users/senior-1/transactions') return Promise.resolve({ data: [serverTx()] })
      if (url.startsWith('/balances/total-earned/'))
        return Promise.resolve({ data: { total: 0, breakdown: {} } })
      return Promise.resolve({
        data: { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-12-01' },
      })
    }),
    post: vi.fn(() => {
      paid = true
      return refused ? Promise.reject(new Error('already paid')) : Promise.resolve({ data: {} })
    }),
  },
}))

const PAYOUT: TransactionDto = {
  ...MANAGER_DTO.authoredHandoverOwnLink,
  type: 'PAYOUT',
  status: 'PENDING_PAYMENT',
  payoutRequestId: REQUEST,
}

/** A page: the row stays chosen until the window closes. */
function Page() {
  const [tx, setTx] = useState<TransactionDto | null>(currentTx)
  return <TransactionDetailDialog tx={tx} onClose={() => setTx(null)} />
}

/** Waits for the answer of the server, so that "no control" is about the final screen. */
async function openDetail(over: Partial<TransactionDto> = {}) {
  currentTx = { ...PAYOUT, ...over }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await vi.waitFor(() => {
    expect(client.getQueryData(['transaction', currentTx.id])).toEqual(currentTx)
  })
}

const control = () => screen.queryByTestId('detail-manual-confirm-payout')

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => {
  role = 'ADMIN'
  paid = false
  refused = false
})

describe('manual confirmation from the details of a payout', () => {
  it('takes an ADMIN from the details to the manual section and closes the details', async () => {
    await openDetail()
    expect(control()).toHaveTextContent('Підтвердити вручну')
    expect(control()).toHaveClass('min-h-11')
    expect(screen.getByTestId('detail-close')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-quick-payout')).not.toBeInTheDocument()
    fireEvent.click(control()!)
    expect(await screen.findByTestId('payout-detail-manual-submit')).toBeInTheDocument()
    expect(control()).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await vi.waitFor(() => {
      expect(screen.queryByTestId('payout-detail-dialog')).not.toBeInTheDocument()
    })
  })

  it.each(['MANAGER', 'SENIOR', 'DROP', 'HR', 'JUNIOR'])(
    'is not there for a %s',
    async (viewer) => {
      role = viewer
      await openDetail()
      expect(control()).not.toBeInTheDocument()
      expect(screen.queryByTestId('detail-close')).not.toBeInTheDocument()
    },
  )

  it.each([
    ['a paid payout', { status: 'PAID' }],
    ['a cancelled payout', { status: 'REJECTED' }],
    ['a payout without a request', { payoutRequestId: null }],
    ['another kind of transaction', { type: 'SENIOR_INCOME' }],
    ['a deleted payout', { deletedAt: '2026-12-01T00:00:00.000Z' }],
    ['a payout of the former partner period', { adminPeriod: true }],
  ] as [string, Partial<TransactionDto>][])('is not there for %s', async (_name, over) => {
    await openDetail(over)
    expect(control()).not.toBeInTheDocument()
  })
})

describe('after a manual confirmation', () => {
  /** The finance tab of a profile: a real list whose row opens the details. */
  async function confirmFromProfile() {
    currentTx = PAYOUT
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    })
    render(
      <QueryClientProvider client={client}>
        <FinanceTab userId="senior-1" targetRole="SENIOR" />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    await openFromRow()
    fireEvent.click(await screen.findByTestId('detail-manual-confirm-payout'))
    fireEvent.click(await screen.findByTestId('payout-detail-manual-submit'))
  }
  const row = () => screen.getByTestId(`tx-row-${PAYOUT.id}`)
  async function openFromRow() {
    await screen.findByTestId(`tx-row-${PAYOUT.id}`)
    row().focus()
    fireEvent.click(row())
  }

  it('the row of the profile is paid, has focus, and its details have no button', async () => {
    await confirmFromProfile()
    await waitFor(() => {
      expect(row()).toHaveTextContent('Оплачено')
    })
    expect(screen.queryByTestId('payout-detail-dialog')).not.toBeInTheDocument()
    await waitFor(() => {
      expect(row()).toHaveFocus()
    })
    await openFromRow()
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toHaveTextContent('Оплачено')
    })
    expect(control()).not.toBeInTheDocument()
  })

  it('a refusal reads the payout again: a payout paid meanwhile has no form', async () => {
    refused = true
    await confirmFromProfile()
    expect(await screen.findByText('Виплата (оплачена)')).toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-manual-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('payout-detail-manual-hint')).not.toBeInTheDocument()
  })
})
