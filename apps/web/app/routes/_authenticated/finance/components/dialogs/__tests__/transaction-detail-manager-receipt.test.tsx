/**
 * PR 7b fix round 4 (SO-1, QA-MED-3/4): the detail dialog of a MANAGER-mapped row. `mapTxForManager`
 * keeps the receipt and his own `createdBy` only on a row of his receipt scope, so the dialog shows
 * the receipt and the attach button on his authored row, the receipt alone on his salary he paid,
 * and neither on a party-only or foreign row. The fixtures are the mapped shapes
 * `transaction-mapper.util.spec.ts` › "receipt fields and author" asserts.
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

const MANAGER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', role: 'MANAGER' } }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}))

const RATES = { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-12-01' }
let currentTx: TransactionDto | null = null
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({ data: url.includes('exchange-rate') ? RATES : currentTx }),
    ),
  },
}))

// The masked shape `mapTxForManager` returns: every party field null.
const MAPPED = {
  id: '99999999-9999-4999-8999-999999999999',
  type: 'ADMIN_TRANSFER',
  status: 'PENDING_CASH_CONFIRM',
  amount: '300.000000',
  currency: 'USD',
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
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
} as unknown as TransactionDto

// An external PDF renders the «external» card (an https image would render inline).
const RECEIPT = { receiptExternalUrl: 'https://x.test/receipt.pdf' }

function renderDetail(over: Partial<TransactionDto>) {
  const tx = { ...MAPPED, ...over } as TransactionDto
  currentTx = tx
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TransactionDetailDialog tx={tx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('TransactionDetailDialog — MANAGER receipt on his rows (SO-1, QA-MED-3/4)', () => {
  it('his authored handover: the receipt and the replace button', async () => {
    renderDetail({ createdBy: MANAGER_ID, ...RECEIPT })
    expect(await screen.findByTestId('receipt-panel-external')).toBeInTheDocument()
    expect(screen.getByTestId('detail-attach-receipt')).toHaveTextContent('Замінити чек')
  })

  it('his salary he paid (not the author): the receipt, no attach button', async () => {
    renderDetail({ type: 'SALARY', status: 'PAID', ...RECEIPT })
    expect(await screen.findByTestId('receipt-panel-external')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-attach-receipt')).not.toBeInTheDocument()
  })

  it('a party-only or foreign row: no receipt, no attach button', async () => {
    renderDetail({})
    expect(await screen.findByTestId('receipt-panel-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-attach-receipt')).not.toBeInTheDocument()
  })
})
