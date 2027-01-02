import { AlertCircle, HelpCircle, Loader2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { typeLabelMessage } from '../constants'
import { clock } from '../draft-view'
import { checkEdit, isConflict, isUnread, openEdit, type EditWrite } from '../edit-writes'
import { openSavedRow } from '../open-saved-row'
import { isUnknownAction, useRowWrite } from '../row-writes'
import { rowMoney } from './dialogs/edit/edit-saved'
import { useViewer } from './dialogs/edit/use-viewer'

/** «Дохід +1 250,50 USD»: the kind, and the amount the row has or would have. */
export function useEditedRowName({ tx, request }: EditWrite): string {
  const { i18n } = useLingui()
  const locale = useLocale()
  const viewer = useViewer()
  const { amount = tx.amount, currency = tx.currency } = request as {
    amount?: number
    currency?: string
  }
  const money = rowMoney(tx, viewer, locale, { amount, currency })
  return `${i18n._(typeLabelMessage(tx.type))} ${money}`
}

const ICON = {
  saving: Loader2,
  failed: AlertCircle,
  unchanged: AlertCircle,
  unknown: HelpCircle,
  check: HelpCircle,
}

// Stryker disable next-line ObjectLiteral: layout and colour only; happy-dom computes no layout.
const ICON_COLOR = {
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  saving: 'animate-spin text-muted-foreground motion-reduce:animate-none',
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  failed: 'text-destructive',
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  unchanged: 'text-destructive',
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  unknown: 'text-primary',
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  check: 'text-primary',
}

/** What each state of an edit is called, in the pill and on the row. */
export function useEditStateText(): (write: EditWrite) => string {
  const { t } = useLingui()
  return (write) =>
    ({
      saving: t`Зберігаємо зміни`,
      failed: t`Зміни не збережено`,
      unchanged: t`Зміни не збережено`,
      unknown: write.isCheckFailed ? t`Не вдалося перевірити` : t`Невідомо, чи збережено зміни`,
      check: isUnread(write)
        ? t`Не вдалося перевірити`
        : isConflict(write)
          ? t`Транзакцію вже змінили`
          : t`Перевірте транзакцію`,
    })[write.phase]
}

/**
 * An edit whose form is closed. It opens that form; a check that failed is repeated from here. While
 * another action on the row has no known result, that comes first and the pill opens the row, where
 * the result can be checked.
 */
export function EditPill({
  write,
  isWide,
  onOpen,
}: {
  write: EditWrite
  /** No floating button on the phone, so the pill takes the whole width there. */
  isWide: boolean
  onOpen: (open: () => void) => void
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const action = useRowWrite(write.tx.id)
  const isActionUnknown = isUnknownAction(action)
  // The action was sent for the amount the row has, not for the one of the edit.
  const row = useEditedRowName(isActionUnknown ? { ...write, request: {} } : write)
  const editText = useEditStateText()(write)
  const title = isActionUnknown ? t`Результат невідомий` : editText
  const phase = isActionUnknown ? 'unknown' : write.phase
  const time = clock(isActionUnknown && action ? action.at : write.sentAt, locale)
  const Icon = ICON[phase]
  return (
    <div
      data-lasting
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        'w-full rounded-[26px] border border-border bg-card shadow-lg sm:w-80',
        // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        isWide && 'max-sm:w-[calc(100vw-24px)]',
        // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
        Icon === AlertCircle && 'border-destructive/60',
      )}
    >
      <button
        type="button"
        data-testid="edit-pill"
        data-phase={phase}
        aria-label={
          isActionUnknown
            ? t`${title}: ${row}, надіслано о ${time}. ${editText}. Відкрити`
            : phase === 'saving'
              ? t`${title}: ${row}. Відкрити`
              : t`${title}: ${row}, надіслано о ${time}. Відкрити`
        }
        onClick={() =>
          onOpen(() =>
            // The action may have been a deletion that landed.
            isActionUnknown
              ? openSavedRow(write.tx.id, write.userId, { isDeleted: true })
              : openEdit(write.tx.id),
          )
        }
        className="flex min-h-14 w-full items-center gap-3 rounded-[26px] px-4 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[52px]"
      >
        <Icon
          aria-hidden
          // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
          className={cn('h-6 w-6 shrink-0', ICON_COLOR[phase])}
        />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium leading-5">{title}</span>
          <span className="flex flex-wrap gap-x-2 text-[13px] leading-5 text-muted-foreground tabular-nums">
            <span>{row}</span>
            {phase !== 'saving' && <span>{time}</span>}
            {isActionUnknown && <span>{editText}</span>}
            <span className="text-primary">
              <Trans>Відкрити</Trans>
            </span>
          </span>
        </span>
      </button>
      {write.phase === 'unknown' && write.isCheckFailed && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => void checkEdit(write.tx.id)}
          aria-disabled={write.isChecking}
          aria-busy={write.isChecking}
          className="mb-1.5 ml-[38px] h-11 text-primary"
          data-testid="edit-pill-check"
        >
          <Trans>Повторити</Trans>
        </Button>
      )}
      <span role="status" className="sr-only">
        {phase !== 'saving' && [title, row, ...(isActionUnknown ? [editText] : [])].join(', ')}
      </span>
    </div>
  )
}
