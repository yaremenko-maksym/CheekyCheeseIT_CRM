import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { Search, ArrowUpDown, ChevronDown, X, Trash2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { trackFeatureClick } from '@/lib/telemetry'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { STATUS_LABEL_MESSAGES, TYPE_LABEL_MESSAGES, type ExchangeRates } from '../constants'
import {
  applyFinanceSearch,
  hasActiveFilters,
  patchSearch,
  resetFilters,
  type FinanceSearch,
  type FinanceSort,
} from '../finance-search'
import { DEFAULT_PAGE_SIZE } from '../hooks/usePaginatedFilter'
import { TransactionRow } from './TransactionRow'
import { Pagination } from './Pagination'

// ── Shared UI primitives ───────────────────────────────────────────────────────

type SortDir = 'asc' | 'desc'

function FilterBar({
  search,
  onSearch,
  filterSlot,
  sortSlot,
  onClear,
  hasActive,
}: {
  search: string
  onSearch: (v: string) => void
  filterSlot?: React.ReactNode
  sortSlot?: React.ReactNode
  onClear: () => void
  hasActive: boolean
}) {
  const { t } = useLingui()
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-border">
      <div className="relative flex-1 min-w-40">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
        <Input
          type="search"
          enterKeyHint="search"
          className="pl-8 h-8 text-sm"
          placeholder={t`Пошук…`}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
      </div>
      {filterSlot}
      {sortSlot}
      {hasActive && (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1 text-muted-foreground"
          onClick={onClear}
        >
          <X className="h-3.5 w-3.5" /> {t`Скинути`}
        </Button>
      )}
    </div>
  )
}

function SortButton({
  label,
  active,
  dir,
  onClick,
}: {
  label: string
  active: boolean
  dir: SortDir
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors h-8',
        active
          ? 'border-primary/40 bg-primary/10 text-primary'
          : 'border-border bg-muted/30 text-muted-foreground hover:bg-muted/60',
      )}
    >
      <ArrowUpDown className="h-3 w-3" />
      {label}
      {active && (
        <ChevronDown
          className={cn('h-3 w-3 transition-transform', dir === 'asc' && 'rotate-180')}
        />
      )}
    </button>
  )
}

