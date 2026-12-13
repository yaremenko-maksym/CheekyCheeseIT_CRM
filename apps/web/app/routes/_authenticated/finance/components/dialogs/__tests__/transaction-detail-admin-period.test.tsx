/**
 * Former partner history (`docs/design/former-partner-history.md` §2): the detail dialog of an
 * ADMIN-era row (`adminPeriod === true`) is read-only. The title carries the «Попередній період»
 * badge; attach / replace receipt and the quick payout are hidden even when the parent passes
 * `canQuickPayout`. The control row (same DTO, no `adminPeriod`) shows both actions.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

import { TransactionDetailDialog } from '../TransactionDetailDialog'
import { MANAGER_DTO } from '../../__tests__/__fixtures__/manager-mapped-dtos'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('@/context/auth', () => ({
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
      <TransactionDetailDialog tx={tx} onClose={() => {}} canQuickPayout onQuickPayout={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const ROW = MANAGER_DTO.authoredHandoverOwnLink

describe('TransactionDetailDialog — ADMIN-period row is read-only', () => {
  it('control: the same row without adminPeriod offers replace receipt and quick payout', async () => {
    renderDetail(ROW)
    expect(await screen.findByTestId('detail-attach-receipt')).toBeInTheDocument()
    expect(screen.getByTestId('detail-quick-payout')).toBeInTheDocument()
    expect(screen.queryByTestId('tx-admin-period-badge')).toBeNull()
  })

  it('the type pill leads the title as a one-line pill (it must not wrap at 320px)', async () => {
    renderDetail(ROW)
    await screen.findByTestId('detail-attach-receipt')
    const heading = screen.getByRole('heading', { name: /Деталі транзакції/ })
    // The fixture is an ADMIN_TRANSFER, so the pill reads the short «Переказ» label.
    expect(within(heading).getByText('Переказ')).toHaveClass('rounded-full', 'whitespace-nowrap')
  })

  it('adminPeriod: badge in the title, the receipt stays, no attach and no quick payout', async () => {
    renderDetail({ ...ROW, adminPeriod: true })
    expect(await screen.findByTestId('receipt-panel-external')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Деталі транзакції/ })).toContainElement(
      screen.getByTestId('tx-admin-period-badge'),
    )
    expect(screen.getByTestId('tx-admin-period-badge')).toHaveTextContent('Попередній період')
    expect(screen.queryByTestId('detail-attach-receipt')).toBeNull()
    expect(screen.queryByTestId('detail-quick-payout')).toBeNull()
  })
})
