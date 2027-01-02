import { useMemo } from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { X } from 'lucide-react'
import { formatMonthLabel } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { MonthPickerField } from '@/components/ui/month-picker'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useLocale } from '@/lib/i18n'
import {
  STATUS_LABEL_MESSAGES,
  statusLabelMessage,
  TYPE_LABEL_MESSAGES,
  tValues,
} from '../constants'
import {
  patchSearch,
  resetFilters,
  type FinanceSearch,
  type FinanceSearchPatch,
} from '../finance-search'

// Module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const SHOW_COUNT = msg`Показати {count, plural, one {# транзакцію} few {# транзакції} many {# транзакцій} other {# транзакції}}`

/** The order of the list, for the sort button and the filter sheet. */
export const SORT_OPTIONS = [
  { value: 'date:desc', label: msg`Спочатку нові` },
  { value: 'date:asc', label: msg`Спочатку старі` },
  { value: 'amount:desc', label: msg`Спочатку більші` },
  { value: 'amount:asc', label: msg`Спочатку менші` },
]
export const sortValueOf = (search: FinanceSearch): string =>
  `${search.sort ?? 'date'}:${search.dir ?? 'desc'}`
export function sortPatch(value: string): FinanceSearchPatch {
  const [sort, dir] = value.split(':') as ['date' | 'amount', 'asc' | 'desc']
  return { sort, dir }
}

interface FinanceFilterSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  role: string
  search: FinanceSearch
  onSearchChange: (next: FinanceSearch) => void
  /** Matches of the current URL state, for the footer «Показати n транзакцій». */
  matchCount: number
}

/**
 * Phone bottom sheet / tablet side panel (§3.6): the toolbar's pickers. Every pick writes the URL
 * at once, so the list behind updates live; the footer closes the sheet.
 */
export function FinanceFilterSheet({
  open,
  onOpenChange,
  role,
  search,
  onSearchChange,
  matchCount,
}: FinanceFilterSheetProps) {
  const { t } = useLingui()
  const locale = useLocale()
  const typeOptions = useMemo(
    () =>
      (Object.keys(TYPE_LABEL_MESSAGES) as (keyof typeof TYPE_LABEL_MESSAGES)[]).map((value) => ({
        value,
        label: t(TYPE_LABEL_MESSAGES[value]),
      })),
    [t],
  )
  const statusOptions = useMemo(
    () =>
      (Object.keys(STATUS_LABEL_MESSAGES) as (keyof typeof STATUS_LABEL_MESSAGES)[]).map(
        (value) => ({ value, label: t(statusLabelMessage(value, search.type)) }),
      ),
    [t, search.type],
  )
  // HR / JUNIOR ignore the month (§5); the list is only mounted for the other roles.
  const monthLabel = search.month ? formatMonthLabel(search.month, locale) : null

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t`Фільтри`}
      // Stryker disable next-line ArrayDeclaration,StringLiteral: detents only set the phone sheet's snap points; jsdom has no layout or drag to observe them
      detents={['content']}
      footer={
        <div className="flex w-full flex-wrap gap-2">
          <Button
            variant="outline"
            className="h-11 flex-auto"
            onClick={() => onSearchChange(resetFilters(search))}
          >
            {t`Скинути`}
          </Button>
          <Button className="h-11 flex-auto" onClick={() => onOpenChange(false)}>
            {tValues(SHOW_COUNT, { count: matchCount })}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5 px-4 pb-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="finance-filter-type">{t`Тип`}</Label>
          <Select
            value={search.type ?? 'all'}
            onValueChange={(v) =>
              onSearchChange(
                patchSearch(search, {
                  // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral: the URL parse drops 'all' as an unknown type, so passing it through is equivalent
                  type: v === 'all' ? undefined : (v as FinanceSearch['type']),
                }),
              )
            }
          >
            <SelectTrigger id="finance-filter-type" className="h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t`Усі типи`}</SelectItem>
              {typeOptions.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="finance-filter-status">{t`Статус`}</Label>
          <Select
            value={search.status ?? 'all'}
            onValueChange={(v) =>
              onSearchChange(
                patchSearch(search, {
                  // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral: the URL parse drops 'all' as an unknown status, so passing it through is equivalent
                  status: v === 'all' ? undefined : (v as FinanceSearch['status']),
                }),
              )
            }
          >
            <SelectTrigger id="finance-filter-status" className="h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t`Усі статуси`}</SelectItem>
              {statusOptions.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="finance-filter-month">{t`Місяць`}</Label>
          {/* The place of the remove button is kept, so the pickers do not move when it comes. */}
          <div className="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2">
            <MonthPickerField
              id="finance-filter-month"
              // Stryker disable next-line StringLiteral: equivalent, a text that is no month shows as none chosen
              value={search.month ?? ''}
              onChange={(month) => onSearchChange(patchSearch(search, { month }))}
              monthAriaLabel={t`Місяць`}
              yearAriaLabel={t`Рік`}
              triggerClassName="h-11"
              data-testid="finance-filter-month"
            />
            {monthLabel ? (
              <Button
                variant="ghost"
                className="size-11 p-0"
                aria-label={t`Прибрати фільтр: ${monthLabel}`}
                onClick={() => onSearchChange(patchSearch(search, { month: undefined }))}
              >
                <X aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="finance-filter-sort">{t`Сортування`}</Label>
          <Select
            // The table can also sort by other columns: the picker then names none of its own.
            value={
              SORT_OPTIONS.some((o) => o.value === sortValueOf(search)) ? sortValueOf(search) : ''
            }
            onValueChange={(v) => onSearchChange(patchSearch(search, sortPatch(v)))}
          >
            <SelectTrigger id="finance-filter-sort" className="h-11">
              <SelectValue placeholder={t`Опис`} />
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {t(label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {role === 'ADMIN' ? (
          <div className="flex min-h-11 items-center justify-between gap-2">
            <Label htmlFor="finance-filter-deleted">{t`Показати видалені`}</Label>
            <Switch
              id="finance-filter-deleted"
              checked={search.deleted === '1'}
              onCheckedChange={(on) =>
                onSearchChange(patchSearch(search, { deleted: on ? '1' : undefined }))
              }
            />
          </div>
        ) : null}
      </div>
    </ResponsiveSheet>
  )
}
