import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { TriangleAlert } from 'lucide-react'
import { getApiErrorCode } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'

/** §5.6: the one conflict text, used everywhere; it never says who changed what, or where. */
export const CONFLICT_NOTE = msg`Дані змінилися, картка оновлюється сама. Перевірте її й повторіть.`

/** Backlog 468: added to the success toast of both submits when the senior's card stays archived. */
export const SENIOR_CARD_ARCHIVED_NOTE = msg`Сеньйор раніше прибрав цю картку в архів, тому вона там і залишиться.`

/**
 * QA-MED-2 / UX-L-3: the action button of these toasts is a 44 px target on mobile (sonner's styles
 * are unlayered, hence `!`). The close button is one for every toast: `components/ui/sonner.tsx`.
 */
export const JOB_QUEUE_TOAST = {
  classNames: { actionButton: 'max-sm:min-h-11! max-sm:px-4!' },
}

/** A 409 from a concurrent change (an expected version or a reused key no longer matches). */
export function isQueueConflict(error: unknown) {
  const code = getApiErrorCode(error)
  return code === 'JOB_QUEUE_VERSION_CONFLICT' || code === 'JOB_QUEUE_IDEMPOTENCY_CONFLICT'
}

export const NOTE = 'flex items-start gap-2 rounded-lg border p-3 text-sm'
export const BLOCKING = cn(NOTE, 'border-destructive/40')

export function ConflictNote() {
  const { t } = useLingui()
  return (
    <div data-testid="job-queue-conflict" role="alert" className={BLOCKING}>
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
      <p className="text-pretty">{t(CONFLICT_NOTE)}</p>
    </div>
  )
}
