import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, kyivToday } from '@crm/shared'
import { DatePickerField } from '@/components/ui/date-picker'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useLocale } from '@/lib/i18n'
import { useAutoHeight } from '../use-auto-height'
import { FIELD_ERROR, ROW_LABEL, ROW_VALUE } from './shared'

const DATE_ERROR_ID = 'create-transaction-date-error'

/** «Деталі»: the date, the project row of the kinds that have one (`children`) and the description. */
export function DetailsCard({
  txDate,
  setTxDate,
  dateError,
  dateReason,
  notes,
  setNotes,
  children,
}: {
  txDate: string
  setTxDate: (v: string) => void
  /** The server refused this day. */
  dateError?: string | undefined
  /** The field for the reason of a day that needs one, right under it. */
  dateReason?: ReactNode
  notes: string
  setNotes: (v: string) => void
  children: ReactNode
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const isToday = txDate === kyivToday()
  const day = formatDate(txDate, locale, isToday ? undefined : 'dayMonthYear')

  const notesRef = useAutoHeight(notes)

  return (
    <section aria-labelledby="create-transaction-details" className="space-y-2">
      <h3
        id="create-transaction-details"
        className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
      >
        <Trans>Деталі</Trans>
      </h3>
      <div className="rounded-lg border border-border">
        <div className="relative flex items-center">
          <span className={ROW_LABEL} aria-hidden>
            <Trans>Дата</Trans>
          </span>
          <DatePickerField
            value={txDate}
            onChange={setTxDate}
            aria-label={isToday ? t`Дата: сьогодні, ${day}` : t`Дата: ${day}`}
            // Below 360 px only «Сьогодні» fits on the one line of the row.
            valueLabel={
              isToday ? (
                <>
                  <Trans>Сьогодні</Trans>
                  <span className="max-[359px]:hidden">, {day}</span>
                </>
              ) : (
                day
              )
            }
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className={`${ROW_VALUE} pr-10 hover:bg-transparent [&>svg]:hidden`}
            data-testid="create-transaction-date"
            {...(dateError && { 'aria-describedby': DATE_ERROR_ID, 'aria-invalid': true })}
          />
          <ChevronRight
            className="pointer-events-none absolute right-3 h-4 w-4 opacity-50"
            aria-hidden
          />
        </div>
        {dateError && (
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          <p
            id={DATE_ERROR_ID}
            data-testid="create-transaction-date-error"
            className={`px-4 pb-3 ${FIELD_ERROR}`}
          >
            {dateError}
          </p>
        )}
        {dateReason && <div className="px-4 pt-1 pb-3">{dateReason}</div>}
        {children}
        <div className="flex items-start">
          <Label
            htmlFor="create-transaction-notes"
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className={`${ROW_LABEL} pt-4`}
          >
            <Trans>Опис</Trans>
          </Label>
          <Textarea
            ref={notesRef}
            id="create-transaction-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t`Не вказано`}
            rows={1}
            // Six lines of 24 px and the padding.
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className={`${ROW_VALUE} max-h-[168px] min-h-12 resize-none py-3 leading-6`}
          />
        </div>
      </div>
    </section>
  )
}
