import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type Locale } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { type CheckedRow, type useCheckedList } from '../../../check-list'
import { clock } from '../../../draft-view'
import { rowMoney } from '../edit/edit-saved'
import { useViewer } from '../edit/use-viewer'
import { typeLabel } from './shared'

/** The time of day, with its date when that is not today. */
export function moment(at: number, locale: Locale): string {
  const isToday = new Date(at).toDateString() === new Date().toDateString()
  return isToday ? clock(at, locale) : `${formatDate(new Date(at), locale)} ${clock(at, locale)}`
}

/**
 * The person's own records since the send, newest first, with the refresh line above them. A failed
 * refresh hides them: an old list must not read as an answer.
 */
export function CheckedRows({
  since,
  checked,
  rows,
  note,
}: {
  since: number
  checked: ReturnType<typeof useCheckedList>
  rows: CheckedRow[]
  /** What the last refresh found, after its time. */
  note: string | null
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const { list, isError, isFetching, updatedAt, refetch } = checked
  const from = moment(since, locale)
  const updated = new Date(updatedAt).toLocaleTimeString(locale, { hourCycle: 'h23' })
  return (
    <div className="space-y-2">
      <p className="text-[13px] text-muted-foreground">
        <Trans>Лише ваші записи з {from}</Trans>
      </p>
      <div className="flex min-h-11 items-center justify-between gap-3">
        {isError ? (
          <p role="alert" className="text-[13px] text-destructive">
            <Trans>Не вдалося оновити список</Trans>
          </p>
        ) : (
          <p role="status" className="text-[13px] text-muted-foreground">
            {list && [t`Оновлено о ${updated}`, note].filter(Boolean).join('. ')}
          </p>
        )}
        <Button
          variant="ghost"
          onClick={refetch}
          aria-busy={isFetching}
          className="h-11 shrink-0"
          data-testid="check-list-refresh"
        >
          {isError ? <Trans>Повторити</Trans> : <Trans>Оновити</Trans>}
        </Button>
      </div>
      {!list && !isError && (
        <Skeleton className="h-16 rounded-lg" data-testid="check-list-loading" />
      )}
      {list && rows.length === 0 && (
        <p className="py-4 text-center text-sm text-muted-foreground">
          <Trans>Нових записів з {from} немає</Trans>
        </p>
      )}
      {list && rows.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {rows.map((row) => (
            <Row key={row.tx.id} row={row} />
          ))}
        </ul>
      )}
    </div>
  )
}

function Row({ row: { tx, tag } }: { row: CheckedRow }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const viewer = useViewer()
  const tagText = { similar: t`Схожа`, earlier: t`Раніше`, new: t`Нова` }[tag]
  const kind = typeLabel(tx.type, i18n)
  const title = tx.notes || (tx.type === 'EXPENSE' ? tx.receiverLabel : null) || kind
  return (
    <li className="space-y-0.5 px-4 py-3" data-testid="check-list-row" data-tag={tag}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{title}</span>
        <span className="shrink-0 text-sm font-semibold tabular-nums">
          {rowMoney(tx, viewer, locale)}
        </span>
      </div>
      <p className="text-[13px] text-muted-foreground">
        {[kind, tx.projectName, formatDate(tx.txDate ?? tx.createdAt, locale)]
          .filter((part) => part && part !== title)
          .join(', ')}
      </p>
      <p
        // Stryker disable next-line ConditionalExpression,LogicalOperator,EqualityOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        className={cn('text-[13px] text-muted-foreground', tag === 'similar' && 'text-amber-300')}
      >
        {[tagText, moment(Date.parse(tx.createdAt), locale)].join(', ')}
      </p>
    </li>
  )
}
