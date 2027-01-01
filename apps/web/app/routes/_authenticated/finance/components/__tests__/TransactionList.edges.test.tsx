/** Phone / tablet list edges: debounce, batches, chips, sort menu, row name and slots (mutation round 3). */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  COMPANY_ACCOUNT_LABEL,
  formatMonthLabel,
  transactionTypeSchema,
  type TransactionDto,
} from '@crm/shared'
import { Pencil, Trash2, Wallet } from 'lucide-react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { FinanceSearch } from '../../finance-search'
import { resetRowWrites, trackRowWrite } from '../../row-writes'
import type { RowActionItem } from '../RowActionButtons'
import { TransactionList, swipeTilesFor, type TransactionListProps } from '../TransactionList'
import { FromTo } from '../transaction-row/FromTo'

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  Link: ({ children, title }: { children?: React.ReactNode; title?: string }) => (
    <a title={title}>{children}</a>
  ),
}))

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => resetRowWrites())
afterEach(() => {
  resetRowWrites()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function tx(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'tx',
    type: 'EXPENSE',
    status: 'PAID',
    amount: '100',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    senderLabel: null,
    receiverLabel: 'Оренда офісу',
    receiverName: null,
    senderName: null,
    projectName: 'Альфа',
    payoutRequestId: null,
    deletedAt: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txDate: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T09:00:00.000Z',
    ...over,
  } as TransactionDto
}

const pending = (id: string) =>
  tx({ id, type: 'SENIOR_INCOME', status: 'PENDING', senderLabel: 'Клієнт', receiverName: 'Олег' })
const many = (n: number) => Array.from({ length: n }, (_, i) => tx({ id: `m${i}` }))

function props(over: Partial<TransactionListProps> = {}): TransactionListProps {
  return {
    transactions: [tx({ id: 'a' }), pending('b')],
    loading: false,
    error: false,
    onRetry: vi.fn(),
    role: 'ADMIN',
    rates: undefined,
    currentUserId: 'me',
    search: {},
    onSearchChange: vi.fn<(next: FinanceSearch) => void>(),
    onDetail: vi.fn(),
    ...over,
  }
}

function setup(over: Partial<TransactionListProps> = {}) {
  const p = props(over)
  const view = render(
    <I18nTestProvider>
      <TransactionList {...p} />
    </I18nTestProvider>,
  )
  const rerender = (next: Partial<TransactionListProps>) =>
    view.rerender(
      <I18nTestProvider>
        <TransactionList {...p} {...next} />
      </I18nTestProvider>,
    )
  return { ...p, rerender, onSearchChange: p.onSearchChange as ReturnType<typeof vi.fn> }
}

const rows = () => screen.queryAllByTestId('finance-list-row')
const rowName = (i = 0) =>
  within(within(rows()[i]!).getAllByRole('button')[0]!).getByText(
    (_text, el) => el?.className === 'sr-only',
  ).textContent
const searchBox = () =>
  screen.getByRole('searchbox', { name: 'Пошук транзакцій' }) as HTMLInputElement
const preset = () => screen.queryByRole('button', { name: /^Очікує валідації: / })

class FakeIO {
  static all: FakeIO[] = []
  observe = vi.fn()
  disconnect = vi.fn()
  constructor(readonly cb: (e: { isIntersecting: boolean }[]) => void) {
    FakeIO.all.push(this)
  }
}
const withIO = () => {
  FakeIO.all = []
  vi.stubGlobal('IntersectionObserver', FakeIO)
}

describe('swipeTilesFor', () => {
  const item = (key: string, kind: RowActionItem['kind'], extra: Partial<RowActionItem> = {}) =>
    ({ key, label: key, run: vi.fn(), kind, icon: Wallet, testId: key, ...extra }) as RowActionItem
  it('the first primary, then edit, then delete, with their tones; nothing else', () => {
    const tiles = swipeTilesFor([
      item('part', 'secondary'),
      item('validate', 'primary'),
      item('confirm', 'primary'),
      item('receipt', 'tool'),
      item('edit', 'tool', { icon: Pencil }),
      item('delete', 'destructive', { icon: Trash2, disabledReason: 'held' }),
    ])
    expect(tiles.map((t) => [t.key, t.tone, t.disabledReason])).toEqual([
      ['validate', 'primary', undefined],
      ['edit', 'edit', undefined],
      ['delete', 'del', 'held'],
    ])
    expect(tiles.every((t) => typeof t.run === 'function')).toBe(true)
  })
  it('no primary: only the row tools', () => {
    expect(swipeTilesFor([item('part', 'secondary')])).toEqual([])
  })
})

describe('TransactionList search box (debounced)', () => {
  it('starts from the URL query, or empty', () => {
    setup({ search: { q: 'abc' } })
    expect(searchBox().value).toBe('abc')
  })

  it('starts empty without a query and sends nothing on its own', async () => {
    const { onSearchChange } = setup()
    expect(searchBox().value).toBe('')
    await new Promise((r) => setTimeout(r, 300))
    expect(onSearchChange).not.toHaveBeenCalled()
  })

  it('typing sends one trimmed query after the pause', async () => {
    const { onSearchChange } = setup()
    fireEvent.change(searchBox(), { target: { value: 'a' } })
    fireEvent.change(searchBox(), { target: { value: ' ab ' } })
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ q: 'ab' }))
    await new Promise((r) => setTimeout(r, 300))
    expect(onSearchChange).toHaveBeenCalledTimes(1)
  })

  it('clearing the box removes the query', async () => {
    const { onSearchChange } = setup({ search: { q: 'abc' } })
    fireEvent.change(searchBox(), { target: { value: '' } })
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({}))
  })

  it('the clear button empties the box', async () => {
    setup({ search: { q: 'abc' } })
    // The field's own button comes first; the empty state below it has one of the same name.
    fireEvent.click(screen.getAllByRole('button', { name: 'Очистити пошук' })[0]!)
    expect(searchBox().value).toBe('')
  })

  it('a new URL query replaces the text; the same query keeps the typed spacing', async () => {
    const { onSearchChange, rerender } = setup()
    rerender({ search: { q: 'new' } })
    expect(searchBox().value).toBe('new')
    fireEvent.change(searchBox(), { target: { value: 'abc ' } })
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ q: 'abc' }))
    rerender({ search: { q: 'abc' } })
    expect(searchBox().value).toBe('abc ')
    await new Promise((r) => setTimeout(r, 300))
    expect(onSearchChange).toHaveBeenCalledTimes(1)
  })

  it('has its placeholder', () => {
    setup()
    expect(searchBox()).toHaveAttribute('placeholder', 'Пошук транзакцій')
  })
})

