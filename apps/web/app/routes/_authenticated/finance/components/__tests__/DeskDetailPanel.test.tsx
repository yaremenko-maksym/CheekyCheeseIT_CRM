/**
 * The desktop detail panel (§3.3, OP-20 / P4): docked and non-modal from 1440, a modal overlay
 * with a scrim and focus trap at 1024–1439. Both carry the same pane, its actions footer and a
 * close button; Esc closes both.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { DeskDetailPanel, DOCK_QUERY } from '../DeskDetailPanel'
import { getRowWrite, resetRowWrites, trackRowWrite } from '../../row-writes'

beforeAll(async () => {
  await loadCatalog('uk')
})

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-id', role: 'ADMIN' } }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}))

const RATES = { usdUah: '41', usdtUah: '41', eurUah: '45', date: '2026-08-01' }
const TX = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'EXPENSE',
  status: 'PAID',
  amount: '120.000000',
  currency: 'USD',
  senderId: null,
  senderLabel: 'COMPANY',
  senderName: null,
  receiverId: null,
  receiverLabel: 'Hosting',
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

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({ data: url.includes('exchange-rate') ? RATES : TX }),
    ),
  },
}))

function renderPanel(docked: boolean, onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <DeskDetailPanel
          tx={TX}
          docked={docked}
          onClose={onClose}
          actions={() => <button type="button">row-action</button>}
        />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return onClose
}

describe('DeskDetailPanel', () => {
  it('docks from 1440 exactly (OP-20)', () => {
    expect(DOCK_QUERY).toBe('(min-width: 1440px)')
  })

  it('docked: a non-modal aside with the pane, its actions and a close button', () => {
    const onClose = renderPanel(true)
    const aside = screen.getByTestId('finance-detail-docked')
    expect(aside.tagName).toBe('ASIDE')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('transaction-detail-pane')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'row-action' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('docked: Esc inside the panel closes it', () => {
    const onClose = renderPanel(true)
    fireEvent.keyDown(screen.getByRole('button', { name: 'row-action' }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('docked: other keys do not close it', () => {
    const onClose = renderPanel(true)
    fireEvent.keyDown(screen.getByRole('button', { name: 'row-action' }), { key: 'Enter' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('overlay (1024–1439): a modal dialog with one close button; Esc closes it', () => {
    const onClose = renderPanel(false)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('data-testid', 'finance-detail-overlay')
    expect(screen.queryByTestId('finance-detail-docked')).toBeNull()
    expect(screen.getByTestId('transaction-detail-pane')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Закрити' })).toHaveLength(1)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('overlay: the scrim dims the table without blurring it (detail-1024)', () => {
    renderPanel(false)
    // eslint-disable-next-line testing-library/no-node-access -- the scrim has no role; it is the panel's sibling in the same portal
    const scrim = document.body.querySelector('.bg-black\\/60')
    expect(scrim).not.toBeNull()
    expect(scrim).toHaveClass('backdrop-blur-none')
    expect(scrim).not.toHaveClass('backdrop-blur-sm')
  })

  it('overlay: Radix does not move focus on close; the caller refocuses the row', () => {
    renderPanel(false)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('data-close-autofocus', 'caller')
  })

  it('renders nothing without a transaction', () => {
    const qc = new QueryClient()
    const { container } = render(
      <QueryClientProvider client={qc}>
        <I18nTestProvider>
          <DeskDetailPanel tx={null} docked onClose={() => {}} />
        </I18nTestProvider>
      </QueryClientProvider>,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('SOL3-M-6: the detail response settles the row marker too', () => {
  it('a fresh detail fetch with another status ends «Результат невідомий» and its banner', async () => {
    resetRowWrites()
    // the write started from PENDING; the server now answers PAID (the write landed)
    await trackRowWrite({ ...TX, status: 'PENDING' }, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    expect(getRowWrite(TX.id)?.phase).toBe('unknown')
    renderPanel(true)
    await waitFor(() => expect(getRowWrite(TX.id)).toBeUndefined())
    expect(screen.queryByTestId('row-write-unknown-banner')).toBeNull()
  })
})

describe('DeskDetailPanel overlay edges (mutation round 4)', () => {
  it('the overlay is named and described for assistive tech', async () => {
    renderPanel(false)
    const dialog = await screen.findByRole('dialog', { name: 'Деталі транзакції' })
    expect(dialog).toHaveAccessibleDescription(
      'Повна інформація про фінансову транзакцію, статус і прикріплений чек.',
    )
  })

  it('closing leaves focus to the caller, not to whatever had it before', async () => {
    render(<button type="button">before</button>)
    const before = screen.getByRole('button', { name: 'before' })
    before.focus()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = render(
      <QueryClientProvider client={qc}>
        <I18nTestProvider>
          <DeskDetailPanel tx={TX} docked={false} onClose={vi.fn()} />
        </I18nTestProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('dialog')
    view.unmount()
    // Radix returns focus on a timer after unmount.
    await new Promise((r) => setTimeout(r, 20))
    expect(before).not.toHaveFocus()
  })
})
