/**
 * Former partner history (`docs/design/former-partner-history.md` §2): the detail dialog of an
 * ADMIN-era row (`adminPeriod === true`) is read-only. The title carries the «Попередній період»
 * badge; attach / replace receipt and the quick payout are hidden even when the parent passes
 * `canQuickPayout`. The control row (same DTO, no `adminPeriod`) shows both actions.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

import { TransactionDetailDialog, TransactionDetailPane } from '../TransactionDetailDialog'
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

function renderDetail(tx: TransactionDto, onClose: () => void = () => {}) {
  currentTx = tx
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TransactionDetailDialog tx={tx} onClose={onClose} canQuickPayout onQuickPayout={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

const ROW = MANAGER_DTO.authoredHandoverOwnLink

describe('TransactionDetailDialog — ADMIN-period row is read-only', () => {
  it('control: the same row without adminPeriod offers replace receipt and quick payout', async () => {
    renderDetail(ROW)
    expect(await screen.findByTestId('detail-attach-receipt')).toBeInTheDocument()
    for (const id of ['detail-quick-payout', 'detail-close'])
      expect(screen.getByTestId(id)).toHaveClass('min-h-11', 'sm:pointer-coarse:min-h-11')
    expect(screen.queryByTestId('tx-admin-period-badge')).toBeNull()
  })

  it('footer buttons keep a 44px touch target on mobile', async () => {
    renderDetail(ROW)
    expect(await screen.findByTestId('detail-quick-payout')).toHaveClass('min-h-11', 'sm:min-h-8')
    expect(screen.getByTestId('detail-close')).toHaveClass('min-h-11', 'sm:min-h-8')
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
    expect(screen.getByTestId('detail-close')).toHaveTextContent('Закрити')
  })

  it('adminPeriod without a receipt: no empty receipt panel, the footer keeps only Закрити', async () => {
    const onClose = vi.fn()
    renderDetail(
      { ...ROW, adminPeriod: true, receiptDocumentId: null, receiptExternalUrl: null },
      onClose,
    )
    expect(await screen.findByTestId('tx-admin-period-badge')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-panel-empty')).toBeNull()
    expect(screen.queryByTestId('receipt-panel-external')).toBeNull()
    expect(screen.queryByTestId('detail-attach-receipt')).toBeNull()
    expect(screen.queryByTestId('detail-quick-payout')).toBeNull()
    fireEvent.click(screen.getByTestId('detail-close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('adminPeriod without quick-payout eligibility still renders the Закрити footer', async () => {
    const tx = { ...ROW, adminPeriod: true }
    currentTx = tx
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <TransactionDetailDialog tx={tx} onClose={() => {}} canQuickPayout={false} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(await screen.findByTestId('tx-admin-period-badge')).toBeInTheDocument()
    expect(screen.getByTestId('detail-close')).toHaveTextContent('Закрити')
    expect(screen.queryByTestId('detail-quick-payout')).toBeNull()
  })
})

describe('row actions of the redesigned detail on an ADMIN-period row', () => {
  const actions = () => <button type="button">Дія</button>
  function renderBoth(tx: TransactionDto, ui: ReactNode) {
    currentTx = tx
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>, {
      wrapper: I18nTestProvider,
    })
  }
  const OLD = { ...ROW, adminPeriod: true }

  it('dialog: no action buttons; the control row has them', async () => {
    renderBoth(OLD, <TransactionDetailDialog tx={OLD} onClose={() => {}} actions={actions} />)
    expect(await screen.findByTestId('tx-admin-period-badge')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Дія' })).toBeNull()
  })
  it('dialog control', async () => {
    renderBoth(ROW, <TransactionDetailDialog tx={ROW} onClose={() => {}} actions={actions} />)
    expect(await screen.findByRole('button', { name: 'Дія' })).toBeInTheDocument()
  })
  it('pane: badge beside the title, no action buttons', async () => {
    renderBoth(OLD, <TransactionDetailPane onAttachReceipt={() => {}} tx={OLD} actions={actions} />)
    expect(await screen.findByTestId('tx-admin-period-badge')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Дія' })).toBeNull()
  })
  it('pane control: actions, no badge', async () => {
    renderBoth(ROW, <TransactionDetailPane onAttachReceipt={() => {}} tx={ROW} actions={actions} />)
    expect(await screen.findByRole('button', { name: 'Дія' })).toBeInTheDocument()
    expect(screen.queryByTestId('tx-admin-period-badge')).toBeNull()
  })
})
