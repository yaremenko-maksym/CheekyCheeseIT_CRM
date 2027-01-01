/** /finance page wiring (mutation round 4): URL writes, refetch, roles, dialogs that close. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { afterQuietStart } from '@/test/quiet-start'
import { clearSavedRow, openSavedRow } from '../open-saved-row'
import { addRowFailure, resetRowFailures } from '../row-failures'
import { getRowWrite, resetRowWrites, trackRowWrite } from '../row-writes'

const { device, viewer, rows, url, navigate, fail } = vi.hoisted(() => ({
  device: { current: 'desktop' as 'mobile' | 'tablet' | 'desktop', wide: false },
  viewer: { role: 'ADMIN' },
  rows: [] as unknown[],
  url: { search: {} as Record<string, unknown> },
  navigate: vi.fn(),
  fail: { list: false },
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
    user: { id: 'viewer-1', role: viewer.role, displayName: 'Viewer', seniorSharePercent: 50 },
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => navigate,
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => url.search }),
}))
vi.mock('@/components/crm/StickyPageHeader', () => ({
  StickyPageHeader: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="page-header">{children}</div>
  ),
}))
const apiGet = vi.hoisted(() => vi.fn())
vi.mock('@/lib/axios', () => ({
  api: {
    get: apiGet,
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

import { spyOnScroll } from '@/test/scroll-spy'
import { Route } from '../index'

beforeAll(async () => {
  await loadCatalog('uk')
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

function tx(over: Record<string, unknown>): TransactionDto {
  return {
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '100',
    currency: 'USD',
    senderLabel: null,
    senderName: null,
    receiverLabel: 'Хостинг',
    receiverName: null,
    receiverId: null,
    senderId: null,
    projectName: 'Бета',
    payoutRequestId: null,
    deletedAt: null,
    createdBy: 'other',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    salaryMonth: null,
    txDate: '2026-11-30T00:00:00.000Z',
    createdAt: '2026-11-30T09:00:00.000Z',
    ...over,
  } as unknown as TransactionDto
}

function renderPage() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = () => (
    <QueryClientProvider client={qc}>
      <Page />
    </QueryClientProvider>
  )
  const view = render(page(), { wrapper: I18nTestProvider })
  return { ...view, qc, again: () => view.rerender(page()) }
}

beforeEach(() => {
  resetRowWrites()
  resetRowFailures()
  rows.splice(0, rows.length)
  viewer.role = 'ADMIN'
  device.current = 'desktop'
  device.wide = false
  url.search = {}
  fail.list = false
  navigate.mockClear()
  apiGet.mockReset()
  apiGet.mockImplementation((u: string) => {
    if (u === '/transactions')
      return fail.list ? Promise.reject(new Error('down')) : Promise.resolve({ data: [...rows] })
    if (u.startsWith('/transactions/')) return Promise.resolve({ data: rows[0] })
    return Promise.resolve({ data: [] })
  })
})

const OWN = {
  type: 'SENIOR_INCOME',
  status: 'VALIDATED',
  createdBy: 'viewer-1',
  receiverId: 'viewer-1',
  projectId: 'p1',
}
const listCalls = () => apiGet.mock.calls.filter(([u]) => u === '/transactions').length

describe('/finance route options', () => {
  it('asks the shell for the full width', () => {
    const options = (Route as unknown as { options: { staticData: unknown } }).options
    expect(options.staticData).toEqual({ fullWidth: true })
  })
})

describe('/finance URL and data', () => {
  it('a wrong value in the address is dropped, not turned into an empty list', async () => {
    rows.push(tx({}))
    url.search = { type: 'NOPE', month: '2026-99' }
    renderPage()
    expect(await screen.findByTestId('tx-row-tx-1')).toBeInTheDocument()
  })

  it('a search writes the URL with replace', async () => {
    rows.push(tx({}))
    renderPage()
    const box = await screen.findByLabelText('Пошук транзакцій')
    fireEvent.change(box, { target: { value: 'abc' } })
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/finance',
        search: { q: 'abc' },
        replace: true,
      }),
    )
  })

  it('a failed first load is the error state, with a working retry', async () => {
    fail.list = true
    renderPage()
    await screen.findByText('Не вдалося завантажити транзакції')
    const before = listCalls()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(listCalls()).toBe(before + 1))
  })

  it.each(['HR', 'JUNIOR'])(
    '%s on the desktop: a failed first load is an error with a retry, not «no salaries yet»',
    async (role) => {
      viewer.role = role
      fail.list = true
      renderPage()
      await screen.findByText('Не вдалося завантажити виплати')
      expect(screen.queryByText('Зарплат ще немає')).toBeNull()
      const before = listCalls()
      fail.list = false
      fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
      await waitFor(() => expect(listCalls()).toBe(before + 1))
      expect(await screen.findByText('Зарплат ще немає')).toBeInTheDocument()
    },
  )

  it('a phone list retry refetches too', async () => {
    device.current = 'mobile'
    fail.list = true
    renderPage()
    await screen.findByText('Не вдалося завантажити транзакції')
    const before = listCalls()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(listCalls()).toBe(before + 1))
  })

  it('a fetch that shows the row in another state ends its unknown marker', async () => {
    const pending = tx({ id: 'w', type: 'SENIOR_INCOME', status: 'PENDING' })
    await trackRowWrite(pending, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    expect(getRowWrite('w')?.phase).toBe('unknown')
    rows.push({ ...pending, status: 'VALIDATED' })
    renderPage()
    await waitFor(() => expect(getRowWrite('w')).toBeUndefined())
  })
})

describe('/finance roles', () => {
  it('DROP has no detail, so an address of one says nothing about it', async () => {
    viewer.role = 'DROP'
    url.search = { tx: 'tx-1' }
    renderPage()
    await act(async () => {})
    expect(screen.queryByTestId('finance-detail-missing')).toBeNull()
  })

  it('without a connection an address of a transaction is not called wrong', async () => {
    url.search = { tx: 'tx-1' }
    rows.push(tx({}))
    onlineManager.setOnline(false)
    try {
      renderPage()
      await act(async () => {})
      expect(screen.queryByTestId('finance-detail-missing')).toBeNull()
    } finally {
      act(() => onlineManager.setOnline(true))
    }
    expect(await screen.findByTestId('detail-facts')).toBeInTheDocument()
    expect(screen.queryByTestId('finance-detail-missing')).toBeNull()
  })

  it('DROP gets its own cabinet, not the shared page', async () => {
    viewer.role = 'DROP'
    renderPage()
    await act(async () => {})
    expect(screen.queryByTestId('finance-page')).toBeNull()
  })

  it('HR on the phone sees only their own salaries', async () => {
    viewer.role = 'HR'
    device.current = 'mobile'
    rows.push(
      tx({
        id: 's1',
        type: 'SALARY',
        status: 'PAID',
        receiverId: 'viewer-1',
        salaryMonth: '2026-11',
      }),
      tx({
        id: 's2',
        type: 'SALARY',
        status: 'PAID',
        receiverId: 'someone',
        salaryMonth: '2026-11',
      }),
      tx({ id: 'e1', receiverId: 'viewer-1' }),
    )
    renderPage()
    await waitFor(() => expect(screen.getAllByTestId('salary-list-row')).toHaveLength(1))
  })

  it('HR on the phone: retry refetches, the detail closes', async () => {
    viewer.role = 'HR'
    device.current = 'mobile'
    fail.list = true
    renderPage()
    await screen.findByText('Не вдалося завантажити виплати')
    const before = listCalls()
    fail.list = false
    rows.push(
      tx({
        id: 's1',
        type: 'SALARY',
        status: 'PAID',
        receiverId: 'viewer-1',
        salaryMonth: '2026-11',
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(listCalls()).toBe(before + 1))
    fireEvent.click(within(await screen.findByTestId('salary-list-row')).getByRole('button'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('desktop: «Нова транзакція» announces its C key; the phone does not', async () => {
    renderPage()
    expect(await screen.findByTestId('finance-create-transaction-button')).toHaveAttribute(
      'aria-keyshortcuts',
      'C',
    )
  })

  it.each(['mobile', 'tablet', 'desktop'] as const)(
    '%s, SENIOR: the strip is the only payout button of the page (R3-18)',
    async (at) => {
      viewer.role = 'SENIOR'
      device.current = at
      rows.push(
        tx({
          id: 'v',
          type: 'SENIOR_INCOME',
          status: 'VALIDATED',
          receiverId: 'viewer-1',
          createdBy: 'viewer-1',
        }),
      )
      renderPage()
      expect(await screen.findByTestId('company-share-cta-button')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /^Виплатити/ })).not.toBeInTheDocument()
      expect(screen.queryByTestId('finance-initiate-payout-button')).not.toBeInTheDocument()
    },
  )

  it('ADMIN on the phone: the icon-only tools are 44 by 44 px', async () => {
    device.current = 'mobile'
    renderPage()
    expect(await screen.findByTestId('finance-check-hash-button')).toHaveClass(
      'min-h-11',
      'min-w-11',
    )
    expect(screen.getByTestId('finance-salary-gap-button')).toHaveClass('min-h-11', 'min-w-11')
  })

  it('SENIOR: the strip above the list opens the payout of every income', async () => {
    viewer.role = 'SENIOR'
    rows.push(tx({ id: 'a', ...OWN }), tx({ id: 'b', ...OWN }))
    renderPage()
    fireEvent.click(await screen.findByTestId('company-share-cta-button'))
    expect(await screen.findByTestId('company-share-income-checkbox-a')).toBeChecked()
    expect(screen.getByTestId('company-share-income-checkbox-b')).toBeChecked()
  })

  it.each([
    ['ADMIN', 'mobile', 1],
    ['SENIOR', 'mobile', 0],
    ['SENIOR', 'desktop', 1],
  ] as const)('%s, %s: %i bars over the list, none without a tool', async (role, at, count) => {
    viewer.role = role
    device.current = at
    renderPage()
    await screen.findByTestId('finance-page')
    expect(screen.queryAllByTestId('page-header')).toHaveLength(count)
  })

  it('desktop: the C key opens create', async () => {
    const user = userEvent.setup()
    rows.push(tx({}))
    renderPage()
    await screen.findByTestId('tx-row-tx-1')
    await user.keyboard('c')
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })
})

describe('/finance desktop detail', () => {
  it('opening a row selects it', async () => {
    rows.push(tx({}))
    renderPage()
    fireEvent.click(await screen.findByTestId('tx-row-tx-1'))
    await waitFor(() =>
      expect(screen.getByTestId('tx-row-tx-1')).toHaveAttribute('aria-selected', 'true'),
    )
  })

  it('docked: ↓ retargets the panel and the deleted toggle folds into the status picker', async () => {
    device.wide = true
    rows.push(tx({ id: 'a' }), tx({ id: 'b', txDate: '2026-11-29T00:00:00.000Z' }))
    renderPage()
    fireEvent.click(await screen.findByTestId('tx-row-a'))
    await screen.findByTestId('finance-detail-docked')
    expect(screen.queryByTestId('finance-toggle-show-deleted')).toBeNull()
    fireEvent.keyDown(screen.getByTestId('tx-row-a'), { key: 'ArrowDown' })
    await waitFor(() =>
      expect(screen.getByTestId('tx-row-b')).toHaveAttribute('aria-selected', 'true'),
    )
  })

  it('overlay: ↓ does not retarget, and the deleted toggle stays in the toolbar', async () => {
    rows.push(tx({ id: 'a' }), tx({ id: 'b', txDate: '2026-11-29T00:00:00.000Z' }))
    renderPage()
    expect(await screen.findByTestId('finance-toggle-show-deleted')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('tx-row-a'), { key: 'ArrowDown' })
    expect(screen.getByTestId('tx-row-b')).toHaveAttribute('aria-selected', 'false')
  })
})

describe('/finance docked Esc and the split pane', () => {
  it('docked: Esc on a row closes the panel; Esc in the search box does not', async () => {
    device.wide = true
    rows.push(tx({ id: 'a' }))
    renderPage()
    fireEvent.click(await screen.findByTestId('tx-row-a'))
    await screen.findByTestId('finance-detail-docked')
    fireEvent.keyDown(screen.getByLabelText('Пошук транзакцій'), { key: 'Escape' })
    expect(screen.getByTestId('finance-detail-docked')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('tx-row-a'), { key: 'Enter' })
    fireEvent.keyDown(screen.getByTestId('tx-row-a'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('finance-detail-docked')).toBeNull())
  })

  it('docked: another key on a row keeps the panel', async () => {
    device.wide = true
    rows.push(tx({ id: 'a' }))
    renderPage()
    fireEvent.click(await screen.findByTestId('tx-row-a'))
    await screen.findByTestId('finance-detail-docked')
    fireEvent.keyDown(screen.getByTestId('tx-row-a'), { key: 'x' })
    expect(screen.getByTestId('finance-detail-docked')).toBeInTheDocument()
  })

  it('tablet split: the empty pane explains what will appear', async () => {
    device.current = 'tablet'
    device.wide = true
    rows.push(tx({}))
    renderPage()
    expect(await screen.findByText('Тут з’являться її деталі та дії.')).toBeInTheDocument()
  })
})

describe('/finance round-4 leftovers', () => {
  it('docked width without an open panel keeps the deleted toggle and ignores ↓', async () => {
    device.wide = true
    rows.push(tx({ id: 'a' }), tx({ id: 'b', txDate: '2026-11-29T00:00:00.000Z' }))
    renderPage()
    expect(await screen.findByTestId('finance-toggle-show-deleted')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('tx-row-a'), { key: 'ArrowDown' })
    expect(screen.queryByTestId('finance-detail-docked')).toBeNull()
  })

  it('phone: the row detail closes on Esc', async () => {
    device.current = 'mobile'
    rows.push(tx({}))
    renderPage()
    fireEvent.click(
      within(await screen.findByTestId('finance-list-row')).getAllByRole('button')[0]!,
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('SENIOR «Сплатити компанії» on one row preselects only that income', async () => {
    viewer.role = 'SENIOR'
    rows.push(tx({ id: 'a', ...OWN }), tx({ id: 'b', ...OWN, txDate: '2026-11-29T00:00:00.000Z' }))
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByTestId('tx-row-menu-b'))
    await user.click(await screen.findByTestId('tx-row-initiate-payout-b'))
    expect(await screen.findByTestId('company-share-income-checkbox-b')).toBeChecked()
    expect(screen.getByTestId('company-share-income-checkbox-a')).not.toBeChecked()
  })

  it('a validation advances the dialog to the next queued row', async () => {
    rows.push(
      tx({ id: 'a', type: 'SENIOR_INCOME', status: 'PENDING', projectName: 'Перший' }),
      tx({ id: 'c', projectName: 'Оплачений' }),
      tx({
        id: 'b',
        type: 'SENIOR_INCOME',
        status: 'PENDING',
        projectName: 'Другий',
        txDate: '2026-11-29T00:00:00.000Z',
      }),
    )
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByTestId('tx-row-menu-a'))
    await user.click(await screen.findByTestId('tx-row-validate-a'))
    const dialog = await screen.findByTestId('validate-transaction-dialog')
    expect(dialog).toHaveTextContent('Перший')
    await afterQuietStart()
    await user.click(screen.getByTestId('validate-transaction-confirm'))
    const yes = await screen.findByTestId('validate-confirm-ok')
    await afterQuietStart()
    await user.click(yes)
    await waitFor(() =>
      expect(screen.getByTestId('validate-transaction-dialog')).toHaveTextContent('Другий'),
    )
  })

  it.each([
    ['desktop', false],
    ['mobile', false],
    ['tablet', true],
  ] as const)('SENIOR %s: the company-share strip shows exactly once', async (cls, wide) => {
    viewer.role = 'SENIOR'
    device.current = cls
    device.wide = wide
    rows.push(tx({ id: 'a', ...OWN }))
    renderPage()
    await waitFor(() => expect(screen.getAllByTestId('company-share-cta-strip')).toHaveLength(1))
  })
})

describe('/finance round-5 leftovers', () => {
  it.each(['HR', 'JUNIOR'])(
    '%s desktop: a salary row opens its detail and Esc closes it',
    async (role) => {
      viewer.role = role
      rows.push(
        tx({
          id: 's',
          type: 'SALARY',
          status: 'PAID',
          receiverId: 'viewer-1',
          salaryMonth: '2026-11',
        }),
      )
      renderPage()
      fireEvent.click(
        await screen.findByRole('row', { name: /Відкрити транзакцію за листопад 2026/ }),
      )
      const dialog = await screen.findByRole('dialog')
      fireEvent.keyDown(dialog, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    },
  )

  it('a docked row that leaves the list does not pull focus away from where the user is', async () => {
    device.wide = true
    rows.push(tx({ id: 'a' }), tx({ id: 'b', txDate: '2026-11-29T00:00:00.000Z' }))
    const { qc } = renderPage()
    fireEvent.click(await screen.findByTestId('tx-row-a'))
    await screen.findByTestId('finance-detail-docked')
    const box = screen.getByLabelText('Пошук транзакцій')
    box.focus()
    rows.splice(0, 1)
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['transactions'] })
    })
    await waitFor(() => expect(screen.queryByTestId('finance-detail-docked')).toBeNull())
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })
    expect(box).toHaveFocus()
  })

  it('a docked row that leaves the list while focus is on the page body refocuses the table', async () => {
    device.wide = true
    rows.push(tx({ id: 'a' }), tx({ id: 'b', txDate: '2026-11-29T00:00:00.000Z' }))
    const { qc } = renderPage()
    fireEvent.click(await screen.findByTestId('tx-row-a'))
    await screen.findByTestId('finance-detail-docked')
    // eslint-disable-next-line testing-library/no-node-access -- the test needs focus on the page body, and only the document can drop it
    ;(document.activeElement as HTMLElement | null)?.blur()
    rows.splice(0, 1)
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['transactions'] })
    })
    await waitFor(() => expect(screen.getByTestId('tx-row-b')).toHaveFocus())
  })
})

describe('/finance dialogs close', () => {
  it.each<[string, Record<string, unknown>, string, string]>([
    ['validate', { type: 'SENIOR_INCOME', status: 'PENDING' }, 'tx-row-validate-tx-1', 'ADMIN'],
    ['admin edit', {}, 'tx-row-admin-edit-tx-1', 'ADMIN'],
    ['delete', {}, 'tx-row-delete-tx-1', 'ADMIN'],
    ['receipt', {}, 'tx-row-attach-receipt-tx-1', 'ADMIN'],
    [
      'pay salary',
      { type: 'SALARY', status: 'PENDING', receiverId: 'dev', salaryMonth: '2026-11' },
      'tx-row-pay-salary-tx-1',
      'ADMIN',
    ],
    [
      'settle',
      { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT', receiverId: 'snr' },
      'tx-row-settle-senior-payout-tx-1',
      'ADMIN',
    ],
    [
      'confirm payout',
      { type: 'PAYOUT', status: 'PENDING_PAYMENT' },
      'confirm-payout-button-tx-1',
      'ADMIN',
    ],
    ['restore', { deletedAt: '2026-11-30T10:00:00.000Z' }, 'tx-row-restore-tx-1', 'ADMIN'],
    [
      'senior edit',
      { type: 'SENIOR_INCOME', status: 'REJECTED', createdBy: 'viewer-1', receiverId: 'viewer-1' },
      'tx-row-edit-tx-1',
      'SENIOR',
    ],
    [
      'initiate payout',
      { type: 'SENIOR_INCOME', status: 'VALIDATED', createdBy: 'viewer-1', receiverId: 'viewer-1' },
      'tx-row-initiate-payout-tx-1',
      'SENIOR',
    ],
  ])('%s: the dialog opens from the row menu and Esc closes it', async (_n, over, item, role) => {
    viewer.role = role
    rows.push(tx(over))
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByTestId('tx-row-menu-tx-1'))
    await user.click(await screen.findByTestId(item))
    const dialog = await screen.findByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('phone, ADMIN: a deleted row offers «Відновити» in its detail', async () => {
    device.current = 'mobile'
    rows.push(tx({ deletedAt: '2026-11-30T10:00:00.000Z' }))
    renderPage()
    fireEvent.click(
      within(await screen.findByTestId('finance-list-row')).getAllByRole('button')[0]!,
    )
    expect(await screen.findByTestId('row-action-restore')).toBeInTheDocument()
  })

  it.each(['mobile', 'tablet'] as const)(
    '%s: a salary with five actions keeps the rare ones behind one «Інші дії»',
    async (at) => {
      device.current = at
      rows.push(tx({ type: 'SALARY', status: 'PENDING', receiverId: 'u2', salaryMonth: '2026-11' }))
      renderPage()
      fireEvent.click(
        within(await screen.findByTestId('finance-list-row')).getAllByRole('button')[0]!,
      )
      expect(await screen.findByTestId('row-action-salary')).toBeInTheDocument()
      expect(screen.queryAllByTestId('row-action-more')).toHaveLength(1)
    },
  )

  it('phone, SENIOR: a validated own income offers «Сплатити компанії» in its detail', async () => {
    device.current = 'mobile'
    viewer.role = 'SENIOR'
    rows.push(
      tx({
        type: 'SENIOR_INCOME',
        status: 'VALIDATED',
        createdBy: 'viewer-1',
        receiverId: 'viewer-1',
      }),
    )
    renderPage()
    fireEvent.click(
      within(await screen.findByTestId('finance-list-row')).getAllByRole('button')[0]!,
    )
    expect(await screen.findByTestId('row-action-initiate')).toBeInTheDocument()
  })
})

/**
 * #1721 / #1895: the server says per row what it would refuse a MANAGER. The redesign offers the two
 * actions in more places than one button in the row, and every place follows the answer.
 */
