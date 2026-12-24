import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { Copy, ExternalLink, Info, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import { type JobQueueCardResponseDto, type JobQueueCardSeniorDto } from '@crm/shared'
import { openOriginalPosting } from '@/components/job-sourcing/open-original'
import { Button } from '@/components/ui/button'
import {
  getJobQueuePossibleDuplicateConflict,
  useMarkJobOpened,
  useSubmitJobQueueSenior,
  type QueueScopeSignature,
} from '@/hooks/use-job-queue'
import { cn } from '@/lib/utils'
import { CancelSubmissionMenu } from './AdminMenus'
import { sourceLabel } from './JobQueueRow'
import { ownSubmission, ownTaken, submittedElsewhere } from './MatchedSeniors'
import {
  BLOCKING,
  ConflictNote,
  isQueueConflict,
  JOB_QUEUE_TOAST,
  NOTE,
  SENIOR_CARD_ARCHIVED_NOTE,
  useWriteFailure,
} from './write-notices'

// Stryker disable next-line StringLiteral: motion and place only; `aria-busy` carries the state
const BUTTON_SPINNER = 'absolute left-2 size-4 animate-spin motion-reduce:animate-none'

/**
 * Focus nobody chose: <body>, the card dialog Radix parks it on, or a control that became disabled
 * (a browser drops that focus to <body>). Anything else is the actor's choice and is never pulled.
 */
function unchosen(active: Element) {
  return active.matches('body, [role="dialog"], :disabled')
}

/**
 * The card's write gate (§5.7). A revision newer than the one the actor last looked at blocks every
 * «Записати подачу» until «Оновити картку»; a vacancy closed or expired at the source blocks them for
 * good. The conflict note stays until the next action starts; a stale card shows only its own note
 * (a 403/404 from a write is left to the card's read, which closes it with the one neutral toast).
 */
export function useCardGate(
  card: JobQueueCardResponseDto,
  refetch: () => void,
  /** backlog 401: the stable place in the dialog for focus whose control goes away */
  title: RefObject<HTMLElement | null>,
) {
  const [seenRevision, setSeenRevision] = useState(card.revision)
  const [conflict, setConflict] = useState(false)
  const refresh = useRef<HTMLButtonElement>(null)
  const closed = card.availability === 'CLOSED' || card.availability === 'EXPIRED'
  const stale = !closed && card.revision > seenRevision
  const earlier = card.submittedSeniorCount

  // UX-L-2: the actor's own write met the newer revision; focus goes to the one way forward, in the
  // commit (a senior's own restore runs first, as a child), so it never drops to <body>
  const blocked = closed || stale
  useLayoutEffect(() => {
    const active = document.activeElement!
    // the note with «Оновити картку» is drawn whenever the card is stale
    if (stale && conflict && unchosen(active)) refresh.current!.focus()
    // backlog 401: a submit the block just disabled holds focus a browser drops to <body>
    else if (blocked && active.matches(':disabled')) (refresh.current ?? title.current)?.focus()
  }, [stale, conflict, blocked, title])

  const notes = (
    <>
      {closed && (
        <div data-testid="job-queue-closed" role="note" className={BLOCKING}>
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="font-medium text-destructive">
              {card.availability === 'EXPIRED' ? (
                <Trans>Термін вакансії на джерелі минув</Trans>
              ) : (
                <Trans>Вакансію закрито на джерелі</Trans>
              )}
            </p>
            <p className="text-muted-foreground text-pretty">
              <Trans>Нові подачі неможливі.</Trans>
              {earlier > 0 && (
                <span className="tabular-nums">
                  {' '}
                  <Trans>Раніше подано: {earlier}.</Trans>
                </span>
              )}
            </p>
          </div>
        </div>
      )}
      {stale && (
        <div
          data-testid="job-queue-stale"
          role="alert"
          className={cn(BLOCKING, 'flex-col sm:flex-row sm:items-center')}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <RefreshCw aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="font-medium text-destructive">
                <Trans>З’явилася новіша версія вакансії</Trans>
              </p>
              <p className="text-muted-foreground text-pretty">
                <Trans>Ця картка застаріла, тому записати подачу з неї не можна.</Trans>
              </p>
            </div>
          </div>
          <Button
            ref={refresh}
            type="button"
            variant="outline"
            className="min-h-11 shrink-0 self-start sm:self-auto"
            onClick={() => {
              // backlog 401: this button goes away with the note
              title.current?.focus()
              setSeenRevision(card.revision)
              setConflict(false)
              refetch()
            }}
          >
            <RefreshCw aria-hidden="true" />
            <Trans>Оновити картку</Trans>
          </Button>
        </div>
      )}
      {conflict && !stale && <ConflictNote />}
    </>
  )

  return { blocked, stale, setConflict, notes }
}

/** COPY-H-6: persistent, above the first senior; the caller hides it when no button is enabled. */
export function ApplyFirst() {
  return (
    <div data-testid="job-queue-apply-first" role="note" className={NOTE}>
      <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p className="text-pretty">
        <Trans>
          Спершу подайте на сайті джерела (відкрийте його кнопкою внизу картки), потім запишіть
          подачу тут.
        </Trans>
      </p>
    </div>
  )
}

/** Whether any «Записати подачу» can still be pressed (seniors beyond the preview count as open). */
export function hasOpenSubmit(card: JobQueueCardResponseDto) {
  return (
    card.seniors.nextCursor !== null ||
    card.seniors.items.some((s) => !ownTaken(s) && !submittedElsewhere(s))
  )
}

/** §5.8: the senior's block expands in place; the safe choice is primary and takes focus. */
function DuplicateConfirm({
  seniorId,
  pending,
  blocked,
  keepRef,
  onKeep,
  onConfirm,
}: {
  seniorId: string
  pending: boolean
  /** G3-1: a newer revision or a closed vacancy blocks the write; keeping is still possible */
  blocked: boolean
  keepRef: RefObject<HTMLButtonElement | null>
  onKeep: () => void
  onConfirm: () => void
}) {
  return (
    <div
      data-testid={`job-queue-duplicate-confirm-${seniorId}`}
      // the card's dialog leaves Escape to this block while focus is inside it
      data-escape-scope=""
      role="group"
      aria-labelledby={`job-queue-duplicate-title-${seniorId}`}
      className="flex flex-col gap-3 rounded-lg bg-yellow-subtle p-3 text-sm"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        if (!pending) onKeep()
      }}
    >
      <div className="flex items-start gap-2">
        <Copy aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p id={`job-queue-duplicate-title-${seniorId}`} className="font-medium text-pretty">
            <Trans>Цього сеньйора вже подано на схожу вакансію</Trans>
          </p>
          <p className="text-foreground/70 text-pretty">
            <Trans>Ви впевнені, що це інша вакансія?</Trans>
          </p>
        </div>
      </div>
      {/* QA-MED-1: `aria-disabled`, not `disabled`, while pending: a browser drops focus off a
          disabled button to <body>, outside the Escape scope, and Escape then closes the card */}
      <div className="flex flex-col items-start gap-2 sm:flex-row">
        <Button
          ref={keepRef}
          type="button"
          className="min-h-11 aria-disabled:cursor-default aria-disabled:opacity-45 lg:pointer-fine:min-h-9"
          aria-disabled={pending || undefined}
          onClick={pending ? undefined : onKeep}
        >
          <Trans>Не записувати</Trans>
        </Button>
        <Button
          type="button"
          variant="outline"
          // UX-L-1: the default outline border is invisible on the amber surface
          className="relative min-h-11 border-yellow-muted px-7 aria-disabled:cursor-default lg:pointer-fine:min-h-9"
          aria-disabled={pending || undefined}
          aria-busy={pending || undefined}
          disabled={blocked}
          onClick={pending ? undefined : onConfirm}
        >
          {pending && <Loader2 aria-hidden="true" className={BUTTON_SPINNER} />}
          <Trans>Так, записати все одно</Trans>
        </Button>
      </div>
    </div>
  )
}

