import { useLingui } from '@lingui/react/macro'
import { AlertTriangle } from 'lucide-react'
import type { TransactionDto } from '@crm/shared'

/** ADMIN only: a junior salary taken from the profile because the junior's active projects set different ones. */
export const hasSalaryConflict = (tx: TransactionDto, role: string): boolean =>
  role === 'ADMIN' && tx.type === 'SALARY' && !!tx.salaryOverrideConflict

function useConflictText() {
  const { t } = useLingui()
  return {
    title: t`Різні зарплати в проєктах`,
    explanation: t`Зарплати в активних проєктах джуніора різні, тому під час нарахування взято місячну зарплату з профілю`,
  }
}

/** The mark of a table row. */
export function SalaryConflictBadge() {
  const { title, explanation } = useConflictText()
  return (
    // `relative`: the hidden text must be placed inside the scrolling table, or it widens the page.
    <span
      className="relative inline-flex items-center rounded-full border border-amber-500/40 px-2 text-xs leading-5 whitespace-nowrap text-amber-300"
      title={explanation}
      data-testid="tx-salary-conflict-badge"
    >
      {title}
      <span className="sr-only">. {explanation}</span>
    </span>
  )
}

/** The mark of a list row: line 2 has no room for the words, the name of the row says them. */
export function SalaryConflictIcon() {
  const { title } = useConflictText()
  return (
    <AlertTriangle
      aria-label={title}
      role="img"
      className="size-4 self-center text-amber-300"
      data-testid="tx-salary-conflict-icon"
    />
  )
}

/** The mark of the detail: a finger has no tooltip, so the reason stands there in words. */
export function SalaryConflictNote() {
  const { title, explanation } = useConflictText()
  return (
    <div
      className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
      data-testid="detail-salary-conflict"
    >
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-300" />
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{explanation}.</p>
      </div>
    </div>
  )
}
