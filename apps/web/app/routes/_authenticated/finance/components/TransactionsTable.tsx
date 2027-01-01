import { useEffect, useMemo, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Check, ReceiptText, Search, X, Trash2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatMonthLabel, type TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { useSearchShortcut, useShortcuts } from '@/lib/shortcuts'
import { trackFeatureClick } from '@/lib/telemetry'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  STATUS_LABEL_MESSAGES,
  statusLabelMessage,
  TYPE_LABEL_MESSAGES,
  tValues,
  typeLabelMessage,
  type ExchangeRates,
} from '../constants'
import { useShownPartyNames } from './transaction-row/shown-parties'
import {
  applyFinanceSearch,
  DEFAULT_PAGE_SIZE,
  hasActiveFilters,
  isValidateQueueRow,
  patchSearch,
  resetFilters,
  type FinanceSearch,
  type FinanceSort,
} from '../finance-search'
import { DeskTable } from './DeskTable'
import { PinnedDrafts } from './PinnedDrafts'
import { Pagination } from './Pagination'
import { NoMatches } from './NoMatches'
import {
  ColdOfflineState,
  LoadErrorState,
  RatesNotice,
  StaleDataNotice,
  useOnline,
} from './ListStateNotices'

// ── Shared UI primitives ───────────────────────────────────────────────────────

type SortDir = 'asc' | 'desc'

const CREATE_KEY_LABEL = msg`Нова транзакція`
// Module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const TX_COUNT = msg`{count, plural, one {# транзакція} few {# транзакції} many {# транзакцій} other {# транзакції}}`

function FilterBar({
  search,
  onSearch,
  filterSlot,
  sortSlot,
  onClear,
  hasActive,
  countSlot,
}: {
  search: string
  onSearch: (v: string) => void
  filterSlot?: React.ReactNode
  sortSlot?: React.ReactNode
  onClear: () => void
  hasActive: boolean
  countSlot?: React.ReactNode
}) {
  const { t } = useLingui()
  const searchRef = useRef<HTMLInputElement>(null)
  useSearchShortcut(searchRef)
  // §3.3: one row that never wraps; search 220 px, 300 px once the toolbar is 960 px wide (a 1280
  // viewport without the panel; a container query, so the docked panel narrows it back). Below 800 px
  // (1440 beside the docked panel) the search and the lists shrink and the reset is an icon.
  // Above it only the search gives way, so the longest status stays whole at 1280.
  return (
    <div
      data-testid="finance-toolbar"
      className="@container flex flex-nowrap items-center gap-1.5 xl:gap-2 px-4 py-3 border-b border-border"
    >
      <div
        data-testid="finance-search-field"
        className="relative w-[220px] min-w-[148px] shrink-[999] @max-[800px]:w-[148px] @max-[800px]:min-w-[100px] @min-[960px]:w-[300px]"
      >
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
        <Input
          ref={searchRef}
          type="search"
          // `q` is capped at 200 by the URL schema; a longer text would never filter (CR-FIN-L-2).
          maxLength={200}
          enterKeyHint="search"
          // The empty field keeps no room for the clear button: beside the docked panel it is 100 px at least.
          className="pl-8 h-8 text-sm pointer-coarse:h-11 pointer-coarse:text-base [&:placeholder-shown::-webkit-search-cancel-button]:hidden"
          aria-label={t`Пошук транзакцій`}
          placeholder={t`Пошук`}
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
          className="h-8 shrink-0 gap-1 text-muted-foreground @max-[800px]:px-2 pointer-coarse:h-11 pointer-coarse:min-w-11"
          onClick={onClear}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
          <span className="@max-[800px]:sr-only">{t`Скинути`}</span>
        </Button>
      )}
      {countSlot}
    </div>
  )
}

// Stryker disable next-line StringLiteral: the item value and the check read the same constant, so any value behaves the same
const TOGGLE_VALUE = '__toggle'

function FilterSelect({
  value,
  onChange,
  placeholder,
  options,
  toggle,
  className,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  options: { value: string; label: string }[]
  /** A switch folded into the listbox (§3.3 docked panel); selecting it never changes `value`. */
  toggle?: { label: string; pressed: boolean; onToggle: () => void } | undefined
  className?: string
}) {
  return (
    <Select
      value={value}
      // Stryker disable next-line OptionalChaining: the toggle item is rendered only with `toggle`, so `?.` never meets undefined
      onValueChange={(v) => (v === TOGGLE_VALUE ? toggle?.onToggle() : onChange(v))}
    >
      <SelectTrigger
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
          'h-8 text-xs w-auto min-w-32 max-w-44 @max-[800px]:min-w-20 pointer-coarse:h-11',
          className,
        )}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{placeholder}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
        {toggle && (
          <>
            <SelectSeparator />
            <SelectItem value={TOGGLE_VALUE} data-testid="finance-status-show-deleted">
              {toggle.label}
              {toggle.pressed && (
                <Check
                  aria-hidden="true"
                  data-testid="finance-status-deleted-check"
                  className="absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2"
                />
              )}
            </SelectItem>
          </>
        )}
      </SelectContent>
    </Select>
  )
}

