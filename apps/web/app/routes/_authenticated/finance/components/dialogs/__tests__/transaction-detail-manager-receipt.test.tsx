/**
 * PR 7b fix round 4 (SO-1, QA-MED-3/4): the detail dialog of a MANAGER-mapped row. `mapTxForManager`
 * keeps the receipt and his own `createdBy` only on a row of his receipt scope, so the dialog shows
 * the receipt and the attach button on his authored row, the receipt alone on his salary he paid,
 * and neither on a party-only or foreign row. Fix round 6 (SPEC-L-9): every row is a DTO the real
 * `mapTxForManager` produced (`manager-dto-fixture.unit.spec.ts` keeps the fixture in step).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

import { TransactionDetailDialog } from '../TransactionDetailDialog'
// SO-7 (fix round 5): DTOs produced by the real `mapTxForManager`.
import { MANAGER_DTO } from '../../__tests__/__fixtures__/manager-mapped-dtos'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('@/context/auth', () => ({
  // The MANAGER the fixture rows were mapped for (`manager-dto-fixture.unit.spec.ts` › ME).
  useAuth: () => ({ user: { id: '00000000-0000-4000-8000-0000000000bb', role: 'MANAGER' } }),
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

function renderDetail(tx: TransactionDto) {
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
    renderDetail(MANAGER_DTO.authoredHandoverOwnLink)
    expect(await screen.findByTestId('receipt-panel-external')).toBeInTheDocument()
    const attach = screen.getByTestId('detail-attach-receipt')
    expect(attach).toHaveTextContent('Замінити чек')
  })

  it('his salary he paid (not the author): the receipt, no attach button', async () => {
    renderDetail(MANAGER_DTO.paidSalaryOwnLink)
    expect(await screen.findByTestId('receipt-panel-external')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-attach-receipt')).not.toBeInTheDocument()
  })

  it('a party-only or foreign row: no receipt, no attach button', async () => {
    renderDetail(MANAGER_DTO.foreignHandover)
    expect(await screen.findByTestId('receipt-panel-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-attach-receipt')).not.toBeInTheDocument()
  })
})

describe('TransactionDetailDialog — MANAGER rows from the real mapper (fix round 5)', () => {
  // SO-1: an ADMIN's file on a row he authored is not his receipt; the mapper strips it.
  it('his authored row with an ADMIN-bound file: no receipt, no attach button', async () => {
    renderDetail(MANAGER_DTO.authoredAdminFile)
    expect(await screen.findByTestId('receipt-panel-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-attach-receipt')).not.toBeInTheDocument()
  })

  // Fix round 6 (SO-2 = QA-MED-6): the same on an unpaid row, where the author rule alone would
  // have offered the attach the server refuses.
  it('his unpaid row with an ADMIN-bound file: no receipt, no attach button', async () => {
    renderDetail(MANAGER_DTO.authoredPendingAdminFile)
    expect(await screen.findByTestId('receipt-panel-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-attach-receipt')).not.toBeInTheDocument()
  })

  // QA-LOW-5: on his own handover he is the sender and picked the receiving ADMIN in the form.
  it('his own handover names him as the sender and the receiving ADMIN', async () => {
    renderDetail(MANAGER_DTO.ownHandover)
    await screen.findByText('Дата')
    const facts = screen.getAllByTestId('detail-fact').map((el) => el.textContent)
    expect(facts).toContain('ПлатникManager Name')
    expect(facts).toContain('ОтримувачAdmin Name')
  })

  it('a handover he did not send keeps both parties masked', async () => {
    renderDetail(MANAGER_DTO.foreignHandover)
    expect(await screen.findByText('Дата')).toBeInTheDocument()
    expect(screen.queryByText('Платник')).not.toBeInTheDocument()
    expect(screen.queryByText('Manager Name')).not.toBeInTheDocument()
    expect(screen.queryByText('Admin Name')).not.toBeInTheDocument()
  })
})

// Fix round 6 (QA-LOW-7): his own expense names him as the sender and shows its category.
describe('TransactionDetailDialog — MANAGER expense (fix round 6)', () => {
  it('his own expense: himself as the sender, the category', async () => {
    renderDetail(MANAGER_DTO.ownExpense)
    expect(await screen.findByText('Відправник')).toBeInTheDocument()
    expect(screen.getAllByText('Manager Name').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Office rent').length).toBeGreaterThan(0)
  })

  it('an expense an ADMIN paid: the company as the sender, no category', async () => {
    renderDetail(MANAGER_DTO.foreignExpense)
    expect(await screen.findByText('Відправник')).toBeInTheDocument()
    // In the head of the details and beside «Відправник».
    expect(screen.getAllByText('CheekyCheeseIT')).toHaveLength(2)
    expect(screen.queryByText('Admin Name')).not.toBeInTheDocument()
    expect(screen.queryByText('Office rent')).not.toBeInTheDocument()
  })
})
