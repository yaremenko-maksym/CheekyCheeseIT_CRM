import { AlertCircle } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { tValues } from '../constants'
import { clock } from '../draft-view'
import { counterpartyTitle } from '../list-view'
import { openSavedRow } from '../open-saved-row'
import { forgetRowFailures, type RowAction, type RowFailure } from '../row-failures'
import { rowMoney } from './dialogs/edit/edit-saved'
import { useViewer } from './dialogs/edit/use-viewer'

const ACTION: Record<RowAction, ReturnType<typeof msg>> = {
  validate: msg`Валідація доходу`,
  reject: msg`Відхилення доходу`,
  salary: msg`Виплата зарплати`,
  confirm: msg`Підтвердження оплати`,
  settle: msg`Розрахунок`,
  payoutRequest: msg`Заявка на виплату`,
  attribution: msg`Зміна менеджера`,
  delete: msg`Видалення`,
  restore: msg`Відновлення`,
}
// A module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const INCOMES = msg`{n, plural, one {# дохід} few {# доходи} many {# доходів} other {# доходу}}`

interface FailureText {
  title: string
  detail: string
  reason: string
}

/** What was refused: the money, what it was for, and why. */
export function useFailureText(): (failure: RowFailure) => FailureText {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const viewer = useViewer()
  const company = t`Рахунок компанії`
  return ({ action, rows, sentAt, error }) => {
    const [first] = rows
    // Stryker disable next-line ConditionalExpression: a write always covers a row.
    const isOne = first && !(action === 'payoutRequest' && rows.length > 1)
    const amount = isOne ? rowMoney(first, viewer, locale) : tValues(INCOMES, { n: rows.length })
    const party = isOne ? counterpartyTitle(first, viewer.role ?? '', viewer.id, company) : ''
    const what = [i18n._(ACTION[action]), party].filter(Boolean).join(', ')
    const time = clock(sentAt, locale)
    return {
      title: t`Не збережено: ${amount}`,
      // A no-break space: the time never stands alone on the next line.
      detail: t`${what}, о\u00a0${time}`,
      reason: getApiErrorMessage(error),
    }
  }
}

/**
 * A write on a row that was refused after its form was closed. It opens the row; a DROP has no page
 * of a row, so there it only goes away.
 */
export function RowFailurePill({
  failure,
  isWide,
  onOpen,
}: {
  failure: RowFailure
  /** No floating button on the phone, so the pill takes the whole width there. */
  isWide: boolean
  onOpen: (open: () => void) => void
}) {
  const { title, detail, reason } = useFailureText()(failure)
  const { rows, action, userId } = failure
  const isDrop = useViewer().role === 'DROP'
  const dismiss = () => forgetRowFailures(rows.map((row) => row.id))
  const open = () => {
    dismiss()
    // Stryker disable next-line OptionalChaining: a write always covers a row.
    const id = rows[0]?.id
    if (id) openSavedRow(id, userId, { isDeleted: action === 'restore' })
  }
  return (
    <button
      type="button"
      data-testid="row-failure-pill"
      data-lasting
      onClick={() => (isDrop ? dismiss() : onOpen(open))}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        'flex min-h-14 w-full items-center gap-3 rounded-2xl border border-destructive/60 bg-card px-4 py-1.5 text-left shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[52px] sm:w-80',
        // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        isWide && 'max-sm:w-[calc(100vw-24px)]',
      )}
    >
      <AlertCircle aria-hidden className="h-6 w-6 shrink-0 text-destructive" />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium leading-5 tabular-nums">{title}</span>
        <span className="block text-[13px] leading-5 text-muted-foreground tabular-nums">
          {detail}
        </span>
        <span className="flex flex-wrap gap-x-2 text-[13px] leading-5 text-muted-foreground">
          <span>{reason}</span>
          <span className="text-primary">
            {isDrop ? <Trans>Закрити</Trans> : <Trans>Відкрити</Trans>}
          </span>
        </span>
      </span>
    </button>
  )
}
