import { useState } from 'react'
import { AlertCircle, HelpCircle, Loader2, RotateCw, Send, Trash2 } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { getApiErrorMessage, getAxiosStatus } from '@/lib/axios-utils'
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { Button } from '@/components/ui/button'
import { isBusy, isDeletedSince, isRefusedForGood, type CreateDraft } from '../../../create-drafts'
import { OfflineWriteError, SessionUncheckedError } from '../../../row-writes'

/** The one next step for the last send. */
export function SubmitBar({
  draft,
  isHeld,
  finePointer,
  onPrimary,
  onDiscard,
}: {
  draft: CreateDraft | undefined
  /** Another create is on its way: the button waits for its answer, the form stays free. */
  isHeld: boolean
  finePointer: boolean
  onPrimary: () => void
  onDiscard: () => void
}) {
  const isSending = isBusy(draft)
  const isPending = isSending || isHeld
  const isWaiting = isHeld && !isSending
  const waits = <Trans>Спершу завершиться попереднє збереження.</Trans>
  // While a request is on its way the bar keeps the look the tap found, so nothing moves.
  const [settled, setSettled] = useState<CreateDraft>()
  if (draft && !isSending && settled !== draft) setSettled(draft)
  const look = isSending ? settled : draft
  const isUnknown = look?.phase === 'unknown'
  const Icon = look && (isUnknown ? Send : RotateCw)

  return (
    <div className="w-full space-y-3" onMouseDown={keepFieldFocus}>
      {isWaiting && <p className="text-sm text-muted-foreground">{waits}</p>}
      {!(look && isRefusedForGood(look)) && (
        <Button
          onClick={onPrimary}
          aria-disabled={isPending}
          aria-busy={isPending}
          className="relative h-11 w-full text-base font-semibold aria-disabled:opacity-60"
          data-testid="create-transaction-submit"
          data-track="transaction-create"
        >
          {/* The spinner takes the place of the icon beside the label, so the label never moves. */}
          <span className="relative">
            {isPending ? (
              <Loader2
                className="absolute -left-6 top-1 animate-spin"
                aria-hidden
                data-testid="create-transaction-spinner"
              />
            ) : (
              Icon && (
                <Icon
                  className="absolute -left-6 top-1"
                  aria-hidden
                  data-testid="create-transaction-submit-icon"
                />
              )
            )}
            {!look ? (
              <Trans>Зберегти</Trans>
            ) : !isUnknown ? (
              <Trans>Повторити збереження</Trans>
            ) : (
              <Trans>Надіслати ще раз</Trans>
            )}
          </span>
          {finePointer && <KeyHint>⌘↵</KeyHint>}
        </Button>
      )}
      {look && (
        <Button
          variant="ghost"
          onClick={() => !isSending && onDiscard()}
          aria-disabled={isSending}
          className="h-11 w-full text-base text-destructive hover:text-destructive aria-disabled:opacity-60"
          data-testid="create-transaction-discard-draft"
        >
          <Trash2 aria-hidden />
          <Trans>Видалити чернетку</Trans>
        </Button>
      )}
      <p role="status" className="sr-only">
        {isWaiting && waits}
        {isSending &&
          // Stryker disable next-line OptionalChaining: equivalent, only a draft is ever on its way.
          (draft?.isChecking ? <Trans>Перевіряємо вхід</Trans> : <Trans>Зберігаємо</Trans>)}
      </p>
    </div>
  )
}

// The body may be scrolled to its end when the answer comes.
const showAlert = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

/** What became of the last send; stands above the form or the record. */
export function OutcomeAlert({ draft }: { draft: CreateDraft }) {
  const isUnknown = draft.phase === 'unknown'
  const isUnchecked = draft.error instanceof SessionUncheckedError
  const isOffline = draft.error instanceof OfflineWriteError
  // Without an answer it reads as a failure of the server.
  const status = getAxiosStatus(draft.error)
  const isRefused = (status ?? 500) < 500
  const Icon = isUnknown ? HelpCircle : AlertCircle
  return (
    <div
      ref={showAlert}
      role="alert"
      // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
      className={`mb-6 flex items-start gap-3 rounded-2xl border p-3.5 text-sm ${isUnknown ? 'border-amber-300/40 bg-amber-300/10' : 'border-destructive/50 bg-destructive/15'}`}
      data-testid="create-transaction-submit-error"
    >
      <Icon
        // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
        className={`mt-0.5 h-4 w-4 shrink-0 ${isUnknown ? 'text-amber-300' : 'text-destructive'}`}
        aria-hidden
        data-testid="create-transaction-outcome-icon"
      />
      <div className="space-y-0.5">
        <p className="text-base font-semibold leading-5">
          {isUnknown ? (
            <Trans>Невідомо, чи транзакцію збережено</Trans>
          ) : isOffline || isUnchecked ? (
            <Trans>Транзакцію не надіслано</Trans>
          ) : (
            <Trans>Транзакцію не збережено</Trans>
          )}
        </p>
        <p>
          {isUnchecked ? (
            <Trans>Не вдалося перевірити вхід, тому нічого не надіслано. Спробуйте ще раз.</Trans>
          ) : isUnknown && isRefused ? (
            // Only a repeat gets here: a first send that is refused is «not saved».
            <>
              {getApiErrorMessage(draft.error)}
              <span className="block">
                <Trans>
                  Повторне надсилання відхилено. Перша спроба могла зберегтися, тому спершу
                  перевірте список.
                </Trans>
              </span>
            </>
          ) : isUnknown && status !== undefined ? (
            <Trans>
              Сервер повідомив про помилку. Надішліть ще раз: якщо транзакцію вже збережено, друга
              не з’явиться.
            </Trans>
          ) : isUnknown ? (
            <Trans>
              Відповідь не надійшла. Надішліть ще раз: якщо транзакцію вже збережено, друга не
              з’явиться.
            </Trans>
          ) : isOffline ? (
            <Trans>Немає з’єднання. Нічого не збережено; сума й чек залишились у формі.</Trans>
          ) : isDeletedSince(draft) ? (
            <Trans>
              Цю зарплату вже було збережено, а потім видалено. Нового запису не створено. Якщо її
              потрібно записати знову, видаліть чернетку й додайте нову транзакцію.
            </Trans>
          ) : (
            getApiErrorMessage(draft.error)
          )}
        </p>
      </div>
    </div>
  )
}

export function KeyHint({ children }: { children: string }) {
  return (
    <kbd
      aria-hidden="true"
      className="rounded border border-current/30 px-1 font-mono text-[11px] font-normal leading-4 opacity-70"
    >
      {children}
    </kbd>
  )
}
