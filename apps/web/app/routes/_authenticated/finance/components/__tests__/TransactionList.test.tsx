/** Phone / tablet list (§3.1, §3.2): day groups, chip row, match line and the §4 states. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { FinanceSearch } from '../../finance-search'
import { TransactionList, type TransactionListProps } from '../TransactionList'
import { resetRowWrites, trackRowWrite } from '../../row-writes'
import type { RowActionHandlers } from '../RowActionButtons'

beforeAll(async () => {
  await loadCatalog('uk')
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'))
})
afterEach(() => vi.useRealTimers())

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
    txDate: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T09:00:00.000Z',
    ...over,
  } as TransactionDto
}

const ROWS = [
  tx({ id: 'a', receiverLabel: 'Оренда офісу', amount: '1200' }),
  tx({
    id: 'b',
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    senderLabel: 'Клієнт',
    receiverLabel: null,
    receiverName: 'Олег Демо',
    amount: '4800',
    txDate: '2026-11-30T00:00:00.000Z',
  }),
  tx({ id: 'c', receiverLabel: 'Хостинг', txDate: '2026-11-15T00:00:00.000Z' }),
]

function setup(over: Partial<TransactionListProps> = {}) {
  const onSearchChange = vi.fn<(next: FinanceSearch) => void>()
  const onDetail = vi.fn()
  const onRetry = vi.fn()
  const props: TransactionListProps = {
    transactions: ROWS,
    loading: false,
    error: false,
    onRetry,
    role: 'ADMIN',
    rates: undefined,
    currentUserId: 'me',
    search: {},
    onSearchChange,
    onDetail,
    ...over,
  }
  render(
    <I18nTestProvider>
      <TransactionList {...props} />
    </I18nTestProvider>,
  )
  return { onSearchChange, onDetail, onRetry }
}

describe('TransactionList — rows and day groups', () => {
  it('groups by Kyiv day: today, yesterday, then the date', () => {
    setup()
    const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(heads).toEqual(['Сьогодні', 'Вчора', '15 листопада'])
  })

  it('signs the amount by the viewer side: ADMIN expense «−», income «+»', () => {
    setup()
    const rows = screen.getAllByTestId('finance-list-row')
    expect(rows[0]?.textContent).toContain('−1')
    expect(rows[1]?.textContent).toContain('+4')
  })

  it('a pending row shows its status pill; a paid row shows none', () => {
    setup()
    const rows = screen.getAllByTestId('finance-list-row')
    expect(within(rows[1]!).getByText('Очікує валідації')).toBeTruthy()
    expect(within(rows[0]!).queryByText('Оплачено')).toBeNull()
  })

  it('tapping a row opens its detail', () => {
    const { onDetail } = setup()
    fireEvent.click(within(screen.getAllByTestId('finance-list-row')[1]!).getByRole('button'))
    expect(onDetail).toHaveBeenCalledWith(ROWS[1])
  })

  it('ends with «Більше транзакцій немає» when every row is shown', () => {
    setup()
    expect(screen.getByText('Більше транзакцій немає')).toBeTruthy()
  })
})

describe('TransactionList — chip row', () => {
  it('ADMIN with no filter: the preset chip counts the validate queue and sets it', () => {
    const { onSearchChange } = setup()
    // WCAG 2.5.3: the name starts with the visible label.
    const preset = screen.getByRole('button', { name: /^Очікує валідації: 1$/ })
    fireEvent.click(preset)
    expect(onSearchChange).toHaveBeenCalledWith({ queue: 'validate' })
  })

  it('another role sees no preset chip', () => {
    setup({ role: 'SENIOR' })
    expect(screen.queryByRole('button', { name: /можна валідувати/ })).toBeNull()
  })

  it('an active filter replaces the preset with a whole-chip remove button', () => {
    const { onSearchChange } = setup({ search: { status: 'PENDING' } })
    expect(screen.queryByRole('button', { name: /Показати транзакції/ })).toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: 'Прибрати фільтр: Статус: Очікує валідації або оплати' }),
    )
    expect(onSearchChange).toHaveBeenCalledWith({})
  })

  it('the filters button names the active count', () => {
    setup({ search: { status: 'PENDING', type: 'SENIOR_INCOME' } })
    expect(screen.getByRole('button', { name: 'Фільтри, активних: 2' })).toBeTruthy()
  })

  it('a narrowing search shows the match line (all matches of all rows)', () => {
    setup({ search: { q: 'хост' } })
    expect(screen.getByRole('status').textContent).toBe('Показано 1 з 3')
  })
})

describe('TransactionList — states', () => {
  it('loading: skeleton rows and a loading status, search still there', () => {
    setup({ loading: true, transactions: [] })
    expect(screen.getByRole('status', { name: 'Завантаження транзакцій' })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'Пошук транзакцій' })).toBeTruthy()
  })

  it('error with no data: message and retry', () => {
    const { onRetry } = setup({ error: true, transactions: [] })
    expect(screen.getByText('Не вдалося завантажити транзакції')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('empty: «Транзакцій ще немає»', () => {
    setup({ transactions: [] })
    expect(screen.getByText('Транзакцій ще немає')).toBeTruthy()
  })

  it('filtered to nothing: «Нічого не знайдено» and reset clears filters and search', () => {
    const { onSearchChange } = setup({ search: { q: 'zzz', status: 'REJECTED' } })
    expect(screen.getByText('Нічого не знайдено')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
    expect(onSearchChange).toHaveBeenCalledWith({})
  })
})

describe('TransactionList — swipe tiles (§6.2, OP-19)', () => {
  function handlers(): RowActionHandlers {
    return {
      onValidate: vi.fn(),
      onEdit: vi.fn(),
      onAdminEdit: vi.fn(),
      onDelete: vi.fn(),
      onPaySalary: vi.fn(),
      onAddSalaryPart: vi.fn(),
      onSettleSeniorPayout: vi.fn(),
      onOpenPayoutDetail: vi.fn(),
      onConfirmPayout: vi.fn(),
    }
  }

  it('ADMIN: a pending income swipes to its primary, then the row edit / delete gates', () => {
    const h = handlers()
    setup({ actionHandlers: h })
    const row = screen.getAllByTestId('finance-list-row')[1]!
    const keys = within(row)
      .getAllByTestId(/^swipe-tile-/)
      .map((el) => el.getAttribute('data-testid'))
    expect(keys[0]).toBe('swipe-tile-validate')
    fireEvent.click(within(row).getByTestId('swipe-tile-validate'))
    expect(h.onValidate).toHaveBeenCalledWith(ROWS[1])
  })

  it('every tile is a detail action too: the tiles come only from the wired handlers', () => {
    setup()
    expect(screen.queryByTestId('swipe-row')).not.toBeInTheDocument()
  })

  it('HR rows have no action, so they do not swipe', () => {
    setup({ role: 'HR', actionHandlers: handlers() })
    expect(screen.queryByTestId('swipe-row')).not.toBeInTheDocument()
  })
})

describe('TransactionList — offline (§9.3)', () => {
  afterEach(() => vi.restoreAllMocks())
  const offline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

  it('with cached rows: rows stay, the stamped offline notice replaces the refetch alert', () => {
    offline()
    setup({ error: true, updatedAt: Date.parse('2026-12-01T09:32:00.000Z') })
    expect(screen.getAllByTestId('finance-list-row')).toHaveLength(ROWS.length)
    expect(screen.getByTestId('finance-offline-notice')).toHaveTextContent(
      /^Немає з’єднання\. Показано дані станом на .+; збереження не пройде, введене залишиться у формі\.$/,
    )
    expect(screen.queryByTestId('finance-refetch-failed')).not.toBeInTheDocument()
  })

  it('cold offline: nothing cached, its own state instead of the skeleton or the error', () => {
    offline()
    const { onRetry } = setup({ transactions: [], loading: true })
    expect(screen.getByTestId('finance-offline-cold')).toHaveTextContent('Немає з’єднання')
    expect(screen.queryByText('Не вдалося завантажити транзакції')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('online with nothing cached keeps the skeleton', () => {
    setup({ transactions: [], loading: true })
    expect(screen.queryByTestId('finance-offline-cold')).not.toBeInTheDocument()
  })
})

describe('TransactionList — refetch failed with cached rows (§9.3)', () => {
  it('keeps every row and adds one alert with the data stamp and «Повторити»', () => {
    const { onRetry } = setup({ error: true, updatedAt: Date.parse('2026-12-01T09:32:00.000Z') })
    expect(screen.getAllByTestId('finance-list-row')).toHaveLength(ROWS.length)
    const alert = screen.getByTestId('finance-refetch-failed')
    expect(alert).toHaveAttribute('role', 'alert')
    // §8 `{time}`: «14:32» today, «01.12, 14:32» on another day.
    expect(alert).toHaveTextContent(
      /^Не вдалося оновити\. Показано дані станом на (\d{2}\.\d{2}, )?\d{2}:\d{2}\./,
    )
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('no notice without an error, and the full-page error without cached rows', () => {
    setup({ updatedAt: Date.parse('2026-12-01T09:32:00.000Z') })
    expect(screen.queryByTestId('finance-refetch-failed')).not.toBeInTheDocument()
  })

  it('without cached rows the full-page error shows instead', () => {
    setup({ error: true, transactions: [] })
    expect(screen.queryByTestId('finance-refetch-failed')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Не вдалося завантажити транзакції')
  })
})

describe('TransactionList — row write marker on a paid row (SOL3-M-7)', () => {
  beforeEach(() => resetRowWrites())
  afterEach(() => resetRowWrites())

  it('a PAID row without a receipt still shows «Зберігається» while its delete runs', () => {
    const paid = tx({
      id: 'paid-1',
      status: 'PAID',
      receiptDocumentId: null,
      receiptExternalUrl: null,
    })
    void trackRowWrite(paid, () => new Promise(() => undefined))
    setup({ transactions: [paid] })
    expect(screen.getByTestId('tx-row-write-pending-paid-1')).toHaveTextContent(/^Зберігається$/)
  })

  it('without a write a PAID row without a receipt keeps an empty status slot', () => {
    const paid = tx({
      id: 'paid-2',
      status: 'PAID',
      receiptDocumentId: null,
      receiptExternalUrl: null,
    })
    setup({ transactions: [paid] })
    expect(screen.queryByTestId('tx-row-write-pending-paid-2')).not.toBeInTheDocument()
    expect(screen.queryByTestId(/^tx-status-badge-/)).not.toBeInTheDocument()
  })
})

describe('TransactionList — a cached empty result (SOL3-L-2)', () => {
  afterEach(() => vi.restoreAllMocks())
  it('a failed refetch over an empty cached list: the stamped alert, not the full error', () => {
    setup({ error: true, transactions: [], updatedAt: Date.parse('2026-12-05T09:32:00.000Z') })
    expect(screen.getByTestId('finance-refetch-failed')).toBeInTheDocument()
    expect(screen.queryByText('Не вдалося завантажити транзакції')).not.toBeInTheDocument()
  })
  it('offline over an empty cached list: the offline notice, not the cold state', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    setup({ transactions: [], updatedAt: Date.parse('2026-12-05T09:32:00.000Z') })
    expect(screen.getByTestId('finance-offline-notice')).toBeInTheDocument()
    expect(screen.queryByTestId('finance-offline-cold')).not.toBeInTheDocument()
  })
})

describe('TransactionList — row name (§7 Structure)', () => {
  beforeEach(() => resetRowWrites())

  it('reads title, sender, recipient, type, amount, status, also for a PAID row (OP-7)', () => {
    const paid = tx({
      id: 'name-1',
      type: 'EXPENSE',
      status: 'PAID',
      senderName: 'Північ',
      receiverLabel: 'Хостинг',
      receiptDocumentId: null,
      receiptExternalUrl: null,
    })
    setup({ transactions: [paid] })
    const row = within(screen.getByTestId('finance-list-row')).getAllByRole('button')[0]!
    expect(row).toHaveAccessibleName(/^.+, Північ, Хостинг, Витрата, .+, Оплачено$/)
    // The name is text, and what is drawn is not read a second time (axe: label-content-name-mismatch).
    expect(row).not.toHaveAttribute('aria-label')
  })

  it('the write marker replaces the status in the name', () => {
    const row1 = tx({ id: 'name-2', status: 'PENDING', type: 'EXPENSE' })
    void trackRowWrite(row1, () => new Promise(() => undefined))
    setup({ transactions: [row1] })
    const row = within(screen.getByTestId('finance-list-row')).getAllByRole('button')[0]!
    expect(row).toHaveAccessibleName(/, Зберігається$/)
  })

  it('an action without an answer ends the name with that alone', async () => {
    const row1 = tx({ id: 'name-3', status: 'PENDING', type: 'EXPENSE' })
    await trackRowWrite(row1, () =>
      Promise.reject(Object.assign(new Error('x'), { response: { status: 504 } })),
    ).catch(() => undefined)
    setup({ transactions: [row1] })
    const row = within(screen.getByTestId('finance-list-row')).getAllByRole('button')[0]!
    expect(row).toHaveAccessibleName(/[^,], Результат невідомий$/)
  })
})

/** A row as `mapTxForManager` returns it: only money, status, project and dates survive. */
function managerRow(over: Partial<TransactionDto>): TransactionDto {
  return tx({
    senderId: null,
    receiverId: null,
    senderName: null,
    receiverName: null,
    senderLabel: null,
    receiverLabel: null,
    createdBy: null,
    notes: null,
    payoutRequestId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  })
}

