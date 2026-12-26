/** Transaction detail edges (mutation round 4): signed figure, rates, refresh, layout branch, pane receipt. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { resetRowWrites, trackRowWrite } from '../../../row-writes'

const { viewer, current, apiGet } = vi.hoisted(() => ({
  viewer: { id: 'admin-1', role: 'ADMIN' },
  current: { tx: null as unknown },
  apiGet: vi.fn(),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}))
const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-08-01' }
vi.mock('@/lib/axios', () => ({ api: { get: apiGet, post: vi.fn(), patch: vi.fn() } }))

import { TransactionDetailDialog, TransactionDetailPane } from '../TransactionDetailDialog'

beforeAll(async () => {
  await loadCatalog('uk')
})
afterEach(() => {
  resetRowWrites()
  apiGet.mockReset()
})

function tx(over: Record<string, unknown>): TransactionDto {
  return {
    id: 'd-1',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '100.000000',
    currency: 'USD',
    senderId: null,
    senderLabel: 'COMPANY',
    senderName: null,
    receiverId: null,
    receiverLabel: 'Хостинг',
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
    ...over,
  } as unknown as TransactionDto
}

function serve(row: TransactionDto) {
  current.tx = row
  apiGet.mockImplementation((url: string) =>
    url === '/finance/exchange-rate'
      ? Promise.resolve({ data: RATES })
      : url.startsWith('/transactions/')
        ? Promise.resolve({ data: current.tx })
        : Promise.resolve({ data: [] }),
  )
}
const detailCalls = () =>
  apiGet.mock.calls.filter(([u]) => String(u).startsWith('/transactions/')).length

function renderDialog(row: TransactionDto) {
  serve(row)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const spy = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <TransactionDetailDialog tx={row} onClose={vi.fn()} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return spy
}

describe('TransactionDetailDialog edges', () => {
  it('ADMIN reads the company side even on a salary paid to themselves', async () => {
    viewer.role = 'ADMIN'
    renderDialog(
      tx({ type: 'SALARY', receiverId: 'admin-1', receiverName: 'Я', senderLabel: null }),
    )
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(dialog.textContent).toMatch(/−/))
    expect(dialog.textContent).not.toMatch(/\+\d/)
  })

  it('a hryvnia row shows the converted figure once the rates load', async () => {
    renderDialog(tx({ currency: 'UAH', amount: '400.000000' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(dialog).toHaveTextContent('≈'))
  })

  it('«Оновити» on an unknown marker invalidates the list and this detail', async () => {
    const row = tx({ id: 'u-2', status: 'PENDING', type: 'ADMIN_INCOME' })
    await trackRowWrite(row, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    const spy = renderDialog(row)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Оновити' }))
    expect(spy).toHaveBeenCalledWith({ queryKey: ['transactions'] })
    expect(spy).toHaveBeenCalledWith({ queryKey: ['transaction', 'u-2'] })
  })

  it('while the fresh detail loads, the rows of the list already stand in the card', async () => {
    const row = tx({})
    serve(row)
    apiGet.mockImplementation((url: string) =>
      url === '/finance/exchange-rate' ? Promise.resolve({ data: RATES }) : new Promise(() => {}),
    )
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <TransactionDetailDialog tx={row} onClose={vi.fn()} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    await screen.findByRole('dialog')
    expect(screen.getByText('Категорія')).toBeInTheDocument()
  })

  it('once the detail is loaded, the type rows show', async () => {
    renderDialog(tx({}))
    expect(await screen.findByText('Категорія')).toBeInTheDocument()
  })

  it('«Оновити» on an unknown marker re-reads the detail', async () => {
    const row = tx({ status: 'PENDING', type: 'ADMIN_INCOME' })
    await trackRowWrite(row, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    renderDialog(row)
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(detailCalls()).toBe(1))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Оновити' }))
    await waitFor(() => expect(detailCalls()).toBe(2))
  })

  it('an on-chain payout row has no receipt panel', async () => {
    renderDialog(tx({ type: 'PAYOUT', status: 'PAID' }))
    await screen.findByRole('dialog')
    await waitFor(() => expect(detailCalls()).toBe(1))
    expect(screen.queryByTestId('receipt-panel-empty')).toBeNull()
    expect(screen.queryByTestId('receipt-panel-external')).toBeNull()
  })
})

describe('TransactionDetailPane receipt', () => {
  it('«Прикріпити чек» asks the page for the receipt sheet, and the pane opens none itself', async () => {
    viewer.role = 'ADMIN'
    const row = tx({})
    serve(row)
    const onAttachReceipt = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <TransactionDetailPane actions={{ onAttachReceipt }} tx={row} />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    fireEvent.click(await screen.findByTestId('row-action-receipt'))
    expect(onAttachReceipt).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('TransactionDetailDialog rates cache', () => {
  afterEach(() => vi.useRealTimers())
  it('the exchange rate stays fresh for an hour: a reopen two minutes later does not refetch it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const row = tx({})
    serve(row)
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (
      <QueryClientProvider client={qc}>
        <TransactionDetailDialog tx={row} onClose={vi.fn()} />
      </QueryClientProvider>
    )
    const rateCalls = () => apiGet.mock.calls.filter(([u]) => u === '/finance/exchange-rate').length
    const first = render(ui, { wrapper: I18nTestProvider })
    await waitFor(() => expect(rateCalls()).toBe(1))
    first.unmount()
    vi.setSystemTime(Date.now() + 2 * 60 * 1000)
    render(ui, { wrapper: I18nTestProvider })
    await screen.findByRole('dialog')
    await new Promise((r) => setTimeout(r, 30))
    expect(rateCalls()).toBe(1)
  })
})