describe('TransactionList batches (R3-07)', () => {
  it('a page that began inside a later batch lists up to its row', () => {
    const transactions = many(60)
    const { rerender } = setup({ transactions })
    const ids = () => rows().map((el) => el.dataset['txId'])
    const first = transactions.find((tx) => !ids().includes(tx.id))!
    rerender({ transactions, firstId: first.id })
    expect(ids()).toHaveLength(51)
    expect(ids().at(-1)).toBe(first.id)
    rerender({ transactions, firstId: 'of-another-filter' })
    expect(ids()).toHaveLength(50)
  })

  it('shows the first 50 rows of 60 and no end line, without an observer in the browser', () => {
    setup({ transactions: many(60) })
    expect(rows()).toHaveLength(50)
    expect(screen.queryByText('Більше транзакцій немає')).toBeNull()
  })

  it('the observer adds a batch when any entry intersects, and stops at the end', () => {
    withIO()
    const { rerender } = setup({ transactions: many(120) })
    const first = FakeIO.all.at(-1)!
    expect(first.observe).toHaveBeenCalled()
    act(() => first.cb([{ isIntersecting: false }, { isIntersecting: true }]))
    expect(rows()).toHaveLength(100)
    expect(first.disconnect).toHaveBeenCalled()
    act(() => FakeIO.all.at(-1)!.cb([{ isIntersecting: true }]))
    expect(rows()).toHaveLength(120)
    const last = FakeIO.all.at(-1)!
    expect(last.disconnect).toHaveBeenCalled()
    expect(screen.getByText('Більше транзакцій немає')).toBeInTheDocument()
    // A new search starts again at the first batch.
    rerender({ transactions: many(120), search: { sort: 'amount' } })
    expect(rows()).toHaveLength(50)
  })

  it('no observer for a list that fits one batch', () => {
    withIO()
    setup({ transactions: many(10) })
    expect(FakeIO.all).toHaveLength(0)
  })

  it('a non-intersecting entry adds nothing', () => {
    withIO()
    setup({ transactions: many(60) })
    act(() => FakeIO.all.at(-1)!.cb([{ isIntersecting: false }]))
    expect(rows()).toHaveLength(50)
  })
})