// A row with no action of §1.2 offers none; SR-M-2 / SR-L-2: unsigned amount, never a blank title.
describe('TransactionList — MANAGER (rows stripped by the API)', () => {
  const rows = [
    managerRow({ id: 'm-1', type: 'SENIOR_INCOME', status: 'PENDING', receiverLabel: null }),
    managerRow({ id: 'm-2', type: 'SALARY', status: 'PENDING', receiverLabel: null }),
    managerRow({ id: 'm-3', type: 'MANAGER_PAYOUT', amount: '300', projectName: null }),
  ]
  const all = (): RowActionHandlers => ({
    onValidate: vi.fn(),
    onEdit: vi.fn(),
    onAdminEdit: vi.fn(),
    onDelete: vi.fn(),
    onPaySalary: vi.fn(),
    onAddSalaryPart: vi.fn(),
    onSettleSeniorPayout: vi.fn(),
    onOpenPayoutDetail: vi.fn(),
    onConfirmPayout: vi.fn(),
    onInitiatePayout: vi.fn(),
    onAttachReceipt: vi.fn(),
    onRestore: vi.fn(),
  })

  it('no swipe tile, one button per row (open the detail), no create control', () => {
    const h = all()
    const { onDetail } = setup({ transactions: rows, role: 'MANAGER', actionHandlers: h })
    expect(screen.queryByTestId('swipe-row')).not.toBeInTheDocument()
    expect(screen.queryByTestId(/^swipe-tile-/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Нова транзакція/ })).not.toBeInTheDocument()
    const items = screen.getAllByTestId('finance-list-row')
    expect(items).toHaveLength(3)
    for (const item of items) {
      const buttons = within(item).getAllByRole('button')
      expect(buttons).toHaveLength(1)
      fireEvent.click(buttons[0]!)
    }
    expect(onDetail).toHaveBeenCalledTimes(3)
    for (const fn of Object.values(h)) expect(fn).not.toHaveBeenCalled()
  })

  it('the amount is unsigned and the title is never blank', () => {
    setup({
      transactions: rows,
      role: 'MANAGER',
      currentUserId: 'mgr-1',
      currentUserName: 'Марія',
    })
    const items = screen.getAllByTestId('finance-list-row')
    for (const item of items) expect(item.textContent).not.toMatch(/[+−]/)
    expect(items[2]?.textContent).toContain('300')
    // His own payout, the only ones the API returns him: titled by who pays, spoken with himself.
    expect(within(items[2]!).getByRole('button')).toHaveAccessibleName(
      /^CheekyCheeseIT, отримувач: Марія, Виплата менеджеру, /,
    )
    expect(within(items[2]!).getAllByText('CheekyCheeseIT')).toHaveLength(1)
    // A row with a project keeps it as the title: the project twice, the type once.
    expect(within(items[1]!).getAllByText('Альфа')).toHaveLength(2)
    expect(within(items[1]!).getAllByText('Зарплата')).toHaveLength(1)
  })
})

