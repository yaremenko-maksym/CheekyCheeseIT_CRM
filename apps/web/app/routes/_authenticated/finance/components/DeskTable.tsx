import { useRef, useState, type KeyboardEvent } from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { ArrowDown, ArrowUp, ChevronsUpDown, Paperclip } from 'lucide-react'
import { kyivToday, type TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { useShortcuts } from '@/lib/shortcuts'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { TYPE_LABEL_MESSAGES, type ExchangeRates } from '../constants'
import type { FinanceDir, FinanceSort } from '../finance-search'
import { amountFigure, counterpartyTitle, rowPlace, shortDay } from '../list-view'
import { buildRowActionItems, RowActionMenu, type RowActionHandlers } from './RowActionButtons'
import { draftIdOfRow } from '../draft-view'
import { useRowWritesSnapshot } from '../row-writes'
import { RowStatusPill } from './RowStatusPill'
import { AdminPeriodBadge } from './TransactionRow'
import { SalaryConflictBadge, hasSalaryConflict } from './transaction-row/SalaryConflictBadge'

const PRIMARY_KEY_LABEL = msg`Основна дія транзакції`
const EDIT_KEY_LABEL = msg`Редагувати транзакцію`

export interface DeskTableProps {
  /** No rows yet: the head and its columns stand already, so nothing moves when they arrive. */
  loading?: boolean
  rows: readonly TransactionDto[]
  role: string
  currentUserId: string | null | undefined
  rates: ExchangeRates | undefined
  handlers: RowActionHandlers
  /** The row whose side panel is open: `--accent`, a 2 px leading bar, `aria-selected`. */
  selectedId: string | null
  sort: FinanceSort
  dir: FinanceDir
  onSort: (key: FinanceSort) => void
  /** Row click, `Enter`, «Відкрити»: opens the side panel. */
  onOpen: (tx: TransactionDto) => void
  /** ↑ / ↓ moved the row focus here; the docked panel retargets to it (§3.3). */
  onMove: (tx: TransactionDto) => void
}

// Tracks (§3.3): Дата 72, Опис 280–420, Сума 190, Чек 56, Тип 168, Проєкт the rest, «…» 48.
// The table container is a size container; a track shows only when the whole row of tracks to its
// left plus itself fits (drop order: Проєкт, Тип, Чек), so surviving tracks keep their width.
// Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
const SHOW_CHECK = 'hidden @min-[684px]:table-cell'
// Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
const SHOW_TYPE = 'hidden @min-[780px]:table-cell'
// Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
const SHOW_PROJECT = 'hidden @min-[930px]:table-cell'
/** A type or a project on one line or on two: the row is as high, and one line stands beside the name. */
// Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
const TWO_LINES = 'flex min-h-8 items-center text-[13px] leading-4'

/**
 * The desktop table (§3.3, §6.3). No inline action column (OP-10 superseded, F0-37): every action
 * sits in the row's «…» menu, the primary money action first (`A`). A roving tab stop moves with
 * ↑ / ↓; single-key shortcuts go through the shell registry, so they never fire from a text field
 * and obey the shortcut-sheet switch (WCAG 2.1.4).
 */
export function DeskTable({
  rows,
  role,
  currentUserId,
  rates,
  handlers,
  selectedId,
  sort,
  dir,
  onSort,
  onOpen,
  onMove,
  loading,
}: DeskTableProps) {
  const { t, i18n } = useLingui()
  const writes = useRowWritesSnapshot()
  const locale = useLocale()
  const today = kyivToday()
  const company = t`Рахунок компанії`
  const tableRef = useRef<HTMLTableElement>(null)
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [menuId, setMenuId] = useState<string | null>(null)
  // The tab stop: the focused row while it is still listed, else the selected one, else the first.
  const stopId =
    rows.find((r) => r.id === focusedId)?.id ??
    rows.find((r) => r.id === selectedId)?.id ??
    rows[0]?.id

  const itemsOf = (tx: TransactionDto) =>
    // Stryker disable next-line ArrowFunction: itemsOf feeds only `kind` / `key` checks and `run`; its labels are never shown
    buildRowActionItems(tx, role, currentUserId, handlers, (d) => i18n._(d), writes.get(tx.id))
  // `A` / `E` act on the row that holds focus; outside the table they do nothing.
  const focusedRow = () => {
    const active = document.activeElement
    // Stryker disable next-line OptionalChaining: the shortcuts are registered from an effect, after the table ref is set
    if (!active || !tableRef.current?.contains(active)) return null
    // Stryker disable next-line OptionalChaining: every focusable inside the table sits in a row (thead or tbody)
    const id = active.closest('tr')?.dataset.txId
    return rows.find((r) => r.id === id) ?? null
  }
  useShortcuts([
    {
      key: 'a',
      label: PRIMARY_KEY_LABEL,
      group: 'list',
      run: () => {
        const tx = focusedRow()
        if (tx)
          itemsOf(tx)
            .find((i) => i.kind === 'primary')
            ?.run()
      },
    },
    {
      key: 'e',
      label: EDIT_KEY_LABEL,
      group: 'list',
      roles: ['ADMIN'],
      run: () => {
        const tx = focusedRow()
        if (tx)
          itemsOf(tx)
            .find((i) => i.key === 'edit')
            ?.run()
      },
    },
  ])

  const moveFocus = (from: number, step: number) => {
    const next = rows[from + step]
    if (!next) return
    setFocusedId(next.id)
    // Stryker disable next-line OptionalChaining: every listed row registers its ref while mounted
    rowRefs.current.get(next.id)?.focus()
    onMove(next)
  }

  const onRowKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, tx: TransactionDto, i: number) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      moveFocus(i, e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      onOpen(tx)
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      setMenuId(tx.id)
    }
  }

  const header = (key: FinanceSort, label: string) => {
    const active = sort === key
    const Icon = !active ? ChevronsUpDown : dir === 'asc' ? ArrowUp : ArrowDown
    return (
      <button
        type="button"
        aria-label={t`Сортування: ${label}`}
        onClick={() => onSort(key)}
        className={cn(
          // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
          'inline-flex min-h-6 items-center gap-1 rounded-sm font-medium pointer-coarse:min-h-11 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          active && 'text-foreground',
        )}
      >
        {label}
        <Icon
          aria-hidden="true"
          className={cn(
            // Stryker disable next-line StringLiteral: the icon size is layout; jsdom computes none
            'size-3',
            !active && 'opacity-50',
          )}
        />
      </button>
    )
  }
  const ariaSort = (key: FinanceSort) =>
    sort === key ? (dir === 'asc' ? 'ascending' : 'descending') : undefined

  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
  const th = 'h-9 px-3 text-left text-xs font-medium text-muted-foreground'
  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
  const td = 'px-3 py-2.5 align-top'

  return (
    <div
      className="@container overflow-y-auto"
      // Stryker disable next-line ObjectLiteral,StringLiteral: scrollbar gutter is layout; jsdom computes no layout
      style={{ scrollbarGutter: 'stable' }}
    >
      <table
        ref={tableRef}
        className="w-full table-fixed border-collapse text-sm"
        data-testid="finance-desk-table"
      >
        <thead className="sticky top-0 z-[1] bg-surface">
          <tr className="border-b border-border">
            <th
              scope="col"
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              className={cn(th, 'w-[72px]')}
              aria-sort={ariaSort('date')}
            >
              {header('date', t`Дата`)}
            </th>
            <th
              scope="col"
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              className={cn(th, '@min-[930px]:w-[clamp(280px,29cqw,420px)]')}
              aria-sort={ariaSort('description')}
            >
              {header('description', t`Опис`)}
            </th>
            <th
              scope="col"
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              className={cn(th, 'w-[190px] text-right')}
              aria-sort={ariaSort('amount')}
            >
              {header('amount', t`Сума`)}
            </th>
            <th
              scope="col"
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              className={cn(th, SHOW_CHECK, 'w-14')}
            >
              {t`Чек`}
            </th>
            <th
              scope="col"
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              className={cn(th, SHOW_TYPE, 'w-42 px-2')}
            >
              {t`Тип`}
            </th>
            <th
              scope="col"
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              className={cn(th, SHOW_PROJECT, 'px-2')}
            >
              {t`Проєкт`}
            </th>
            <th
              scope="col"
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              className={cn(th, 'w-12')}
            >
              <span className="sr-only">{t`Дії`}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {loading &&
            Array.from({ length: 6 }, (_, i) => (
              <tr key={i} aria-hidden="true" className="border-b border-border/60">
                {[undefined, undefined, undefined, SHOW_CHECK, SHOW_TYPE, SHOW_PROJECT].map(
                  (shown, cell) => (
                    <td key={cell} className={cn(td, shown)}>
                      <Skeleton className="h-5 w-full" />
                    </td>
                  ),
                )}
                <td className="h-[45px] pointer-coarse:h-[57px]" />
              </tr>
            ))}
          {rows.map((tx, i) => {
            const selected = tx.id === selectedId
            const date = shortDay(tx, today, locale)
            const figure = amountFigure(tx, role, currentUserId, rates)
            const hasReceipt = !!(tx.receiptDocumentId || tx.receiptExternalUrl)
            const hasPrimary = itemsOf(tx).some((it) => it.kind === 'primary')
            return (
              <tr
                key={tx.id}
                ref={(el) => {
                  // Stryker disable next-line ConditionalExpression: storing null for an unmounted row only makes `?.focus()` skip it, as deleting does
                  if (el) rowRefs.current.set(tx.id, el)
                  else rowRefs.current.delete(tx.id)
                }}
                data-list-row
                data-testid={`tx-row-${tx.id}`}
                data-tx-id={tx.id}
                data-tx-type={tx.type}
                data-tx-deleted={tx.deletedAt ? 'true' : undefined}
                aria-busy={draftIdOfRow(tx.id) ? true : undefined}
                tabIndex={tx.id === stopId ? 0 : -1}
                aria-selected={selected}
                onFocus={(e) => {
                  if (e.target === e.currentTarget) setFocusedId(tx.id)
                }}
                onClick={() => {
                  setFocusedId(tx.id)
                  onOpen(tx)
                }}
                onKeyDown={(e) => onRowKeyDown(e, tx, i)}
                className={cn(
                  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                  'group cursor-pointer border-b border-border/60 transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  selected && 'bg-accent shadow-[inset_2px_0_0_var(--primary)] hover:bg-accent',
                  tx.deletedAt && 'text-muted-foreground',
                )}
              >
                <td
                  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                  className={cn(td, 'tabular-nums text-muted-foreground')}
                >
                  {date.day}
                  {/* The narrow date track breaks before the year, so the columns keep their width. */}
                  {date.year ? (
                    <>
                      {date.year.slice(0, 1)}
                      <wbr />
                      {date.year.slice(1)}
                    </>
                  ) : null}
                </td>
                <td className={td}>
                  {/* A status too long to stand beside the name goes under it, and the name keeps its width. */}
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0 flex-[1_1_7rem] break-words font-medium">
                      {/* SR-L-2: a row with no party and no project is titled by its type, never blank. */}
                      {counterpartyTitle(tx, role, currentUserId, company) ||
                        i18n._(TYPE_LABEL_MESSAGES[tx.type])}
                    </span>
                    <span className="flex shrink-0 flex-wrap justify-end gap-1">
                      <RowStatusPill tx={tx} />
                      {tx.adminPeriod ? <AdminPeriodBadge /> : null}
                      {hasSalaryConflict(tx, role) ? <SalaryConflictBadge /> : null}
                    </span>
                  </div>
                </td>
                <td
                  className={cn(
                    td,
                    // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                    'whitespace-nowrap text-right font-medium tabular-nums',
                    figure.tone === 'positive' && !tx.deletedAt && 'text-emerald-400',
                  )}
                >
                  {figure.text}
                </td>
                <td className={cn(td, SHOW_CHECK)}>
                  {hasReceipt ? (
                    <Paperclip aria-label={t`Чек прикріплено`} role="img" className="size-4" />
                  ) : null}
                </td>
                <td
                  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                  className={cn('px-2 py-1 align-top', SHOW_TYPE, 'text-muted-foreground')}
                >
                  <span className={TWO_LINES}>{i18n._(TYPE_LABEL_MESSAGES[tx.type])}</span>
                </td>
                <td
                  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                  className={cn('px-2 py-1 align-top', SHOW_PROJECT, 'text-muted-foreground')}
                >
                  <span className={TWO_LINES}>{rowPlace(tx, locale) ?? t`Без проєкту`}</span>
                </td>
                {/* As high as the menu button and the border: a waiting row has no button, and must not grow when saved. */}
                <td className="h-[45px] px-2 py-1.5 text-right align-top pointer-coarse:h-[57px]">
                  {/* A row that is not on the server yet has nothing to act on. */}
                  {draftIdOfRow(tx.id) === null && (
                    <RowActionMenu
                      tx={tx}
                      role={role}
                      currentUserId={currentUserId}
                      onOpen={onOpen}
                      open={menuId === tx.id}
                      // The menu that closes speaks after the one that has just opened: it closes only itself.
                      onOpenChange={(o) =>
                        setMenuId((open) => (o ? tx.id : open === tx.id ? null : open))
                      }
                      {...handlers}
                      className={cn(
                        // Stryker disable next-line StringLiteral: hover / focus / coarse-pointer visibility classes; jsdom applies no :hover or media queries
                        'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 data-[state=open]:opacity-100',
                        selected && 'opacity-100',
                        // R3-05: a row with a primary action keeps «…» visible at ≥ 1440.
                        !selected && hasPrimary && 'min-[1440px]:opacity-100',
                      )}
                    />
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
