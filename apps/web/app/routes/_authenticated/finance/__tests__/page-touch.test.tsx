/**
 * /finance on phone and tablet (§3.1, §3.4): the list replaces the table, and a row's gated
 * actions are reached from its detail, which closes before the action's dialog opens.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/lib/axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { device, viewer, rows, url } = vi.hoisted(() => ({
  device: { current: 'mobile' as 'mobile' | 'tablet' | 'desktop', wide: false },
  viewer: { role: 'ADMIN' },
  rows: [] as unknown[],
  url: { search: {} as Record<string, unknown> },
}))

vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => device.current,
}))
vi.mock('@/hooks/use-media-query', async (orig) => ({
  ...(await orig<object>()),
  useMediaQuery: () => device.wide,
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1', role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => url.search }),
}))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data: url === '/transactions' ? [...rows] : url.startsWith('/transactions/') ? rows[0] : [],
      }),
    ),
    post: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { Route } from '../index'

const PENDING_INCOME = {
  id: 'tx-1',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '4800',
  currency: 'USD',
  senderLabel: 'Клієнт',
  receiverName: 'Олег Демо',
  receiverId: 'senior-1',
  senderId: null,
  projectName: 'Бета',
  payoutRequestId: null,
  deletedAt: null,
  createdBy: 'senior-1',
  txDate: '2026-11-30T00:00:00.000Z',
  createdAt: '2026-11-30T09:00:00.000Z',
} as unknown as TransactionDto

function renderPage() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = () => (
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>
  )
  const result = render(ui(), { wrapper: I18nTestProvider })
  return { ...result, qc, rerenderPage: () => result.rerender(ui()) }
}

describe('/finance on touch classes', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
    rows.splice(0, rows.length, PENDING_INCOME)
    viewer.role = 'ADMIN'
    device.wide = false
    url.search = {}
  })

  it.each(['mobile', 'tablet'] as const)('%s mounts the list, not the table', async (cls) => {
    device.current = cls
    renderPage()
    expect(await screen.findByTestId('finance-list')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  describe('pull to refresh (§6.2)', () => {
    /** A pull of 300 px on the phone's scroller; the status line says how it went. */
    function pull() {
      const line = screen
        .getAllByRole('status')
        .find((el) => el.getAttribute('data-phase') !== null)!
      const at = (clientY: number) => ({ touches: [{ clientY }] })
      fireEvent.touchStart(line, at(0))
      fireEvent.touchMove(line, at(300))
      fireEvent.touchEnd(line)
      return line
    }
    const listReads = () =>
      vi.mocked(api.get).mock.calls.filter(([path]) => path === '/transactions').length

    it('a pull on the phone reads the list again and says when it is done', async () => {
      device.current = 'mobile'
      renderPage()
      await screen.findAllByTestId('finance-list-row')
      const before = listReads()
      const line = pull()
      await waitFor(() => expect(line).toHaveTextContent('Оновлено щойно'))
      expect(listReads()).toBe(before + 1)
    })

    it('a failed pull keeps the rows and never says «Оновлено щойно»', async () => {
      device.current = 'mobile'
      renderPage()
      await screen.findAllByTestId('finance-list-row')
      const read = vi.mocked(api.get).getMockImplementation()!
      vi.mocked(api.get).mockImplementation(() => Promise.reject(new Error('offline')))
      const line = pull()
      expect(line).toHaveTextContent('Оновлюємо')
      // The first thing after «Оновлюємо»: later the line would be empty after a success too.
      await waitFor(() => expect(line).not.toHaveTextContent('Оновлюємо'))
      vi.mocked(api.get).mockImplementation(read)
      expect(line).not.toHaveTextContent('Оновлено щойно')
      expect(line).toHaveAttribute('data-phase', 'idle')
      expect(screen.getByTestId('finance-refetch-failed')).toBeInTheDocument()
      expect(screen.getAllByTestId('finance-list-row')).toHaveLength(1)
    })

    it('a tablet has no pull gesture', async () => {
      device.current = 'tablet'
      renderPage()
      await screen.findAllByTestId('finance-list-row')
      expect(screen.queryAllByRole('status').filter((el) => el.hasAttribute('data-phase'))).toEqual(
        [],
      )
    })
  })

  it('§7 Targets: on phone the create button stands above the tab bar, 48 px high', async () => {
    device.current = 'mobile'
    renderPage()
    const button = await screen.findByTestId('finance-create-transaction-button')
    expect(button).toHaveClass('h-12', 'w-full')
    // After the list: the last thing of the page, not a part of its header.
    const list = await screen.findByTestId('finance-list')
    expect(list.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('desktop keeps the table', async () => {
    device.current = 'desktop'
    renderPage()
    await waitFor(() => expect(screen.getByTestId('finance-page')).toBeInTheDocument())
    expect(screen.queryByTestId('finance-list')).not.toBeInTheDocument()
  })

  it('ADMIN validates from the detail; the detail closes first', async () => {
    device.current = 'mobile'
    renderPage()
    const row = await screen.findByTestId('finance-list-row')
    fireEvent.click(within(row).getByRole('button'))
    const action = await screen.findByTestId('row-action-validate')
    fireEvent.click(action)
    await waitFor(() => expect(screen.queryByTestId('row-action-buttons')).not.toBeInTheDocument())
    expect(await screen.findByTestId('validate-transaction-dialog')).toBeInTheDocument()
  })

  // SOL-RB-L-3: the footer button that opened the dialog is gone with the detail.
  it.each([
    ['row-action-receipt', 'attach-receipt-sheet'],
    ['row-action-validate', 'validate-transaction-dialog'],
  ])('phone: closing the dialog of %s returns focus to the row', async (action, dialog) => {
    const user = userEvent.setup()
    device.current = 'mobile'
    renderPage()
    const row = within(await screen.findByTestId('finance-list-row')).getByRole('button')
    await user.click(row)
    await user.click(await screen.findByTestId(action))
    expect(await screen.findByTestId(dialog)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId(dialog)).not.toBeInTheDocument())
    await waitFor(() => expect(row).toHaveFocus())
  })

  it('desktop overlay: closing the receipt sheet returns focus to the table row', async () => {
    const user = userEvent.setup()
    device.current = 'desktop'
    renderPage()
    const row = await screen.findByTestId('tx-row-tx-1')
    row.focus()
    // An earlier look closed by the person must not decide who refocuses the row this time.
    await user.keyboard('{Enter}')
    await screen.findByTestId('finance-detail-overlay')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByTestId('tx-row-tx-1')).toHaveFocus())
    await user.keyboard('{Enter}')
    await user.click(
      await within(await screen.findByTestId('finance-detail-overlay')).findByTestId(
        'row-action-receipt',
      ),
    )
    expect(await screen.findByTestId('attach-receipt-sheet')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByTestId('attach-receipt-sheet')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(screen.getByTestId('tx-row-tx-1')).toHaveFocus())
  })

  it('SENIOR sees no validate action on the same row', async () => {
    device.current = 'mobile'
    viewer.role = 'SENIOR'
    renderPage()
    const row = await screen.findByTestId('finance-list-row')
    fireEvent.click(within(row).getByRole('button'))
    await screen.findByRole('dialog')
    expect(screen.queryByTestId('row-action-validate')).not.toBeInTheDocument()
  })

  it('tablet ≥ 900 shows list + empty pane; a row opens in the pane, not a dialog', async () => {
    device.current = 'tablet'
    device.wide = true
    renderPage()
    expect(await screen.findByText('Виберіть транзакцію')).toBeInTheDocument()
    const row = await screen.findByTestId('finance-list-row')
    fireEvent.click(within(row).getByRole('button'))
    const pane = await screen.findByTestId('transaction-detail-pane')
    expect(within(pane).getByRole('heading', { name: 'Транзакція' })).toBeInTheDocument()
    expect(within(row).getByRole('button')).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // The pane keeps the row's gated actions; a write opens its own dialog beside the pane.
    fireEvent.click(await within(pane).findByTestId('row-action-validate'))
    expect(await screen.findByTestId('validate-transaction-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('transaction-detail-pane')).toBeInTheDocument()
  })

  it('HR at ≥ 900 keeps one pane', async () => {
    device.current = 'tablet'
    device.wide = true
    viewer.role = 'HR'
    renderPage()
    await screen.findByTestId('salary-list')
    expect(screen.queryByText('Виберіть транзакцію')).not.toBeInTheDocument()
  })

  it.each(['HR', 'JUNIOR'] as const)(
    '%s on a phone sees only their own salaries, with no search',
    async (role) => {
      device.current = 'mobile'
      viewer.role = role
      rows.splice(
        0,
        rows.length,
        {
          ...PENDING_INCOME,
          id: 'own',
          type: 'SALARY',
          receiverId: 'viewer-1',
          salaryMonth: '2026-11',
        },
        {
          ...PENDING_INCOME,
          id: 'other',
          type: 'SALARY',
          receiverId: 'someone',
          salaryMonth: '2026-10',
        },
      )
      renderPage()
      expect(await screen.findAllByTestId('salary-list-row')).toHaveLength(1)
      expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
    },
  )

  it('desktop docked: Esc on the focused row closes the panel, the row keeps focus (SOL-M-6)', async () => {
    device.current = 'desktop'
    device.wide = true
    renderPage()
    const row = await screen.findByTestId('tx-row-tx-1')
    row.focus()
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(await screen.findByTestId('finance-detail-docked')).toBeInTheDocument()
    fireEvent.keyDown(row, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByTestId('finance-detail-docked')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(screen.getByTestId('tx-row-tx-1')).toHaveFocus())
  })

  it('closing after the row left the results focuses the toolbar search (SOL-M-7)', async () => {
    device.current = 'desktop'
    device.wide = true
    const { rerenderPage } = renderPage()
    fireEvent.click(await screen.findByTestId('tx-row-tx-1'))
    const panel = await screen.findByTestId('finance-detail-docked')
    url.search = { q: 'нічого такого немає' }
    rerenderPage()
    await waitFor(() => expect(screen.queryByTestId('tx-row-tx-1')).not.toBeInTheDocument())
    fireEvent.click(within(panel).getByRole('button', { name: 'Закрити' }))
    await waitFor(() =>
      expect(screen.queryByTestId('finance-detail-docked')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
  })

  it('a selected row deleted from the docked panel moves focus to the next row, not <body> (SOL2-M-2)', async () => {
    device.current = 'desktop'
    device.wide = true
    rows.push({ ...PENDING_INCOME, id: 'tx-2', txDate: '2026-11-29T00:00:00.000Z' })
    const { qc } = renderPage()
    const row = await screen.findByTestId('tx-row-tx-1')
    fireEvent.click(row)
    const panel = await screen.findByTestId('finance-detail-docked')
    within(panel).getByRole('button', { name: 'Закрити' }).focus()
    rows.splice(0, 1) // the server no longer lists tx-1
    await act(() => qc.invalidateQueries({ queryKey: ['transactions'] }))
    await waitFor(() =>
      expect(screen.queryByTestId('finance-detail-docked')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(screen.getByTestId('tx-row-tx-2')).toHaveFocus())
  })
})