describe('TransactionList chips and buttons', () => {
  const chips = () => screen.queryAllByRole('button', { name: /^Прибрати фільтр/ })

  it('no filter: the filters button is «Фільтри» with no badge', () => {
    setup()
    expect(chips()).toHaveLength(0)
    const btn = screen.getByRole('button', { name: 'Фільтри' })
    expect(btn.textContent).toBe('')
    expect(btn).toHaveClass('size-11')
  })

  it('one filter: the badge shows 1, the button opens the sheet', () => {
    setup({ search: { type: 'EXPENSE' } })
    const btn = screen.getByRole('button', { name: 'Фільтри, активних: 1' })
    expect(btn).toHaveTextContent('1')
    fireEvent.click(btn)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it.each<[FinanceSearch, string, FinanceSearch]>([
    [{ queue: 'validate' }, 'Прибрати фільтр: Можна валідувати', {}],
    [{ type: 'EXPENSE' }, 'Прибрати фільтр: Тип: Витрата', {}],
    [{ month: '2026-11' }, `Прибрати фільтр: ${formatMonthLabel('2026-11', 'uk')}`, {}],
    [{ deleted: '1' }, 'Прибрати фільтр: З видаленими', {}],
  ])('a single filter %j draws one chip that removes it', (search, name, after) => {
    const { onSearchChange } = setup({ search })
    expect(chips()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(onSearchChange).toHaveBeenCalledWith(after)
  })

  it('the preset is ADMIN-only', () => {
    setup({ role: 'SENIOR' })
    expect(preset()).toBeNull()
  })

  it('the preset hides under a filter, while loading, and when the queue is empty', () => {
    setup({ search: { type: 'SENIOR_INCOME' } })
    expect(preset()).toBeNull()
  })

  it('the preset hides while loading', () => {
    setup({ loading: true })
    expect(preset()).toBeNull()
  })

  it('the preset hides when no row can be validated', () => {
    setup({ transactions: [tx({ id: 'a' })] })
    expect(preset()).toBeNull()
  })

  it('the preset stays over cached rows when a refetch failed', () => {
    setup({ error: true })
    expect(preset()).not.toBeNull()
  })

  it('the queue count follows new rows', () => {
    const { rerender } = setup()
    rerender({ transactions: [pending('x'), pending('y')] })
    expect(screen.getByRole('button', { name: 'Очікує валідації: 2' })).toBeInTheDocument()
  })

  it('a queue search lists only the rows ADMIN can validate', () => {
    setup({ search: { queue: 'validate' } })
    expect(rows()).toHaveLength(1)
  })
})

describe('TransactionList match line', () => {
  it('no narrowing: no match line', () => {
    setup()
    expect(screen.queryByText(/^Показано /)).toBeNull()
  })

  it('a search over nothing loaded still reads «Показано 0 з 0»', () => {
    setup({ transactions: [], search: { q: 'x' } })
    expect(screen.getByText('Показано 0 з 0')).toBeInTheDocument()
  })

  it('while the rows load the match line has its place and no words', () => {
    setup({ transactions: [], loading: true, search: { q: 'x' } })
    expect(screen.getAllByRole('status')[0]!.textContent).toBe('\u00a0')
  })

  it('no match line on the full-page error', () => {
    setup({ transactions: [], error: true, search: { q: 'x' } })
    expect(screen.queryByText(/^Показано /)).toBeNull()
  })
})

describe('TransactionList sort menu', () => {
  it('names the menu, marks the current order, and sends the picked one', async () => {
    const user = userEvent.setup()
    const { onSearchChange } = setup()
    const trigger = screen.getByRole('button', { name: 'Сортування' })
    // eslint-disable-next-line testing-library/no-node-access -- the lucide icon class is the only cue of the order direction
    expect(trigger.querySelector('.lucide-arrow-down')).not.toBeNull()
    await user.click(trigger)
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((i) => [i.textContent, i.getAttribute('aria-checked')])).toEqual([
      ['Спочатку нові', 'true'],
      ['Спочатку старі', 'false'],
      ['Спочатку більші', 'false'],
      ['Спочатку менші', 'false'],
    ])
    await user.click(items[3]!)
    expect(onSearchChange).toHaveBeenCalledWith({ sort: 'amount', dir: 'asc' })
  })

  it('an ascending amount order shows the up arrow, its item checked, and no day groups', async () => {
    const user = userEvent.setup()
    setup({ search: { sort: 'amount', dir: 'asc' } })
    const trigger = screen.getByRole('button', { name: 'Сортування' })
    // eslint-disable-next-line testing-library/no-node-access -- the lucide icon class is the only cue of the order direction
    expect(trigger.querySelector('.lucide-arrow-up')).not.toBeNull()
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0)
    await user.click(trigger)
    expect(screen.getByRole('menuitemradio', { name: 'Спочатку менші' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })
})

describe('TransactionList rows', () => {
  it('a deleted paid row: «Видалено» pill, muted, no positive ink', () => {
    setup({
      transactions: [tx({ id: 'd', type: 'SENIOR_INCOME', deletedAt: '2026-12-01T10:00:00.000Z' })],
    })
    expect(within(rows()[0]!).getByText('Видалено')).toBeInTheDocument()
    expect(rows()[0]).toHaveClass('[&_[data-slot=list-row]]:text-muted-foreground')
    expect(within(rows()[0]!).getByText(/^\+/)).not.toHaveClass('text-emerald-400')
  })

  it('a live row is not muted', () => {
    setup({ transactions: [tx({ id: 'a' })] })
    expect(rows()[0]).not.toHaveClass('[&_[data-slot=list-row]]:text-muted-foreground')
  })

  it('a paid row with a receipt: the clip, and no status pill', () => {
    setup({ transactions: [tx({ id: 'r', receiptDocumentId: 'doc' })] })
    expect(within(rows()[0]!).getByLabelText('Чек прикріплено')).toBeInTheDocument()
    expect(within(rows()[0]!).queryByTestId(/^tx-status-badge-/)).toBeNull()
  })

  it('an external receipt link is a receipt too', () => {
    setup({ transactions: [tx({ id: 'r', receiptExternalUrl: 'https://x' })] })
    expect(within(rows()[0]!).getByLabelText('Чек прикріплено')).toBeInTheDocument()
  })

  it('a paid row without receipt or write has no trailing slot', () => {
    setup({ transactions: [tx({ id: 'p' })] })
    // eslint-disable-next-line testing-library/no-node-access -- the trailing slot has no role or text to query by
    expect(rows()[0]!.querySelector('[class*="grid-area:trail"]')).toBeNull()
  })

  it('a pending row without receipt has no clip', () => {
    setup({ transactions: [pending('b')] })
    expect(within(rows()[0]!).queryByLabelText('Чек прикріплено')).toBeNull()
  })

  it('the company account is named, and a sender label beats the project', () => {
    setup({
      transactions: [
        tx({
          id: 'c',
          senderLabel: COMPANY_ACCOUNT_LABEL,
          receiverLabel: 'Хостинг',
          projectName: 'Альфа',
        }),
      ],
    })
    expect(rowName()).toContain(', Рахунок компанії, Хостинг, ')
  })

  it('a row with one side names it alone, with no dangling «до»', () => {
    setup({
      transactions: [tx({ id: 'o', receiverLabel: null, projectName: null, senderName: 'Віра' })],
    })
    expect(rowName()).not.toContain(' до')
    expect(rowName()).not.toMatch(/, ,|^, /)
  })

  it('a converted amount reads «приблизно» with one space', () => {
    setup({
      transactions: [tx({ id: 'u', currency: 'UAH', amount: '400' })],
      rates: { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-12-01' },
    })
    expect(rowName()).toMatch(/, приблизно −\S/)
    expect(rowName()).not.toContain('≈')
  })

  it('an unknown write reads «Результат невідомий» in the name', async () => {
    const row = pending('w')
    await trackRowWrite(row, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    setup({ transactions: [row] })
    expect(rowName()).toMatch(/, Результат невідомий$/)
  })

  it('an income amount takes the positive ink; an expense does not', () => {
    setup()
    const amount = (i: number) => within(rows()[i]!).getByText(/^[−+]/)
    expect(amount(1)).toHaveClass('text-emerald-400')
    expect(amount(0)).not.toHaveClass('text-emerald-400')
  })

  it('shows the project', () => {
    setup({ transactions: [tx({ id: 'a', projectName: 'Бета' })] })
    expect(within(rows()[0]!).getByText('Бета')).toBeInTheDocument()
  })

  it('only the selected row is current', () => {
    setup({ selectedId: 'b' })
    expect(within(rows()[0]!).getAllByRole('button')[0]).not.toHaveAttribute('aria-current')
    expect(within(rows()[1]!).getAllByRole('button')[0]).toHaveAttribute('aria-current', 'true')
  })
})

describe('TransactionList states (edges)', () => {
  it('a browser without IntersectionObserver still shows the first batch', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    setup({ transactions: many(60) })
    expect(rows()).toHaveLength(50)
  })

  it('a day of another year carries the year', () => {
    setup({ transactions: [tx({ id: 'y', txDate: '2024-03-05T00:00:00.000Z' })] })
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('2024')
  })

  it('a row with no parties at all starts its name with the type', () => {
    setup({ transactions: [tx({ id: 'n', receiverLabel: null, projectName: null })] })
    expect(rowName()).toMatch(/^Витрата, /)
  })

  it('a deleted row is named «Видалено»', () => {
    setup({ transactions: [tx({ id: 'd', deletedAt: '2026-12-01T10:00:00.000Z' })] })
    expect(rowName()).toMatch(/, Видалено$/)
  })

  it('loading shows six skeleton rows', () => {
    setup({ loading: true, transactions: [] })
    expect(
      within(screen.getByRole('status', { name: 'Завантаження транзакцій' })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(6)
  })

  it('loading by day keeps the place of the first day header; by amount there is none', () => {
    const { rerender } = setup({ loading: true, transactions: [], search: {} })
    expect(screen.getByTestId('finance-list-skeleton-day')).toBeInTheDocument()
    rerender({ loading: true, transactions: [], search: { sort: 'amount' } })
    expect(screen.queryByTestId('finance-list-skeleton-day')).not.toBeInTheDocument()
  })

  it('M14: the search field is pinned, and the day headers stop under it', () => {
    setup()
    const pinned = screen.getByTestId('finance-list-search')
    expect(pinned).toHaveClass('sticky', 'top-0', 'bg-background')
    expect(within(pinned).getByRole('searchbox')).toBeInTheDocument()
    // The filters scroll away: only the field is pinned.
    expect(within(pinned).queryByRole('button', { name: 'Фільтри' })).not.toBeInTheDocument()
    expect(screen.getByTestId('finance-list')).toHaveClass('[--section-top:64px]')
  })

  it('filtered to nothing explains what to do', () => {
    setup({ search: { q: 'zzz' } })
    expect(screen.getByText('Змініть або очистіть пошук.')).toBeInTheDocument()
  })

  it('offline with rows but no stamp keeps the rows', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    setup()
    expect(rows()).toHaveLength(2)
  })

  it('a failed refetch names the age of the cached rows', () => {
    const at = new Date().setHours(9, 41, 0, 0)
    setup({ error: true, updatedAt: at })
    expect(screen.getByRole('alert')).toHaveTextContent('09:41')
  })
})

describe('TransactionList — rows main added (#1639, company account removal)', () => {
  it('an admin-period row carries the badge, also in its accessible name', () => {
    setup({ transactions: [tx({ id: 'old', adminPeriod: true }), tx({ id: 'new' })] })
    expect(within(rows()[0]!).getByTestId('tx-admin-period-badge')).toBeInTheDocument()
    expect(rowName(0)).toContain('Попередній період')
    expect(within(rows()[1]!).queryByTestId('tx-admin-period-badge')).toBeNull()
    // No empty place is kept for marks a row does not have.
    expect(within(rows()[1]!).queryByTestId('tx-row-marks')).toBeNull()
    expect(rowName(1)).not.toContain('Попередній період')
  })
  it('a confirmed payout reads its method, never the raw marker', () => {
    setup({
      transactions: [
        tx({
          type: 'PAYOUT_CONFIRMED',
          senderLabel: 'PAYOUT_METHOD:CASH',
          receiverLabel: null,
          receiverId: 'adm',
          receiverName: 'Віктор',
        }),
      ],
    })
    expect(rowName()).toContain('Виплата готівкою')
    expect(rowName()).not.toContain('PAYOUT_METHOD')
  })
})

describe('TransactionList — the spoken parties are the ones `FromTo` shows (SOL-RB-M-2)', () => {
  const booked = {
    senderId: 'adm',
    senderName: 'Адмін Один',
    receiverId: 'mgr',
    receiverName: 'Марія',
    receiverLabel: null,
  }

  it('a manager payout is from the company, not from the admin who booked it', () => {
    setup({ transactions: [tx({ type: 'MANAGER_PAYOUT', ...booked })] })
    expect(rowName()).toContain(', CheekyCheeseIT, отримувач: Марія, ')
    expect(rowName()).not.toContain('Адмін Один')
  })

  it.each(transactionTypeSchema.options)('%s: one pair for the eye and the ear', (type) => {
    const row = tx({ type, ...booked, senderLabel: 'Підпис', receiverLabel: 'Мета' })
    setup({ transactions: [row] })
    const { container } = render(
      <I18nTestProvider>
        <FromTo tx={row} />
      </I18nTestProvider>,
    )
    const shown = within(container)
      .queryAllByTitle(/./)
      .map((n) => n.textContent)
    const [title, ...rest] = rowName()!.split(', ')
    // The kinds no flow books show a dash; the person they name is still spoken.
    const [from, to = 'Марія'] = shown
    // A person gets a label, so the name needs no inflection; a purpose or a project gets none.
    const recipient = to === 'Марія' ? `отримувач: ${to}` : to
    // The sender is not read again when the title is the sender.
    const spoken = from && from !== title ? [from, recipient] : [recipient]
    expect(rest.slice(0, spoken.length)).toEqual(spoken)
  })

  it('a project the parties do not name is still spoken, once', () => {
    setup({
      transactions: [
        tx({ id: 'p1', receiverLabel: 'Хостинг', projectName: 'Альфа' }),
        tx({ id: 'p2', type: 'ADMIN_INCOME', receiverName: 'Віктор', projectName: 'Альфа' }),
      ],
    })
    expect(rowName(0)).toMatch(/^Хостинг, Хостинг, Витрата, Альфа, /)
    expect(rowName(1)!.split('Альфа')).toHaveLength(2)
    // Title, parties, type, then the figure at once: no empty slot where the project would be.
    expect(rowName(1)!.split(', ')[4]).toContain('100')
  })

  it('a MANAGER hears only what his masked row shows, and both parties on an admin-period row', () => {
    const payee = { type: 'SALARY', receiverLabel: null, receiverName: 'Іван' } as const
    setup({
      role: 'MANAGER',
      transactions: [tx({ id: 'm1', ...payee }), tx({ id: 'm2', ...payee, adminPeriod: true })],
    })
    expect(rowName(0)).not.toContain('CheekyCheeseIT')
    expect(rowName(0)).toMatch(/^Іван, отримувач: Іван, [^,]+, Альфа, /)
    expect(rowName(1)).toContain(', CheekyCheeseIT, отримувач: Іван, ')
  })
})