function FilterSelect({
  value,
  onChange,
  placeholder,
  options,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  options: { value: string; label: string }[]
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 text-xs w-auto min-w-32 max-w-44">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{placeholder}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function EmptyState({ filtered }: { filtered: boolean }) {
  return (
    <div className="py-14 text-center text-sm text-muted-foreground">
      {filtered ? (
        // task-i18n-stage3d-pr1 (Task 1, Step 4). Same key wave (b) already
        // established for the filtered-empty state — one situation, one text,
        // not a second phrasing of "nothing here".
        <Trans>Нічого не знайдено — скиньте фільтри</Trans>
      ) : (
        // COPY-M-fin-6: names the reason (nothing recorded yet) AND the next
        // step (the button that fixes it), quoting the SAME label the
        // toolbar's own «Нова транзакція» button carries below.
        <Trans>Транзакцій ще немає — створіть першу кнопкою «Нова транзакція»</Trans>
      )}
    </div>
  )
}

// ── Transactions table ─────────────────────────────────────────────────────────

// Search writes `q` after 250 ms of no typing (§6.2).
const SEARCH_DEBOUNCE_MS = 250

export function TransactionsTable({
  transactions,
  loading,
  role,
  rates,
  currentUserId,
  search,
  onSearchChange,
  onValidate,
  onEdit,
  onAdminEdit,
  onDelete,
  onPaySalary,
  onAddSalaryPart,
  onSettleSeniorPayout,
  onOpenPayoutDetail,
  onInitiatePayout,
  onConfirmPayout,
  onAttachReceipt,
  onDetail,
  onRestore,
  showDeleted,
  onToggleShowDeleted,
}: {
  transactions: TransactionDto[]
  loading: boolean
  role: string
  rates: ExchangeRates | undefined
  /** URL state of the list (§6.1): filters, search, sort, page. */
  search: FinanceSearch
  /** Writes the next URL state (with `replace`). */
  onSearchChange: (next: FinanceSearch) => void
  currentUserId?: string | null
  onValidate: (tx: TransactionDto) => void
  onEdit: (tx: TransactionDto) => void
  onAdminEdit: (tx: TransactionDto) => void
  onDelete: (tx: TransactionDto) => void
  onPaySalary: (tx: TransactionDto) => void
  onAddSalaryPart: (tx: TransactionDto) => void
  /**
   * task-senior-settle-in-tx-row. ADMIN clicks «Выплатить» on a
   * SENIOR_PENDING_PAYOUT row (PENDING_PAYMENT) — settles the senior IOU from
   * the company account. Passed straight to TransactionRow.
   */
  onSettleSeniorPayout: (tx: TransactionDto) => void
  /**
   * Opens PayoutDetailDialog for PENDING_PAYMENT rows. Passed straight to
   * TransactionRow; receives the payout_request id (already resolved by the
   * row from tx.payoutRequestId).
   */
  onOpenPayoutDetail: (payoutRequestId: string) => void
  /**
   * feat/finance-payout-flow (#7). SENIOR clicks «Выплатить» on a VALIDATED
   * SENIOR_INCOME row — opens PayoutDialog pre-selecting that tx.
   */
  onInitiatePayout?: (txId: string) => void
  /**
   * Drop role - phase 3 (spec §8.4). Opens ConfirmPayoutDialog for an
   * ADMIN on PAYOUT rows in PENDING_PAYMENT.
   */
  onConfirmPayout: (tx: TransactionDto) => void
  /**
   * task-receipts-frontend. Opens `AttachReceiptSheet` for the row's tx
   * (attach/replace). Passed straight to `TransactionRow` — RBAC/status
   * gate is `canAttachReceipt`, applied inside the row.
   */
  onAttachReceipt?: (tx: TransactionDto) => void
  onDetail: (tx: TransactionDto) => void
  /**
   * task-soft-delete-and-money-audit. ADMIN-only restore action, passed
   * straight through to TransactionRow (which additionally gates it to
   * ADMIN + an already-deleted row).
   */
  onRestore?: (tx: TransactionDto) => void
  /**
   * task-soft-delete-and-money-audit (AC3). «Показать удалённые» toggle —
   * only rendered when the caller passes `onToggleShowDeleted` (i.e. the
   * viewer is ADMIN; see FinancePage). Default OFF, matching the
   * server's default-hidden list.
   */
  showDeleted?: boolean
  onToggleShowDeleted?: () => void
}) {
  const { t } = useLingui()
  // task-i18n-stage3d-pr1 (Task 1, Step 4, template G-fin). Moved off the
  // module level — a module-level `i18n._()` call would freeze every label at
  // whatever locale was active on first import (`constants.ts`'s own
  // `activeLocale()` doc explains the mechanism this avoids). The compiler
  // never drops manual memo deps. The `i18n` singleton keeps its identity
  // across `activate()`, so `[i18n, i18n.locale]` never invalidated; `t` is
  // re-bound on every locale switch, which is what recomputes the options.
  const TYPE_OPTIONS = useMemo(
    () =>
      Object.keys(TYPE_LABEL_MESSAGES).map((value) => ({
        value,
        label: t(TYPE_LABEL_MESSAGES[value as keyof typeof TYPE_LABEL_MESSAGES]),
      })),
    [t],
  )
  const STATUS_OPTIONS = useMemo(
    () =>
      Object.keys(STATUS_LABEL_MESSAGES).map((value) => ({
        value,
        label: t(STATUS_LABEL_MESSAGES[value as keyof typeof STATUS_LABEL_MESSAGES]),
      })),
    [t],
  )
  // The input keeps its own text so typing never waits for the router; the URL gets `q`
  // after the debounce. A `q` change from outside (Back, «Скинути фільтри») resyncs the input.
  const [searchText, setSearchText] = useState(search.q ?? '')
  const urlQ = search.q ?? ''
  // Adjust-during-render (not an effect): resync only when the URL disagrees with the text,
  // so our own debounced write never strips a trailing space the user is still typing.
  const [syncedQ, setSyncedQ] = useState(urlQ)
  if (syncedQ !== urlQ) {
    setSyncedQ(urlQ)
    if (searchText.trim() !== urlQ) setSearchText(urlQ)
  }
  useEffect(() => {
    if (searchText.trim() === urlQ) return
    const id = setTimeout(
      () => onSearchChange(patchSearch(search, { q: searchText.trim() || undefined })),
      SEARCH_DEBOUNCE_MS,
    )
    return () => clearTimeout(id)
  }, [searchText, urlQ, search, onSearchChange])

  const sortKey: FinanceSort = search.sort ?? 'date'
  const sortDir: SortDir = search.dir ?? 'desc'
  const toggleSort = (key: FinanceSort) => {
    // Same header flips the direction; a new header starts at desc (§6.3).
    const dir: SortDir = sortKey === key && sortDir === 'desc' ? 'asc' : 'desc'
    onSearchChange(patchSearch(search, { sort: key, dir }))
  }

  const view = useMemo(
    () =>
      applyFinanceSearch(transactions, search, {
        role,
        rates,
        currentUserId,
        companyLabel: t`Рахунок компанії`,
      }),
    [transactions, search, role, rates, currentUserId, t],
  )

  // One «Скинути» rule (§6.1, P6): it clears filters, sort and page and keeps `q`; the search
  // field clears itself (type="search").
  const canReset = hasActiveFilters(search) || search.sort !== undefined || search.dir !== undefined
  const onClear = () => onSearchChange(resetFilters(search))

  return (
    <>
      {/* FilterBar always visible — chrome-in-place */}
      <FilterBar
        search={searchText}
        onSearch={setSearchText}
        filterSlot={
          <>
            <FilterSelect
              value={search.type ?? 'all'}
              onChange={(v) => {
                onSearchChange(
                  patchSearch(search, {
                    type: v === 'all' ? undefined : (v as FinanceSearch['type']),
                  }),
                )
                // task-telemetry-web: Select onValueChange, not a DOM click —
                // the delegated [data-track] listener never sees it.
                trackFeatureClick('finance-filter-change')
              }}
              placeholder={t`Усі типи`}
              options={TYPE_OPTIONS}
            />
            <FilterSelect
              value={search.status ?? 'all'}
              onChange={(v) => {
                onSearchChange(
                  patchSearch(search, {
                    status: v === 'all' ? undefined : (v as FinanceSearch['status']),
                  }),
                )
                trackFeatureClick('finance-filter-change')
              }}
              placeholder={t`Усі статуси`}
              options={STATUS_OPTIONS}
            />
            {/* task-soft-delete-and-money-audit (AC3). Only rendered for
                ADMIN (FinancePage passes the handler only for
                those roles). Default OFF — matches the server's
                default-hidden list; explicit toggle widens it. */}
            {onToggleShowDeleted && (
              <button
                type="button"
                onClick={() => {
                  onToggleShowDeleted()
                  trackFeatureClick('finance-filter-change')
                }}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors h-8',
                  showDeleted
                    ? 'border-destructive/40 bg-destructive/10 text-destructive'
                    : 'border-border bg-muted/30 text-muted-foreground hover:bg-muted/60',
                )}
                data-testid="finance-toggle-show-deleted"
                aria-pressed={!!showDeleted}
              >
                <Trash2 className="h-3 w-3" />
                {t`Показати видалені`}
              </button>
            )}
          </>
        }
        sortSlot={
          <div className="flex gap-1.5">
            <SortButton
              label={t`Дата`}
              active={sortKey === 'date'}
              dir={sortDir}
              onClick={() => toggleSort('date')}
            />
            <SortButton
              label={t`Сума`}
              active={sortKey === 'amount'}
              dir={sortDir}
              onClick={() => toggleSort('amount')}
            />
          </div>
        }
        onClear={onClear}
        hasActive={canReset}
      />
      {loading ? (
        /* Skeleton rows inside table — thead stays, only data rows replaced */
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th className="py-3 px-4 text-left font-medium">{t`Тип`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Учасник / Проєкт`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Сума`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Дата`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Статус`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Дії`}</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 6 }).map((_, i) => (
                <tr key={i} className="border-b border-border/50">
                  <td className="py-3 px-4" colSpan={6}>
                    <Skeleton className="h-5 w-full" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : view.rows.length === 0 ? (
        <EmptyState filtered={search.q !== undefined || hasActiveFilters(search)} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th className="py-3 px-4 text-left font-medium">{t`Тип`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Учасник / Проєкт`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Сума`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Дата`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Статус`}</th>
                <th className="py-3 px-4 text-left font-medium">{t`Дії`}</th>
              </tr>
            </thead>
            <tbody>
              {/* task-finance-sort-date-and-jump (AC4). `mode="popLayout"`
                  removes exiting elements from flow via `position: absolute`
                  so siblings can reflow immediately — but a `<tr>` cannot be
                  meaningfully absolutely positioned: it falls out of the
                  table's layout context and jumps to the top-left of the
                  nearest positioned ancestor. Re-sorting keeps every row's
                  key but changes their order, which popLayout treats as a
                  reflow for the WHOLE list — hence the entire table visibly
                  jumping on every sort toggle. `mode="sync"` (the default —
                  named explicitly so it isn't mistaken for an oversight)
                  keeps the enter/exit animations below and drops only the
                  absolute-positioning reflow trick, which tables can't use
                  anyway. */}
              <AnimatePresence mode="sync" initial={false}>
                {view.rows.map((tx) => (
                  <TransactionRow
                    key={tx.id}
                    tx={tx}
                    role={role}
                    rates={rates}
                    currentUserId={currentUserId ?? null}
                    transactions={transactions}
                    onValidate={onValidate}
                    onEdit={onEdit}
                    onAdminEdit={onAdminEdit}
                    onDelete={onDelete}
                    onPaySalary={onPaySalary}
                    onAddSalaryPart={onAddSalaryPart}
                    onSettleSeniorPayout={onSettleSeniorPayout}
                    onOpenPayoutDetail={onOpenPayoutDetail}
                    {...(onInitiatePayout ? { onInitiatePayout } : {})}
                    onConfirmPayout={onConfirmPayout}
                    {...(onAttachReceipt ? { onAttachReceipt } : {})}
                    {...(onRestore ? { onRestore } : {})}
                    onClick={onDetail}
                  />
                ))}
              </AnimatePresence>
            </tbody>
          </table>
        </div>
      )}
      {/* A-5: the pager shows only from 51 matching rows. */}
      {!loading && view.showPager && (
        <Pagination
          page={view.page}
          totalPages={view.pageCount}
          totalItems={view.total}
          pageSize={DEFAULT_PAGE_SIZE}
          onPage={(p) => onSearchChange(patchSearch(search, { page: p }))}
        />
      )}
    </>
  )
}