function EmptyState({ canCreate }: { canCreate: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 py-14 text-center text-sm text-muted-foreground">
      <ReceiptText aria-hidden="true" className="size-7" />
      {!canCreate ? (
        // PR #1601 QA-MED-1: no «Нова транзакція» button for this viewer, so no pointer to it.
        <Trans>Транзакцій поки немає</Trans>
      ) : (
        // COPY-M-fin-6: names the reason (nothing recorded yet) AND the next
        // step (the button that fixes it), quoting the SAME label the
        // toolbar's own «Нова транзакція» button carries below.
        <Trans>Транзакцій ще немає. Створіть першу кнопкою «Нова транзакція»</Trans>
      )}
    </div>
  )
}

const NO_ROWS: TransactionDto[] = []

// ── Transactions table ─────────────────────────────────────────────────────────

// Search writes `q` after 250 ms of no typing (§6.2).
const SEARCH_DEBOUNCE_MS = 250

export function TransactionsTable({
  transactions,
  loading,
  error = false,
  updatedAt = 0,
  onRetry,
  role,
  canCreate,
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
  onEditManagerAttribution,
  showDeleted,
  onToggleShowDeleted,
  selectedId,
  onMove,
  onCreate,
  foldDeleted,
  ratesFailed = false,
  onRetryRates = () => undefined,
}: {
  transactions: TransactionDto[]
  loading: boolean
  /** §9.3: the list query failed (cached rows keep showing with a stamped notice). */
  error?: boolean
  /** `dataUpdatedAt` of the list query: the stamp of the §9.3 notices; 0 = nothing cached. */
  updatedAt?: number
  onRetry?: () => void
  role: string
  /** The viewer has the «Нова транзакція» action — same capability that renders the page's button. */
  canCreate: boolean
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
   * an admin's personal funds. Reaches the row's «…» menu.
   */
  onSettleSeniorPayout: (tx: TransactionDto) => void
  /**
   * Opens PayoutDetailDialog for PENDING_PAYMENT rows. Reaches the row's
   * «…» menu; receives the payout_request id (already resolved by the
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
   * (attach/replace). Reaches the row's «…» menu — RBAC/status
   * gate is `canAttachReceipt`, applied inside the row.
   */
  onAttachReceipt?: (tx: TransactionDto) => void
  onDetail: (tx: TransactionDto) => void
  /**
   * task-soft-delete-and-money-audit. ADMIN-only restore action, reaching
   * the row's «…» menu (which additionally gates it to
   * ADMIN + an already-deleted row).
   */
  onRestore?: (tx: TransactionDto) => void
  /** ADMIN-only: change the manager this salary or settlement counts for. */
  onEditManagerAttribution?: (tx: TransactionDto) => void
  /**
   * task-soft-delete-and-money-audit (AC3). «Показать удалённые» toggle —
   * only rendered when the caller passes `onToggleShowDeleted` (i.e. the
   * viewer is ADMIN; see FinancePage). Default OFF, matching the
   * server's default-hidden list.
   */
  showDeleted?: boolean
  onToggleShowDeleted?: () => void
  /** The row whose side panel is open (§3.3). */
  selectedId?: string | null
  /** ↑ / ↓ moved the row focus; the docked panel retargets (§3.3). */
  onMove?: (tx: TransactionDto) => void
  /** `C` opens create (§6.3); passed only when the viewer may create. */
  onCreate?: () => void
  /** The exchange rates did not load. */
  ratesFailed?: boolean
  onRetryRates?: () => void
  /** The docked panel is open: the deleted toggle moves into the status listbox (§3.3). */
  foldDeleted?: boolean
}) {
  const { t } = useLingui()
  const online = useOnline()
  // SOL3-L-2: a cached empty result is data too (`dataUpdatedAt` set), not «nothing loaded».
  const cached = !!updatedAt || transactions.length > 0
  // Nothing is counted before there is something to count: «0 транзакцій» would be a claim.
  const hasData = !loading && !(error && !cached)
  const locale = useLocale()
  useShortcuts(
    onCreate ? [{ key: 'c', label: CREATE_KEY_LABEL, group: 'general', run: onCreate }] : [],
  )
  const shownPartyNames = useShownPartyNames(role)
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
        label: t(typeLabelMessage(value as keyof typeof TYPE_LABEL_MESSAGES)),
      })),
    [t],
  )
  const STATUS_OPTIONS = useMemo(
    () =>
      (Object.keys(STATUS_LABEL_MESSAGES) as (keyof typeof STATUS_LABEL_MESSAGES)[]).map(
        (value) => ({ value, label: t(statusLabelMessage(value, search.type)) }),
      ),
    [t, search.type],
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
      // Stryker disable next-line MethodExpression: the URL parse trims `q` again, so an untrimmed text sends the same query
      () => onSearchChange(patchSearch(search, { q: searchText.trim() || undefined })),
      SEARCH_DEBOUNCE_MS,
    )
    return () => clearTimeout(id)
  }, [searchText, urlQ, search, onSearchChange])

  const sortKey: FinanceSort = search.sort ?? 'date'
  const sortDir: SortDir = search.dir ?? 'desc'
  const toggleSort = (key: FinanceSort) => {
    // Same header flips the direction; a new header starts at desc (§6.3).
    // Stryker disable next-line StringLiteral: the URL parse drops an unknown dir and 'desc' is the default, so the last fallback is equivalent ('asc' is pinned by tests)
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
        partyNames: shownPartyNames,
      }),
    [transactions, search, role, rates, currentUserId, t, shownPartyNames],
  )

  // One «Скинути» rule (§6.1, P6): it clears filters, sort and page and keeps `q`; the search
  // field clears itself (type="search").
  const canReset = hasActiveFilters(search) || search.sort !== undefined || search.dir !== undefined
  const onClear = () => onSearchChange(resetFilters(search))
  const toggleDeleted = () => {
    // Stryker disable next-line OptionalChaining: both callers (the toggle button and the folded item) exist only when the handler is passed
    onToggleShowDeleted?.()
    trackFeatureClick('finance-filter-change')
  }

  // §3.3 / M22: the ADMIN preset hides under the phone chip's rule (any other filter, empty queue);
  // while on it stays, pressed, so one press clears it.
  const queueCount = useMemo(() => transactions.filter(isValidateQueueRow).length, [transactions])
  const showPreset =
    role === 'ADMIN' &&
    (search.queue !== undefined || (queueCount > 0 && !hasActiveFilters(search)))
  // Its place is kept until the list says whether there is anything to validate.
  const isPresetAwaited = role === 'ADMIN' && loading && !showPreset && !hasActiveFilters(search)
  const narrowed = search.q !== undefined || hasActiveFilters(search)
  const shown = view.total
  const total = transactions.length

  return (
    <>
      {/* FilterBar always visible — chrome-in-place */}
      <FilterBar
        search={searchText}
        onSearch={setSearchText}
        filterSlot={
          <>
            <FilterSelect
              // Stryker disable next-line StringLiteral: an empty value shows the placeholder, the same text as the «all» item
              value={search.type ?? 'all'}
              onChange={(v) => {
                onSearchChange(
                  patchSearch(search, {
                    // Stryker disable next-line ConditionalExpression,StringLiteral: the URL parse drops 'all' as an unknown type, so passing it through is equivalent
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
              className="max-w-70"
              // Stryker disable next-line StringLiteral: an empty value shows the placeholder, the same text as the «all» item
              value={search.status ?? 'all'}
              onChange={(v) => {
                onSearchChange(
                  patchSearch(search, {
                    // Stryker disable next-line ConditionalExpression,StringLiteral: the URL parse drops 'all' as an unknown status, so passing it through is equivalent
                    status: v === 'all' ? undefined : (v as FinanceSearch['status']),
                  }),
                )
                trackFeatureClick('finance-filter-change')
              }}
              placeholder={t`Усі статуси`}
              options={STATUS_OPTIONS}
              toggle={
                foldDeleted && onToggleShowDeleted
                  ? { label: t`Показати видалені`, pressed: !!showDeleted, onToggle: toggleDeleted }
                  : undefined
              }
            />
            {search.month && (
              <Button
                variant="outline"
                data-testid="finance-month-chip"
                aria-label={t`Прибрати фільтр: ${formatMonthLabel(search.month, locale)}`}
                onClick={() => onSearchChange(patchSearch(search, { month: undefined }))}
                className="h-8 shrink-0 gap-1 border-primary px-2.5 text-xs text-primary pointer-coarse:h-11"
              >
                {formatMonthLabel(search.month, locale)}
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </Button>
            )}
            {/* task-soft-delete-and-money-audit (AC3). Only rendered for
                ADMIN (FinancePage passes the handler only for
                those roles). Default OFF — matches the server's
                default-hidden list; explicit toggle widens it. */}
            {onToggleShowDeleted && !foldDeleted && (
              <button
                type="button"
                onClick={toggleDeleted}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors h-8 pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center',
                  showDeleted
                    ? 'border-destructive/40 bg-destructive/10 text-destructive'
                    : 'border-input-border bg-muted/30 text-muted-foreground hover:bg-muted/60',
                )}
                data-testid="finance-toggle-show-deleted"
                aria-pressed={!!showDeleted}
                aria-label={t`Показати видалені`}
              >
                <Trash2 aria-hidden="true" className="h-3 w-3 shrink-0" />
                {/* A narrow toolbar (docked panel) keeps one row: the label hides, the name stays. */}
                <span
                  data-testid="finance-toggle-show-deleted-label"
                  className="hidden @min-[720px]:inline"
                >
                  {t`Показати видалені`}
                </span>
              </button>
            )}
            {/* Last: it comes with the data and must not move the lists before it. */}
            {isPresetAwaited && (
              <Button
                asChild
                variant="outline"
                className="invisible h-8 shrink-0 gap-1.5 px-2.5 text-xs pointer-coarse:h-11"
              >
                <span aria-hidden="true" data-testid="finance-preset-place">
                  {t`Очікує валідації`}
                  <span className="px-1.5 text-xs leading-5 font-semibold">1</span>
                </span>
              </Button>
            )}
            {showPreset && (
              <Button
                variant="outline"
                data-testid="finance-preset-queue"
                aria-pressed={search.queue !== undefined}
                // WCAG 2.5.3: the accessible name starts with the visible label.
                aria-label={t`Очікує валідації: ${queueCount}`}
                onClick={() =>
                  onSearchChange(
                    patchSearch(search, { queue: search.queue ? undefined : 'validate' }),
                  )
                }
                className={cn(
                  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                  'h-8 shrink-0 gap-1.5 px-2.5 text-xs pointer-coarse:h-11',
                  search.queue && 'border-primary text-primary',
                )}
              >
                {t`Очікує валідації`}
                <span className="rounded-full bg-primary px-1.5 text-xs leading-5 font-semibold text-primary-foreground tabular-nums">
                  {queueCount}
                </span>
              </Button>
            )}
          </>
        }
        onClear={onClear}
        hasActive={canReset}
        countSlot={
          <span
            data-testid="finance-count"
            aria-live="polite"
            className={cn(
              // As wide for no number yet as for four digits.
              'ml-auto shrink-0 whitespace-nowrap pl-2 text-right text-sm text-muted-foreground tabular-nums @min-[960px]:min-w-33',
              // §3.3: below a 960 px toolbar the preset takes the count's room and the pager shows the
              // total. The count stays a live region (sr-only), and stays visible with no pager.
              showPreset &&
                view.showPager &&
                'sr-only @min-[960px]:not-sr-only @min-[960px]:ml-auto @min-[960px]:pl-2',
            )}
          >
            {!hasData
              ? null
              : narrowed
                ? t`${shown} з ${total}`
                : tValues(TX_COUNT, { count: total })}
          </span>
        }
      />
      {cached && onRetry ? (
        // §9.3: cached rows stay; one alert names the data's age (offline, or a failed refetch).
        <div className="px-4 pt-2 empty:hidden">
          <StaleDataNotice
            offline={!online}
            failed={error && !loading}
            updatedAt={updatedAt}
            onRetry={onRetry}
          />
        </div>
      ) : null}
      {ratesFailed && hasData ? (
        <div className="px-4 pt-2">
          <RatesNotice onRetry={onRetryRates} />
        </div>
      ) : null}
      <PinnedDrafts className="border-b border-border px-4 py-3" />
      {!online && !cached && onRetry ? (
        <ColdOfflineState onRetry={onRetry} />
      ) : error && !loading && !cached && onRetry ? (
        <LoadErrorState onRetry={onRetry} />
      ) : !loading && view.rows.length === 0 ? (
        narrowed ? (
          <NoMatches search={search} onSearchChange={onSearchChange} />
        ) : (
          <EmptyState canCreate={canCreate} />
        )
      ) : (
        <DeskTable
          loading={loading}
          rows={loading ? NO_ROWS : view.rows}
          role={role}
          currentUserId={currentUserId}
          rates={rates}
          handlers={{
            onValidate,
            onEdit,
            onAdminEdit,
            onDelete,
            onPaySalary,
            onAddSalaryPart,
            onSettleSeniorPayout,
            onOpenPayoutDetail,
            onConfirmPayout,
            ...(onInitiatePayout ? { onInitiatePayout } : {}),
            ...(onAttachReceipt ? { onAttachReceipt } : {}),
            ...(onRestore ? { onRestore } : {}),
            ...(onEditManagerAttribution ? { onEditManagerAttribution } : {}),
          }}
          selectedId={selectedId ?? null}
          sort={sortKey}
          dir={sortDir}
          onSort={toggleSort}
          onOpen={onDetail}
          onMove={(tx) => onMove?.(tx)}
        />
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
