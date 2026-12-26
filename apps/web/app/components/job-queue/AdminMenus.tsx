import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { addDays, endOfDay, format, parseISO } from 'date-fns'
import { toast } from 'sonner'
import { MoreHorizontal, TriangleAlert } from 'lucide-react'
import {
  formatDate,
  JOB_QUEUE_TRIAGE_GRANT_MAX_DAYS,
  jobQueueTeamTriageGrantRequestSchema,
  type Locale,
  type JobQueueCardResponseDto,
  type JobQueueSubmissionDto,
} from '@crm/shared'
import { ConfirmCard, Facts } from '@/components/recruiting/ConfirmCard'
import { PendingButton } from '@/components/recruiting/PendingButton'
import { useLatePress } from '@/components/recruiting/use-late-press'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { DatePickerField } from '@/components/ui/date-picker'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { TEAMS_QUERY } from '@/hooks/use-active-team'
import {
  useCancelJobQueueSubmission,
  useGrantJobQueueTeamTriage,
  useSuppressJobQueueItem,
  type QueueScopeSignature,
} from '@/hooks/use-job-queue'
import { parseApiErrorEnvelope, translateApiError, translateZodCode } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { snackbar } from '@/lib/undo-toast'
import { cn } from '@/lib/utils'
import {
  BLOCKING,
  ConflictNote,
  isQueueConflict,
  JOB_QUEUE_TOAST,
  useWriteFailure,
} from './write-notices'

interface MenuDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: RefObject<HTMLButtonElement | null>
}

/** An ADMIN dialog (§5.6): 320 px wide at least, and focus returns to the «⋯» that opened it. */
function AdminDialogContent({
  open,
  trigger,
  children,
}: {
  open: boolean
  trigger: MenuDialogProps['trigger']
  children: ReactNode
}) {
  const latePress = useLatePress(open)
  return (
    <AlertDialogContent
      {...latePress}
      className="max-w-[calc(100%-2rem)] rounded-lg sm:max-w-lg"
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        trigger.current?.focus()
      }}
    >
      {children}
    </AlertDialogContent>
  )
}

/** The ADMIN confirm (§5.6): the safe button takes the initial focus; the question waits for the answer. */
function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  children,
  keep,
  confirm,
  pending,
  testId,
  onConfirm,
}: MenuDialogProps & {
  title: ReactNode
  body: ReactNode
  children?: ReactNode
  keep: ReactNode
  confirm: ReactNode
  pending: boolean
  testId: string
  /** Settles, never rejects, once the write is answered. */
  onConfirm: () => Promise<void>
}) {
  // the pending state reaches the DOM a render later; a second press in between must not send
  const inFlight = useRef(false)
  return (
    <ConfirmCard
      open={open}
      title={title}
      description={body}
      back={keep}
      act={confirm}
      destructive
      pending={pending}
      testId={testId}
      onBack={() => onOpenChange(false)}
      onAct={() => {
        if (inFlight.current) return
        inFlight.current = true
        void onConfirm().finally(() => {
          inFlight.current = false
        })
      }}
    >
      {children}
    </ConfirmCard>
  )
}

interface AdminMenuEntry {
  item: ReactNode
  dialog: (props: MenuDialogProps) => ReactNode
}

/** No dialog of the menu is open. */
const CLOSED = -1

/**
 * A «⋯» menu whose items each open a dialog: `header` scopes `item`, and every one of `more` is a
 * group of its own after it. The menu would hand focus back to its trigger as it closes, racing the
 * dialog's own initial focus; it yields while a dialog opens.
 */
