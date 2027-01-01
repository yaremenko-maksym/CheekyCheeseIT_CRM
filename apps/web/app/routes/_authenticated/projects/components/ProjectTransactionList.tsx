import { useLingui } from '@lingui/react/macro'
import { formatMonthLabel, type SessionUser, type TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { settlementSplit } from '@/routes/_authenticated/finance/cascade-preview'
import { AdminPeriodBadge } from '@/routes/_authenticated/finance/components/TransactionRow'
import { FromTo } from '@/routes/_authenticated/finance/components/transaction-row/FromTo'
import { SharedTransferBadge } from '@/routes/_authenticated/finance/components/transaction-row/SharedTransfer'
import {
  showsPartyPair,
  withOwnPayoutName,
} from '@/routes/_authenticated/finance/components/transaction-row/shown-parties'
import {
  type ExchangeRates,
  fmtAmount,
  fmtUsd,
  STATUS_COLORS,
  STATUS_LABEL_MESSAGES,
  typeLabelMessage,
} from '@/routes/_authenticated/finance/constants'
import { formatTxOrCreated } from '@/routes/_authenticated/finance/utils/tx-date'

/** The people of a transaction, under the same mask as the table row (`TransactionRow`). */
function Parties({ tx, viewer }: { tx: TransactionDto; viewer: SessionUser }) {
  if (showsPartyPair(tx, viewer.role))
    return <FromTo tx={withOwnPayoutName(tx, viewer.role, viewer)} />
  return <p className="wrap-anywhere">{tx.receiverName}</p>
}

/** What the amount alone does not say: a part already paid, and the senior share an income was made with. */
function AmountNotes({ tx, viewer }: { tx: TransactionDto; viewer: SessionUser }) {
  const { t } = useLingui()
  const settlement = settlementSplit(tx)
  const remaining = settlement?.remaining ?? 0
  // Who reads the share: the rule of the table row.
  const seesShare =
    tx.type === 'SENIOR_INCOME' &&
    tx.seniorSharePercent !== null &&
    (viewer.role === 'ADMIN' || (viewer.role === 'SENIOR' && tx.receiverId === viewer.id))
  const source =
    tx.seniorSharePercentSource === 'PROJECT'
      ? t`проєкт`
      : tx.seniorSharePercentSource === 'TEAM'
        ? t`команда`
        : tx.seniorSharePercentSource
          ? t`за замовчуванням`
          : null
  return (
    <>
      {settlement ? (
        <p
          data-testid={`tx-row-settled-${tx.id}`}
          className="mt-1 text-[13px] leading-[18px] tabular-nums text-amber-400"
        >
          {t`Сплачено ${fmtAmount(settlement.settled, settlement.settledCurrency)}`}
          {/* Paid in another currency, or in full: no remainder is known. */}
          {remaining > 0 ? t`, до сплати ${fmtAmount(remaining, tx.currency)}` : null}
        </p>
      ) : null}
      {seesShare ? (
        <p
          data-testid={`tx-row-senior-share-${tx.id}`}
          className="mt-1 text-[13px] leading-[18px] tabular-nums text-muted-foreground"
        >
          {t`Частка: ${tx.seniorSharePercent}%`}
          {source === null ? null : `, ${source}`}
        </p>
      ) : null}
    </>
  )
}

/**
 * The transactions of a project on a phone: what and when, between whom, how much, in what state.
 * The rest is one tap away in the detail dialog.
 * shortcut: a list of its own, until the redesigned `TransactionList` of finance reaches main.
 */
export function ProjectTransactionList({
  transactions,
  viewer,
  rates,
  onOpen,
}: {
  transactions: TransactionDto[]
  viewer: SessionUser
  rates: ExchangeRates | undefined
  onOpen: (tx: TransactionDto) => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  return (
    <ul>
      {transactions.map((tx) => {
        const type = i18n._(typeLabelMessage(tx.type))
        const converted = tx.currency !== 'USD' && tx.currency !== 'USDT'
        return (
          <li
            key={tx.id}
            data-testid={`tx-row-${tx.id}`}
            className="relative border-t border-border/60 py-2.5 text-[15px] leading-5"
          >
            <button
              type="button"
              aria-label={t`Відкрити транзакцію: ${type}`}
              onClick={() => onOpen(tx)}
              className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
            <div className="flex items-start justify-between gap-x-3">
              <div className="min-w-0 wrap-anywhere">
                <p className="font-medium">{type}</p>
                <p className="text-[13px] leading-[18px] tabular-nums text-muted-foreground">
                  {formatTxOrCreated(tx.txDate, tx.createdAt, locale)}
                </p>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <p>{fmtUsd(tx.amount, tx.currency, rates)}</p>
                {converted ? (
                  <p className="text-[13px] leading-[18px] text-muted-foreground">
                    {fmtAmount(tx.amount, tx.currency)}
                  </p>
                ) : null}
              </div>
            </div>
            {/* The names stay links above the button that covers the row; a finger gets 44 px of them.
                Two that stand one under the other need the room of both. */}
            <div className="mt-1 text-[13px] leading-[18px] [&_a]:relative [&_a]:z-[1] max-lg:[&_a]:-my-[13px] max-lg:[&_a]:min-w-11 max-lg:[&_a]:py-[13px] max-lg:[&>div:has(>a+div>a)]:gap-y-[26px]">
              <Parties tx={tx} viewer={viewer} />
              {tx.salaryMonth ? (
                <p data-testid={`tx-row-month-${tx.id}`} className="text-muted-foreground">
                  {formatMonthLabel(tx.salaryMonth, locale)}
                </p>
              ) : null}
            </div>
            <AmountNotes tx={tx} viewer={viewer} />
            <div className="mt-1.5 flex flex-wrap gap-1">
              <span
                className={cn(
                  // Stryker disable next-line StringLiteral: presentational classes; no browser check
                  'inline-flex rounded-md border px-1.5 text-xs font-medium leading-[18px]',
                  STATUS_COLORS[tx.status],
                )}
              >
                {i18n._(STATUS_LABEL_MESSAGES[tx.status])}
              </span>
              {tx.isTransferShared ? <SharedTransferBadge /> : null}
              {tx.adminPeriod ? <AdminPeriodBadge /> : null}
            </div>
            {tx.rejectionReason ? (
              <p
                data-testid={`tx-row-reason-${tx.id}`}
                className="mt-1 text-[13px] leading-[18px] text-destructive wrap-anywhere"
              >
                {tx.rejectionReason}
              </p>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