/**
 * One senior's action area (§5.3). Each senior owns its request, so its spinner and errors are its
 * own. The request carries the card revision the actor sees; a released own row re-submits at its
 * version. A possible duplicate opens the inline confirm instead of a toast.
 */
export function SeniorAction({
  scope,
  card,
  senior,
  blocked,
  onConflict,
}: {
  scope: QueueScopeSignature
  card: JobQueueCardResponseDto
  senior: JobQueueCardSeniorDto
  blocked: boolean
  onConflict: (conflict: boolean) => void
}) {
  const { t } = useLingui()
  const submit = useSubmitJobQueueSenior(scope)
  const failureOf = useWriteFailure()
  const [confirming, setConfirming] = useState(false)
  // the pending state reaches the DOM a render later; a second click in between must not send
  const inFlight = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const menuBox = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLElement | null>(null)
  // CR-L-2 / UX-L-4: after the confirm closes or a cancel lands, focus returns to this senior — its
  // button if one is drawn, else its row — once the card shows the expected taken state
  const focusAfter = useRef<{ taken: boolean } | null>(null)
  const who = senior.displayName
  const taken = ownTaken(senior)

  useEffect(() => {
    // the confirm (and so «Не записувати») is drawn whenever `confirming` is set
    if (confirming) keep.current!.focus()
  }, [confirming])

  // CR-M-3: a layout effect, so the restore runs in the commit, before Radix FocusScope parks focus
  // on the dialog when the focused confirm unmounts
  useLayoutEffect(() => {
    const li = (button.current ?? keep.current ?? menuBox.current)?.closest('li')
    if (li) row.current = li
    const wait = focusAfter.current
    if (!wait || confirming) return
    // CR-M-2: a blocked card hands focus to «Оновити картку»; the wait is over
    if (blocked) {
      focusAfter.current = null
      return
    }
    const active = document.activeElement!
    // P2-1: focus nobody chose, or this senior's own target (its «⋯» too, where Radix returns it
    // after a cancel, QA-LOW-1), is "not moved on"; any other focus is the actor's, never pulled
    const parked =
      unchosen(active) ||
      active === button.current ||
      active === row.current ||
      Boolean(menuBox.current?.contains(active))
    if (!parked) {
      focusAfter.current = null
      return
    }
    const own = button.current && !button.current.disabled ? button.current : row.current
    // SeniorAction is always drawn inside its senior's <li>, so a row is always known here
    own!.focus()
    // CR note: a senior now submitted elsewhere never shows the awaited state; its row is the end
    if (Boolean(taken) === wait.taken || submittedElsewhere(senior)) focusAfter.current = null
  })

  if (submittedElsewhere(senior)) return null
  if (taken) {
    return scope.role === 'ADMIN' ? (
      <div ref={menuBox} className="flex justify-end">
        <CancelSubmissionMenu
          scope={scope}
          opportunityId={card.opportunityId}
          who={who}
          submission={taken}
          onConflict={onConflict}
          onCancelled={() => {
            focusAfter.current = { taken: false }
          }}
        />
      </div>
    ) : null
  }
  // taken and submitted-elsewhere seniors returned above, so an own row here is a released one
  const released = ownSubmission(senior)

  const send = (confirmPossibleDuplicate: boolean) => {
    if (inFlight.current) return
    inFlight.current = true
    onConflict(false)
    // QA-MED-1 (r3): the promise settles after an unmount too (per-call `mutate` callbacks do
    // not), so the outcome toast survives the card closing
    void submit
      .mutateAsync({
        opportunityId: card.opportunityId,
        seniorId: senior.seniorId,
        expectedOpportunityRevision: card.revision,
        ...(released
          ? { expectedVersion: released.version, expectedSubmissionId: released.id }
          : {}),
        ...(confirmPossibleDuplicate ? { confirmPossibleDuplicate: true } : {}),
      })
      .then(
        (res) => {
          focusAfter.current = { taken: true }
          setConfirming(false)
          toast.success(
            t`Подачу записано: ${who}`,
            res.seniorCardArchived
              ? { ...JOB_QUEUE_TOAST, description: t(SENIOR_CARD_ARCHIVED_NOTE) }
              : JOB_QUEUE_TOAST,
          )
        },
        (error: unknown) => {
          if (getJobQueuePossibleDuplicateConflict(error)) return setConfirming(true)
          focusAfter.current = { taken: false }
          setConfirming(false)
          if (isQueueConflict(error)) return onConflict(true)
          const text = failureOf(error, t`Не вдалося записати подачу. Спробуйте ще раз.`)
          if (text !== null) toast.error(text, JOB_QUEUE_TOAST)
        },
      )
      .finally(() => {
        inFlight.current = false
      })
  }

  if (confirming) {
    return (
      <DuplicateConfirm
        seniorId={senior.seniorId}
        pending={submit.isPending}
        blocked={blocked}
        keepRef={keep}
        onKeep={() => {
          // backlog 401: a blocked card draws no submit to return to; the row is the stable place
          // Stryker disable next-line OptionalChaining: SeniorAction is always drawn inside its senior's <li>, so the row is always known here (the restore effect relies on it with `own!`)
          if (blocked) row.current?.focus()
          else focusAfter.current = { taken: false }
          setConfirming(false)
        }}
        onConfirm={() => send(true)}
      />
    )
  }

  const pending = submit.isPending
  return (
    <Button
      ref={button}
      type="button"
      data-testid={`job-queue-submit-${senior.seniorId}`}
      aria-label={t`Записати подачу: ${who}`}
      aria-busy={pending || undefined}
      // QA-MED-1: pending is `aria-disabled` (focus stays); `send` drops the click while in flight
      aria-disabled={pending || undefined}
      disabled={blocked}
      variant="secondary"
      className="relative h-11 shrink-0 self-start px-7 aria-disabled:cursor-default lg:pointer-fine:h-8"
      onClick={() => send(false)}
    >
      {pending && <Loader2 aria-hidden="true" className={BUTTON_SPINNER} />}
      <Trans>Записати подачу</Trans>
    </Button>
  )
}

/**
 * «Відкрити на {source}» (a manual card: «Відкрити оригінал»): the primary source (the click is marked, fire-and-forget) or a manual card's
 * application link. The posting opens synchronously inside the click, or a phone blocks it.
 */
export function OpenOriginalButton({
  scope,
  card,
}: {
  scope: QueueScopeSignature
  card: JobQueueCardResponseDto
}) {
  const { t } = useLingui()
  const markOpened = useMarkJobOpened(scope)
  const source = card.primarySource
  const url = source?.url ?? card.applicationUrl
  if (!url) return null
  return (
    <Button
      type="button"
      className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal px-3 text-balance lg:pointer-fine:min-h-9"
      onClick={() => {
        openOriginalPosting(url)
        if (source) markOpened(card.opportunityId, source.sourceRecordId)
      }}
    >
      <ExternalLink aria-hidden="true" />
      {source ? t`Відкрити на ${sourceLabel(source.sourceType)}` : t`Відкрити оригінал`}
    </Button>
  )
}
