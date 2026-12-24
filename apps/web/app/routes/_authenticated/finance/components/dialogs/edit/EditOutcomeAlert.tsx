import { AlertCircle, HelpCircle, Loader2, RotateCw } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate } from '@crm/shared'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { storedFields } from '../../../edit-request'
import { checkEdit, isConflict, isUnread, type EditWrite } from '../../../edit-writes'
import { OfflineWriteError, RowWriteHeldError, SessionUncheckedError } from '../../../row-writes'

// The body may be scrolled to its end when the answer comes.
const showAlert = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

/** What became of the last save of this row; stands above the form. */
export function EditOutcomeAlert({ write, error }: { write: EditWrite; error: string | null }) {
  const { t } = useLingui()
  const { phase } = write
  if (phase === 'saving' || (phase === 'failed' && error === null)) return null
  const isRefused = phase === 'failed'
  const isUnreadRow = isUnread(write)
  const isQuestion = phase === 'unknown' || isUnreadRow
  const Icon = isQuestion ? HelpCircle : AlertCircle
  return (
    <div
      ref={showAlert}
      role="alert"
      // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
      className={`mb-6 flex items-start gap-3 rounded-2xl border p-3.5 text-sm ${isRefused ? 'border-destructive/50 bg-destructive/15' : 'border-amber-300/40 bg-amber-300/10'}`}
      data-testid="edit-outcome"
      data-phase={phase}
    >
      <Icon
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        className={`mt-0.5 h-4 w-4 shrink-0 ${isRefused ? 'text-destructive' : 'text-amber-300'}`}
        aria-hidden
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-base font-semibold leading-5">
          {phase === 'unknown'
            ? t`Невідомо, чи збережено зміни`
            : phase === 'check' && !isUnreadRow
              ? t`Перевірте транзакцію`
              : t`Зміни не збережено`}
        </p>
        <p>
          {isRefused ? (
            error
          ) : phase === 'unchanged' ? (
            <Trans>
              Транзакцію перевірено: змін у ній немає. Введене залишилось. Збережіть ще раз.
            </Trans>
          ) : isUnreadRow ? (
            write.isCheckFailed ? (
              <Trans>Не вдалося прочитати транзакцію. Змінити її поки не можна.</Trans>
            ) : (
              <Trans>Транзакцію могли змінити. Читаємо, що в ній зараз.</Trans>
            )
          ) : phase === 'check' && isConflict(write) ? (
            <Trans>
              Транзакцію тим часом змінили, тому ваші зміни не збережено. Звірте значення, перш ніж
              зберігати ще раз.
            </Trans>
          ) : phase === 'check' ? (
            <Trans>
              Частину змін могли зберегти, або транзакцію змінили. Звірте значення, перш ніж
              зберігати ще раз.
            </Trans>
          ) : write.isCheckFailed ? (
            <Trans>Не вдалося перевірити, що збережено. Змінити транзакцію поки не можна.</Trans>
          ) : (
            <Trans>Перевіряємо, що збережено. Змінити транзакцію поки не можна.</Trans>
          )}
        </p>
        {phase === 'check' && !isUnreadRow && <Entered write={write} />}
        {isQuestion && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void checkEdit(write.tx.id)}
            aria-disabled={write.isChecking}
            aria-busy={write.isChecking}
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className="mt-3 h-11 aria-disabled:opacity-60 [@media(pointer:fine)]:h-9"
            data-testid="edit-check"
          >
            {write.isChecking ? (
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
            ) : (
              <RotateCw aria-hidden />
            )}
            <Trans>Перевірити ще раз</Trans>
          </Button>
        )}
      </div>
    </div>
  )
}

/** The values of the lost save, beside a form that shows what is stored now. */
function Entered({ write }: { write: EditWrite }) {
  const { t } = useLingui()
  const locale = useLocale()
  const labels: Record<string, string> = {
    amount: t`Сума`,
    currency: t`Валюта`,
    notes: t`Опис`,
    category: t`Категорія`,
    salaryMonth: t`Місяць`,
    txDate: t`Дата`,
  }
  const text = (field: string, value: unknown): string =>
    field === 'txDate'
      ? formatDate(String(value), locale)
      : field === 'amount'
        ? write.form.amount
        : String(value ?? t`Без опису`)
  const rows = storedFields(write.request).filter(([field]) => labels[field])
  if (rows.length === 0) return null
  return (
    <div className="pt-2" data-testid="edit-entered">
      <p className="font-medium">
        <Trans>Ви вводили:</Trans>
      </p>
      <dl className="[overflow-wrap:anywhere]">
        {rows.map(([field, value]) => (
          <div key={field} className="flex gap-2">
            <dt className="shrink-0 text-muted-foreground">{labels[field]}</dt>
            <dd className="min-w-0">{text(field, value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** The reason of a definite failure; the values are still in the form. */
export function useFailureText(): (error: unknown) => string {
  const { t } = useLingui()
  return (error) =>
    error instanceof SessionUncheckedError
      ? t`Не вдалося перевірити вхід, тому нічого не надіслано. Спробуйте ще раз.`
      : error instanceof OfflineWriteError || error instanceof RowWriteHeldError
        ? error.message
        : getApiErrorMessage(
            error,
            t`Нічого не змінено. Дані у формі залишились. Спробуйте ще раз.`,
          )
}
