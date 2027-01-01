/**
 * FinanceTab — a MANAGER on ANOTHER user's profile (PR #1602 fix round 1).
 *
 * His list is server-scoped to the rows of his snapshot, so:
 *   - CPY-1: an empty list says "none you can see", not "none exist" (the target may have rows
 *     outside his scope). ADMIN / SENIOR / MANAGER self keep the plain empty text.
 *   - QA-LOW-1: he has no row action, so the actions column is dropped (header and row cell),
 *     in the loading skeleton and in the populated table.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const TARGET_ID = 'fe000000-0000-4000-8000-000000000001'
const VIEWER_ID = 'fe000000-0000-4000-8000-000000000002'

let viewerRole = 'MANAGER'
let viewerId = VIEWER_ID
const getMock = vi.fn()
const rowProps = vi.fn()

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: viewerId, role: viewerRole } }),
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock('@/lib/axios', () => ({
  api: { get: (url: string) => getMock(url) },
}))

// Hermetic @crm/shared — same shape and reasoning as FinanceTab.total-earned.test.tsx.
vi.mock('@crm/shared', () => ({
  totalEarnedSchema: { parse: (x: unknown) => x },
  COMPANY_ACCOUNT_LABEL: 'COMPANY',
  resolveLocale: () => 'uk' as const,
  formatMoney: (amount: number | string, currency: string) => `${amount} ${currency}`,
  LOCALE_COOKIE_NAME: 'pref_locale',
  DEFAULT_LOCALE: 'uk' as const,
}))

const clientList = vi.fn(() => Promise.resolve<TransactionDto[]>([]))
vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: { getTransactions: () => clientList() },
}))

vi.mock('@/routes/_authenticated/finance/components/TransactionRow', () => ({
  TransactionRow: (props: { hideActions?: boolean }) => {
    rowProps(props)
    return null
  },
}))
vi.mock('@/routes/_authenticated/finance/components/dialogs/TransactionDetailDialog', () => ({
  TransactionDetailDialog: () => null,
}))
vi.mock('@/routes/_authenticated/finance/constants', () => ({
  STATUS_LABEL_MESSAGES: {},
  TYPE_LABEL_MESSAGES: {},
  todayRateStaleTime: 3_600_000,
}))

import { refreshPayoutQueries } from '@/routes/_authenticated/finance/utils/refresh-payout'
import { FinanceTab } from '../FinanceTab'

const TX = {
  id: 'tx-1',
  type: 'SALARY',
  status: 'PAID',
  senderId: null,
  receiverId: TARGET_ID,
  txDate: '2026-12-10T00:00:00.000Z',
  createdAt: '2026-12-10T00:00:00.000Z',
} as TransactionDto

const SCOPED_EMPTY = 'Транзакцій у вашому доступі поки немає'
const PLAIN_EMPTY = 'Транзакцій поки немає'

function serve(list: Promise<{ data: TransactionDto[] }>) {
  getMock.mockImplementation((url: string) => {
    if (url.endsWith('/transactions')) return list
    if (url.includes('/finance/exchange-rate'))
      return Promise.resolve({ data: { usdUah: '41.5', eurUah: '44.8' } })
    return Promise.resolve({ data: [] })
  })
}

function renderTab(
  userId = TARGET_ID,
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={qc}>
      <FinanceTab userId={userId} targetRole="JUNIOR" />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  viewerRole = 'MANAGER'
  viewerId = VIEWER_ID
  getMock.mockReset()
  rowProps.mockReset()
  clientList.mockClear()
  await loadCatalog('uk')
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('FinanceTab — empty-state text (CPY-1)', () => {
  it('a MANAGER on another user sees the "in your access" empty text', async () => {
    serve(Promise.resolve({ data: [] }))
    renderTab()
    expect(await screen.findByText(SCOPED_EMPTY)).toBeInTheDocument()
    expect(screen.queryByText(PLAIN_EMPTY)).not.toBeInTheDocument()
  })

  it.each([
    ['ADMIN on another user', 'ADMIN', TARGET_ID],
    ['SENIOR on own profile', 'SENIOR', VIEWER_ID],
    ['MANAGER on own profile', 'MANAGER', VIEWER_ID],
  ])('%s keeps the plain empty text', async (_label, role, userId) => {
    viewerRole = role
    serve(Promise.resolve({ data: [] }))
    renderTab(userId)
    expect(await screen.findByText(PLAIN_EMPTY)).toBeInTheDocument()
    expect(screen.queryByText(SCOPED_EMPTY)).not.toBeInTheDocument()
  })
})

describe('FinanceTab — own profile', () => {
  it('shows only the rows the person sent or received', async () => {
    viewerRole = 'SENIOR'
    serve(Promise.resolve({ data: [] }))
    clientList.mockResolvedValueOnce([
      { ...TX, id: 'sent', senderId: VIEWER_ID, receiverId: TARGET_ID },
      { ...TX, id: 'received', senderId: TARGET_ID, receiverId: VIEWER_ID },
      { ...TX, id: 'of-others', senderId: TARGET_ID, receiverId: TARGET_ID },
    ])
    renderTab(VIEWER_ID)
    await waitFor(() => expect(rowProps).toHaveBeenCalled())
    const ids = rowProps.mock.calls.map(([props]) => (props as { tx: TransactionDto }).tx.id)
    expect([...new Set(ids)].sort()).toEqual(['received', 'sent'])
  })
})

describe('FinanceTab — a failed list is not an empty list', () => {
  it('says that the first load failed, and the button loads the list again', async () => {
    serve(Promise.reject(new Error('network')))
    renderTab()
    expect(await screen.findByTestId('profile-transactions-error')).toBeInTheDocument()
    expect(screen.queryByText(SCOPED_EMPTY)).not.toBeInTheDocument()

    serve(Promise.resolve({ data: [TX] }))
    const retry = screen.getByRole('button', { name: 'Спробувати ще раз' })
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(rowProps).toHaveBeenCalled())
    expect(screen.queryByTestId('profile-transactions-error')).not.toBeInTheDocument()
    // The type filter, the first button of the card.
    await waitFor(() => expect(screen.getAllByRole('combobox')[0]).toHaveFocus())
  })

  it('hides the reset of the filters while the list is loaded again', async () => {
    serve(Promise.reject(new Error('network')))
    renderTab()
    const retry = await screen.findByRole('button', { name: 'Спробувати ще раз' })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'a' } })
    expect(screen.getByRole('button', { name: 'Скинути' })).toBeInTheDocument()

    serve(new Promise(() => {}))
    fireEvent.click(retry)
    await waitFor(() => expect(screen.getByRole('searchbox')).toBeDisabled())
    expect(screen.queryByRole('button', { name: 'Скинути' })).not.toBeInTheDocument()
  })

  it('without a connection there is no answer yet, so no row is drawn', async () => {
    serve(Promise.resolve({ data: [TX] }))
    onlineManager.setOnline(false)
    try {
      renderTab()
      expect(await screen.findByRole('searchbox')).toBeInTheDocument()
      expect(getMock).not.toHaveBeenCalled()
      expect(rowProps).not.toHaveBeenCalled()
      expect(screen.queryByText(SCOPED_EMPTY)).not.toBeInTheDocument()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('keeps the loaded rows and reads the total again when the re-read of the list fails', async () => {
    viewerRole = 'ADMIN'
    serve(Promise.resolve({ data: [TX] }))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderTab(TARGET_ID, qc)
    await waitFor(() => expect(rowProps).toHaveBeenCalled())

    getMock.mockClear()
    rowProps.mockClear()
    getMock.mockImplementation(() => Promise.reject(new Error('network')))
    refreshPayoutQueries(qc)
    await waitFor(() =>
      expect(qc.getQueryState(['profile-transactions', TARGET_ID, 'ADMIN'])?.status).toBe('error'),
    )
    expect(getMock.mock.calls.flat()).toEqual(
      expect.arrayContaining([`/balances/total-earned/${TARGET_ID}`]),
    )
    expect(screen.queryByText(PLAIN_EMPTY)).not.toBeInTheDocument()
    expect(screen.queryByTestId('profile-transactions-error')).not.toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
  })
})

describe('FinanceTab — actions column (QA-LOW-1)', () => {
  it('a MANAGER on another user: no actions header, rows get hideActions', async () => {
    serve(Promise.resolve({ data: [TX] }))
    renderTab()
    await waitFor(() => expect(rowProps).toHaveBeenCalled())
    expect(screen.queryByText('Дії')).not.toBeInTheDocument()
    expect(rowProps).toHaveBeenLastCalledWith(expect.objectContaining({ hideActions: true }))
  })

  it.each([
    ['ADMIN on another user', 'ADMIN', TARGET_ID],
    ['MANAGER on own profile', 'MANAGER', VIEWER_ID],
  ])('%s keeps the actions header, rows do not hide it', async (_label, role, userId) => {
    viewerRole = role
    serve(Promise.resolve({ data: [{ ...TX, receiverId: userId }] }))
    renderTab(userId)
    await waitFor(() => expect(rowProps).toHaveBeenCalled())
    expect(screen.getByText('Дії')).toBeInTheDocument()
    expect(rowProps).toHaveBeenLastCalledWith(expect.objectContaining({ hideActions: false }))
  })

  it('loading skeleton: a MANAGER on another user has no actions header and a 5-wide row', () => {
    serve(new Promise(() => {}))
    renderTab()
    expect(screen.getByText('Тип')).toBeInTheDocument()
    expect(screen.queryByText('Дії')).not.toBeInTheDocument()
    expect(screen.getAllByRole('cell')[0]).toHaveAttribute('colspan', '5')
  })

  it('loading skeleton: an ADMIN keeps the actions header and a 6-wide row', () => {
    viewerRole = 'ADMIN'
    serve(new Promise(() => {}))
    renderTab()
    expect(screen.getByText('Дії')).toBeInTheDocument()
    expect(screen.getAllByRole('cell')[0]).toHaveAttribute('colspan', '6')
  })
})
