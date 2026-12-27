import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, HelpCircle, Users } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { PartnerAccountDto, PartnerAccountsListDto } from '@crm/shared'

import { cn } from '@/lib/utils'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ResponsiveSheet, ResponsiveSheetClose } from '@/components/ui/responsive-sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useMediaQuery } from '@/hooks/use-device-class'
import { PARTNER_ACCOUNTS_QUERY_KEY, partnerAccountsApi } from '../../../finance/api'
import { hasFailed, NoteLine, RefreshFailed, RetryButton } from '../StatsStates'
import { LegacyErrorText, PartnerAccountDetail } from './PartnerAccountDetail'
import { OwnerHoldings } from './OwnerHoldings'
import { PartnerAccountMarkers } from './PartnerAccountMarkers'
import { PartnerBalanceFigure } from './PartnerBalanceFigure'
import { UncountedRows } from './UncountedRows'
import { formatPartnerAmount, partnerStatus, sortAccounts } from './partner-format'

// 6.5rem, not the spec's 7.5rem: four 7.5rem columns pushed the table past the card at 768 / 1024 (QA-R2-L-1).
// Stryker disable next-line StringLiteral: pure layout (column min width and right alignment); happy-dom computes no layout, so no test can tell these classes from none.
const NUM = 'min-w-[6.5rem] text-right'

// The Status column only from 80rem (xl): at 1024 a wide row plus that column overflowed the card (SO-R3-3).
const WIDE_QUERY = '(min-width: 80rem)'
/**
 * Cards where the table does not fit (7-digit amounts need 660 px): below 64rem, and from 90rem, where the section is the one-third
 * column beside the chart (redesign v2).
 */
const CARDS_QUERY = '(max-width: 63.99rem), (min-width: 90rem)'

/** Sorted accounts (§3.1) plus the id → name map the late rows resolve people with (§4.4). */
function withPeople(list: PartnerAccountsListDto) {
  return {
    owners: list.owners,
    uncountedRows: list.uncountedRows,
    accounts: sortAccounts(list.accounts),
    people: new Map([...list.accounts, ...list.owners].map((p) => [p.userId, p.displayName])),
  }
}

function BalanceHint() {
  const { t } = useLingui()
  return (
    <TooltipProvider delayDuration={200}>
      <UITooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t`Про баланс`}
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64 text-xs leading-relaxed">
          <Trans>
            Баланс = попередній баланс + зароблено − на руках. Додатний: ви винні менеджеру.
            Від’ємний: менеджер винен вам.
          </Trans>
        </TooltipContent>
      </UITooltip>
    </TooltipProvider>
  )
}

function DetailsButton({
  account,
  onOpen,
  className,
}: {
  account: PartnerAccountDto
  onOpen: (userId: string) => void
  className?: string
}) {
  const { t } = useLingui()
  const name = account.displayName
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      aria-label={t`Деталі рахунку ${name}`}
      data-testid={`partner-account-details-${account.userId}`}
      onClick={() => onOpen(account.userId)}
    >
      <Trans>Деталі</Trans>
    </Button>
  )
}

/** Owner 2026-12-10: who owes whom, in words, under the balance; nothing when it is unknown. */
function DebtSentence({
  userId,
  balance,
  approximate,
}: {
  userId: string
  balance: number | null
  approximate: boolean
}) {
  if (balance === null) return null
  // Same cent rounding as the figure: a balance that prints as 0.00 USD reads «Розраховано».
  const cents = Math.round(balance * 100)
  const amount = formatPartnerAmount(Math.abs(balance), { approximate })
  return (
    <span
      className="text-right text-xs font-normal text-muted-foreground"
      data-testid={`partner-account-debt-${userId}`}
    >
      {cents > 0 ? (
        <Trans>
          Ви винні менеджеру <span className="whitespace-nowrap">{amount}</span>
        </Trans>
      ) : cents < 0 ? (
        <Trans>
          Менеджер винен вам <span className="whitespace-nowrap">{amount}</span>
        </Trans>
      ) : (
        <Trans>Розраховано</Trans>
      )}
    </span>
  )
}

