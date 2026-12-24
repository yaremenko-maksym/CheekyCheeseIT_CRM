import { useLingui } from '@lingui/react/macro'
import type { SessionUser, TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { AdminPeriodBadge } from '@/routes/_authenticated/finance/components/TransactionRow'
import { FromTo } from '@/routes/_authenticated/finance/components/transaction-row/FromTo'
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
  // A MANAGER gets his rows without parties, except his own payout and a salary he may pay.
  if (viewer.role !== 'MANAGER' || tx.adminPeriod) return <FromTo tx={tx} />
  const receiver = tx.receiverName ?? (tx.type === 'MANAGER_PAYOUT' ? viewer.displayName : null)
  return receiver === null ? null : <p className="wrap-anywhere">{receiver}</p>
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
            {/* The names stay links above the button that covers the row. */}
            <div className="mt-1 text-[13px] leading-[18px] [&_a]:relative [&_a]:z-[1]">
              <Parties tx={tx} viewer={viewer} />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <span
                className={cn(
                  'inline-flex rounded-md border px-1.5 text-xs font-medium leading-[18px]',
                  STATUS_COLORS[tx.status],
                )}
              >
                {i18n._(STATUS_LABEL_MESSAGES[tx.status])}
              </span>
              {tx.adminPeriod ? <AdminPeriodBadge /> : null}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
