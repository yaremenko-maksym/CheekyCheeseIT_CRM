import { formatMonthLabel } from '@crm/shared'
import { useLingui } from '@lingui/react/macro'
import { CalendarX2, SearchX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/lib/i18n'
import {
  clearForEmptyState,
  hasActiveFilters,
  patchSearch,
  type FinanceSearch,
} from '../finance-search'
import { ListState } from './ListStateNotices'

/** Nothing matches: the text and the one button name what narrows the list (§4, A-11). */
export function NoMatches({
  search,
  onSearchChange,
}: {
  search: FinanceSearch
  onSearchChange: (next: FinanceSearch) => void
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const month = formatMonthLabel(search.month, locale)
  const allMonths = patchSearch(search, { month: undefined })
  const isMonthOnly = search.month && !search.q && !hasActiveFilters(allMonths)
  const [title, hint, action, next] = isMonthOnly
    ? [
        t`За ${month} транзакцій немає`,
        t`Виберіть інший місяць або покажіть усі транзакції.`,
        t`Показати всі місяці`,
        allMonths,
      ]
    : hasActiveFilters(search)
      ? [
          t`Нічого не знайдено`,
          t`Змініть пошук або скиньте фільтри.`,
          t`Скинути фільтри`,
          clearForEmptyState(search),
        ]
      : [
          t`Нічого не знайдено`,
          t`Змініть або очистіть пошук.`,
          t`Очистити пошук`,
          clearForEmptyState(search),
        ]
  return (
    <ListState
      icon={isMonthOnly ? CalendarX2 : SearchX}
      title={title}
      hint={hint}
      action={
        <Button
          variant="outline"
          // Stryker disable next-line StringLiteral: layout-only classes; jsdom computes no layout, the per-width fidelity review checks them
          className="mt-2 h-11 lg:h-8 lg:pointer-coarse:h-11"
          onClick={() => onSearchChange(next)}
        >
          {action}
        </Button>
      }
    />
  )
}
