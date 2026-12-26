import { useLingui } from '@lingui/react/macro'

/** A junior salary taken from the profile because the junior's active projects set different ones. */
export function SalaryConflictBadge() {
  const { t } = useLingui()
  const explanation = t`Зарплати в активних проєктах джуніора різні, тому під час нарахування взято місячну зарплату з профілю`
  return (
    // `relative`: the hidden text must be placed inside the scrolling table, or it widens the page.
    <span
      className="relative inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/5 px-2 py-0.5 text-xs font-medium text-amber-400 whitespace-nowrap"
      title={explanation}
      data-testid="tx-salary-conflict-badge"
    >
      {t`Різні зарплати в проєктах`}
      <span className="sr-only">. {explanation}</span>
    </span>
  )
}