describe('a create on its way', () => {
  it('is a row that says so, waits, and offers no action', () => {
    const handlers = { onAdminEdit: vi.fn(), onDelete: vi.fn() } satisfies RowActionHandlers
    const { onDetail } = setup({
      transactions: [tx({ id: 'draft:d1' }), tx({ id: 'a' })],
      actionHandlers: handlers,
    })
    const [waiting, listed] = screen.getAllByTestId('finance-list-row')
    expect(waiting).toHaveAttribute('aria-busy', 'true')
    expect(waiting).toHaveAttribute('data-tx-id', 'draft:d1')
    expect(within(waiting!).getByText('Зберігаємо')).toBeInTheDocument()
    expect(listed).not.toHaveAttribute('aria-busy')
    expect(within(listed!).queryByText('Зберігаємо')).not.toBeInTheDocument()
    // The row itself is the only control; a row of the server also has its swipe actions.
    const [row, ...actions] = within(waiting!).getAllByRole('button')
    expect(actions).toEqual([])
    expect(row).toHaveAccessibleName(/, Зберігаємо$/)
    fireEvent.click(row!)
    expect(onDetail).toHaveBeenCalledWith(expect.objectContaining({ id: 'draft:d1' }))
  })
})

describe('TransactionList: row menus on a tablet', () => {
  it('shows a menu only when asked, and only on a row with something to do', () => {
    const actionHandlers = { onValidate: vi.fn() } as unknown as NonNullable<
      TransactionListProps['actionHandlers']
    >
    setup({ actionHandlers })
    expect(screen.queryByTestId('tx-row-menu-b')).toBeNull()
    cleanup()
    setup({ actionHandlers, hasRowMenus: true })
    expect(screen.getByTestId('tx-row-menu-b')).toBeInTheDocument()
    expect(screen.queryByTestId('tx-row-menu-a')).toBeNull()
    cleanup()
    setup({ hasRowMenus: true })
    expect(screen.queryByTestId('tx-row-menu-b')).toBeNull()
  })

  it('the loading rows keep the room of the menus only where menus will come', () => {
    const rooms = () =>
      within(screen.getByRole('status', { name: 'Завантаження транзакцій' })).queryAllByTestId(
        'finance-skeleton-menu',
      )
    setup({ loading: true, transactions: [], hasRowMenus: true })
    expect(rooms()).toHaveLength(6)
    cleanup()
    setup({ loading: true, transactions: [] })
    expect(rooms()).toHaveLength(0)
  })
})

