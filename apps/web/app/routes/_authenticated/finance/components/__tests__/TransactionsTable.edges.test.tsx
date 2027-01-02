/** Desktop toolbar and states edges (mutation round 3): debounce, reset, notices, wiring into the grid. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COMPANY_ACCOUNT_LABEL, type TransactionDto } from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { useRegisteredShortcuts } from '@/lib/shortcuts'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { FinanceSearch } from '../../finance-search'

const grid = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))
vi.mock('../DeskTable', () => ({
  DeskTable: (p: Record<string, unknown> & { rows: TransactionDto[] }) => {
    grid.props = p
    return (
      <table>
        <tbody>
          {p.rows.map((r) => (
            <tr key={r.id} data-testid="grid-row">
              <td>{r.id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )
  },
}))

import { TransactionsTable } from '../TransactionsTable'

beforeAll(async () => {
  await loadCatalog('uk')
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})
afterEach(() => {
  vi.restoreAllMocks()
  grid.props = null
})

function tx(over: Partial<TransactionDto>): TransactionDto {
  return {
    id: 'a',
    type: 'ADMIN_INCOME',
    status: 'VALIDATED',
    senderName: null,
    receiverName: null,
    senderLabel: null,
    receiverLabel: null,
    projectName: null,
    amount: '100',
    currency: 'USD',
    deletedAt: null,
    txDate: '2026-06-01T00:00:00.000Z',
    createdAt: '2026-06-01T00:00:00.000Z',
    ...over,
  } as unknown as TransactionDto
}
const pending = (id: string) => tx({ id, type: 'SENIOR_INCOME', status: 'PENDING' })

type Props = React.ComponentProps<typeof TransactionsTable>
const noop = () => {}
function base(over: Partial<Props> = {}): Props {
  return {
    transactions: [tx({ id: 'a' }), pending('b')],
    loading: false,
    role: 'ADMIN',
    canCreate: true,
    rates: undefined,
    currentUserId: 'me',
    search: {},
    onSearchChange: vi.fn<(next: FinanceSearch) => void>(),
    onValidate: noop,
    onEdit: noop,
    onAdminEdit: noop,
    onDelete: noop,
    onPaySalary: noop,
    onAddSalaryPart: noop,
    onSettleSeniorPayout: noop,
    onOpenPayoutDetail: noop,
    onConfirmPayout: noop,
    onDetail: noop,
    ...over,
  }
}
function setup(over: Partial<Props> = {}) {
  const p = base(over)
  const view = render(
    <I18nTestProvider>
      <TransactionsTable {...p} />
    </I18nTestProvider>,
  )
  const rerender = (next: Partial<Props>) =>
    view.rerender(
      <I18nTestProvider>
        <TransactionsTable {...p} {...next} />
      </I18nTestProvider>,
    )
  return { ...p, rerender, onSearchChange: p.onSearchChange as ReturnType<typeof vi.fn> }
}
const box = () => screen.getByLabelText('Пошук транзакцій') as HTMLInputElement
const pause = () => new Promise((r) => setTimeout(r, 300))

describe('TransactionsTable search (debounced)', () => {
  it('sends nothing on its own', async () => {
    const { onSearchChange } = setup()
    await pause()
    expect(onSearchChange).not.toHaveBeenCalled()
  })

  it('typing sends the trimmed query once', async () => {
    const { onSearchChange } = setup()
    fireEvent.change(box(), { target: { value: 'a' } })
    fireEvent.change(box(), { target: { value: ' ab ' } })
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ q: 'ab' }))
    await pause()
    expect(onSearchChange).toHaveBeenCalledTimes(1)
  })

  it('a new URL query replaces the text; its own write keeps the typed space', async () => {
    const { onSearchChange, rerender } = setup()
    rerender({ search: { q: 'new' } })
    expect(box().value).toBe('new')
    fireEvent.change(box(), { target: { value: 'abc ' } })
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ q: 'abc' }))
    rerender({ search: { q: 'abc' } })
    expect(box().value).toBe('abc ')
    await pause()
    expect(onSearchChange).toHaveBeenCalledTimes(1)
  })
})

describe('TransactionsTable toolbar', () => {
  it('«Скинути» shows for a sort or a direction alone, and clears them', () => {
    const { onSearchChange } = setup({ search: { sort: 'amount' } })
    fireEvent.click(screen.getByRole('button', { name: /Скинути/ }))
    expect(onSearchChange).toHaveBeenCalledWith({})
  })

  it('«Скинути» shows for a direction alone', () => {
    setup({ search: { dir: 'asc' } })
    expect(screen.getByRole('button', { name: /Скинути/ })).toBeInTheDocument()
  })

  it('a search alone reads «N з M»', () => {
    setup({ search: { q: 'zzz' } })
    expect(screen.getByTestId('finance-count')).toHaveTextContent('0 з 2')
  })

  it('the pressed preset reads as pressed', () => {
    setup({ search: { queue: 'validate' } })
    expect(screen.getByTestId('finance-preset-queue')).toHaveClass('border-primary')
  })

  it.each([
    ['an ADMIN whose list loads', { loading: true, transactions: [] }, true],
    ['an ADMIN whose list is here', { transactions: [] }, false],
    [
      'an ADMIN who filters',
      { loading: true, transactions: [], search: { type: 'EXPENSE' } },
      false,
    ],
    ['an ADMIN whose cached rows show it already', { loading: true }, false],
    ['another role', { role: 'SENIOR', loading: true, transactions: [] }, false],
  ] as const)('the place of the preset is kept for %s: %o, %s', (_, over, isKept) => {
    setup(over as Partial<Props>)
    const place = screen.queryByTestId('finance-preset-place')
    expect(place?.textContent ?? null).toBe(isKept ? 'Очікує валідації1' : null)
  })

  it('missing rates are said over the rows only, with a retry of their own', () => {
    const { rerender } = setup()
    const notice = () => screen.queryByTestId('finance-rates-unavailable')
    expect(notice()).not.toBeInTheDocument()
    const onRetryRates = vi.fn()
    rerender({ ratesFailed: true, onRetryRates })
    fireEvent.click(within(notice()!).getByRole('button', { name: 'Повторити' }))
    expect(onRetryRates).toHaveBeenCalledOnce()
    rerender({ ratesFailed: true, error: true })
    expect(notice()).toBeInTheDocument()
    rerender({ ratesFailed: true, loading: true, transactions: [] })
    expect(notice()).not.toBeInTheDocument()
    rerender({ ratesFailed: true, error: true, transactions: [], updatedAt: 0 })
    expect(notice()).not.toBeInTheDocument()
  })

  it('rows of a list that is loading again wait for the answer', () => {
    setup({ loading: true })
    expect(grid.props!.rows).toEqual([])
  })

  it('the empty search box says what it is', () => {
    setup()
    expect(box()).toHaveAttribute('placeholder', 'Пошук')
  })

  it('the preset off is not marked', () => {
    setup()
    expect(screen.getByTestId('finance-preset-queue')).not.toHaveClass('border-primary')
  })

  it('the preset count follows new rows', () => {
    const { rerender } = setup()
    rerender({ transactions: [pending('x'), pending('y')] })
    expect(screen.getByRole('button', { name: 'Очікує валідації: 2' })).toBeInTheDocument()
  })

  it('the folded «Показати видалені» item toggles without changing the status filter', async () => {
    const user = userEvent.setup()
    const onToggleShowDeleted = vi.fn()
    const { onSearchChange } = setup({ foldDeleted: true, onToggleShowDeleted, showDeleted: true })
    await user.click(screen.getAllByRole('combobox')[1]!)
    expect(screen.getByTestId('finance-status-deleted-check')).toBeInTheDocument()
    await user.click(screen.getByTestId('finance-status-show-deleted'))
    expect(onToggleShowDeleted).toHaveBeenCalledTimes(1)
    expect(onSearchChange).not.toHaveBeenCalled()
  })

  it('«C» is registered as «Нова транзакція» in the general group', () => {
    let list: readonly { key: string; label: unknown; group?: string }[] = []
    function Probe() {
      list = useRegisteredShortcuts()
      return null
    }
    render(
      <I18nTestProvider>
        <TransactionsTable {...base({ onCreate: vi.fn() })} />
        <Probe />
      </I18nTestProvider>,
    )
    const c = list.find((s) => s.key === 'c')!
    expect(i18n._(c.label as Parameters<typeof i18n._>[0])).toBe('Нова транзакція')
    expect(c.group).toBe('general')
  })
})

describe('TransactionsTable states', () => {
  it('cached rows without an error prop show no alert', () => {
    setup({ updatedAt: Date.now(), onRetry: vi.fn() })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a refetch in flight over cached rows shows no alert', () => {
    setup({ updatedAt: Date.now(), onRetry: vi.fn(), loading: true })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offline with rows but no stamp keeps the rows, not the cold state', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    setup({ onRetry: vi.fn() })
    expect(screen.getAllByTestId('grid-row')).toHaveLength(2)
  })

  it('the full error is one alert', () => {
    setup({ transactions: [], error: true, onRetry: vi.fn() })
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByText('Не вдалося завантажити транзакції')).toBeInTheDocument()
  })

  it('no rows and no error: the empty state, not the error', () => {
    setup({ transactions: [], onRetry: vi.fn() })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(/Транзакцій ще немає/)).toBeInTheDocument()
  })

  it('a search alone with no match: the filtered empty state', () => {
    setup({ search: { q: 'zzz' } })
    expect(screen.getByText('Нічого не знайдено')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Очистити пошук' })).toBeInTheDocument()
  })
})

describe('TransactionsTable → grid wiring', () => {
  it('passes the optional row handlers when given, and the selected row', () => {
    const onInitiatePayout = vi.fn()
    const onAttachReceipt = vi.fn()
    const onRestore = vi.fn()
    const onEditManagerAttribution = vi.fn()
    setup({
      onInitiatePayout,
      onAttachReceipt,
      onRestore,
      onEditManagerAttribution,
      selectedId: 'b',
    })
    const h = grid.props!.handlers as Record<string, unknown>
    expect(h.onRestore).toBe(onRestore)
    expect(h.onEditManagerAttribution).toBe(onEditManagerAttribution)
    expect(h.onInitiatePayout).toBe(onInitiatePayout)
    expect(h.onAttachReceipt).toBe(onAttachReceipt)
    expect(grid.props!.selectedId).toBe('b')
  })

  it('no selection is null; a move reaches the caller, and is harmless without one', () => {
    const onMove = vi.fn()
    setup({ onMove })
    expect(grid.props!.selectedId).toBeNull()
    ;(grid.props!.onMove as (t: TransactionDto) => void)(tx({ id: 'a' }))
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  })

  it('without onMove a move does nothing', () => {
    setup()
    expect(() => (grid.props!.onMove as (t: TransactionDto) => void)(tx({ id: 'a' }))).not.toThrow()
  })

  it('description order uses the localized company name', () => {
    setup({
      search: { sort: 'description', dir: 'asc' },
      transactions: [
        tx({ id: 'co', receiverLabel: COMPANY_ACCOUNT_LABEL }),
        tx({ id: 'ar', receiverName: 'Арсен' }),
      ],
    })
    expect(
      screen.getAllByTestId('grid-row').map((r) => within(r).getByRole('cell').textContent),
    ).toEqual(['ar', 'co'])
  })
})