function balanceOf(account: PartnerAccountDto) {
  const s = partnerStatus(account)
  const balance = s.unknown ? null : account.balance
  return (
    <span className="ml-auto inline-flex flex-col items-end gap-0.5">
      <PartnerBalanceFigure
        value={balance}
        approximate={s.stale}
        emphasis="strong"
        testId={`partner-account-balance-${account.userId}`}
      />
      <DebtSentence userId={account.userId} balance={balance} approximate={s.stale} />
    </span>
  )
}

function AccountsTable({
  accounts,
  withStatus,
  onOpen,
}: {
  accounts: PartnerAccountDto[]
  withStatus: boolean
  onOpen: (userId: string) => void
}) {
  const { t } = useLingui()
  const cols = withStatus ? 6 : 5
  return (
    <Table className="text-sm">
      <TableCaption className="sr-only">
        <Trans>Партнерські рахунки</Trans>
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">
            <Trans>Менеджер</Trans>
          </TableHead>
          <TableHead scope="col" className={NUM}>
            <Trans>Попередній баланс</Trans>
          </TableHead>
          <TableHead scope="col" className={NUM}>
            <Trans>Зароблено</Trans>
          </TableHead>
          <TableHead scope="col" className={NUM}>
            <Trans>На руках</Trans>
          </TableHead>
          <TableHead scope="col" className={NUM}>
            <span className="inline-flex items-center justify-end gap-1">
              <Trans>Баланс</Trans>
              <BalanceHint />
            </span>
          </TableHead>
          {withStatus && (
            <TableHead scope="col">
              <Trans>Статус</Trans>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {accounts.map((a) => {
          const s = partnerStatus(a)
          const nameId = `partner-account-name-${a.userId}`
          const detailsHintId = `partner-account-details-hint-${a.userId}`
          const msgId = `partner-account-legacy-error-${a.userId}`
          const markersId = `partner-account-markers-${a.userId}`
          // Without the Status column the markers get their own full-width row: inside the name
          // cell their width pushed a wide row past the card at 768 / 1024 (SO-R3-3).
          const markersRow = !withStatus && (s.negative || s.stale || s.unknown || a.archived)
          const describedBy = [markersRow && markersId, s.unknown && msgId]
            .filter(Boolean)
            .join(' ')
          const name = a.displayName
          return [
            <TableRow
              key={a.userId}
              data-testid={`partner-account-row-${a.userId}`}
              // One account's rows (manager, badges, message) read as one group: only its last row keeps the divider (QA-R4-L-1, SO-R5-1).
              className={cn((markersRow || s.unknown) && 'border-b-0')}
            >
              <TableHead
                scope="row"
                id={nameId}
                className="h-auto py-2 font-medium"
                aria-describedby={describedBy || undefined}
              >
                {/* The name is the drill-down trigger: a trailing action column overflowed the card at 768 / 1024 (QA-R2-L-1). */}
                <button
                  type="button"
                  className={cn(
                    // Stryker disable next-line StringLiteral: pure presentation (target height, underline cue, focus ring); happy-dom computes no layout or paint.
                    'inline-flex min-h-9 items-center rounded-sm text-left underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    a.archived ? 'text-muted-foreground' : 'text-foreground',
                  )}
                  // A description, not the name: the button's name is also the row header, read before every amount.
                  aria-describedby={detailsHintId}
                  data-testid={`partner-account-details-${a.userId}`}
                  onClick={() => onOpen(a.userId)}
                >
                  {name}
                </button>
                <span id={detailsHintId} hidden>
                  {t`Деталі рахунку ${name}`}
                </span>
              </TableHead>
              <TableCell className={NUM}>
                <PartnerBalanceFigure value={a.legacy} />
              </TableCell>
              <TableCell className={NUM}>
                <PartnerBalanceFigure value={a.earned} />
              </TableCell>
              <TableCell className={NUM}>
                <PartnerBalanceFigure value={a.inHand} />
              </TableCell>
              <TableCell className={NUM}>{balanceOf(a)}</TableCell>
              {withStatus && (
                <TableCell>
                  <PartnerAccountMarkers account={a} />
                </TableCell>
              )}
            </TableRow>,
            markersRow && (
              <TableRow
                // Stryker disable next-line StringLiteral: a React key only; the row renders the same under any key.
                key={`${a.userId}-markers`}
                className={cn('hover:bg-transparent', s.unknown && 'border-b-0')}
              >
                <TableCell
                  colSpan={cols}
                  headers={nameId}
                  id={markersId}
                  data-testid={markersId}
                  className="pt-0"
                >
                  <PartnerAccountMarkers account={a} />
                </TableCell>
              </TableRow>
            ),
            s.unknown && (
              // Stryker disable next-line StringLiteral: a React key only; the row renders the same under any key, and one account id never repeats in the list.
              <TableRow key={`${a.userId}-unknown`} className="hover:bg-transparent">
                <TableCell
                  colSpan={cols}
                  headers={nameId}
                  id={msgId}
                  data-testid={msgId}
                  className="pt-0 text-xs text-muted-foreground"
                >
                  <span className="flex gap-1.5">
                    <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      <LegacyErrorText account={a} />
                    </span>
                  </span>
                </TableCell>
              </TableRow>
            ),
          ]
        })}
      </TableBody>
    </Table>
  )
}

function AccountCards({
  accounts,
  onOpen,
}: {
  accounts: PartnerAccountDto[]
  onOpen: (userId: string) => void
}) {
  return (
    <ul className="space-y-3">
      {accounts.map((a) => {
        const s = partnerStatus(a)
        return (
          <li
            key={a.userId}
            className="space-y-2 rounded-lg border border-border p-3"
            data-testid={`partner-account-row-${a.userId}`}
          >
            {/* The longest word of the name keeps its room; the balance goes under the name for it. */}
            <div className="flex flex-wrap items-start justify-between gap-x-3">
              <h4
                className={cn(
                  // Stryker disable next-line StringLiteral: pure layout and weight (at least the longest word wide, break a longer one, medium weight); happy-dom computes no layout or font.
                  'min-w-0 grow basis-[min-content] break-words font-medium',
                  a.archived ? 'text-muted-foreground' : 'text-foreground',
                )}
              >
                {a.displayName}
              </h4>
              {balanceOf(a)}
            </div>
            <PartnerAccountMarkers account={a} />
            {s.unknown && (
              <p
                className="flex gap-1.5 text-xs text-muted-foreground"
                data-testid={`partner-account-legacy-error-${a.userId}`}
              >
                <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  <LegacyErrorText account={a} />
                </span>
              </p>
            )}
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <Trans>Попередній баланс</Trans>
                </dt>
                <dd>
                  <PartnerBalanceFigure value={a.legacy} />
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <Trans>Зароблено</Trans>
                </dt>
                <dd>
                  <PartnerBalanceFigure value={a.earned} />
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <Trans>На руках</Trans>
                </dt>
                <dd>
                  <PartnerBalanceFigure value={a.inHand} />
                </dd>
              </div>
            </dl>
            <DetailsButton account={a} onOpen={onOpen} className="min-h-11 w-full" />
          </li>
        )
      })}
    </ul>
  )
}

function SectionSkeleton({ asCards }: { asCards: boolean }) {
  return (
    <div className="space-y-2" data-testid="partner-accounts-skeleton" aria-hidden="true">
      {asCards ? (
        <Skeleton className="h-[232px] w-full" />
      ) : (
        <>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-14 w-full" />
        </>
      )}
      <Skeleton className="h-12 w-full" />
    </div>
  )
}

/** ADMIN `/stats`: every manager's partner account + the owner block (§3), with the drill-down sheet (§4). */
export function PartnerAccountsSection() {
  const wide = useMediaQuery(WIDE_QUERY)
  const asCards = useMediaQuery(CARDS_QUERY)
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null)
  // The last opened account stays in the sheet through its exit animation (title and body).
  const [lastShown, setLastShown] = useState<PartnerAccountDto | undefined>(undefined)
  const query = useQuery({
    queryKey: PARTNER_ACCOUNTS_QUERY_KEY,
    queryFn: partnerAccountsApi.list,
    select: withPeople,
  })
  const { data } = query

  let body
  if (hasFailed(query))
    body = (
      <Alert variant="destructive" data-testid="partner-accounts-error">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <Trans>Не вдалося завантажити партнерські рахунки</Trans>
          <RetryButton
            onRetry={() => void query.refetch()}
            busy={query.isFetching}
            testId="partner-accounts-retry"
          />
        </AlertDescription>
      </Alert>
    )
  else if (!data) body = <SectionSkeleton asCards={asCards} />
  else {
    // A background refetch that drops the account closes the sheet (§4.1).
    const selected = data.accounts.find((a) => a.userId === selectedUserId)
    if (selected !== undefined && selected !== lastShown) setLastShown(selected)
    const shown = selected ?? lastShown
    const selectedName = shown?.displayName ?? ''
    body = (
      <>
        {data.accounts.length === 0 ? (
          <div
            className="flex flex-col items-center gap-2 py-6 text-center"
            data-testid="partner-accounts-empty"
          >
            <Users className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">
              <Trans>Менеджерів ще немає</Trans>
            </p>
            <p className="text-xs text-muted-foreground">
              <Trans>Партнерські рахунки з’являться, коли в компанії буде менеджер.</Trans>
            </p>
          </div>
        ) : asCards ? (
          <AccountCards accounts={data.accounts} onOpen={setSelectedUserId} />
        ) : (
          <AccountsTable accounts={data.accounts} withStatus={wide} onOpen={setSelectedUserId} />
        )}
        {data.accounts.some((a) => a.stale) && (
          <p className="text-xs text-muted-foreground">
            <Trans>≈ Баланс розраховано за приблизним курсом НБУ; сума може трохи змінитися.</Trans>
          </p>
        )}
        <UncountedRows rows={data.uncountedRows} people={data.people} />
        <OwnerHoldings owners={data.owners} />
        <ResponsiveSheet
          open={selected !== undefined}
          // No trigger opens this sheet (Details sets the id), so it only ever reports a close.
          onOpenChange={() => setSelectedUserId(null)}
          title={<Trans>Рахунок: {selectedName}</Trans>}
          description={<Trans>Усі суми в USD.</Trans>}
          detents={['half', 'full']}
          footer={
            <ResponsiveSheetClose
              className={cn(buttonVariants({ variant: 'outline' }), 'min-h-11 w-full sm:w-auto')}
            >
              <Trans>Закрити</Trans>
            </ResponsiveSheetClose>
          }
        >
          {shown && (
            <div data-testid="partner-account-sheet">
              <PartnerAccountDetail account={shown} viewer="ADMIN" people={data.people} />
            </div>
          )}
        </ResponsiveSheet>
      </>
    )
  }

  return (
    <Card data-testid="stats-partner-accounts">
      <CardHeader className="px-4 pb-2 pt-4">
        <CardTitle className="text-sm font-semibold">
          <Trans>Партнерські рахунки</Trans>
        </CardTitle>
        <NoteLine
          warning={
            query.isRefetchError && (
              <RefreshFailed
                onRetry={() => void query.refetch()}
                busy={query.isFetching}
                testId="partner-accounts-stale"
              />
            )
          }
        >
          <Trans>
            Рахунок кожного менеджера з компанією: попередній баланс + зароблено − на руках. Додатне
            значення означає, що ви винні менеджеру.
          </Trans>
        </NoteLine>
      </CardHeader>
      <CardContent className="space-y-4 px-4 pb-4">{body}</CardContent>
    </Card>
  )
}
