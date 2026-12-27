import { useState, type ReactNode } from 'react'
import { format, max, min, parseISO, type Locale as DateFnsLocale } from 'date-fns'
import { uk, enGB } from 'date-fns/locale'
import { CalendarIcon } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import { formatDate, kyivToday, type Locale } from '@crm/shared'
import { Calendar } from './calendar'
import { Button } from './button'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { cn } from '@/lib/utils'
import { useLocale } from '@/lib/i18n'

// task-i18n-stage3a (Task 1), Step 2/F: `date-fns` needs its OWN locale
// object (distinct from the `Intl` tags `format.ts` uses) for `format()`'s
// token output and for `<Calendar>`'s weekday/`aria-label` strings.
const DATE_FNS_LOCALE: Record<Locale, DateFnsLocale> = { uk, en: enGB }

interface DatePickerFieldProps {
  value: string // "YYYY-MM-DD"
  /** Shown instead of the formatted date (a row that says «Сьогодні»). */
  valueLabel?: ReactNode
  onChange: (v: string) => void
  placeholder?: string
  className?: string
  disabled?: boolean
  id?: string
  'aria-label'?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  // task-drop-payout-currency (owner addendum, 2026-08): optional bounds,
  // "YYYY-MM-DD" — additive, opt-in props so every EXISTING caller
  // (CreateTransactionDialog, legend.tsx) that never passes them keeps its
  // unrestricted picker byte-for-byte. Rendered as a react-day-picker
  // `disabled` matcher (dates strictly outside the [minDate, maxDate] range
  // are greyed out and unselectable), not just a submit-time validation —
  // the operator sees the restriction in the calendar itself.
  minDate?: string
  maxDate?: string
  /** Off where today is never the answer, such as a birthday. */
  hasToday?: boolean
  'data-testid'?: string
}

export function DatePickerField({
  value,
  valueLabel,
  onChange,
  placeholder,
  className,
  disabled,
  id,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  minDate,
  maxDate,
  hasToday = true,
  'data-testid': dataTestId,
}: DatePickerFieldProps) {
  const { t } = useLingui()
  const locale = useLocale()
  const dateFnsLocale = DATE_FNS_LOCALE[locale]
  const effectivePlaceholder = placeholder ?? t`Виберіть дату`
  const [open, setOpen] = useState(false)
  const selected = value ? parseISO(value) : undefined
  // The business day, as the server counts it, not the one of the device.
  const today = kyivToday()

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          onMouseDown={keepFieldFocus}
          data-testid={dataTestId}
          className={cn(
            'w-full justify-start text-left font-normal',
            !value && 'text-muted-foreground',
            className,
          )}
        >
          <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
          <span className="truncate">
            {valueLabel ??
              (selected ? formatDate(selected, locale, 'dayMonthYear') : effectivePlaceholder)}
          </span>
        </Button>
      </PopoverTrigger>
      {/* Collision-aware: on a short viewport (<= ~500px high) the 6-week grid would be clipped, so it
          is capped to the space Radix reports as available and scrolls inside. */}
      <PopoverContent
        className="w-auto p-0 max-h-[var(--radix-popover-content-available-height)] scroll-pb-14 overflow-y-auto"
        align="start"
        // 4, not 8: the 44 px mobile grid is 310 px wide with its border, 320 px leaves 5 a side
        collisionPadding={4}
      >
        <Calendar
          mode="single"
          selected={selected}
          // Bug: without this, react-day-picker's own default (`defaultMonth`
          // defaults to "the current month" per its docs — it does NOT infer
          // the month from `selected`) opens the calendar on TODAY's month
          // regardless of which date is already chosen. Radix's
          // PopoverContent unmounts on close (no forceMount above), so this
          // recomputes fresh — and correctly — every time the popover opens.
          defaultMonth={selected ?? new Date()}
          onSelect={(day) => {
            if (day) {
              onChange(format(day, 'yyyy-MM-dd'))
              setOpen(false)
            }
          }}
          disabled={
            // An array of matchers is an OR — a day is disabled if it
            // matches ANY entry. `{ before }` / `{ after }` are each
            // EXCLUSIVE of the bound itself, so minDate/maxDate stay
            // selectable (only strictly-outside days are greyed out).
            //
            // The FALSE branch of each ternary (no bound passed) is
            // genuinely `[]` in shipped code — react-day-picker's own
            // Matcher evaluation only recognises specific shapes (Date,
            // function, DateRange/DateBefore/DateAfter/DateInterval,
            // DayOfWeek); anything else (e.g. a stray string) matches NO
            // day and is silently a no-op, so no test — however it probes
            // "does an unrestricted picker leave any day disabled" — can
            // distinguish `[]` from a malformed placeholder here.
            [
              // Stryker disable next-line ArrayDeclaration: see the comment above — the false branch's exact contents (empty array vs a malformed non-Matcher value) are unobservable, since react-day-picker ignores anything that isn't a recognised Matcher shape either way
              ...(minDate ? [{ before: parseISO(minDate) }] : []),
              // Stryker disable next-line ArrayDeclaration: same reasoning as minDate above
              ...(maxDate ? [{ after: parseISO(maxDate) }] : []),
            ]
          }
          // Navigation bounds widen to a saved value outside [minDate, maxDate], so the calendar
          // still opens on its month (the day itself stays disabled above).
          {...(minDate
            ? { startMonth: min([parseISO(minDate), selected ?? parseISO(minDate)]) }
            : {})}
          {...(maxDate
            ? { endMonth: max([parseISO(maxDate), selected ?? parseISO(maxDate)]) }
            : {})}
          initialFocus
          locale={dateFnsLocale}
        />
        {hasToday && (
          // On a low screen the days scroll under it.
          <div className="sticky bottom-0 z-10 border-t border-border bg-popover p-1">
            <Button
              variant="ghost"
              className="w-full pointer-coarse:h-11"
              disabled={(!!minDate && today < minDate) || (!!maxDate && today > maxDate)}
              onClick={() => {
                onChange(today)
                setOpen(false)
              }}
            >
              {t`Сьогодні`}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
