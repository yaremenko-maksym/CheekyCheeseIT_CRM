import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Check, Loader2 } from 'lucide-react'
import { BlockFailure } from '@/components/projects/BlockFailure'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { Textarea } from '@/components/ui/textarea'
import { useOnline } from '@/hooks/use-online'
import { useDecisionGuard } from '@/hooks/use-press-guard'
import { cn } from '@/lib/utils'
import { ProjectConfirm } from '@/routes/_authenticated/projects/components/ProjectConfirm'

const REASON_LIMIT = 500

/** `unanswered`: the reason was sent and nobody knows whether it was stored. */
export type RejectState = 'closed' | 'typing' | 'sending' | 'unanswered'

export interface DecisionActionsProps {
  testIds: {
    actions: string
    approve: string
    reject: string
    submit: string
    reason: string
    discard: string
  }
  /** Either answer is on its way: both buttons keep label, width and focus and only ignore the press. */
  busy: boolean
  /** An answer was pressed and the buttons do not show it yet: no other one is taken. */
  isHeld?: () => boolean
  approve: {
    pending: boolean
    error: string | null
    /** The check before the approval got no answer, nothing was sent. The retry does it all again. */
    unread?: string | null
    run: () => void
  }
  reject: {
    pending: boolean
    error: string | null
    unanswered: boolean
    title: string
    description: string
    placeholder: string
    /** `close` ends the form without a question: the reason is where it belongs. */
    run: (reason: string, close: () => void) => void
  }
  /** The form goes with its row, so the page may have to tell what became of the reason. */
  onRejectStateChange?: ((state: RejectState) => void) | undefined
  /** No icon at the approval, for a narrow column. */
  labelOnly?: boolean | undefined
  className?: string | undefined
}

/** The look of the two answers; the grey row of a loading page has them with nothing behind. */
export function DecisionButtons({
  testIds = {},
  held,
  approving,
  labelOnly,
  className,
  onApprove,
  onReject,
  ...guard
}: {
  testIds?: Partial<DecisionActionsProps['testIds']>
  /** A press does nothing now; the label, the width and the focus stay. */
  held: boolean
  approving?: boolean
  labelOnly?: boolean | undefined
  className?: string | undefined
  onApprove?: (event: MouseEvent) => void
  onReject?: (event: MouseEvent) => void
} & Partial<ReturnType<typeof useDecisionGuard>>) {
  const { t } = useLingui()
  return (
    <div
      {...guard}
      data-testid={testIds.actions}
      className={cn('relative z-[2] flex flex-wrap justify-end gap-3', className)}
    >
      <Button
        type="button"
        className="relative h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
        onClick={onApprove}
        aria-busy={approving || undefined}
        aria-disabled={held || undefined}
        data-testid={testIds.approve}
      >
        {approving ? (
          <Loader2
            className={cn(
              'size-4 motion-safe:animate-spin',
              // In the padding beside the label: the button keeps its width.
              labelOnly && 'absolute left-0.5 size-3!',
            )}
            aria-hidden
            data-testid={`${testIds.approve}-spinner`}
          />
        ) : labelOnly ? null : (
          <Check className="size-4" aria-hidden />
        )}
        {t`Підтвердити`}
      </Button>
      <Button
        type="button"
        variant="secondary"
        className="h-11 aria-disabled:opacity-60 lg:pointer-fine:h-9"
        onClick={onReject}
        aria-disabled={held || undefined}
        data-testid={testIds.reject}
      >
        {t`Відхилити`}
      </Button>
    </div>
  )
}

