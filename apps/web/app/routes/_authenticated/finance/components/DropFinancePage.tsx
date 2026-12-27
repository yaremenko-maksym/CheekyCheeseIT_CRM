/**
 * Drop finance cabinet — rendered when `user.role === 'DROP'` in finance/index.tsx.
 *
 * Layout:
 *   1. DropBalanceSummaryCard  (DropBalanceCard variant="full")
 *   2. DropIncomesTable        (paginated, status/period filters, action on validated)
 *   3. DropPaymentsHistory     (outgoing payments drop→company)
 *
 * All data from drop-namespaced hooks (NOT persisted to IndexedDB).
 * See design spec docs/design/drop-role-ux.md §4.
 */
import { useState, type ComponentProps, type ReactNode } from 'react'
import { ArrowUpRight, CheckCircle, CircleCheck, Clock, Plus, XCircle } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { formatMoney, formatNumber } from '@crm/shared'
import { formatTxOrCreated } from '../utils/tx-date'
import { dayOf } from '../list-view'
import { CopyHashButton } from './CopyHashButton'
import { DayGroups, LIST_CARD } from './DayGroups'
import { ReadState, useOnline } from './ListStateNotices'
import { periodToDates, type Period } from '../utils/period'
import { patchSearch, type FinanceSearch } from '../finance-search'
import { useLocale } from '@/lib/i18n'
import type { DropIncomeDto, DropIncomeStatus, Locale, ProjectDto } from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { DOCK_ROOM } from '@/components/ui/responsive-sheet'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ListRow } from '@/components/ui/list-row'
import { RowSkeleton } from '@/components/ui/skeletons'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useDropSummary, DROP_SUMMARY_QUERY_KEY } from '@/hooks/use-drop-summary'
import { useDropIncomes, useDropPayments } from '@/hooks/use-drop-incomes'
import { DropBalanceCard } from '@/routes/_authenticated/routing/components/DropBalanceCard'
import { useAuth } from '@/context/auth'
import { useCreateDrafts } from '../create-drafts'
import { optimisticRows } from '../optimistic-rows'
import { LostSendsDialog } from './LostSendsDialog'
import { DraftsBadge, PinnedDrafts } from './PinnedDrafts'
import { CreateTransactionDialog } from './dialogs/CreateTransactionDialog'
import type { Currency } from './dialogs/create-transaction/shared'
// COPY-M-fin-8: this file used to carry its OWN `fmtDate` — a `ru-RU`-locked
// shadow of the one `finance/constants.ts` used to export before task-i18n-
// stage3d-pr4 deleted the deprecated wrapper. Both shadows are gone now;
// every date in this slice goes through `formatTxOrCreated` with the active
// `useLocale()` locale.

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * `$<amount>`, the shape `fmtUsd` of `constants.ts` gives the transaction table and detail
 * (`$7 777,00`, not `formatMoney`'s "<amount> USD"). It converts nothing, so it is for an amount that
 * is in USD already: rows of another currency go through `fmtOwn`.
 */
function fmtUsd(value: number, locale: Locale): string {
  return `$${formatNumber(value, locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** An amount in its own currency, never converted. The saved rows and the waiting one read alike. */
function fmtOwn(amount: number | string, currency: string, locale: Locale): string {
  return currency === 'USD'
    ? fmtUsd(Number(amount), locale)
    : formatMoney(amount, currency as Currency, locale)
}

// ── Status Badge ───────────────────────────────────────────────────────────────

type DropPaymentStatus = 'pending' | 'confirmed' | 'failed'

// task-i18n-stage3d-pr2 (template G-fin). `satisfies` WITHOUT `as const` —
// an `as const` here would zero out Stryker's mutant count for the whole
// block (урок #707, same reasoning as `TYPE_LABEL_MESSAGES` in constants.ts).
const INCOME_STATUS_MESSAGES = {
  pending: msg`Очікує валідації`,
  validated: msg`Валідовано`,
  paid: msg`Оплачено`,
  rejected: msg`Відхилено`,
} satisfies Record<DropIncomeStatus, MessageDescriptor>

function IncomeStatusBadge({
  status,
  id,
  size,
}: {
  status: DropIncomeStatus
  id: string
  size?: 'default' | 'compact'
}) {
  const { i18n } = useLingui()
  const config: Record<
    DropIncomeStatus,
    {
      variant: 'secondary' | 'default' | 'outline' | 'destructive'
      icon: React.ReactNode
    }
  > = {
    pending: {
      variant: 'secondary',
      icon: <Clock className="mr-1 h-3 w-3" />,
    },
    validated: {
      variant: 'default',
      icon: <CheckCircle className="mr-1 h-3 w-3" />,
    },
    paid: {
      variant: 'outline',
      icon: <CircleCheck className="mr-1 h-3 w-3" />,
    },
    rejected: {
      variant: 'destructive',
      icon: <XCircle className="mr-1 h-3 w-3" />,
    },
  }
  const { variant, icon } = config[status]
  return (
    <Badge
      variant={variant}
      size={size}
      data-testid={`drop-income-status-${id}`}
      className="text-xs"
    >
      {icon}
      {i18n._(INCOME_STATUS_MESSAGES[status])}
    </Badge>
  )
}

// task-drop-sees-own-obligations (§AC3): the feed now covers TWO income
// models — this badge is the distinction that task asks for.
// 'declared'   — the old self-declared DROP_INCOME row (drop registers it).
// 'obligation' — a company-booked IOU (DROP_PENDING_PAYOUT/PAYOUT_DROP, from
//                the admin-USDT declare path or the drop-payout cascade).
function IncomeModelBadge({ model }: { model: DropIncomeDto['model'] }) {
  const { t } = useLingui()
  return model === 'obligation' ? (
    <Badge variant="secondary" className="text-xs">
      {t`Нарахування`}
    </Badge>
  ) : (
    <Badge variant="outline" className="text-xs">
      {t`Дохід`}
    </Badge>
  )
}

// task-i18n-stage3d-pr2 (COPY-M-fin-12). `failed` used to read a bare
// «Ошибка» — a generic word with no next step. «Не пройшов» names WHAT
// happened (the payment did not go through); the tooltip on the badge below
// carries the "what to do" half (contact an admin) that a badge alone has no
// room for.
const PAYMENT_STATUS_MESSAGES = {
  pending: msg`Очікує`,
  // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's descriptor macro must read this object as a literal at compile time (the `{}` mutant makes the transform throw before any test runs)
  confirmed: msg({ context: 'transfer status', message: 'Підтверджено' }),
  failed: msg`Не пройшов`,
} satisfies Record<DropPaymentStatus, MessageDescriptor>

function PaymentStatusBadge({ status }: { status: DropPaymentStatus }) {
  const { i18n } = useLingui()
  const variant: Record<DropPaymentStatus, 'secondary' | 'default' | 'destructive'> = {
    pending: 'secondary',
    // Stryker disable next-line StringLiteral: unobservable, `badgeVariants` falls back to the default variant
    confirmed: 'default',
    failed: 'destructive',
  }
  return (
    <Badge variant={variant[status]} className="text-xs">
      {i18n._(PAYMENT_STATUS_MESSAGES[status])}
    </Badge>
  )
}

const PaymentFailedText = () => (
  <span className="block text-[13px]">
    <Trans>Переказ не пройшов. Зверніться до адміністратора</Trans>
  </span>
)

type WaitingIncome = ReturnType<typeof optimisticRows>[number]

/**
 * An income on a phone: the name has the whole width, so a long one takes two lines; the type and the
 * amount stand under it, the status last. The amount is read right after the name.
 */
function PhoneIncomeRow({
  name,
  amount,
  type,
  status,
}: Record<'name' | 'amount' | 'type' | 'status', ReactNode>) {
  return (
    <div
      data-testid="drop-income-parts"
      className="grid grid-cols-[minmax(0,1fr)_max-content] gap-x-2 px-4 py-3 text-[13px] leading-5 text-muted-foreground"
    >
      <div className="col-span-2 min-h-5 text-[15px] text-foreground wrap-anywhere">{name}</div>
      <div className="col-start-2 row-start-2 min-h-5 text-right text-[15px] text-foreground tabular-nums">
        {amount}
      </div>
      <div className="col-start-1 row-start-2 min-h-5 font-medium">{type}</div>
      <div className="col-span-2 flex h-5 items-center">{status}</div>
    </div>
  )
}

/** Three rows of one day that are not here yet, as high as rows with a title of one line. */
function DayRowsSkeleton({ isPhone = false, testId }: { isPhone?: boolean; testId: string }) {
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  const bar = 'h-3.5 motion-reduce:animate-none'
  return (
    <div aria-hidden="true" data-testid={testId}>
      <div className="px-4 py-2">
        <Skeleton className="h-4 w-20 motion-reduce:animate-none" />
      </div>
      <ul
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        className={cn(LIST_CARD, 'mx-4')}
      >
        {Array.from({ length: 3 }, (_, i) => (
          <li key={i}>
            {isPhone ? (
              <PhoneIncomeRow
                // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                name={<Skeleton className={cn(bar, 'w-3/5')} />}
                // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                amount={<Skeleton className={cn(bar, 'w-20')} />}
                // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                type={<Skeleton className={cn(bar, 'w-24')} />}
                // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
                status={<Skeleton className={cn(bar, 'w-28')} />}
              />
            ) : (
              <RowSkeleton />
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Phone and tablet (finance-list §23.1): the incomes by day. */
function DropIncomeRows({
  incomes,
  waiting,
  companyOf,
  isPhone,
}: {
  incomes: DropIncomeDto[]
  waiting: WaitingIncome[]
  isPhone: boolean
  companyOf: (projectId: string | null) => string | undefined
}) {
  const { t } = useLingui()
  const locale = useLocale()
  // One section per day: a backdated row on its way stands among the rows of its own day.
  const row = (parts: ComponentProps<typeof PhoneIncomeRow>) =>
    isPhone ? (
      <PhoneIncomeRow {...parts} />
    ) : (
      <ListRow
        title={parts.name}
        meta={parts.amount}
        // Not `type`: its fixed column would wrap «Валовий дохід» and make the row higher than its skeleton.
        subtitle={<span className="font-medium">{parts.type}</span>}
        trailing={parts.status}
      />
    )
  const rows = [
    ...waiting.map((row) => ({
      txDate: row.txDate,
      createdAt: row.createdAt,
      waits: row,
      income: null,
    })),
    ...incomes.map((income) => ({
      txDate: income.txDate,
      createdAt: income.createdAt,
      waits: null,
      income,
    })),
  ].sort((a, b) => dayOf(b).localeCompare(dayOf(a)))
  return (
    <DayGroups rows={rows}>
      {({ waits, income }) =>
        income ? (
          <li key={income.id} data-testid={`drop-income-row-${income.id}`}>
            {row({
              name: income.companyName,
              amount: (
                <span className="text-emerald-400">
                  +{fmtOwn(income.amount, income.currency, locale)}
                </span>
              ),
              type: (
                <span
                  // Stryker disable next-line StringLiteral: a test id only, nobody sees it.
                  data-testid={`drop-income-amount-kind-${income.id}`}
                >
                  {income.model === 'declared' ? t`Валовий дохід` : t`Ваша частка`}
                </span>
              ),
              status: <IncomeStatusBadge status={income.status} id={income.id} size="compact" />,
            })}
          </li>
        ) : (
          <li key={waits.id} aria-busy data-testid="drop-income-waiting">
            {row({
              name: companyOf(waits.projectId) ?? waits.projectName,
              amount: `+${fmtOwn(waits.amount, waits.currency, locale)}`,
              type: t`Валовий дохід`,
              status: <span className="text-muted-foreground">{t`Зберігаємо`}</span>,
            })}
          </li>
        )
      }
    </DayGroups>
  )
}

/** A finger gets the rows in the full width of the page, as in the main list; a mouse gets the card. */
function ListCard({
  isTouch,
  testId,
  header,
  children,
}: {
  isTouch: boolean
  testId: string
  header: ReactNode
  children: ReactNode
}) {
  return isTouch ? (
    <div className="-mx-4" data-testid={testId}>
      <div className="px-4 pb-2">{header}</div>
      {children}
    </div>
  ) : (
    <Card className="border-border/40 bg-card" data-testid={testId}>
      <CardHeader className="pb-2 pt-4 px-5">{header}</CardHeader>
      <CardContent className="px-0 pb-4">{children}</CardContent>
    </Card>
  )
}

// ── DropIncomesTable ───────────────────────────────────────────────────────────

type DropFilterProps = {
  /** URL state of `/finance` (SOL-M-4): `income` and `period` survive links and reloads. */
  search: FinanceSearch
  onSearchChange: (next: FinanceSearch) => void
}

function DropIncomesTable({ search, onSearchChange }: DropFilterProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const statusFilter: DropIncomeStatus | 'all' = search.income ?? 'all'
  const periodFilter: Period = search.period ?? 'all'
  const setStatusFilter = (v: DropIncomeStatus | 'all') =>
    // Stryker disable next-line ConditionalExpression,StringLiteral: the URL parse drops 'all' as an unknown status, so passing it through is equivalent
    onSearchChange(patchSearch(search, { income: v === 'all' ? undefined : v }))
  const setPeriodFilter = (v: Period) =>
    // Stryker disable next-line ConditionalExpression,StringLiteral: the URL parse drops 'all' as an unknown period, so passing it through is equivalent
    onSearchChange(patchSearch(search, { period: v === 'all' ? undefined : v }))
  const device = useDeviceClass()
  const isTouch = device !== 'desktop'
  const isPhone = device === 'mobile'
  const [page, setPage] = useState(1)
  // SOL2-L-1: any change of the effective filters (a select, «Скинути», Back / Forward) starts at
  // page 1, so a narrower filter never asks for a page past its end.
  const filterKey = `${statusFilter}|${periodFilter}`
  const [pageKey, setPageKey] = useState(filterKey)
  if (pageKey !== filterKey) {
    setPageKey(filterKey)
    setPage(1)
  }
  const PAGE_SIZE = 20

  const dates = periodToDates(periodFilter)
  const resolvedStatus = statusFilter === 'all' ? undefined : statusFilter
  const { data, isLoading, isError, dataUpdatedAt, refetch } = useDropIncomes({
    ...(resolvedStatus !== undefined ? { status: resolvedStatus } : {}),
    page,
    limit: PAGE_SIZE,
    ...dates,
  })

  const hasFilters = statusFilter !== 'all' || periodFilter !== 'all'

  function resetFilters() {
    onSearchChange(patchSearch(search, { income: undefined, period: undefined }))
  }

  const incomes: DropIncomeDto[] = data?.items ?? []
  // The incomes on their way stand above the first page, unless a filter leaves them out: the status
  // the server will give is not known, a day outside the period is.
  const drafts = useCreateDrafts()
  const queryClient = useQueryClient()
  // The list names the company of the project; the sheet has just read the projects to offer them.
  const companyOf = (projectId: string | null) =>
    queryClient
      .getQueryData<Pick<ProjectDto, 'id' | 'companyName'>[]>(['projects'])
      ?.find((project) => project.id === projectId)?.companyName
  const waiting =
    page === 1 && resolvedStatus === undefined
      ? drafts
          .filter(
            ({ form: { txDate } }) =>
              (!dates.from || txDate >= dates.from) && (!dates.to || txDate <= dates.to),
          )
          .flatMap((draft) => {
            // His list carries no project, only its company. Once answered the id is enough.
            const company = draft.phase === 'saved' ? undefined : companyOf(draft.form.projectId)
            return optimisticRows(
              [draft],
              incomes
                .filter(
                  (income) =>
                    income.model === 'declared' &&
                    (company === undefined || income.companyName === company),
                )
                .map(({ id, amount, currency, createdAt, txDate }) => ({
                  id,
                  type: 'DROP_INCOME',
                  amount: String(amount),
                  currency,
                  createdAt,
                  txDate,
                })),
            )
          })
      : []
  const total = data?.total ?? 0
  const totalPages = Math.ceil(total / PAGE_SIZE)

  return (
    <ListCard
      isTouch={isTouch}
      testId="drop-incomes-table"
      header={
        <div className="flex items-center justify-between flex-wrap gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t`МОЇ ДОХОДИ`}
          </span>

          {/* Filters */}
          <div className="flex gap-2 flex-wrap">
            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v as DropIncomeStatus | 'all')
              }}
            >
              <SelectTrigger
                className="h-8 text-xs w-auto min-w-32 pointer-coarse:h-11"
                data-testid="drop-filter-status"
              >
                {
                  // Stryker disable next-line StringLiteral: unobservable — `statusFilter` (component state) always starts at 'all' and Radix Select renders the MATCHING SelectItem's own text once a value is set, never falling through to this placeholder; it would only render if the value could be empty/undefined, which this component's state model never produces
                  <SelectValue placeholder={t`Усі статуси`} />
                }
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t`Усі статуси`}</SelectItem>
                <SelectItem value="pending">{i18n._(INCOME_STATUS_MESSAGES.pending)}</SelectItem>
                <SelectItem value="validated">
                  {i18n._(INCOME_STATUS_MESSAGES.validated)}
                </SelectItem>
                <SelectItem value="paid">{i18n._(INCOME_STATUS_MESSAGES.paid)}</SelectItem>
                <SelectItem value="rejected">{i18n._(INCOME_STATUS_MESSAGES.rejected)}</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={periodFilter}
              onValueChange={(v) => {
                setPeriodFilter(v as Period)
              }}
            >
              <SelectTrigger
                className="h-8 text-xs w-auto min-w-36 pointer-coarse:h-11"
                data-testid="drop-filter-period"
              >
                {
                  // Stryker disable next-line StringLiteral: same reason as the status placeholder above — `periodFilter` always starts at 'all', so Radix shows the matching SelectItem's text, never this placeholder
                  <SelectValue placeholder={t`Усі періоди`} />
                }
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t`Усі періоди`}</SelectItem>
                <SelectItem value="current">{t`Поточний місяць`}</SelectItem>
                <SelectItem value="prev">{t`Минулий місяць`}</SelectItem>
                <SelectItem value="3m">{t`Останні 3 міс.`}</SelectItem>
              </SelectContent>
            </Select>

            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs text-muted-foreground pointer-coarse:h-11"
                onClick={resetFilters}
              >
                {t`Скинути фільтри`}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <ReadState
        loading={isLoading}
        error={isError}
        updatedAt={dataUpdatedAt}
        onRetry={() => void refetch()}
        errorTitle={t`Не вдалося завантажити доходи`}
        skeleton={
          isTouch ? (
            <DayRowsSkeleton testId="drop-incomes-skeleton" isPhone={isPhone} />
          ) : (
            <div className="px-5 space-y-2" data-testid="drop-incomes-bars">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-12 rounded-md" />
              ))}
            </div>
          )
        }
      >
        {incomes.length === 0 && waiting.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <p className="text-sm text-muted-foreground">
              {hasFilters ? t`Немає доходів за обраними фільтрами` : t`Доходів ще немає`}
            </p>
            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-2 text-xs pointer-coarse:h-11"
                onClick={resetFilters}
              >
                {t`Скинути фільтри`}
              </Button>
            )}
          </div>
        ) : isTouch ? (
          <DropIncomeRows
            incomes={incomes}
            waiting={waiting}
            companyOf={companyOf}
            isPhone={isPhone}
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs">{t`Дата`}</TableHead>
                  <TableHead className="text-xs">{t`Компанія`}</TableHead>
                  <TableHead className="text-right text-xs">{t`Сума`}</TableHead>
                  <TableHead className="text-xs">{t`Тип`}</TableHead>
                  <TableHead className="text-xs">{t`Статус`}</TableHead>
                  <TableHead className="text-xs">{t`Дія`}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {waiting.map((row) => (
                  <TableRow key={row.id} aria-busy data-testid="drop-income-waiting">
                    <TableCell className="text-xs text-muted-foreground tabular-nums">
                      {formatTxOrCreated(row.txDate, row.createdAt, locale)}
                    </TableCell>
                    <TableCell className="text-sm">
                      {companyOf(row.projectId) ?? row.projectName}
                    </TableCell>
                    <TableCell className="text-right text-sm font-semibold tabular-nums">
                      +{fmtOwn(row.amount, row.currency, locale)}
                      <span className="block text-[10px] font-normal text-muted-foreground">
                        {t`Валовий дохід`}
                      </span>
                    </TableCell>
                    <TableCell>
                      <IncomeModelBadge model="declared" />
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{t`Зберігаємо`}</TableCell>
                    <TableCell />
                  </TableRow>
                ))}
                {incomes.map((income) => (
                  <TableRow key={income.id} data-testid={`drop-income-row-${income.id}`}>
                    <TableCell className="text-xs text-muted-foreground tabular-nums">
                      {formatTxOrCreated(income.txDate, income.createdAt, locale)}
                    </TableCell>
                    <TableCell className="text-sm">{income.companyName}</TableCell>
                    <TableCell className="text-right text-sm font-semibold tabular-nums">
                      +{fmtOwn(income.amount, income.currency, locale)}
                      {/* task-drop-sees-own-obligations (security-review PR #523
                          round 1, MED-5): `amount` means TWO DIFFERENT things
                          depending on `model` — a declared row's amount is the
                          GROSS client payment (before the drop's share is split
                          out); an obligation row's amount is already the drop's
                          NET SHARE the company calculated and booked. Showing
                          both under one "Сумма" header without this label would
                          let a drop compare a $5,000 gross row against a $40
                          share row as if they were the same kind of number. */}
                      <span
                        className="block text-[10px] font-normal text-muted-foreground"
                        data-testid={`drop-income-amount-kind-${income.id}`}
                      >
                        {income.model === 'declared' ? t`Валовий дохід` : t`Ваша частка`}
                      </span>
                    </TableCell>
                    <TableCell>
                      <IncomeModelBadge model={income.model} />
                    </TableCell>
                    <TableCell>
                      <IncomeStatusBadge status={income.status} id={income.id} />
                    </TableCell>
                    <TableCell />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </ReadState>

      {/* Pagination */}
      {totalPages > 1 && (
        <div
          // Stryker disable next-line ConditionalExpression,StringLiteral: layout only; happy-dom computes no layout.
          className={cn('flex items-center justify-end gap-2 pt-3', isTouch ? 'px-4' : 'px-5')}
        >
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs pointer-coarse:h-11"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            {t`Попередня`}
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums">
            {page} / {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs pointer-coarse:h-11"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            {t`Наступна`}
          </Button>
        </div>
      )}
    </ListCard>
  )
}

// ── DropPaymentsHistory ────────────────────────────────────────────────────────

function DropPaymentsHistory() {
  const { t } = useLingui()
  const locale = useLocale()
  const isTouch = useDeviceClass() !== 'desktop'
  // Stryker disable next-line ArrayDeclaration: equivalent, `ReadState` shows no rows before the first answer.
  const { data: payments = [], isLoading, isError, dataUpdatedAt, refetch } = useDropPayments()
  const online = useOnline()
  const hash = (txHash: string) => (
    // In full: a finger cannot open a tooltip.
    <span className="flex items-center gap-1">
      <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {txHash}
      </span>
      <CopyHashButton hash={txHash} />
    </span>
  )

  // The incomes above say it: one notice for the page, and no empty card under it.
  if (!online && !dataUpdatedAt) return null
  return (
    <ListCard
      isTouch={isTouch}
      testId="drop-payments-history"
      header={
        <div className="flex items-center gap-2">
          <ArrowUpRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t`ПЛАТЕЖІ НА КОМПАНІЮ`}
          </span>
        </div>
      }
    >
      <ReadState
        loading={isLoading}
        error={isError}
        updatedAt={dataUpdatedAt}
        isOfflineTold
        onRetry={() => void refetch()}
        errorTitle={t`Не вдалося завантажити перекази`}
        skeleton={
          isTouch ? (
            <DayRowsSkeleton testId="drop-payments-history-skeleton" />
          ) : (
            <div className="space-y-2 px-5" data-testid="drop-payments-history-skeleton">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full rounded-lg" />
              ))}
            </div>
          )
        }
      >
        {payments.length === 0 ? (
          <p
            // Stryker disable next-line ConditionalExpression,StringLiteral: layout only; happy-dom computes no layout.
            className={cn('py-2 text-sm text-muted-foreground', isTouch ? 'px-4' : 'px-5')}
          >
            {t`Переказів ще не було`}
          </p>
        ) : isTouch ? (
          <DayGroups rows={payments}>
            {(p) => (
              <li key={p.id} data-testid={`drop-payment-row-${p.id}`}>
                <ListRow
                  title={t`Переказ`}
                  meta={`−${fmtOwn(p.amount, p.currency, locale)}`}
                  trailing={<PaymentStatusBadge status={p.status} />}
                />
                {(p.txHash || p.status === 'failed') && (
                  <div className="space-y-1 px-4 pb-3 text-[13px]">
                    {p.status === 'failed' && <PaymentFailedText />}
                    {p.txHash && hash(p.txHash)}
                  </div>
                )}
              </li>
            )}
          </DayGroups>
        ) : (
          <ul className="space-y-3 px-5">
            {payments.map((p) => (
              <li
                key={p.id}
                className="flex items-center gap-3 flex-wrap"
                data-testid={`drop-payment-row-${p.id}`}
              >
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatTxOrCreated(p.txDate, p.createdAt, locale)}
                </span>
                <span className="text-sm font-semibold tabular-nums">
                  −{fmtOwn(p.amount, p.currency, locale)}
                </span>
                {p.txHash ? (
                  hash(p.txHash)
                ) : (
                  <span className="text-xs text-muted-foreground">{t`Без хешу`}</span>
                )}
                <PaymentStatusBadge status={p.status} />
                {p.status === 'failed' && <PaymentFailedText />}
              </li>
            ))}
          </ul>
        )}
      </ReadState>
    </ListCard>
  )
}

// ── DropFinancePage (main export) ──────────────────────────────────────────────

export function DropFinancePage({ search, onSearchChange }: DropFilterProps) {
  const { t } = useLingui()
  const qc = useQueryClient()
  const { data: summary, isLoading: summaryLoading, isError: summaryError } = useDropSummary()
  // task-drop-phase3-frontend: canonical «Зарегистрировать приход» action.
  // This ghost button mirrors DropQuickActions on /routing — a contextual
  // shortcut for when the DROP is already on the finance page.
  const [showCreate, setShowCreate] = useState(false)
  const { user } = useAuth()
  const isTouch = useDeviceClass() !== 'desktop'

  return (
    // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout.
    <div
      className={cn('flex flex-col h-full', DOCK_ROOM)}
      data-corner-start
      data-testid="drop-finance-page"
    >
      <div
        // By touch the edge of the lists; they take the full width back themselves.
        className={cn(
          'flex-1 min-h-0 overflow-y-auto pt-4 pb-[calc(24px+var(--corner-room,0px))]',
          // Stryker disable next-line ConditionalExpression,StringLiteral: layout only; happy-dom computes no layout.
          isTouch ? 'px-4' : 'px-6',
        )}
        style={{ scrollbarGutter: 'stable' }}
        data-testid="drop-finance-scroll"
      >
        <div className="space-y-6">
          {/* Page header */}
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowCreate(true)}
              data-testid="drop-register-income-btn"
              className="relative pointer-coarse:h-11"
            >
              <Plus className="h-4 w-4 mr-1" aria-hidden="true" />
              {t`Зареєструвати дохід`}
              <DraftsBadge />
            </Button>
          </div>
          <CreateTransactionDialog open={showCreate} onClose={() => setShowCreate(false)} />
          {/* Its check sheet reads his records past the filters of the table below. */}
          {user && <LostSendsDialog key={user.id} userId={user.id} />}

          {/* Balance summary (variant=full) */}
          <DropBalanceCard
            summary={summary}
            isLoading={summaryLoading}
            isError={summaryError}
            onRetry={() => void qc.invalidateQueries({ queryKey: DROP_SUMMARY_QUERY_KEY })}
            variant="full"
          />

          {/* Incomes table with filters + pagination */}
          <PinnedDrafts />
          <DropIncomesTable search={search} onSearchChange={onSearchChange} />

          {/* Payments history */}
          <DropPaymentsHistory />
        </div>
      </div>
    </div>
  )
}