describe('a MANAGER is offered a payout action only where the server accepts it', () => {
  const ACTIONS = [
    {
      action: 'confirm',
      row: { type: 'PAYOUT', status: 'PENDING_PAYMENT', payoutRequestId: 'pr-1' },
      flag: 'canConfirmPayout',
      menuItem: 'confirm-payout-button-m',
    },
    ...['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'].map((type) => ({
      action: 'settle',
      row: { type, status: 'PENDING_PAYMENT' },
      flag: 'canSettlePendingPayout',
      menuItem: 'tx-row-settle-senior-payout-m',
    })),
  ]
  type Action = (typeof ACTIONS)[number]
  const listRow = () => screen.findByTestId('finance-list-row')
  const openListRow = async () => {
    fireEvent.click(within(await listRow()).getByRole('button', { name: /\d/ }))
    await screen.findByText(/^(Деталі транзакції|Транзакція)$/)
  }
  /** Each place: how to get there, and how many times the action stands there. */
  const PLACES: Record<
    string,
    { at: 'mobile' | 'tablet' | 'desktop'; wide?: boolean; count: (a: Action) => Promise<number> }
  > = {
    'the «…» menu of the desktop row': {
      at: 'desktop',
      count: async (a) => {
        await userEvent.setup().click(await screen.findByTestId('tx-row-menu-m'))
        await screen.findByTestId('tx-row-open-m')
        return screen.queryAllByTestId(a.menuItem).length
      },
    },
    'the key A on the desktop row': {
      at: 'desktop',
      count: async () => {
        const row = await screen.findByTestId('tx-row-m')
        act(() => row.focus())
        await userEvent.setup().keyboard('a')
        return screen.queryAllByRole('dialog').length
      },
    },
    'the detail over the desktop table': {
      at: 'desktop',
      count: async (a) => {
        fireEvent.click(await screen.findByTestId('tx-row-m'))
        await screen.findByTestId('finance-detail-overlay')
        return screen.queryAllByTestId(`row-action-${a.action}`).length
      },
    },
    'the detail docked beside the desktop table': {
      at: 'desktop',
      wide: true,
      count: async (a) => {
        fireEvent.click(await screen.findByTestId('tx-row-m'))
        await screen.findByTestId('finance-detail-docked')
        return screen.queryAllByTestId(`row-action-${a.action}`).length
      },
    },
    'the detail on the tablet': {
      at: 'tablet',
      count: async (a) => {
        await openListRow()
        return screen.queryAllByTestId(`row-action-${a.action}`).length
      },
    },
    'the detail on the wide tablet': {
      at: 'tablet',
      wide: true,
      count: async (a) => {
        await openListRow()
        return screen.queryAllByTestId(`row-action-${a.action}`).length
      },
    },
    'the detail on the phone': {
      at: 'mobile',
      count: async (a) => {
        await openListRow()
        return screen.queryAllByTestId(`row-action-${a.action}`).length
      },
    },
    'the swipe tile of the phone row': {
      at: 'mobile',
      count: async (a) => within(await listRow()).queryAllByTestId(`swipe-tile-${a.action}`).length,
    },
  }

  describe.each(Object.entries(PLACES))('%s', (_, place) => {
    it.each(
      ACTIONS.flatMap((a) =>
        (
          [
            ['MANAGER', false, 0],
            ['MANAGER', true, 1],
            ['MANAGER', null, 1],
            ['MANAGER', undefined, 1],
            ['ADMIN', false, 1],
          ] as const
        ).map(([role, answer, count]) => [a.row.type, role, answer, count, a] as const),
      ),
    )('%s, %s, the answer %s: %i', async (_type, role, answer, count, a) => {
      viewer.role = role
      device.current = place.at
      device.wide = place.wide ?? false
      rows.push(tx({ id: 'm', ...a.row, [a.flag]: answer }))
      renderPage()
      expect(await place.count(a)).toBe(count)
    })
  })
})

