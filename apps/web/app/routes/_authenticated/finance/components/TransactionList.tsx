import { useEffect, useMemo, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { t } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Loader2,
  Paperclip,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { formatMonthLabel, kyivToday, type TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { ListRow } from '@/components/ui/list-row'
import { SectionHeader } from '@/components/ui/section-header'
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
import { getRowWrite, useRowWrite, useRowWritesSnapshot } from '../row-writes'
import { useEdit } from '../edit-writes'
import { useEditStateText } from './EditPill'
import { cn } from '@/lib/utils'
import {
  STATUS_COLORS,
  STATUS_LABEL_MESSAGES,
  TYPE_LABEL_MESSAGES,
  type ExchangeRates,
  tValues,
} from '../constants'
import {
  applyFinanceSearch,
  clearForEmptyState,
  hasActiveFilters,
  isValidateQueueRow,
  patchSearch,
  type FinanceSearch,
} from '../finance-search'
import { amountFigure, counterpartyTitle, dayKind, groupByDay } from '../list-view'
import { AdminPeriodBadge } from './TransactionRow'
import { FinanceFilterSheet } from './FinanceFilterSheet'
import { ColdOfflineState, LoadErrorState, StaleDataNotice, useOnline } from './ListStateNotices'
import { PinnedDrafts } from './PinnedDrafts'
import { buildRowActionItems, type RowActionHandlers, type RowActionItem } from './RowActionButtons'
import { SwipeRow, type SwipeTile } from './SwipeRow'
import { partiesFor, partyText, type PartyViewer } from './transaction-row/tx-parties'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const ACTIVE_FILTERS = msg`Фільтри, активних: {count}`

/** The phone renders from memory in 50-row batches; the window is internal and never shown (R3-07). */
const BATCH = 50
const SEARCH_DEBOUNCE_MS = 250

/** The grouped-rows card shared by the phone / tablet lists. */
export const LIST_CARD =
  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
  'overflow-hidden rounded-2xl border border-border bg-surface [&>li+li]:border-t [&>li+li]:border-border/60'

export interface TransactionListProps {
  transactions: TransactionDto[]
  loading: boolean
  /** The first load failed and nothing is cached (§4 «Error (no data)»). */
  error: boolean
  onRetry: () => void
  role: string
  rates: ExchangeRates | undefined
  currentUserId: string | null | undefined
  /** Names a MANAGER on his own payout: the API masks its receiver. */
  currentUserName?: string | undefined
  search: FinanceSearch
  onSearchChange: (next: FinanceSearch) => void
  onDetail: (tx: TransactionDto) => void
  /** The selected row of the tablet pane (≥ 900): `bg-raised` + `aria-current`. */
  selectedId?: string | null
  /** `dataUpdatedAt` of the list query: the stamp of the refetch-failed notice (§9.3). */
  updatedAt?: number
  /** Row writes for the swipe tiles (§6.2); without them no row swipes. */
  actionHandlers?: RowActionHandlers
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

/** «Видалено» on a deleted row, else the status on every non-`PAID` row; nothing on a paid one. */
export function RowStatusPill({ tx }: { tx: TransactionDto }) {
  const { t, i18n } = useLingui()
  const write = useRowWrite(tx.id)
  const edit = useEdit(tx.id)
  const editText = useEditStateText()
  // A create on its way: its row is shown before the server confirmed it.
  if (draftIdOfRow(tx.id))
    return <span className="text-xs leading-5 text-muted-foreground">{t`Зберігаємо`}</span>
  // §9.2 «Optimism: None»: the status slot carries the write's life, the row data stays as it was.
  if (write?.phase === 'pending' || edit?.phase === 'saving')
    return (
      <span
        role="status"
        data-testid={`tx-row-write-pending-${tx.id}`}
        className="inline-flex items-center gap-1 text-xs leading-5 text-muted-foreground"
      >
        <Loader2 aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />
        {t`Зберігається`}
      </span>
    )
  if (edit && edit.phase !== 'unknown')
    return (
      <span
        role="alert"
        data-testid={`tx-edit-${edit.phase}-${tx.id}`}
        className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 px-2 text-xs leading-5 text-amber-300"
      >
        <AlertTriangle aria-hidden="true" className="size-3" />
        {editText(edit)}
      </span>
    )
  if (write?.phase === 'unknown')
    return (
      // §7 Live regions: announced once, as an alert, when the marker appears.
      <span
        role="alert"
        data-testid={`tx-row-write-unknown-${tx.id}`}
        className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 px-2 text-xs leading-5 text-amber-300"
      >
        <AlertTriangle aria-hidden="true" className="size-3" />
        {write.isEdit && (!edit || edit.isCheckFailed)
          ? t`Перевірте транзакцію`
          : t`Результат невідомий`}
        {edit?.isChecking && <span>{t`Перевіряємо`}</span>}
      </span>
    )
  if (tx.deletedAt)
    return (
      <span className="rounded-full border border-border px-2 text-xs leading-5 text-muted-foreground">
        {t`Видалено`}
      </span>
    )
  if (tx.status === 'PAID') return null
  return (
    <span
      // Stryker disable next-line StringLiteral: pill shape classes only; jsdom computes no layout, the per-width fidelity review checks them
      className={cn('rounded-full border px-2 text-xs leading-5', STATUS_COLORS[tx.status])}
      // The historical status-badge id the E2E specs read (TransactionRow kept it too).
      data-testid={`tx-status-badge-${tx.status.toLowerCase()}`}
    >
      {i18n._(STATUS_LABEL_MESSAGES[tx.status])}
    </span>
  )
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
  actionHandlers,
  updatedAt,
}: TransactionListProps) {
  const { t, i18n } = useLingui()
  useRowWritesSnapshot()
  const online = useOnline()
  const locale = useLocale()
  const company = t`Рахунок компанії`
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
        paged: false,
      }),
    [transactions, search, role, rates, currentUserId, company],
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
  const shown = view.rows.slice(0, limit)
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
      label: t`Статус: ${i18n._(STATUS_LABEL_MESSAGES[search.status])}`,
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

  const sortValue = `${search.sort ?? 'date'}:${search.dir ?? 'desc'}`
  const SortIcon = (search.dir ?? 'desc') === 'desc' ? ArrowDown : ArrowUp
  const today = kyivToday()
  const dayLabel = (day: string) => {
    const kind = dayKind(day, today)
    if (kind.kind === 'today') return t`Сьогодні`
    if (kind.kind === 'yesterday') return t`Вчора`
    return new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      ...(kind.withYear ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    }).format(new Date(`${day}T00:00:00.000Z`))
  }

  const renderRow = (tx: TransactionDto) => {
    const { text: figure, tone } = amountFigure(tx, role, currentUserId, rates)
    const hasReceipt = !!(tx.receiptDocumentId || tx.receiptExternalUrl)
    const pill = <RowStatusPill tx={tx} />
    const write = getRowWrite(tx.id)
    // §7 Structure: «title, direction, type, amount, status»; the arrow reads «до», «≈» reads
    // «приблизно», and the status is named even where the pill is hidden (OP-7).
    const isOptimistic = draftIdOfRow(tx.id) !== null
    const status = isOptimistic
      ? t`Зберігаємо`
      : write
        ? write.phase === 'pending'
          ? t`Зберігається`
          : t`Результат невідомий`
        : tx.deletedAt
          ? t`Видалено`
          : i18n._(STATUS_LABEL_MESSAGES[tx.status])
    const title = counterpartyTitle(tx, role, currentUserId, company)
    const viewer = { id: currentUserId, displayName: currentUserName, role }
    const parties = spokenParties(tx, viewer, company, title)
    const rowName = [
      title,
      ...parties.spoken,
      i18n._(TYPE_LABEL_MESSAGES[tx.type]),
      // Line 2 shows the project; it is read once, here unless a party already is the project.
      tx.projectName && ![title, ...parties.names].includes(tx.projectName) ? tx.projectName : '',
      // Stryker disable next-line Regex: «≈» only ever leads the figure and is followed by one space, so dropping the anchor or the `*` matches the same text
      figure.replace(/^≈\s*/, `${t`приблизно`} `),
      status,
      tx.adminPeriod ? t`Попередній період` : '',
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
        className={cn(tx.deletedAt && 'opacity-60')}
      >
        <SwipeRow
          tiles={
            actionHandlers
              ? swipeTilesFor(
                  buildRowActionItems(tx, role, currentUserId, actionHandlers, (d) => i18n._(d)),
                )
              : []
          }
        >
          <ListRow
            // SR-L-2: a row with no party and no project is titled by its type, never blank.
            title={title || i18n._(TYPE_LABEL_MESSAGES[tx.type])}
            label={rowName}
            meta={
              <span className={tone === 'positive' ? 'text-emerald-400' : undefined}>{figure}</span>
            }
            type={i18n._(TYPE_LABEL_MESSAGES[tx.type])}
            project={tx.projectName ?? undefined}
            trailing={
              // SOL3-M-7: a write marker needs the slot on a paid row too.
              isOptimistic ||
              tx.deletedAt ||
              tx.status !== 'PAID' ||
              tx.adminPeriod ||
              hasReceipt ||
              getRowWrite(tx.id) ? (
                <>
                  {pill}
                  {tx.adminPeriod ? <AdminPeriodBadge /> : null}
                  {hasReceipt ? (
                    <Paperclip aria-label={t`Чек прикріплено`} className="size-4 self-center" />
                  ) : null}
                </>
              ) : undefined
            }
            selected={selectedId === tx.id}
            onPress={() => onDetail(tx)}
          />
        </SwipeRow>
      </li>
    )
  }

  const card = LIST_CARD
  let body: React.ReactNode
  // §9.3 cold offline: nothing cached and no connection; a paused first load is not a skeleton.
  if (!online && !cached) {
    body = <ColdOfflineState onRetry={onRetry} />
  } else if (loading) {
    body = (
      <div role="status" aria-label={t`Завантаження транзакцій`} className="px-4">
        <ul className={card}>
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i}>
              <RowSkeleton />
            </li>
          ))}
        </ul>
      </div>
    )
  } else if (error && !cached) {
    body = <LoadErrorState onRetry={onRetry} />
  } else if (view.total === 0) {
    body = narrowed ? (
      <div className="flex flex-col items-start gap-2 px-4 py-6">
        <p className="text-base font-medium">{t`Нічого не знайдено`}</p>
        <p className="text-sm text-muted-foreground">{t`Змініть пошук або скиньте фільтри.`}</p>
        <Button
          variant="outline"
          className="mt-2 h-11"
          onClick={() => onSearchChange(clearForEmptyState(search))}
        >
          {t`Скинути фільтри`}
        </Button>
      </div>
    ) : (
      <div className="flex flex-col items-start gap-2 px-4 py-6">
        <p className="text-base font-medium">{t`Транзакцій ще немає`}</p>
      </div>
    )
  } else {
    const byDay = (search.sort ?? 'date') === 'date'
    body = (
      <>
        {byDay ? (
          groupByDay(shown).map((g) => (
            <section key={g.day} aria-label={dayLabel(g.day)}>
              <SectionHeader>{dayLabel(g.day)}</SectionHeader>
              <ul
                className={cn(
                  card,
                  // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
                  'mx-4',
                )}
              >
                {g.rows.map(renderRow)}
              </ul>
            </section>
          ))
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

  const iconChip =
    'relative size-11 shrink-0 rounded-full border border-border bg-surface p-0 hover:bg-accent'

  return (
    <div data-testid="finance-list" className="flex w-full flex-col gap-3 pb-4 sm:max-w-[560px]">
      <div className="flex flex-col gap-3 px-4">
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

        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto [scrollbar-width:none]">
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
            {isAdmin && !filtered && hasData && queueCount > 0 ? (
              <Button
                variant="outline"
                aria-label={`${i18n._(STATUS_LABEL_MESSAGES.PENDING)}: ${queueCount}`}
                onClick={() => onSearchChange(patchSearch(search, { queue: 'validate' }))}
                className="h-11 shrink-0 rounded-full bg-surface px-4"
              >
                {i18n._(STATUS_LABEL_MESSAGES.PENDING)}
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
            className={iconChip}
          >
            <SlidersHorizontal aria-hidden="true" />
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
              <Button variant="outline" aria-label={t`Сортування`} className={iconChip}>
                <SortIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={sortValue}
                onValueChange={(v) => {
                  const [sort, dir] = v.split(':') as ['date' | 'amount', 'asc' | 'desc']
                  onSearchChange(patchSearch(search, { sort, dir }))
                }}
              >
                <DropdownMenuRadioItem
                  value="date:desc"
                  className="min-h-11"
                >{t`Спочатку нові`}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  value="date:asc"
                  className="min-h-11"
                >{t`Спочатку старі`}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  value="amount:desc"
                  className="min-h-11"
                >{t`Спочатку більші`}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  value="amount:asc"
                  className="min-h-11"
                >{t`Спочатку менші`}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {narrowed && hasData ? (
          <p role="status" data-match className="text-sm text-muted-foreground tabular-nums">
            {t`Показано ${view.total} з ${transactions.length}`}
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
