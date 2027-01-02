/**
 * The desktop detail panel (§3.3, OP-20 / P4): docked and non-modal from 1440, a modal overlay
 * with a scrim and focus trap at 1024–1439. Both carry the same pane, its actions footer and a
 * close button; Esc closes both.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
          actions={{ onAdminEdit: vi.fn() }}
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
    expect(screen.getByRole('button', { name: /Редагувати/ })).toHaveAttribute(
      'aria-keyshortcuts',
      'E',
    )
    // It takes the focus from the page, never a place in the order of Tab.
    expect(aside).toHaveAttribute('tabindex', '-1')
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('docked: Esc inside the panel closes it', () => {
    const onClose = renderPanel(true)
    fireEvent.keyDown(screen.getByRole('button', { name: /Редагувати/ }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('docked, opened by an address: nothing has the focus, so the panel takes it and Esc works', () => {
    const onClose = renderPanel(true)
    const aside = screen.getByTestId('finance-detail-docked')
    expect(aside).toHaveFocus()
    fireEvent.keyDown(aside, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('docked, opened from the table: the focus stays there', () => {
    const row = document.body.appendChild(document.createElement('button'))
    row.focus()
    renderPanel(true)
    expect(row).toHaveFocus()
    row.remove()
  })

  it('docked: other keys do not close it', () => {
    const onClose = renderPanel(true)
    fireEvent.keyDown(screen.getByRole('button', { name: /Редагувати/ }), { key: 'Enter' })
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
})

// SOL-R2-L-2: who gives the focus back after the overlay is gone.
describe('overlay: the focus after it closes', () => {
  function openFromRow() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const onClose = vi.fn()
    const tree = (tx: TransactionDto | null) => (
      <QueryClientProvider client={qc}>
        <I18nTestProvider>
          <button type="button">row</button>
          <DeskDetailPanel tx={tx} docked={false} onClose={onClose} />
        </I18nTestProvider>
      </QueryClientProvider>
    )
    const view = render(tree(null))
    const row = screen.getByText('row')
    row.focus()
    const back = vi.spyOn(row, 'focus')
    view.rerender(tree(TX))
    return {
      back,
      onClose,
      gone: () => view.rerender(tree(null)),
      again: () => view.rerender(tree(TX)),
    }
  }
  const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 20)))

  it('closed from inside: the page refocuses its row, the overlay does not', async () => {
    const { back, onClose, gone } = openFromRow()
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    gone()
    await settled()
    expect(back).not.toHaveBeenCalled()
  })

  it('closed by an action of the page: the overlay returns the focus itself', async () => {
    const { back, gone } = openFromRow()
    await settled()
    gone()
    await settled()
    expect(back).toHaveBeenCalled()
  })

  it('closed by an action of the page after an earlier one was closed by hand: the same', async () => {
    const { back, gone, again } = openFromRow()
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Закрити' }))
    gone()
    await settled()
    screen.getByText('row').focus()
    again()
    await settled()
    back.mockClear()
    gone()
    await settled()
    expect(back).toHaveBeenCalled()
  })
})