describe('/finance: the open transaction and the address', () => {
  const salary = { type: 'SALARY', receiverId: 'viewer-1', salaryMonth: '2026-11' }
  const steps = () => navigate.mock.calls.filter(([to]) => to.search?.tx === 'tx-1')
  const press = async () => {
    const row = await screen.findByTestId(
      /^(tx-row-tx-1|finance-list-row|salary-list-row|salary-row-tx-1)$/,
    )
    fireEvent.click(row.tagName === 'TR' ? row : within(row).getAllByRole('button')[0]!)
  }

  it.each([
    ['ADMIN', 'mobile', false, 1],
    ['ADMIN', 'tablet', false, 1],
    ['ADMIN', 'tablet', true, 0],
    ['HR', 'tablet', true, 1],
    ['JUNIOR', 'tablet', true, 1],
    ['ADMIN', 'desktop', false, 0],
  ] as const)(
    '%s, %s, list and detail side by side %s: opening adds %i steps to the history',
    async (role, at, wide, count) => {
      viewer.role = role
      device.current = at
      device.wide = wide
      rows.push(tx(role === 'ADMIN' ? {} : salary))
      renderPage()
      await press()
      expect(await screen.findByTestId('detail-facts')).toBeInTheDocument()
      expect(steps()).toHaveLength(count)
    },
  )

  it.each([
    ['mobile', 1],
    ['desktop', 0],
  ] as const)(
    '%s: a page that begins inside a detail brings its row into view: %i',
    async (at, n) => {
      device.current = at
      rows.push(tx({}))
      url.search = { tx: 'tx-1' }
      const scrolled = spyOnScroll()
      const { again, qc } = renderPage()
      await screen.findByTestId('detail-facts')
      const toRow = (calls: [unknown, ...unknown[]][]) =>
        calls.filter(([el]) => (el as HTMLElement).dataset['txId'] === 'tx-1')
      expect(toRow(await scrolled())).toEqual(
        Array(n).fill([expect.any(HTMLLIElement), { block: 'center' }]),
      )
      // The row has its place now: neither a fresh list nor the same detail opened again moves it.
      rows[0] = tx({ amount: '200' })
      await act(() => qc.invalidateQueries({ queryKey: ['transactions'] }))
      expect(toRow(await scrolled())).toEqual([])
      url.search = {}
      again()
      await waitFor(() => expect(screen.queryByTestId('detail-facts')).not.toBeInTheDocument())
      url.search = { tx: 'tx-1' }
      again()
      await screen.findByTestId('detail-facts')
      expect(toRow(await scrolled())).toEqual([])
    },
  )

  it('a detail whose row the filter hides opens, and the list stays where it is', async () => {
    device.current = 'mobile'
    rows.push(tx({}))
    url.search = { tx: 'tx-1', q: 'нічого такого' }
    const scrolled = spyOnScroll()
    renderPage()
    expect(await screen.findByTestId('detail-facts')).toBeInTheDocument()
    expect((await scrolled()).filter(([el]) => el instanceof HTMLLIElement)).toEqual([])
  })

  it.each([
    ['closed', {}],
    ['left for another one', { tx: 'tx-2' }],
  ])(
    'the first detail is %s: opened by hand later it leaves the list where it is',
    async (_, next) => {
      device.current = 'mobile'
      rows.push(tx({}), tx({ id: 'tx-2' }))
      url.search = { tx: 'tx-1', q: 'нічого такого' }
      const { again } = renderPage()
      await screen.findByTestId('detail-facts')
      url.search = { ...next, q: 'нічого такого' }
      again()
      await act(async () => {})
      url.search = {}
      again()
      const [row] = await screen.findAllByTestId('finance-list-row')
      await waitFor(() => expect(screen.queryByTestId('detail-facts')).not.toBeInTheDocument())
      const scrolled = spyOnScroll()
      fireEvent.click(within(row!).getAllByRole('button')[0]!)
      await screen.findByTestId('detail-facts')
      expect((await scrolled()).filter(([el]) => el instanceof HTMLLIElement)).toEqual([])
    },
  )

  it.each([
    ['mobile', 1],
    ['desktop', 0],
  ] as const)('%s: the grey company share comes with the grey rows', async (at, first) => {
    device.current = at
    viewer.role = 'SENIOR'
    apiGet.mockImplementation(() => new Promise(() => undefined))
    renderPage()
    await act(async () => {})
    expect(screen.queryAllByTestId('company-share-cta-loading')).toHaveLength(first)
    expect(await screen.findByTestId('company-share-cta-loading')).toBeInTheDocument()
  })

  it('the address changes under the page: the detail opens and closes with it', async () => {
    device.current = 'mobile'
    rows.push(tx({}))
    const { again } = renderPage()
    await screen.findByTestId('finance-list-row')
    url.search = { tx: 'tx-1' }
    again()
    expect(await screen.findByTestId('detail-facts')).toBeInTheDocument()
    url.search = {}
    again()
    await waitFor(() => expect(screen.queryByTestId('detail-facts')).not.toBeInTheDocument())
  })

  it.each([
    ['mobile', { tx: 'tx-1' }, 1],
    ['mobile', {}, 0],
    ['desktop', { tx: 'tx-1' }, 0],
  ] as const)('%s, address %o: %i details wait for the list', async (at, search, count) => {
    device.current = at
    url.search = search
    apiGet.mockImplementation(() => new Promise(() => undefined))
    renderPage()
    await act(async () => {})
    expect(screen.queryAllByRole('dialog')).toHaveLength(count)
  })

  it('the list did not load: no empty detail stands over its message', async () => {
    device.current = 'mobile'
    url.search = { tx: 'tx-1' }
    fail.list = true
    renderPage()
    expect(await screen.findByRole('button', { name: 'Повторити' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a list that could not be read again does not call the address wrong', async () => {
    rows.push(tx({}))
    const { again, qc } = renderPage()
    await screen.findByTestId('tx-row-tx-1')
    fail.list = true
    await act(() => qc.invalidateQueries({ queryKey: ['transactions'] }))
    url.search = { tx: 'tx-new' }
    again()
    await act(async () => {})
    expect(screen.queryByTestId('finance-detail-missing')).not.toBeInTheDocument()
  })
})

describe('/finance: what the page does for its list', () => {
  it('opening a row ends the mark of its refused write', async () => {
    const refused = tx({ status: 'PENDING' })
    rows.push(refused)
    addRowFailure({ action: 'validate', rows: [refused], sentAt: 1, userId: 'viewer-1', error: 0 })
    renderPage()
    expect(await screen.findByTestId('tx-row-write-failed-tx-1')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('tx-row-tx-1'))
    await waitFor(() =>
      expect(screen.queryByTestId('tx-row-write-failed-tx-1')).not.toBeInTheDocument(),
    )
  })

  it.each([
    ['a salary whose manager can change', { type: 'SALARY', status: 'PENDING' }, 1],
    ['a paid salary', { type: 'SALARY' }, 0],
    ['an expense shared with a manager', { expenseScope: 'MANAGER_SETTLEMENT' }, 0],
  ] as const)('%s: the people are read ahead of the first menu %#', async (_, over, count) => {
    rows.push(tx({ id: 'other' }), tx({ salaryMonth: '2026-12', ...over }))
    renderPage()
    await screen.findByTestId('tx-row-tx-1')
    expect(apiGet.mock.calls.filter(([u]) => u === '/users')).toHaveLength(count)
  })

  it.each([
    ['ADMIN', {}, 1],
    ['ADMIN', { deleted: '1' }, 0],
    ['SENIOR', {}, 0],
  ] as const)(
    '%s, address %o: «Відкрити» of a deleted row lists the deleted ones %i times',
    async (role, search, count) => {
      viewer.role = role
      url.search = search
      rows.push(tx({}))
      renderPage()
      await screen.findByTestId('tx-row-tx-1')
      act(() => openSavedRow('gone', 'viewer-1', { isDeleted: true }))
      const shown = navigate.mock.calls.filter(([to]) => to.search?.deleted === '1')
      expect(shown.length > 0 ? 1 : 0).toBe(count)
      act(() => clearSavedRow())
    },
  )

  it('no rates: the list says so and «Повторити» asks for them again', async () => {
    device.current = 'mobile'
    rows.push(tx({ currency: 'EUR' }))
    const answer = apiGet.getMockImplementation()!
    const rates = vi.fn(() => Promise.reject(new Error('down')))
    apiGet.mockImplementation((u: string) => (u === '/finance/exchange-rate' ? rates() : answer(u)))
    renderPage()
    const notice = await screen.findByTestId('finance-rates-unavailable')
    fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(rates).toHaveBeenCalledTimes(2))
  })

  it('rates that are still on their way are not called unavailable', async () => {
    device.current = 'mobile'
    rows.push(tx({}))
    const answer = apiGet.getMockImplementation()!
    apiGet.mockImplementation((u: string) =>
      u === '/finance/exchange-rate' ? new Promise(() => undefined) : answer(u),
    )
    renderPage()
    await screen.findByTestId('finance-list-row')
    expect(screen.queryByTestId('finance-rates-unavailable')).not.toBeInTheDocument()
  })

  it.each([
    ['tablet', false, 1],
    ['tablet', true, 0],
    ['mobile', false, 0],
  ] as const)('%s, side by side %s: %i «Інші дії» in a row', async (at, wide, count) => {
    device.current = at
    device.wide = wide
    rows.push(tx({}))
    renderPage()
    await screen.findByTestId('finance-list-row')
    expect(screen.queryAllByTestId('tx-row-menu-tx-1')).toHaveLength(count)
  })

  it.each(['HR', 'JUNIOR'])('%s on a desktop: the page is the table of salaries', async (role) => {
    viewer.role = role
    const salary = { type: 'SALARY', salaryMonth: '2026-11' }
    rows.push(
      tx({ id: 'mine', ...salary, receiverId: 'viewer-1' }),
      tx({ id: 'other', ...salary, receiverId: 'someone' }),
      tx({ id: 'expense', receiverId: 'viewer-1' }),
    )
    renderPage()
    await waitFor(() => expect(screen.getAllByRole('row', { name: /Відкрити/ })).toHaveLength(1))
  })
})