/** The two answers to a proposal and the form of a refusal. The words and the requests come from outside. */
export function DecisionActions({
  testIds,
  busy,
  isHeld,
  approve,
  reject,
  onRejectStateChange,
  labelOnly,
  className,
}: DecisionActionsProps) {
  const { t } = useLingui()
  const online = useOnline()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState(false)
  const [asking, setAsking] = useState(false)
  /** A refusal of the next press does not tell what became of the one before it. */
  const [lost, setLost] = useState(false)
  if (reject.unanswered && !lost) setLost(true)
  const field = useRef<HTMLTextAreaElement>(null)
  const held = busy || !online
  const guard = useDecisionGuard()

  const state: RejectState = !open
    ? 'closed'
    : reject.pending
      ? 'sending'
      : lost
        ? 'unanswered'
        : 'typing'
  useEffect(() => onRejectStateChange?.(state), [state, onRejectStateChange])

  const close = () => {
    setOpen(false)
    setReason('')
    setMissing(false)
    setAsking(false)
    setLost(false)
  }
  // A form that is closing is still on the screen for a moment: a press on it means nothing any more.
  const requestClose = () => {
    if (busy || !open) return
    if (reason.trim()) setAsking(true)
    else close()
  }
  /** The row under the buttons is a link of its own. */
  const press = (act: () => void) => (event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    if (!held && !isHeld?.()) act()
  }
  const submit = () => {
    if (busy || !open || isHeld?.()) return
    const text = reason.trim()
    if (text) return reject.run(text, close)
    setMissing(true)
    field.current!.focus()
  }

  const counterId = `${testIds.reason}-counter`
  const errorId = `${testIds.reason}-error`
  const formError = missing ? t`Вкажіть причину відмови.` : reject.error
  return (
    <>
      <DecisionButtons
        {...guard}
        testIds={testIds}
        held={held}
        approving={approve.pending}
        labelOnly={labelOnly}
        className={className}
        onApprove={press(approve.run)}
        onReject={press(() => setOpen(true))}
      />
      {approve.unread ? (
        <div {...guard} className="relative z-[2] pt-2">
          <BlockFailure
            testId="share-approve-unread"
            busy={approve.pending}
            onRetry={press(approve.run)}
          >
            <span className="whitespace-pre-line">{approve.unread}</span>
          </BlockFailure>
        </div>
      ) : null}
      {approve.error === null ? null : (
        <p className="pt-1 text-[13px] leading-[18px] text-destructive lg:text-right">
          {approve.error}
        </p>
      )}

      <ResponsiveSheet
        open={open}
        onOpenChange={requestClose}
        title={reject.title}
        description={reject.description}
        dismissible={!busy}
        footer={
          <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="outline"
              className="order-2 h-11 sm:order-1 lg:pointer-fine:h-9"
              aria-disabled={busy || undefined}
              onClick={requestClose}
            >
              {t`Скасувати`}
            </Button>
            <Button
              type="button"
              // The red of the theme leaves white text at 3.6:1.
              className="relative order-1 h-11 bg-red-700 px-7 text-white hover:bg-red-700/90 sm:order-2 lg:pointer-fine:h-9"
              onClick={submit}
              aria-busy={reject.pending || undefined}
              aria-disabled={busy || undefined}
              data-testid={testIds.submit}
            >
              {reject.pending ? (
                <Loader2
                  aria-hidden
                  className="absolute left-2 size-4 motion-safe:animate-spin"
                  data-testid={`${testIds.reject}-spinner`}
                />
              ) : null}
              {t`Відхилити`}
            </Button>
          </div>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor={`${testIds.reason}-input`}>{t`Причина відмови, обов’язково`}</Label>
          <Textarea
            ref={field}
            id={`${testIds.reason}-input`}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value)
              setMissing(false)
            }}
            placeholder={reject.placeholder}
            rows={4}
            maxLength={REASON_LIMIT}
            aria-invalid={missing || undefined}
            aria-describedby={formError === null ? counterId : `${counterId} ${errorId}`}
            data-testid={testIds.reason}
          />
          <p
            id={counterId}
            aria-live="polite"
            className="text-right text-xs tabular-nums text-muted-foreground"
          >
            {reason.length}/{REASON_LIMIT}
          </p>
          {formError === null ? null : (
            <p id={errorId} role="alert" className="text-[13px] leading-[18px] text-destructive">
              {formError}
            </p>
          )}
        </div>
      </ResponsiveSheet>
      <ProjectConfirm
        open={asking}
        title={t`Закрити без збереження?`}
        description={t`Введене у формі буде втрачено.`}
        back={t`Повернутися до форми`}
        act={t`Закрити`}
        destructive
        testId={testIds.discard}
        onBack={() => setAsking(false)}
        onAct={close}
      />
    </>
  )
}
