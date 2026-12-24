import { useId, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { EyeOff } from 'lucide-react'
import type { JobQueueCardResponseDto, JobQueueDismissRequestDto } from '@crm/shared'
import { ConfirmCard } from '@/components/recruiting/ConfirmCard'
import { Button } from '@/components/ui/button'
import {
  isAccessLoss,
  useDismissJobQueueItem,
  useUndoJobQueueDismissal,
  type QueueScopeSignature,
} from '@/hooks/use-job-queue'
import { undoToast } from '@/lib/undo-toast'
import { JOB_QUEUE_TOAST, useWriteFailure } from './write-notices'

type Reason = JobQueueDismissRequestDto['reason']
type Dismissal = JobQueueCardResponseDto['dismissal']

const REASONS = [
  { reason: 'NOT_RELEVANT', label: msg`Нерелевантна` },
  { reason: 'SPAM', label: msg`Спам` },
  { reason: 'DEAD_LINK', label: msg`Мертве посилання` },
] as const

/** What is being hidden. `dismissal` is the card's; a list row does not have it. */
export interface HideTarget {
  opportunityId: string
  dismissal?: Dismissal | undefined
}

/**
 * «Чому приховати?» (§5): a fixed reason, scoped to the actor (own team; ADMIN in the studio scope,
 * the whole studio), then an undo in exactly that scope. The question waits for the answer: the undo
 * needs the version the server gives, so nothing is called hidden before it is. The hooks keep the
 * latest dismissal version past this question (the card closes on a hide), so the next hide or undo
 * sends it, and a newer one on the server is a conflict the actor sees, never silently applied.
 */
export function HideQuestion({
  scope,
  target,
  onClose,
  onHidden,
}: {
  scope: QueueScopeSignature
  /** `null` = closed. */
  target: HideTarget | null
  onClose: () => void
  onHidden?: () => void
}) {
  const { t, i18n } = useLingui()
  const dismiss = useDismissJobQueueItem(scope)
  const undo = useUndoJobQueueDismissal(scope)
  const failureOf = useWriteFailure()
  const name = useId()
  const [reason, setReason] = useState<Reason>('NOT_RELEVANT')
  const [pending, setPending] = useState(false)
  // the pending state reaches the DOM a render later; a second press in between must not send
  const inFlight = useRef(false)
  const kind = scope.role === 'ADMIN' && scope.teamId === null ? 'STUDIO' : 'TEAM'

  const close = () => {
    setReason('NOT_RELEVANT')
    onClose()
  }
  const failed = (error: unknown, failure: string) => {
    const text = failureOf(error, failure)
    if (text !== null) toast.error(text, JOB_QUEUE_TOAST)
  }

  const hide = async ({ opportunityId, dismissal: known }: HideTarget) => {
    // the dismissal in this scope, undone or not: a reloaded page re-hides with its version (AC 4)
    const version = known?.scope === kind ? known.version : undefined
    const res = await dismiss.mutateAsync({
      opportunityId,
      scope: kind,
      reason,
      ...(version === undefined ? {} : { expectedVersion: version }),
      ...(known === undefined ? { fromRow: true } : {}),
    })
    undoToast({
      message: msg`Вакансію приховано`,
      undo: async () => {
        await undo.mutateAsync({ opportunityId, scope: res.scope, expectedVersion: res.version })
      },
      onError: (error) => failed(error, t`Не вдалося повернути вакансію. Спробуйте ще раз.`),
    })
  }

  const send = () => {
    // Stryker disable next-line ConditionalExpression: the button of a closed question is not there to be pressed
    if (!target || inFlight.current) return
    inFlight.current = true
    setPending(true)
    // the promise settles after an unmount too, so the outcome is told on any page
    void hide(target)
      .then(
        () => {
          close()
          onHidden?.()
        },
        (error: unknown) => {
          failed(error, t`Не вдалося приховати вакансію. Спробуйте ще раз.`)
          if (!isAccessLoss(error)) return
          // the vacancy is out of reach: a card says so itself, a row has nobody else to say it
          if (target.dismissal === undefined) toast.error(t`Цю вакансію не знайдено`)
          close()
        },
      )
      .finally(() => {
        inFlight.current = false
        setPending(false)
      })
  }

  return (
    <ConfirmCard
      open={target !== null}
      title={<Trans>Чому приховати?</Trans>}
      description={
        kind === 'STUDIO' ? (
          <Trans>Буде приховано для всієї студії</Trans>
        ) : (
          <Trans>Буде приховано для вашої команди</Trans>
        )
      }
      act={<Trans>Приховати</Trans>}
      pending={pending}
      testId="job-queue-hide"
      onBack={close}
      onAct={send}
    >
      <div role="radiogroup" aria-label={t`Чому приховати?`} className="divide-y divide-border">
        {REASONS.map(({ reason: value, label }) => (
          <label
            key={value}
            className="flex min-h-12 cursor-pointer items-center gap-3 px-0.5 text-base lg:pointer-fine:min-h-9 lg:pointer-fine:text-[15px]"
          >
            <input
              type="radio"
              name={name}
              value={value}
              checked={reason === value}
              onChange={() => setReason(value)}
              className="size-5 shrink-0 accent-primary"
            />
            {i18n._(label)}
          </label>
        ))}
      </div>
    </ConfirmCard>
  )
}

/** «Приховати» of the card: words from 640, an icon with a name on a phone. */
export function HideButton({
  scope,
  target,
  onHidden,
}: {
  scope: QueueScopeSignature
  target: HideTarget
  onHidden: () => void
}) {
  const { t } = useLingui()
  const [asking, setAsking] = useState(false)
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        aria-label={t`Приховати`}
        aria-haspopup="dialog"
        data-testid="job-queue-card-hide"
        className="h-11 w-11 shrink-0 gap-2 px-0 sm:w-auto sm:px-4 lg:pointer-fine:h-9"
        onClick={() => setAsking(true)}
      >
        <EyeOff aria-hidden="true" className="size-4" />
        <span className="max-sm:hidden">
          <Trans>Приховати</Trans>
        </span>
      </Button>
      <HideQuestion
        scope={scope}
        target={asking ? target : null}
        onClose={() => setAsking(false)}
        onHidden={onHidden}
      />
    </>
  )
}
