/**
 * TransactionsTable — pins the filter / sort / empty-state behaviour that used
 * to live inline in `finance/index.tsx` (extracted verbatim, pure move).
 *
 * `DeskTable` is stubbed to bare rows and two sort buttons so the assertions are about the
 * table's own filtering, sorting and chrome; the rows have their own test (`DeskTable.test`).
 */
import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import {
  render as rtlRender,
  screen,
  within,
  fireEvent,
  act,
  waitFor,
  type RenderResult,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactElement } from 'react'
import type { FinanceSearch } from '../../finance-search'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeAll(async () => {
  await loadCatalog('uk')
  // Radix Select needs these pointer/scroll APIs, which jsdom does not provide.
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

afterEach(async () => {
  await loadCatalog('uk')
})

function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

const trackFeatureClick = vi.fn()
vi.mock('@/lib/telemetry', () => ({
  trackFeatureClick: (...args: unknown[]) => trackFeatureClick(...args),
}))

vi.mock('../DeskTable', () => ({
  DeskTable: ({
    rows,
    onOpen,
    onSort,
    currentUserId,
    loading,
  }: {
    loading?: boolean
    rows: TransactionDto[]
    onOpen: (tx: TransactionDto) => void
    onSort: (key: 'date' | 'amount') => void
    currentUserId: string | null | undefined
  }) => (
    <>
      {loading ? <div data-testid="desk-table-loading" /> : null}
      <button type="button" onClick={() => onSort('date')}>
        Дата
      </button>
      <button type="button" onClick={() => onSort('amount')}>
        Сума
      </button>
      <table>
        <tbody>
          {rows.map((tx) => (
            <tr
              key={tx.id}
              data-testid={`row-${tx.id}`}
              data-current-user={String(currentUserId ?? null)}
              onClick={() => onOpen(tx)}
            >
              <td>{tx.id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  ),
}))

import { TransactionsTable } from '../TransactionsTable'

function tx(overrides: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'tx-1',
    type: 'ADMIN_INCOME',
    status: 'VALIDATED',
    senderName: null,
    receiverName: null,
    senderLabel: null,
    receiverLabel: null,
    projectName: null,
    amount: '100',
    currency: 'USD',
    txDate: '2026-06-01T00:00:00.000Z',
    createdAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  } as unknown as TransactionDto
}

const noop = () => {}
const handlers = {
  onValidate: noop,
  onEdit: noop,
  onAdminEdit: noop,
  onDelete: noop,
  onPaySalary: noop,
  onAddSalaryPart: noop,
  onSettleSeniorPayout: noop,
  onOpenPayoutDetail: noop,
  onConfirmPayout: noop,
}

type TableProps = React.ComponentProps<typeof TransactionsTable>

// The table reads its filters from the URL (§6.1); this host stands in for the router so the
// tests drive the same search → onSearchChange → search loop the route runs.
function Host({
  initialSearch,
  ...props
}: Omit<TableProps, 'search' | 'onSearchChange'> & { initialSearch: FinanceSearch }) {
  const [search, setSearch] = useState<FinanceSearch>(initialSearch)
  return <TransactionsTable {...props} search={search} onSearchChange={setSearch} />
}

function renderTable(
  transactions: TransactionDto[],
  extra: Partial<TableProps> & { initialSearch?: FinanceSearch } = {},
) {
  const { initialSearch = {}, ...rest } = extra
  return render(
    <Host
      transactions={transactions}
      loading={false}
      role="ADMIN"
      canCreate
      rates={undefined}
      onDetail={noop}
      {...handlers}
      {...rest}
      initialSearch={initialSearch}
    />,
  )
}

// Search writes `q` after a 250 ms debounce (§6.2).
async function expectRows(ids: string[]) {
  await waitFor(() => expect(rowOrder()).toEqual(ids))
}

function rowOrder(): string[] {
  return screen.getAllByTestId(/^row-/).map((r) => r.getAttribute('data-testid')!.slice(4))
}

async function chooseOption(comboboxIndex: number, optionName: string) {
  await userEvent.click(screen.getAllByRole('combobox')[comboboxIndex]!)
  await userEvent.click(await screen.findByRole('option', { name: optionName }))
}

describe('TransactionsTable', () => {
  const a = tx({
    id: 'a',
    senderLabel: 'Alice Sender',
    projectName: 'Alpha',
    amount: '100',
    txDate: '2026-06-01T00:00:00.000Z',
    type: 'ADMIN_INCOME',
    status: 'VALIDATED',
  })
  const b = tx({
    id: 'b',
    receiverLabel: 'Bob Receiver',
    amount: '300',
    txDate: '2026-06-03T00:00:00.000Z',
    type: 'EXPENSE',
    status: 'PENDING',
  })
  const c = tx({
    id: 'c',
    senderLabel: 'Carol Label',
    amount: '200',
    txDate: '2026-06-02T00:00:00.000Z',
    type: 'ADMIN_INCOME',
    status: 'PENDING',
  })

  beforeEach(() => {
    trackFeatureClick.mockClear()
  })

  it('defaults to date-descending order', () => {
    renderTable([a, b, c])
    expect(rowOrder()).toEqual(['b', 'c', 'a'])
  })

  it('sorts by date and by amount independently, flipping direction on a repeat click', async () => {
    // Dates and amounts are deliberately anti-correlated so the two sort keys
    // can never be confused for one another.
    const x = tx({ id: 'x', amount: '500', txDate: '2026-06-01T00:00:00.000Z' })
    const y = tx({ id: 'y', amount: '100', txDate: '2026-06-05T00:00:00.000Z' })
    const z = tx({ id: 'z', amount: '300', txDate: '2026-06-03T00:00:00.000Z' })
    renderTable([x, y, z])
    expect(rowOrder()).toEqual(['y', 'z', 'x'])

    await userEvent.click(screen.getByRole('button', { name: 'Дата' }))
    expect(rowOrder()).toEqual(['x', 'z', 'y'])
    await userEvent.click(screen.getByRole('button', { name: 'Дата' }))
    expect(rowOrder()).toEqual(['y', 'z', 'x'])

    // Switching key resets the direction to descending.
    await userEvent.click(screen.getByRole('button', { name: 'Сума' }))
    expect(rowOrder()).toEqual(['x', 'z', 'y'])
    await userEvent.click(screen.getByRole('button', { name: 'Сума' }))
    expect(rowOrder()).toEqual(['y', 'z', 'x'])

    // Back to date: direction is reset to descending again.
    await userEvent.click(screen.getByRole('button', { name: 'Дата' }))
    expect(rowOrder()).toEqual(['y', 'z', 'x'])
    await userEvent.click(screen.getByRole('button', { name: 'Дата' }))
    expect(rowOrder()).toEqual(['x', 'z', 'y'])
  })

  it('filters by search across sender/receiver/label/project names, case-insensitively', async () => {
    renderTable([a, b, c])
    const input = screen.getByLabelText('Пошук транзакцій')
    await userEvent.type(input, 'ALICE')
    await expectRows(['a'])
    await userEvent.clear(input)
    await userEvent.type(input, 'bob')
    await expectRows(['b'])
    await userEvent.clear(input)
    await userEvent.type(input, 'carol')
    await expectRows(['c'])
    await userEvent.clear(input)
    await userEvent.type(input, 'alpha')
    await expectRows(['a'])
  })

  it('finds a row of the company account by the name on the screen', async () => {
    renderTable([a, tx({ id: 'company', type: 'EXPENSE', senderLabel: 'COMPANY' })])
    await userEvent.type(screen.getByPlaceholderText('Пошук'), 'рахунок комп')
    await waitFor(() => expect(rowOrder()).toEqual(['company']))
  })

  it('finds a cash payout by the text on the screen, not by the raw method code', async () => {
    renderTable([
      a,
      tx({ id: 'cash', type: 'PAYOUT_CONFIRMED', senderLabel: 'PAYOUT_METHOD:CASH' }),
    ])
    const input = screen.getByPlaceholderText('Пошук')
    await userEvent.type(input, 'виплата готівкою')
    await waitFor(() => expect(rowOrder()).toEqual(['cash']))
    await userEvent.clear(input)
    await userEvent.type(input, 'payout_method')
    await waitFor(() => expect(screen.queryAllByTestId(/^row-/)).toHaveLength(0))
  })

  it('finds a row that shows no parties by its project', async () => {
    renderTable([a, tx({ id: 'tax', type: 'DIVIDEND_TAX', projectName: 'Omega' })])
    await userEvent.type(screen.getByPlaceholderText('Пошук'), 'omega')
    await waitFor(() => expect(rowOrder()).toEqual(['tax']))
  })

  it('finds a row without a sender label by the company name it shows, not by a hidden payer', async () => {
    renderTable([
      a,
      tx({ id: 'salary', type: 'SALARY', receiverName: 'Dana' }),
      tx({ id: 'share', type: 'MANAGER_PAYOUT', senderName: 'Paying Admin' }),
    ])
    const input = screen.getByPlaceholderText('Пошук')
    await userEvent.type(input, 'cheekycheese')
    await waitFor(() => expect(rowOrder().sort()).toEqual(['salary', 'share']))
    await userEvent.clear(input)
    await userEvent.type(input, 'paying admin')
    await waitFor(() => expect(screen.queryAllByTestId(/^row-/)).toHaveLength(0))
  })

  it('joins the searchable fields with exactly one space and skips empty ones', async () => {
    renderTable([a, b, c])
    const input = screen.getByLabelText('Пошук транзакцій')
    // senderLabel + projectName of `a` are adjacent after empty fields are dropped.
    await userEvent.type(input, 'sender alpha')
    await expectRows(['a'])
    await userEvent.clear(input)
    await userEvent.type(input, 'sender  alpha')
    await waitFor(() => expect(screen.queryAllByTestId(/^row-/)).toHaveLength(0))
    await userEvent.clear(input)
    await userEvent.type(input, 'senderalpha')
    await waitFor(() => expect(screen.queryAllByTestId(/^row-/)).toHaveLength(0))
  })

  it('keeps a trailing space typed before the debounce writes q', async () => {
    renderTable([a, b, c])
    const input = screen.getByLabelText('Пошук транзакцій')
    await userEvent.type(input, 'sender ')
    // Wait past the debounce: q = 'sender' lands in the URL, the text keeps its space.
    await act(() => new Promise((r) => setTimeout(r, 300)))
    expect(input).toHaveValue('sender ')
    await userEvent.type(input, 'alpha')
    expect(input).toHaveValue('sender alpha')
    await expectRows(['a'])
  })

  it('resyncs the field when q changes from outside (the deep link)', () => {
    renderTable([a, b, c], { initialSearch: { q: 'bob' } })
    expect(screen.getByLabelText('Пошук транзакцій')).toHaveValue('bob')
    expect(rowOrder()).toEqual(['b'])
  })

  it('filters by type and by status through the selects and reports telemetry', async () => {
    renderTable([a, b, c])
    await chooseOption(0, 'Витрата')
    expect(rowOrder()).toEqual(['b'])
    expect(trackFeatureClick).toHaveBeenCalledWith('finance-filter-change')

    await chooseOption(0, 'Усі типи')
    expect(rowOrder()).toEqual(['b', 'c', 'a'])

    trackFeatureClick.mockClear()
    await chooseOption(1, 'Валідовано')
    expect(rowOrder()).toEqual(['a'])
    expect(trackFeatureClick).toHaveBeenCalledWith('finance-filter-change')

    await chooseOption(1, 'Очікує валідації або оплати')
    expect(rowOrder()).toEqual(['b', 'c'])
  })

  it('combines the type and status filters and «Скинути» resets both', async () => {
    renderTable([a, b, c])
    await chooseOption(0, 'Дохід з проєкту')
    await chooseOption(1, 'Очікує валідації')
    expect(rowOrder()).toEqual(['c'])
    await userEvent.click(screen.getByRole('button', { name: 'Скинути' }))
    expect(rowOrder()).toEqual(['b', 'c', 'a'])
    const [typeSelect, statusSelect] = screen.getAllByRole('combobox')
    expect(typeSelect).toHaveTextContent('Усі типи')
    expect(statusSelect).toHaveTextContent('Усі статуси')
    // Its longest label needs more room than the other filters have.
    expect(statusSelect).toHaveClass('max-w-70')
    expect(screen.getByTestId('finance-search-field')).toHaveClass('shrink-[999]')
  })

  it('shows «Скинути» for a type-only or status-only filter, not for a search (P6)', async () => {
    renderTable([a, b, c])
    expect(screen.queryByRole('button', { name: /Скинути/ })).not.toBeInTheDocument()
    await chooseOption(0, 'Витрата')
    expect(screen.getByRole('button', { name: /Скинути/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Скинути/ }))
    await chooseOption(1, 'Валідовано')
    expect(screen.getByRole('button', { name: /Скинути/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Скинути/ }))
    await userEvent.type(screen.getByLabelText('Пошук транзакцій'), 'x')
    await waitFor(() => expect(screen.queryAllByTestId(/^row-/)).toHaveLength(0))
    expect(screen.queryByRole('button', { name: /Скинути/ })).not.toBeInTheDocument()
  })

  it('«Скинути» keeps the search and clears the filters (one rule, §6.1)', async () => {
    renderTable([a, b, c], { initialSearch: { q: 'alice', status: 'PENDING' } })
    expect(screen.queryAllByTestId(/^row-/)).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Скинути' }))
    expect(rowOrder()).toEqual(['a'])
    expect(screen.getByLabelText('Пошук транзакцій')).toHaveValue('alice')
  })

  it('lists every type / status option plus the «all» entry under the placeholder', async () => {
    renderTable([a])
    const [typeSelect, statusSelect] = screen.getAllByRole('combobox')
    expect(typeSelect).toHaveTextContent('Усі типи')
    expect(statusSelect).toHaveTextContent('Усі статуси')

    await userEvent.click(typeSelect!)
    const typeOptions = await screen.findAllByRole('option')
    expect(typeOptions[0]).toHaveTextContent('Усі типи')
    expect(
      within(screen.getByRole('listbox')).getByRole('option', { name: 'Витрата' }),
    ).toBeVisible()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(statusSelect!)
    const statusOptions = await screen.findAllByRole('option')
    expect(statusOptions[0]).toHaveTextContent('Усі статуси')
    expect(statusOptions).toHaveLength(8)
  })

  it('re-translates the type / status option labels when the locale switches without a remount', async () => {
    renderTable([a])
    const [typeSelect, statusSelect] = screen.getAllByRole('combobox')

    await userEvent.click(typeSelect!)
    expect(await screen.findByRole('option', { name: 'Витрата' })).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(statusSelect!)
    expect(await screen.findByRole('option', { name: 'Валідовано' })).toBeVisible()
    await userEvent.keyboard('{Escape}')

    await act(async () => {
      await loadCatalog('en')
    })

    await userEvent.click(screen.getAllByRole('combobox')[0]!)
    expect(await screen.findByRole('option', { name: 'Expense' })).toBeVisible()
    expect(screen.queryByRole('option', { name: 'Витрата' })).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getAllByRole('combobox')[1]!)
    expect(await screen.findByRole('option', { name: 'Validated' })).toBeVisible()
    expect(screen.queryByRole('option', { name: 'Валідовано' })).not.toBeInTheDocument()
  })

  it('shows the filtered empty state, then «Скинути» restores the rows', async () => {
    renderTable([a, b, c])
    await chooseOption(0, 'Витрата')
    await chooseOption(1, 'Валідовано')
    expect(screen.getByText('Нічого не знайдено')).toBeInTheDocument()
    expect(
      screen.queryByText('Транзакцій ще немає. Створіть першу кнопкою «Нова транзакція»'),
    ).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
    expect(rowOrder()).toEqual(['b', 'c', 'a'])
    expect(screen.queryByRole('button', { name: /Скинути/ })).not.toBeInTheDocument()
  })

  it('shows the unfiltered empty state when there are no transactions at all', () => {
    renderTable([])
    expect(
      screen.getByText('Транзакцій ще немає. Створіть першу кнопкою «Нова транзакція»'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Нічого не знайдено. Скиньте фільтри')).not.toBeInTheDocument()
  })

  // PR #1601 QA-MED-1: a viewer without the create action (no «Нова транзакція» button) must not
  // be told to press it.
  it('shows a neutral empty state when the viewer cannot create transactions', () => {
    renderTable([], { role: 'MANAGER', canCreate: false })
    expect(screen.getByText('Транзакцій поки немає')).toBeInTheDocument()
    expect(
      screen.queryByText('Транзакцій ще немає. Створіть першу кнопкою «Нова транзакція»'),
    ).not.toBeInTheDocument()
  })

  // Owner 2026-12-10: the type filter names ADMIN_INCOME neutrally for every role.
  it.each([
    ['MANAGER', 'Дохід з проєкту', 'Дохід адміна'],
    ['ADMIN', 'Дохід з проєкту', 'Дохід адміна'],
  ])('type filter for %s offers «%s», not «%s»', async (role, shown, hidden) => {
    renderTable([a], { role: role as TableProps['role'] })
    await userEvent.click(screen.getAllByRole('combobox')[0]!)
    expect(await screen.findByRole('option', { name: shown })).toBeVisible()
    expect(screen.queryByRole('option', { name: hidden })).not.toBeInTheDocument()
  })

  it('reads the status filter from the ?status deep link and exposes «Скинути»', async () => {
    renderTable([a, b, c], { initialSearch: { status: 'PENDING' } })
    expect(rowOrder()).toEqual(['b', 'c'])
    expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('Очікує валідації або оплати')
    await userEvent.click(screen.getByRole('button', { name: 'Скинути' }))
    expect(rowOrder()).toEqual(['b', 'c', 'a'])
  })

  it('while loading: the table stands in its place with no rows, no count and no empty state', () => {
    renderTable([a], { loading: true })
    expect(screen.getByTestId('desk-table-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('row-a')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Транзакцій ще немає. Створіть першу кнопкою «Нова транзакція»'),
    ).not.toBeInTheDocument()
  })

  it('shows the pagination summary only when not loading and there is more than one page', () => {
    const many = Array.from({ length: 51 }, (_, i) =>
      tx({
        id: `m${i}`,
        txDate: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
      }),
    )
    const { unmount } = renderTable(many)
    expect(screen.getByText('З 1 до 50 із 51')).toBeInTheDocument()
    unmount()
    renderTable(many, { loading: true })
    expect(screen.queryByText('З 1 до 50 із 51')).not.toBeInTheDocument()
  })

  it('hides the pager at 50 matching rows (A-5)', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => tx({ id: `f${i}` }))
    renderTable(fifty)
    expect(screen.queryByText(/З 1 до 50/)).not.toBeInTheDocument()
    expect(screen.getAllByTestId(/^row-/)).toHaveLength(50)
  })

  it('pages through the URL: the next page shows the 51st row', async () => {
    const many = Array.from({ length: 51 }, (_, i) =>
      tx({
        id: `p${i}`,
        txDate: `2026-01-01T00:00:00.000Z`,
        createdAt: `2026-01-01T00:00:${String(59 - i).padStart(2, '0')}.000Z`,
      }),
    )
    renderTable(many, { initialSearch: { page: 2 } })
    expect(rowOrder()).toEqual(['p50'])
  })

  it('passes the clicked transaction to onDetail', async () => {
    const onDetail = vi.fn()
    renderTable([a], { onDetail })
    await userEvent.click(screen.getByTestId('row-a'))
    expect(onDetail).toHaveBeenCalledWith(a)
  })

  it('hands the current user id (or null when absent) to each row', () => {
    const { unmount } = renderTable([a], { currentUserId: 'user-7' })
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-current-user', 'user-7')
    unmount()
    renderTable([a])
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-current-user', 'null')
  })

  it('renders the show-deleted toggle only when a handler is passed and reflects aria-pressed', async () => {
    const { rerender } = renderTable([a])
    expect(screen.queryByTestId('finance-toggle-show-deleted')).not.toBeInTheDocument()

    const onToggle = vi.fn()
    const props = {
      transactions: [a],
      loading: false,
      role: 'ADMIN',
      canCreate: true,
      rates: undefined,
      search: {},
      onSearchChange: noop,
      onDetail: noop,
      ...handlers,
      onToggleShowDeleted: onToggle,
    }
    rerender(<TransactionsTable {...props} />)
    const off = screen.getByTestId('finance-toggle-show-deleted')
    expect(off).toHaveAttribute('aria-pressed', 'false')
    expect(off).toHaveTextContent('Показати видалені')
    expect(off).toHaveClass('rounded-md', 'h-8', 'border-input-border', 'text-muted-foreground')
    expect(off).not.toHaveClass('text-destructive')

    rerender(<TransactionsTable {...props} showDeleted />)
    const toggle = screen.getByTestId('finance-toggle-show-deleted')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveClass('border-destructive/40', 'bg-destructive/10', 'text-destructive')
    expect(toggle).not.toHaveClass('text-muted-foreground')
    await userEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(trackFeatureClick).toHaveBeenCalledWith('finance-filter-change')
  })
})

describe('TransactionsTable — desktop keys and toolbar (§3.3, §6.3)', () => {
  const rows = [tx({ id: 'k1' })]
  it('`/` focuses the toolbar search', async () => {
    renderTable(rows)
    await userEvent.keyboard('/')
    expect(screen.getByRole('searchbox')).toHaveFocus()
  })

  it('`C` opens create when the viewer may create', async () => {
    const onCreate = vi.fn()
    renderTable(rows, { onCreate })
    await userEvent.keyboard('c')
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('`C` does nothing from the search field (a typed letter, not a shortcut)', async () => {
    const onCreate = vi.fn()
    renderTable(rows, { onCreate })
    await userEvent.click(screen.getByRole('searchbox'))
    await userEvent.keyboard('c')
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('the deleted toggle keeps its name and drops its visible label in a narrow toolbar', () => {
    renderTable(rows, { showDeleted: false, onToggleShowDeleted: vi.fn() })
    const toggle = screen.getByRole('button', { name: 'Показати видалені' })
    expect(toggle).toHaveAttribute('aria-label', 'Показати видалені')
    expect(screen.getByTestId('finance-toggle-show-deleted-label')).toHaveClass(
      'hidden',
      '@min-[720px]:inline',
    )
    expect(screen.getByTestId('finance-toolbar')).toHaveClass('@container')
  })

  it('the search is 220 px, 300 px once the toolbar is 960 px wide (1280 viewport, no panel), and the toolbar row never wraps', () => {
    renderTable(rows)
    const field = screen.getByTestId('finance-search-field')
    expect(field).toHaveClass('w-[220px]', '@max-[800px]:w-[148px]', '@min-[960px]:w-[300px]')
    const bar = screen.getByTestId('finance-toolbar')
    expect(bar).toHaveClass('flex-nowrap')
    expect(bar).not.toHaveClass('flex-wrap')
  })
})

describe('TransactionsTable — toolbar preset, count, month chip, pager (§3.3)', () => {
  const queueRow = tx({ id: 'q1', type: 'SENIOR_INCOME', status: 'PENDING' })
  const other = tx({ id: 'o1', type: 'EXPENSE', status: 'VALIDATED' })

  it('ADMIN sees the «Очікує валідації n» preset; it narrows to the queue and toggles back', async () => {
    renderTable([queueRow, other])
    const preset = screen.getByRole('button', { name: 'Очікує валідації: 1' })
    expect(preset).toHaveAttribute('aria-pressed', 'false')
    expect(preset).toHaveTextContent('Очікує валідації1')
    await userEvent.click(preset)
    expect(rowOrder()).toEqual(['q1'])
    const on = screen.getByRole('button', { name: 'Очікує валідації: 1' })
    expect(on).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(on)
    expect(rowOrder()).toEqual(['q1', 'o1'])
  })

  it('the preset hides for other roles, an empty queue and any other active filter', () => {
    const { unmount } = renderTable([queueRow, other], { role: 'SENIOR' })
    expect(screen.queryByTestId('finance-preset-queue')).not.toBeInTheDocument()
    unmount()
    const u2 = renderTable([other])
    expect(screen.queryByTestId('finance-preset-queue')).not.toBeInTheDocument()
    u2.unmount()
    renderTable([queueRow, other], { initialSearch: { type: 'EXPENSE' } })
    expect(screen.queryByTestId('finance-preset-queue')).not.toBeInTheDocument()
  })

  it('the count reads «n транзакції», «shown з total» when narrowed, and is polite-live', () => {
    const { unmount } = renderTable([queueRow, other], { role: 'SENIOR' })
    const count = screen.getByTestId('finance-count')
    expect(count).toHaveTextContent('2 транзакції')
    expect(count).toHaveAttribute('aria-live', 'polite')
    expect(count).toHaveClass('ml-auto')
    expect(count).not.toHaveClass('hidden')
    unmount()
    renderTable([queueRow, other], { role: 'SENIOR', initialSearch: { type: 'EXPENSE' } })
    expect(screen.getByTestId('finance-count')).toHaveTextContent('1 з 2')
  })

  it('with the preset and no pager the count stays visible, so a total always shows (CR-FIN4-M-2)', () => {
    renderTable([queueRow, other])
    const count = screen.getByTestId('finance-count')
    expect(count).not.toHaveClass('hidden')
    expect(count).not.toHaveClass('sr-only')
  })

  it('with the preset and the pager the count is sr-only under 960 px, still a live region', () => {
    const many = [queueRow, ...Array.from({ length: 51 }, (_, i) => tx({ id: `p${i}` }))]
    renderTable(many)
    const count = screen.getByTestId('finance-count')
    expect(count).toHaveClass('sr-only', '@min-[960px]:not-sr-only')
    expect(count).not.toHaveClass('hidden')
    expect(count).toHaveAttribute('aria-live', 'polite')
  })

  it('the search box takes at most 200 characters, the URL limit of `q` (CR-FIN-L-2)', () => {
    renderTable([other])
    expect(screen.getByRole('searchbox')).toHaveAttribute('maxLength', '200')
  })

  it('the month chip shows only with `month` and one press removes it', async () => {
    const june = tx({ id: 'j', txDate: '2026-06-05T00:00:00.000Z' })
    const july = tx({ id: 'l', txDate: '2026-07-05T00:00:00.000Z' })
    const { unmount } = renderTable([june, july])
    expect(screen.queryByTestId('finance-month-chip')).not.toBeInTheDocument()
    unmount()
    renderTable([june, july], { initialSearch: { month: '2026-06' } })
    const chip = screen.getByTestId('finance-month-chip')
    expect(chip).toHaveAccessibleName(/^Прибрати фільтр: /)
    expect(rowOrder()).toEqual(['j'])
    await userEvent.click(chip)
    expect(screen.queryByTestId('finance-month-chip')).not.toBeInTheDocument()
    expect(rowOrder()).toEqual(['l', 'j'])
  })

  it('the pager sits right-aligned: «З 1 до 50 із N» then previous / next only', async () => {
    const many = Array.from({ length: 51 }, (_, i) => tx({ id: `g${i}` }))
    renderTable(many, { role: 'SENIOR' })
    const pager = screen.getByTestId('finance-pager')
    expect(pager).toHaveClass('justify-end')
    expect(within(pager).getByText('З 1 до 50 із 51')).toBeInTheDocument()
    expect(
      within(pager)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Попередня сторінка', 'Наступна сторінка'])
    expect(within(pager).getByRole('button', { name: 'Попередня сторінка' })).toBeDisabled()
    await userEvent.click(within(pager).getByRole('button', { name: 'Наступна сторінка' }))
    const last = screen.getByTestId('finance-pager')
    expect(within(last).getByText('З 51 до 51 із 51')).toBeInTheDocument()
    // CR-FIN4-L-2: the last page disables «Наступна сторінка».
    expect(within(last).getByRole('button', { name: 'Наступна сторінка' })).toBeDisabled()
  })

  it('a list refresh with the same filters and sort keeps page 2', () => {
    const many = () => Array.from({ length: 51 }, (_, i) => tx({ id: `g${i}` }))
    const onSearchChange = vi.fn()
    const table = () => (
      <TransactionsTable
        transactions={many()}
        loading={false}
        role="ADMIN"
        canCreate
        rates={undefined}
        search={{ page: 2, sort: 'amount', dir: 'asc' }}
        onSearchChange={onSearchChange}
        onDetail={noop}
        {...handlers}
      />
    )
    const { rerender } = render(table())
    rerender(table())
    expect(
      within(screen.getByTestId('finance-pager')).getByText('З 51 до 51 із 51'),
    ).toBeInTheDocument()
    expect(onSearchChange).not.toHaveBeenCalled()
  })

  it('the page resets to 1 when the sort or a filter changes (CR-FIN4-L-2)', async () => {
    const many = Array.from({ length: 51 }, (_, i) => tx({ id: `g${i}` }))
    renderTable(many, { role: 'SENIOR', initialSearch: { page: 2 } })
    expect(
      within(screen.getByTestId('finance-pager')).getByText('З 51 до 51 із 51'),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Сума' }))
    expect(
      within(screen.getByTestId('finance-pager')).getByText('З 1 до 50 із 51'),
    ).toBeInTheDocument()
    // Any filter key resets the page the same way: `patchSearch` (finance-search.test).
  })
})

describe('TransactionsTable — docked panel folds the deleted toggle into «Усі статуси» (§3.3)', () => {
  const rows = [tx({ id: 'd1' })]

  it('docked: no separate toggle; the status listbox carries «Показати видалені»', async () => {
    const onToggle = vi.fn()
    renderTable(rows, { foldDeleted: true, showDeleted: false, onToggleShowDeleted: onToggle })
    expect(screen.queryByTestId('finance-toggle-show-deleted')).not.toBeInTheDocument()
    await chooseOption(1, 'Показати видалені')
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(trackFeatureClick).toHaveBeenCalledWith('finance-filter-change')
    // The status filter itself is untouched.
    expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('Усі статуси')
  })

  it('docked with deleted on: the item shows its check', async () => {
    renderTable(rows, { foldDeleted: true, showDeleted: true, onToggleShowDeleted: vi.fn() })
    await userEvent.click(screen.getAllByRole('combobox')[1]!)
    const item = await screen.findByRole('option', { name: 'Показати видалені' })
    expect(within(item).getByTestId('finance-status-deleted-check')).toBeInTheDocument()
  })

  it('not docked: the toggle stays a separate button and the listbox has no such item', async () => {
    renderTable(rows, { showDeleted: false, onToggleShowDeleted: vi.fn() })
    expect(screen.getByTestId('finance-toggle-show-deleted')).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('combobox')[1]!)
    await screen.findByRole('option', { name: 'Усі статуси' })
    expect(screen.queryByRole('option', { name: 'Показати видалені' })).not.toBeInTheDocument()
  })
})

describe('TransactionsTable — cached data and offline (§9.3)', () => {
  afterEach(() => vi.restoreAllMocks())
  const at = Date.parse('2026-12-05T09:32:00.000Z')
  const rows = [tx({ id: 'a' }), tx({ id: 'b' })]

  it('a failed refetch keeps the rows and adds the stamped alert', () => {
    const onRetry = vi.fn()
    renderTable(rows, { error: true, updatedAt: at, onRetry })
    expect(rowOrder()).toHaveLength(2)
    const alert = screen.getByTestId('finance-refetch-failed')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('offline with cached rows: the offline notice, rows and their menus stay', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    renderTable(rows, { updatedAt: at, onRetry: vi.fn() })
    expect(screen.getByTestId('finance-offline-notice')).toBeInTheDocument()
    expect(rowOrder()).toHaveLength(2)
  })

  it('without data: the full error instead of the empty state', () => {
    renderTable([], { error: true, onRetry: vi.fn() })
    expect(screen.getByText('Не вдалося завантажити транзакції')).toBeInTheDocument()
  })

  it('cold offline: its own state instead of the skeleton', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    renderTable([], { loading: true, onRetry: vi.fn() })
    expect(screen.getByTestId('finance-offline-cold')).toBeInTheDocument()
  })
})

describe('TransactionsTable — a cached empty result (SOL3-L-2)', () => {
  afterEach(() => vi.restoreAllMocks())
  it('a failed refetch over an empty cached list: the stamped alert, not the full error', () => {
    renderTable([], {
      error: true,
      updatedAt: Date.parse('2026-12-05T09:32:00.000Z'),
      onRetry: vi.fn(),
    })
    expect(screen.getByTestId('finance-refetch-failed')).toBeInTheDocument()
    expect(screen.queryByText('Не вдалося завантажити транзакції')).not.toBeInTheDocument()
  })
  it('offline over an empty cached list: the offline notice, not the cold state', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    renderTable([], { updatedAt: Date.parse('2026-12-05T09:32:00.000Z'), onRetry: vi.fn() })
    expect(screen.getByTestId('finance-offline-notice')).toBeInTheDocument()
    expect(screen.queryByTestId('finance-offline-cold')).not.toBeInTheDocument()
  })
})