function AdminMenu({
  label,
  header,
  item,
  dialog,
  more = [],
}: {
  label: string
  header?: ReactNode
  more?: AdminMenuEntry[]
} & AdminMenuEntry) {
  const entries = [{ item, dialog }, ...more]
  const [open, setOpen] = useState(CLOSED)
  // the open dialog's entry left with a refetch: the dialog unmounts (Radix hands focus back to «⋯»
  // through `onCloseAutoFocus`), and forgetting it keeps it from reopening when the entry returns
  if (open >= entries.length) setOpen(CLOSED)
  const trigger = useRef<HTMLButtonElement>(null)
  const opening = useRef(false)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="secondary"
            size="icon"
            aria-label={label}
            className="size-11 shrink-0 lg:pointer-fine:size-9"
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (!opening.current) return
            opening.current = false
            event.preventDefault()
          }}
        >
          {header && (
            <>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                {header}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
            </>
          )}
          {entries.map((entry, index) => (
            <Fragment key={index}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem
                className="max-lg:min-h-11 pointer-coarse:min-h-11"
                onSelect={() => {
                  opening.current = true
                  setOpen(index)
                }}
              >
                {entry.item}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {entries.map((entry, index) => (
        <Fragment key={index}>
          {entry.dialog({
            open: open === index,
            onOpenChange: (next) => setOpen(next ? index : CLOSED),
            trigger,
          })}
        </Fragment>
      ))}
    </>
  )
}

/**
 * ADMIN vacancy-level «⋯» (§5.6): suppress for every team and, on a triage item only, assign it to
 * one team.
 */
export function AdminVacancyMenu({
  scope,
  card,
  onClose,
}: {
  scope: QueueScopeSignature
  card: JobQueueCardResponseDto
  onClose: () => void
}) {
  const { t } = useLingui()
  const suppress = useSuppressJobQueueItem(scope)
  const failureOf = useWriteFailure()
  const { opportunityId } = card
  const assign: AdminMenuEntry = {
    item: <Trans>Призначити команді</Trans>,
    dialog: (props) => <TriageGrantDialog {...props} scope={scope} card={card} />,
  }
  return (
    <AdminMenu
      label={t`Дії адміністратора`}
      header={<Trans>Буде приховано для всієї студії</Trans>}
      item={<Trans>Приховати для всіх</Trans>}
      dialog={(props) => (
        <ConfirmDialog
          {...props}
          title={<Trans>Приховати для всієї студії?</Trans>}
          body={<Trans>Вакансія зникне з черги для всіх команд.</Trans>}
          keep={<Trans>Не приховувати</Trans>}
          confirm={<Trans>Приховати для всіх</Trans>}
          pending={suppress.isPending}
          testId="job-queue-suppress"
          onConfirm={() =>
            suppress.mutateAsync({ opportunityId }).then(
              () => {
                snackbar({ message: msg`Вакансію приховано для всіх` })
                onClose()
              },
              (error: unknown) => {
                props.onOpenChange(false)
                const text = failureOf(error, t`Не вдалося приховати вакансію. Спробуйте ще раз.`)
                if (text !== null) toast.error(text, JOB_QUEUE_TOAST)
              },
            )
          }
        >
          <Facts
            rows={[
              { label: t`Вакансія`, value: card.title },
              { label: t`Компанія`, value: card.companyName ?? t`Компанію не вказано` },
            ]}
          />
        </ConfirmDialog>
      )}
      // the server says whether its grant would accept the item (no manual card, not EXCLUDED, no
      // live LEAD of any studio senior), from the grant's own check: no grant it refuses is offered
      more={card.eligibility === 'TRIAGE' && card.triageGrantable === true ? [assign] : []}
    />
  )
}

/** Coder A1: a grant lasts the queue's own 14-day freshness window by default; the actor may change it. */
const GRANT_DAYS = 14
const DAY = 'yyyy-MM-dd'
const DAY_MS = 86_400_000
/** CR-L-1: a browser clock this far ahead of the server still lands inside the server's ceiling. */
const CLOCK_SKEW_MS = 5 * 60_000
const GRANT_DRAFT = jobQueueTeamTriageGrantRequestSchema.omit({ idempotencyKey: true })
const REASON_MAX = jobQueueTeamTriageGrantRequestSchema.shape.reason.maxLength ?? undefined

/**
 * ADMIN «Призначити команді…» (§5.6, Task 7.4b): one team sees this triage item until the end of the
 * chosen day. The request lives here, outside the form, so an answer that lands after Escape still
 * reports; the form remounts empty on every open.
 */
function TriageGrantDialog({
  open,
  onOpenChange,
  trigger,
  scope,
  card,
}: MenuDialogProps & { scope: QueueScopeSignature; card: JobQueueCardResponseDto }) {
  const grant = useGrantJobQueueTeamTriage(scope)
  // QA-MED-1: a refusal's refetch can drop the item, and this dialog with it, while it is open;
  // the refusal it was showing then goes to a toast, so it is never lost
  const shown = useRef<string | null>(null)
  useEffect(
    () => () => {
      if (shown.current !== null) toast.error(shown.current, JOB_QUEUE_TOAST)
    },
    // Stryker disable next-line ArrayDeclaration: any constant dependency list runs the cleanup on unmount only
    [],
  )
  // no trigger opens this dialog, so every change Radix reports is a close: a refusal was seen
  const close = () => {
    shown.current = null
    onOpenChange(false)
  }
  // 1340-CR-L-r2-1: a closed dialog stays mounted through its exit animation, invisible already
  const visible = useRef(open)
  // layout, not passive: a refusal landing between the commit and a passive effect saw a stale `true`
  useLayoutEffect(() => {
    visible.current = open
  }, [open])
  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AdminDialogContent open={open} trigger={trigger}>
        <TriageGrantForm
          card={card}
          grant={grant}
          visible={visible}
          onGranted={close}
          onRefused={(text) => (shown.current = text)}
        />
      </AdminDialogContent>
    </AlertDialog>
  )
}

