import { useEffect, useMemo, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { t } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import {
  ArrowDown,
  ArrowUp,
  Paperclip,
  ReceiptText,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { formatMonthLabel, type TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { ListRow } from '@/components/ui/list-row'
import { Skeleton } from '@/components/ui/skeleton'
import { RowSkeleton } from '@/components/ui/skeletons'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useLocale } from '@/lib/i18n'
import { draftIdOfRow } from '../draft-view'
import { covers, useRowFailures } from '../row-failures'
import { useRowWritesSnapshot } from '../row-writes'
import { useEdits } from '../edit-writes'
import { cn } from '@/lib/utils'
import { statusLabelMessage, TYPE_LABEL_MESSAGES, type ExchangeRates, tValues } from '../constants'
import {
  applyFinanceSearch,
  hasActiveFilters,
  isValidateQueueRow,
  patchSearch,
  type FinanceSearch,
} from '../finance-search'
import { amountFigure, counterpartyTitle, rowPlace } from '../list-view'
import { NoMatches } from './NoMatches'
import { RowStatusPill, useWriteStateText } from './RowStatusPill'
import { AdminPeriodBadge } from './TransactionRow'
import { FinanceFilterSheet, SORT_OPTIONS, sortPatch, sortValueOf } from './FinanceFilterSheet'
import { DayGroups, LIST_CARD } from './DayGroups'
import {
  ColdOfflineState,
  ListState,
  LoadErrorState,
  RatesNotice,
  StaleDataNotice,
  useOnline,
} from './ListStateNotices'
import { PinnedDrafts } from './PinnedDrafts'
import {
  buildRowActionItems,
  RowActionMenu,
  type RowActionHandlers,
  type RowActionItem,
} from './RowActionButtons'
import { SwipeRow, type SwipeTile } from './SwipeRow'
import { partiesFor, partyText, type PartyViewer } from './transaction-row/tx-parties'
import { useShownPartyNames } from './transaction-row/shown-parties'
import { SharedTransferBadge } from './transaction-row/SharedTransfer'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const ACTIVE_FILTERS = msg`Фільтри, активних: {count}`

/** The phone renders from memory in 50-row batches; the window is internal and never shown (R3-07). */
const BATCH = 50
const SEARCH_DEBOUNCE_MS = 250

export interface TransactionListProps {
  transactions: TransactionDto[]
  loading: boolean
  /** The first load failed and nothing is cached (§4 «Error (no data)»). */
  error: boolean
  onRetry: () => void
  role: string
  rates: ExchangeRates | undefined
  currentUserId: string | null | undefined
  /** Names a MANAGER on his own payout when its receiver is absent. */
  currentUserName?: string | undefined
  search: FinanceSearch
  onSearchChange: (next: FinanceSearch) => void
  onDetail: (tx: TransactionDto) => void
  /** The selected row of the tablet pane (≥ 900): `bg-raised` + `aria-current`. */
  selectedId?: string | null
  /** The transaction the page began with: its row is listed from the start, whatever its batch. */
  firstId?: string | null
  /** `dataUpdatedAt` of the list query: the stamp of the refetch-failed notice (§9.3). */
  updatedAt?: number
  /** Row writes for the swipe tiles (§6.2); without them no row swipes. */
  actionHandlers?: RowActionHandlers
  /** The one-pane tablet: a row with actions carries its «…» menu. */
  hasRowMenus?: boolean
  /** The exchange rates did not load. */
  ratesFailed?: boolean
  onRetryRates?: () => void
}

/**
 * §6.2 swipe tiles: the viewer's primary action for the row, then «Редагувати» + «Видалити» where
 * the row allows them (the same §1.2 gates as the detail buttons, through `buildRowActionItems`).
 */
export function swipeTilesFor(items: RowActionItem[]): SwipeTile[] {
  const primary = items.find((i) => i.kind === 'primary')
  const tile = (i: RowActionItem, tone: SwipeTile['tone']): SwipeTile => ({
    key: i.key,
    label: i.label,
    icon: i.icon,
    tone,
    run: i.run,
    ...(i.disabledReason ? { disabledReason: i.disabledReason } : {}),
  })
  return [
    ...(primary ? [tile(primary, 'primary')] : []),
    ...items.filter((i) => i.key === 'edit').map((i) => tile(i, 'edit')),
    ...items.filter((i) => i.key === 'delete').map((i) => tile(i, 'del')),
  ]
}

/**
 * The spoken direction: the pair `FromTo` shows. A missing side is left out, never read as «—», and
 * a sender the title already names is not read twice. A person who receives gets a label before the
 * name, so no name ever needs inflecting; what an expense paid for is no recipient and gets none.
 */
function spokenParties(
  tx: TransactionDto,
  viewer: PartyViewer,
  company: string,
  title: string,
): Record<'names' | 'spoken', (string | null)[]> {
  const pair = partiesFor(tx, viewer, company)
  const from = pair && partyText(pair.from)
  // A kind no flow books has no pair: the receiver it names is still spoken.
  const to = pair ? partyText(pair.to) : tx.receiverName
  const isPerson = !pair || pair.to.name !== null
  const parts = [from === title ? null : from, isPerson && to ? t`отримувач: ${to}` : to]
  return {
    names: [from, to],
    spoken: parts,
  }
}

export function TransactionList({
  transactions,
  loading,
  error,
  onRetry,
  role,
  rates,
  currentUserId,
  currentUserName,
  search,
  onSearchChange,
  onDetail,
  selectedId = null,
  firstId = null,
  actionHandlers,
  updatedAt,
  hasRowMenus = false,
  ratesFailed = false,
  onRetryRates = () => undefined,
}: TransactionListProps) {
  const { t, i18n } = useLingui()
  const writes = useRowWritesSnapshot()
  const edits = useEdits()
  const failures = useRowFailures()
  const writeStateText = useWriteStateText()
  const online = useOnline()
  const locale = useLocale()
  const company = t`Рахунок компанії`
  const shownPartyNames = useShownPartyNames(role)
  const isAdmin = role === 'ADMIN'
  const [filtersOpen, setFiltersOpen] = useState(false)

  // Same debounce contract as the desktop toolbar: the input owns its text, the URL gets `q` later.
  const [searchText, setSearchText] = useState(search.q ?? '')
  const urlQ = search.q ?? ''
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

  const view = useMemo(
    () =>
      applyFinanceSearch(transactions, search, {
        role,
        rates,
        currentUserId,
        companyLabel: company,
        partyNames: shownPartyNames,
        paged: false,
      }),
    [transactions, search, role, rates, currentUserId, company, shownPartyNames],
  )
  const queueCount = useMemo(() => transactions.filter(isValidateQueueRow).length, [transactions])

  // A new filter, search or sort starts again at the first batch.
  const searchKey = JSON.stringify(search)
  const [limit, setLimit] = useState(BATCH)
  const [limitKey, setLimitKey] = useState(searchKey)
  if (limitKey !== searchKey) {
    setLimitKey(searchKey)
    setLimit(BATCH)
  }
  const firstCount = view.rows.findIndex((tx) => tx.id === firstId) + 1
  const shown = view.rows.slice(0, Math.max(limit, firstCount))
  const hasMore = view.rows.length > shown.length
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = sentinel.current
    // Stryker disable next-line LogicalOperator: the sentinel exists exactly when there is more, so `!node && !hasMore` equals `!node || !hasMore`
    if (!node || !hasMore || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setLimit((n) => n + BATCH)
    })
    io.observe(node)
    return () => io.disconnect()
  }, [hasMore, shown.length])

  const filtered = hasActiveFilters(search)
  const narrowed = filtered || !!search.q
  // SOL3-L-2: a cached empty result is data too (`dataUpdatedAt` set), not «nothing loaded».
  const cached = !!updatedAt || transactions.length > 0
  const hasData = !loading && !(error && !cached)
  const activeCount = [
    search.type,
    search.status,
    search.month,
    search.deleted,
    search.queue,
  ].filter((v) => v !== undefined).length

  const chips: {
    key: string
    label: string
    remove: Partial<Record<keyof FinanceSearch, undefined>>
  }[] = []
  if (search.queue)
    // Stryker disable next-line StringLiteral: React-key only; the keys stay distinct, so no render changes (the label literal on the line is pinned by tests)
    chips.push({ key: 'queue', label: t`Можна валідувати`, remove: { queue: undefined } })
  if (search.type)
    chips.push({
      // Stryker disable next-line StringLiteral: React-key only; the keys stay distinct, so no render changes (the label literal on the line is pinned by tests)
      key: 'type',
      label: t`Тип: ${i18n._(TYPE_LABEL_MESSAGES[search.type])}`,
      remove: { type: undefined },
    })
  if (search.status)
    chips.push({
      // Stryker disable next-line StringLiteral: React-key only; the keys stay distinct, so no render changes (the label literal on the line is pinned by tests)
      key: 'status',
      label: t`Статус: ${i18n._(statusLabelMessage(search.status, search.type))}`,
      remove: { status: undefined },
    })
  if (search.month)
    chips.push({
      // Stryker disable next-line StringLiteral: React-key only; the keys stay distinct, so no render changes (the label literal on the line is pinned by tests)
      key: 'month',
      label: formatMonthLabel(search.month, locale),
      remove: { month: undefined },
    })
  if (search.deleted)
    // Stryker disable next-line StringLiteral: React-key only; the keys stay distinct, so no render changes (the label literal on the line is pinned by tests)
    chips.push({ key: 'deleted', label: t`З видаленими`, remove: { deleted: undefined } })

  const sortValue = sortValueOf(search)
  const sortLabel = { date: t`Дата`, amount: t`Сума`, description: t`Опис` }[search.sort ?? 'date']
  const SortIcon = (search.dir ?? 'desc') === 'desc' ? ArrowDown : ArrowUp

  const renderRow = (tx: TransactionDto) => {
    const { text: figure, tone } = amountFigure(tx, role, currentUserId, rates)
    const hasReceipt = !!(tx.receiptDocumentId || tx.receiptExternalUrl)
    const pill = <RowStatusPill tx={tx} />
    const write = writes.get(tx.id)
    const writeState = writeStateText(
      write,
      edits.find((edit) => edit.tx.id === tx.id),
    )
    const isRefused = failures.some((failure) => covers(failure, tx.id))
    const items = actionHandlers
      ? buildRowActionItems(tx, role, currentUserId, actionHandlers, (d) => i18n._(d), write)
      : []
    // §7 Structure: «title, direction, type, amount, status»; the arrow reads «до», «≈» reads
    // «приблизно», and the status is named even where the pill is hidden (OP-7).
    const isOptimistic = draftIdOfRow(tx.id) !== null
    const status = isOptimistic
      ? t`Зберігаємо`
      : writeState.join(', ') ||
        (tx.deletedAt ? t`Видалено` : i18n._(statusLabelMessage(tx.status, tx.type)))
    const title = counterpartyTitle(tx, role, currentUserId, company)
    const place = rowPlace(tx, locale)
    const viewer = { id: currentUserId, displayName: currentUserName, role }
    const parties = spokenParties(tx, viewer, company, title)
    const rowName = [
      title,
      ...parties.spoken,
      i18n._(TYPE_LABEL_MESSAGES[tx.type]),
      // Line 2 shows the project or the salary month; it is read once, here unless a party already is the project.
      place && ![title, ...parties.names].includes(place) ? place : '',
      // Stryker disable next-line Regex: «≈» only ever leads the figure and is followed by one space, so dropping the anchor or the `*` matches the same text
      figure.replace(/^≈\s*/, `${t`приблизно`} `),
      status,
      isRefused ? t`Не збережено` : '',
      tx.adminPeriod ? t`Попередній період` : '',
      tx.isTransferShared ? t`Спільний переказ` : '',
    ]
      .filter(Boolean)
      .join(', ')
    return (
      <li
        key={tx.id}
        data-testid="finance-list-row"
        data-list-row
        data-tx-id={tx.id}
        aria-busy={isOptimistic || undefined}
        // The colour is muted, not the row: at 60 % opacity the small text fell under the 4.5:1 contrast.
        className={cn(tx.deletedAt && '[&_[data-slot=list-row]]:text-muted-foreground')}
      >
        <SwipeRow tiles={swipeTilesFor(items)}>
          <div className="flex items-start">
            <div className="min-w-0 flex-1">
              <ListRow
                // SR-L-2: a row with no party and no project is titled by its type, never blank.
                title={title || i18n._(TYPE_LABEL_MESSAGES[tx.type])}
                label={rowName}
                meta={
                  <span
                    className={
                      tone === 'positive' && !tx.deletedAt ? 'text-emerald-400' : undefined
                    }
                  >
                    {figure}
                  </span>
                }
                type={i18n._(TYPE_LABEL_MESSAGES[tx.type])}
                project={
                  tx.adminPeriod || tx.isTransferShared ? (
                    <>
                      {place ? <span className="mr-2">{place}</span> : null}
                      {/* Beside the status they would take the width of the name on a phone. */}
                      <span
                        className="inline-flex flex-wrap gap-1.5 align-middle"
                        data-testid="tx-row-marks"
                      >
                        {tx.adminPeriod ? <AdminPeriodBadge /> : null}
                        {tx.isTransferShared ? <SharedTransferBadge /> : null}
                      </span>
                    </>
                  ) : (
                    place || undefined
                  )
                }
                trailing={
                  // SOL3-M-7: a write marker needs the slot on a paid row too.
                  isOptimistic ||
                  tx.deletedAt ||
                  tx.status !== 'PAID' ||
                  hasReceipt ||
                  isRefused ||
                  writeState.length > 0 ? (
                    <>
                      {pill}
                      {hasReceipt ? (
                        <Paperclip aria-label={t`Чек прикріплено`} className="size-4 self-center" />
                      ) : null}
                    </>
                  ) : undefined
                }
                selected={selectedId === tx.id}
                onPress={() => onDetail(tx)}
              />
            </div>
            {hasRowMenus && (
              // The track is kept on a row without actions, so the amounts stand in one column.
              <div className="w-13 shrink-0 pt-2">
                {items.length > 0 && (
                  <RowActionMenu
                    tx={tx}
                    role={role}
                    currentUserId={currentUserId}
                    onOpen={onDetail}
                    {...actionHandlers}
                    className="size-11"
                  />
                )}
              </div>
            )}
          </div>
        </SwipeRow>
      </li>
    )
  }

  const card = LIST_CARD
  const byDay = (search.sort ?? 'date') === 'date'
  let body: React.ReactNode
  // §9.3 cold offline: nothing cached and no connection; a paused first load is not a skeleton.
  if (!online && !cached) {
    body = <ColdOfflineState onRetry={onRetry} />
  } else if (loading) {
    body = (
      <div
        role="status"
        aria-label={t`Завантаження транзакцій`}
        // With rows the place of the notice about old data stands above them and takes one more gap.
        // Stryker disable next-line StringLiteral: layout only; finance-places.spec.ts measures it.
        className="mt-3"
      >
        {/* The place of the first day header, so the rows do not move down when they arrive. */}
        {byDay ? (
          <div data-testid="finance-list-skeleton-day" className="px-4 py-2">
            <Skeleton className="h-4 w-24" />
          </div>
        ) : null}
        <ul
          className={cn(
            card,
            // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
            'mx-4',
          )}
        >
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i}>
              <div className="flex">
                <div className="min-w-0 flex-1">
                  <RowSkeleton />
                </div>
                {hasRowMenus && (
                  <div className="w-13 shrink-0" data-testid="finance-skeleton-menu" />
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    )
  } else if (error && !cached) {
    body = <LoadErrorState onRetry={onRetry} />
  } else if (view.total === 0) {
    body = narrowed ? (
      <NoMatches search={search} onSearchChange={onSearchChange} />
    ) : (
      <ListState icon={ReceiptText} title={t`Транзакцій ще немає`} />
    )
  } else {
    body = (
      <>
        {byDay ? (
          <DayGroups rows={shown}>{renderRow}</DayGroups>
        ) : (
          <ul
            className={cn(
              card,
              // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
              'mx-4',
            )}
          >
            {shown.map(renderRow)}
          </ul>
        )}
        {hasMore ? (
          <div ref={sentinel} aria-hidden="true" className="h-16" />
        ) : (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {t`Більше транзакцій немає`}
          </p>
        )}
      </>
    )
  }

  const hasPreset = isAdmin && !filtered && hasData && queueCount > 0
  // Alone in their row the two buttons carry their names. While the list of an ADMIN loads the preset
  // may still come, and they wait for it in their narrow form: nothing moves when it does.
  const isLabelled = chips.length === 0 && !hasPreset && !(isAdmin && loading)
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  const labelChip = 'h-11 rounded-full border border-input-border bg-surface px-4 hover:bg-accent'
  const iconChip =
    'relative size-11 shrink-0 rounded-full border border-input-border bg-surface p-0 hover:bg-accent'

  return (
    <div
      data-testid="finance-list"
      // The day headers stick under the pinned search field: its 48 px and the padding around it.
      className="flex w-full flex-col gap-3 pb-4 [--section-top:64px] sm:max-w-[560px]"
    >
      {/* M14: the search field stays while the list scrolls under it. */}
      <div
        data-testid="finance-list-search"
        className="sticky top-0 z-[2] -my-2 bg-background px-4 py-2"
      >
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            maxLength={200}
            enterKeyHint="search"
            aria-label={t`Пошук транзакцій`}
            placeholder={t`Пошук транзакцій`}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            className="h-12 w-full rounded-xl border border-input-border bg-surface pr-12 pl-10 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-search-cancel-button]:hidden"
          />
          {searchText ? (
            <button
              type="button"
              aria-label={t`Очистити пошук`}
              onClick={() => setSearchText('')}
              className="absolute top-1/2 right-0.5 flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-3 px-4">
        {/* Large text: the second chip goes under the first. */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            className={cn(
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
              'flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none]',
              // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
              isLabelled ? 'hidden' : 'flex-1',
            )}
          >
            {chips.map((c) => (
              <Button
                key={c.key}
                variant="outline"
                aria-label={t`Прибрати фільтр: ${c.label}`}
                onClick={() => onSearchChange(patchSearch(search, c.remove))}
                className="h-11 shrink-0 rounded-full bg-accent px-4"
              >
                {c.label}
                <X aria-hidden="true" />
              </Button>
            ))}
            {hasPreset ? (
              <Button
                variant="outline"
                aria-label={`${i18n._(statusLabelMessage('PENDING', 'SENIOR_INCOME'))}: ${queueCount}`}
                onClick={() => onSearchChange(patchSearch(search, { queue: 'validate' }))}
                // On a narrow phone the label has less room, and takes a second line where its letters are wide.
                className="h-11 min-w-0 shrink rounded-full bg-surface px-4 text-left leading-tight whitespace-normal max-[339px]:gap-1 max-[339px]:px-2"
              >
                {i18n._(statusLabelMessage('PENDING', 'SENIOR_INCOME'))}
                <span className="rounded-full bg-primary px-1.5 text-xs leading-5 font-semibold text-primary-foreground tabular-nums">
                  {queueCount}
                </span>
              </Button>
            ) : null}
          </div>
          <Button
            variant="outline"
            aria-label={
              activeCount > 0 ? tValues(ACTIVE_FILTERS, { count: activeCount }) : t`Фільтри`
            }
            onClick={() => setFiltersOpen(true)}
            className={isLabelled ? labelChip : iconChip}
          >
            <SlidersHorizontal aria-hidden="true" />
            {isLabelled ? t`Фільтри` : null}
            {activeCount > 0 ? (
              <span
                aria-hidden="true"
                className="absolute -top-1 -right-1 min-w-5 rounded-full bg-primary px-1 text-xs leading-5 font-semibold text-primary-foreground tabular-nums"
              >
                {activeCount}
              </span>
            ) : null}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                aria-label={isLabelled ? t`Сортування: ${sortLabel}` : t`Сортування`}
                className={isLabelled ? labelChip : iconChip}
              >
                <SortIcon aria-hidden="true" />
                {isLabelled ? sortLabel : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={sortValue}
                onValueChange={(v) => onSearchChange(patchSearch(search, sortPatch(v)))}
              >
                {SORT_OPTIONS.map(({ value, label }) => (
                  <DropdownMenuRadioItem key={value} value={value} className="min-h-11">
                    {i18n._(label)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {narrowed ? (
          <p role="status" data-match className="text-sm text-muted-foreground tabular-nums">
            {/* A no-break space keeps the line, so the rows do not move down when they arrive. */}
            {hasData ? t`Показано ${view.total} з ${transactions.length}` : '\u00a0'}
          </p>
        ) : null}
      </div>

      {cached ? (
        // §9.3: cached rows stay; one alert names the data's age (offline, or a failed refetch).
        <div className="mx-4">
          <StaleDataNotice
            offline={!online}
            failed={!!error && !loading}
            updatedAt={updatedAt ?? 0}
            onRetry={onRetry}
          />
        </div>
      ) : null}
      {ratesFailed && hasData ? (
        <div className="mx-4">
          <RatesNotice onRetry={onRetryRates} />
        </div>
      ) : null}
      <PinnedDrafts className="mx-4" />
      {body}

      <FinanceFilterSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        role={role}
        search={search}
        onSearchChange={onSearchChange}
        matchCount={view.total}
      />
    </div>
  )
}