describe('TransactionList: the names of the two buttons', () => {
  const filter = (name: string) => screen.getByRole('button', { name })
  const sort = () => screen.getByRole('button', { name: /^Сортування/ })

  it.each([
    [{}, 'Дата'],
    [{ sort: 'amount' }, 'Сума'],
    [{ sort: 'description' }, 'Опис'],
  ] as const)('alone in their row they say what they are: %o reads «%s»', (search, label) => {
    setup({ role: 'SENIOR', search })
    expect(filter('Фільтри')).toHaveTextContent('Фільтри')
    expect(sort()).toHaveAccessibleName(`Сортування: ${label}`)
    expect(sort()).toHaveTextContent(label)
  })

  it.each([
    ['a preset beside them', {}, false],
    ['a filter beside them', { role: 'SENIOR', search: { type: 'EXPENSE' } }, false],
    ['an ADMIN whose preset may still come', { loading: true, transactions: [] }, false],
    ['an ADMIN with nothing to validate', { transactions: [ROWS[0]!] }, true],
    ['another role while its list loads', { role: 'SENIOR', loading: true }, true],
  ] as const)('%s: %o, named: %s', (_, over, isNamed) => {
    setup(over as Partial<TransactionListProps>)
    expect(sort()).toHaveAccessibleName(isNamed ? 'Сортування: Дата' : 'Сортування')
    expect(sort().textContent).toBe(isNamed ? 'Дата' : '')
  })

  it('the preset shows its words, not only the count', () => {
    setup()
    expect(filter('Очікує валідації: 1')).toHaveTextContent(/^Очікує валідації1$/)
  })
})

describe('TransactionList: what comes later', () => {
  it('rows that arrive after the first ones are shown', () => {
    const props: TransactionListProps = {
      transactions: [ROWS[0]!],
      loading: false,
      error: false,
      onRetry: vi.fn(),
      role: 'ADMIN',
      rates: undefined,
      currentUserId: 'me',
      search: {},
      onSearchChange: vi.fn(),
      onDetail: vi.fn(),
    }
    const view = render(<TransactionList {...props} />, { wrapper: I18nTestProvider })
    expect(screen.getAllByTestId('finance-list-row')).toHaveLength(1)
    view.rerender(<TransactionList {...props} transactions={ROWS} />)
    expect(screen.getAllByTestId('finance-list-row')).toHaveLength(3)
  })

  it('missing rates are said over the rows only, with a retry of their own', () => {
    const onRetryRates = vi.fn()
    setup({ ratesFailed: true, onRetryRates })
    const notice = screen.getByTestId('finance-rates-unavailable')
    fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    expect(onRetryRates).toHaveBeenCalledOnce()
    cleanup()
    setup({ ratesFailed: true, loading: true, transactions: [] })
    expect(screen.queryByTestId('finance-rates-unavailable')).toBeNull()
  })
})