/** The live grant's expiry as a local calendar day (QA-MED-2): uk 05.03.2026, en 05/03/2026. */
// Stryker disable next-line StringLiteral: `shortYYYY` spells out the 2-digit day and month and the numeric year Intl's uk-UA and en-GB defaults already give, and an unknown style reaches Intl.DateTimeFormat as those same defaults, so "" renders identical text; format.spec.ts pins shortYYYY to the local day under Kyiv and Los Angeles
const EXPIRY_STYLE = 'shortYYYY'

/** A 400 whose field issues include the 90-day ceiling (`ZodExceptionFilter`'s `errors[]`). */
function beyondCeiling(error: unknown): boolean {
  const errors = (error as { response?: { data?: { errors?: unknown } } } | null)?.response?.data
    ?.errors
  return (
    Array.isArray(errors) &&
    errors.some(
      (issue: unknown) =>
        (issue as { code?: unknown } | null)?.code === 'TRIAGE_EXPIRY_BEYOND_CEILING',
    )
  )
}

/**
 * The text of a grant refusal the server explains (backlog 426), or `null` for any other answer: a
 * second grant names the live grant's expiry, an item no longer on triage says the card has
 * moved on, an expiry past the 90-day ceiling asks for an earlier day (CR-L-1).
 */
export function grantRefusal(error: unknown, locale: Locale): string | null {
  if (beyondCeiling(error)) return translateZodCode('TRIAGE_EXPIRY_BEYOND_CEILING')
  const envelope = parseApiErrorEnvelope(error)
  if (envelope?.code === 'JOB_QUEUE_TRIAGE_NOT_ELIGIBLE')
    return translateApiError(envelope.code, undefined)
  if (envelope?.code !== 'JOB_QUEUE_TRIAGE_ALREADY_GRANTED') return null
  const expiresAt = envelope.params?.['expiresAt']
  // the grant ends at the end of a local day, so the local calendar day is the one the ADMIN chose
  if (typeof expiresAt !== 'string') return null
  return translateApiError(envelope.code, {
    expiresAt: formatDate(expiresAt, locale, EXPIRY_STYLE),
  })
}

function TriageGrantForm({
  card,
  grant,
  visible,
  onGranted,
  onRefused,
}: {
  card: JobQueueCardResponseDto
  grant: ReturnType<typeof useGrantJobQueueTeamTriage>
  /** Whether the dialog is open, so seen; `false` while it plays its close animation. */
  visible: RefObject<boolean>
  onGranted: () => void
  /** The refusal text now shown in the dialog, or `null` once it is cleared. */
  onRefused: (text: string | null) => void
}) {
  const { t } = useLingui()
  const locale = useLocale()
  const failureOf = useWriteFailure()
  const teams = useQuery(TEAMS_QUERY)
  const teamField = useId()
  const reasonField = useId()
  const untilField = useId()
  const emptyNote = useId()
  const hint = useId()
  const [teamId, setTeamId] = useState('')
  const [reason, setReason] = useState('')
  const [until, setUntil] = useState(() => format(addDays(new Date(), GRANT_DAYS), DAY))
  // a conflict refreshes the card (the hook invalidates the queue), so the retry sends its revision;
  // a refusal the server explains (already granted, no longer triage) shows its own text
  const [note, setNote] = useState<'conflict' | { failed: string } | { refused: string } | null>(
    null,
  )
  const pending = grant.isPending
  // CR-M-2: React clears this ref when the form unmounts; an answer landing then (or while the
  // closed dialog animates out) toasts instead
  const body = useRef<HTMLDivElement>(null)
  // the server grants triage to any live team, SENIOR or DROP (owner decision 2026-11-24); the
  // picker offers only teams with an active senior, since a grant to a senior-less team acts for no one
  const offered = teams.data?.filter(
    (team) => !team.archivedAt && team.members?.some((m) => m.role === 'SENIOR' && !m.leftAt),
  )
  // a picked team that leaves the list (archived meanwhile) is no longer a valid choice
  const chosen = offered?.find((team) => team.id === teamId)
  // loaded and empty, not loading: then the empty list alone explains the disabled «Призначити»
  const none = offered?.length === 0
  const draft = GRANT_DRAFT.safeParse({
    teamId: chosen?.id,
    expectedOpportunityRevision: card.revision,
    policyVersion: card.triagePolicyVersion,
    reason,
    // the server's ceiling is a duration, so a DST shift cannot push the last day past it; the
    // margin covers a browser clock that runs ahead of the server's (CR-L-1)
    expiresAt: new Date(
      Math.min(
        endOfDay(parseISO(until)).getTime(),
        Date.now() + JOB_QUEUE_TRIAGE_GRANT_MAX_DAYS * DAY_MS - CLOCK_SKEW_MS,
      ),
    ).toISOString(),
  })
  const incomplete = !draft.success && !none

  // the pending state reaches the DOM a render later; a second press in between must not send
  const inFlight = useRef(false)
  const send = () => {
    if (inFlight.current) return
    inFlight.current = true
    // named now: the list may change before the answer, and the toast names what was sent
    const team = chosen!.name
    setNote(null)
    onRefused(null)
    // the promise settles after an unmount too (per-call `mutate` callbacks do not), so the success
    // toast survives the user leaving the page, as the submit's does (QA-MED-1 r3)
    void grant
      .mutateAsync({ ...draft.data!, opportunityId: card.opportunityId })
      .then(
        () => {
          toast.success(t`Призначено: ${team}`, JOB_QUEUE_TOAST)
          onGranted()
        },
        (error: unknown) => {
          const refused = grantRefusal(error, locale)
          const conflict = isQueueConflict(error)
          const failed = failureOf(
            error,
            t`Не вдалося призначити вакансію команді. Спробуйте ще раз.`,
          )
          if (body.current === null || !visible.current) {
            const text = refused ?? (conflict ? null : failed)
            if (text !== null) toast.error(text, JOB_QUEUE_TOAST)
            return
          }
          onRefused(refused)
          if (refused !== null) setNote({ refused })
          else if (conflict) setNote('conflict')
          else if (failed !== null) setNote({ failed })
        },
      )
      .finally(() => {
        inFlight.current = false
      })
  }

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle className="text-balance">
          <Trans>Призначити вакансію команді</Trans>
        </AlertDialogTitle>
        <AlertDialogDescription>
          <Trans>Команда бачитиме цю вакансію у своїй черзі до кінця вибраного дня.</Trans>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <div ref={body} className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor={teamField}>
            <Trans>Команда</Trans>
          </Label>
          <Select value={teamId} onValueChange={setTeamId} disabled={none}>
            <SelectTrigger
              id={teamField}
              aria-required="true"
              aria-describedby={none ? emptyNote : undefined}
              className="min-h-11 lg:pointer-fine:min-h-9"
            >
              <SelectValue placeholder={t`Виберіть команду`} />
            </SelectTrigger>
            <SelectContent>
              {offered?.map((team) => (
                <SelectItem key={team.id} value={team.id}>
                  {team.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {none && (
            <p id={emptyNote} className="text-sm text-pretty text-muted-foreground">
              <Trans>Немає команд, яким можна призначити вакансію.</Trans>
            </p>
          )}
          {teams.isError && (
            <div role="alert" className={BLOCKING}>
              <TriangleAlert
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-destructive"
              />
              <p className="min-w-0 flex-1 text-pretty">
                <Trans>Не вдалося завантажити команди.</Trans>
              </p>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0 lg:pointer-fine:min-h-9"
                onClick={() => void teams.refetch()}
              >
                <Trans>Повторити</Trans>
              </Button>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={reasonField}>
            <Trans>Причина</Trans>
          </Label>
          <Textarea
            id={reasonField}
            aria-required="true"
            value={reason}
            maxLength={REASON_MAX}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={untilField}>
            <Trans>Діє до</Trans>
          </Label>
          <DatePickerField
            id={untilField}
            value={until}
            onChange={setUntil}
            minDate={format(new Date(), DAY)}
            // the last whole day that ends inside the server's ceiling
            maxDate={format(addDays(new Date(), JOB_QUEUE_TRIAGE_GRANT_MAX_DAYS - 1), DAY)}
            className="min-h-11 lg:pointer-fine:min-h-9"
          />
        </div>
        {note === 'conflict' && <ConflictNote />}
        {typeof note === 'object' && note !== null && (
          <div
            role="alert"
            data-testid={'refused' in note ? 'job-queue-grant-refused' : 'job-queue-grant-failed'}
            className={BLOCKING}
          >
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
            <p className="text-pretty">{'refused' in note ? note.refused : note.failed}</p>
          </div>
        )}
      </div>
      {/* a disabled button's reason is in the text beside it (WCAG 3.3.2) */}
      {/* kept in the layout and only hidden: removing it moved the centred dialog under the caret */}
      <p
        id={hint}
        className={cn('text-sm text-pretty text-muted-foreground', !incomplete && 'invisible')}
      >
        <Trans>Виберіть команду й вкажіть причину.</Trans>
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <AlertDialogCancel className="order-2 mt-0 h-11 sm:order-1 sm:mt-0 lg:pointer-fine:h-9">
          <Trans>Не призначати</Trans>
        </AlertDialogCancel>
        <PendingButton
          className="order-1 sm:order-2"
          pending={pending}
          blocked={!draft.success}
          aria-describedby={incomplete ? hint : undefined}
          onClick={send}
        >
          <Trans>Призначити</Trans>
        </PendingButton>
      </div>
    </>
  )
}

/** ADMIN per-senior «⋯» on a submitted senior (§5.6, D4): cancel that submission at its version. */
export function CancelSubmissionMenu({
  scope,
  opportunityId,
  who,
  submission,
  onConflict,
  onCancelled,
}: {
  scope: QueueScopeSignature
  opportunityId: string
  who: string
  submission: JobQueueSubmissionDto
  onConflict: (conflict: boolean) => void
  onCancelled: () => void
}) {
  const { t } = useLingui()
  const cancel = useCancelJobQueueSubmission(scope)
  const failureOf = useWriteFailure()
  return (
    <AdminMenu
      label={t`Дії адміністратора: ${who}`}
      item={<Trans>Скасувати подачу</Trans>}
      dialog={(props) => (
        <ConfirmDialog
          {...props}
          title={<Trans>Скасувати подачу?</Trans>}
          body={<Trans>Подачу «{who}» буде скасовано. Записати її можна буде знову.</Trans>}
          keep={<Trans>Залишити</Trans>}
          confirm={<Trans>Скасувати подачу</Trans>}
          pending={cancel.isPending}
          testId="job-queue-cancel-submission"
          onConfirm={() => {
            onConflict(false)
            return cancel
              .mutateAsync({
                opportunityId,
                submissionId: submission.id,
                expectedVersion: submission.version,
              })
              .then(
                () => {
                  props.onOpenChange(false)
                  onCancelled()
                },
                (error: unknown) => {
                  props.onOpenChange(false)
                  if (isQueueConflict(error)) return onConflict(true)
                  const text = failureOf(error, t`Не вдалося скасувати подачу. Спробуйте ще раз.`)
                  if (text !== null) toast.error(text, JOB_QUEUE_TOAST)
                },
              )
          }}
        />
      )}
    />
  )
}
