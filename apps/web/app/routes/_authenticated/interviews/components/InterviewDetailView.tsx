import { useId, useLayoutEffect, useRef, useState } from 'react'
import type * as React from 'react'
import { ChevronDown, Loader2, Pencil, Trash2, Video } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type InterviewDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { safeHttpUrl } from '@/lib/safe-http-url'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { STAGE_BADGE_COLORS, STAGE_LABEL_MESSAGES, isResubmitted } from '../constants'

export interface InterviewDetailViewProps {
  interview: InterviewDto
  showSenior: boolean // ADMIN/HR: the Сеньйор row
  canEdit: boolean // «Редагувати» shown
  canMove: boolean // the Стадія value is a button (opens the stage list); false: plain text
  canDelete: boolean // footer «Видалити співбесіду» + confirm
  onEdit: () => void
  onStageClick: () => void
  // Called from the confirm's «Видалити»: the confirm stays open with a pending button while the
  // promise runs, closes on resolve, stays open on reject (the caller shows the error).
  onDelete: () => void | Promise<void>
  children?: React.ReactNode // rendered after the notes: stage B passes the recordings section
}

// Touch targets: 44 px under 1024, 24 px+ on desktop. The negative margin cancels the cell's py-2.5,
// so a row with a control is as tall as a text row (the frames draw even rows).
// Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
const TARGET = '-my-2.5 min-h-11 lg:min-h-9'

function filled(value: string | null | undefined): string | null {
  return value && value.trim() ? value : null
}

interface Row {
  key: string
  label: string
  value: React.ReactNode
  labelId?: string
}

function KeyValueGrid({ rows }: { rows: Row[] }): React.JSX.Element {
  return (
    <dl>
      {rows.map((row) => (
        <div
          key={row.key}
          className="grid min-h-11 grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-3 border-b border-border lg:min-h-10"
        >
          <dt
            id={row.labelId}
            className="py-2.5 text-sm text-muted-foreground [overflow-wrap:anywhere]"
          >
            {row.label}
          </dt>
          <dd className="min-w-0 py-2.5 text-sm text-foreground [overflow-wrap:anywhere]">
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function NotesBlock({ text }: { text: string }): React.JSX.Element {
  const id = useId()
  const textRef = useRef<HTMLParagraphElement>(null)
  // Stryker disable next-line BooleanLiteral: the layout effect below measures and overwrites it before the first paint, so no reader ever sees the initial value
  const [overflows, setOverflows] = useState(false)
  const [expanded, setExpanded] = useState(false)

  // Measured while clamped, once per text. shortcut: a live width change does not re-measure (the
  // sheet remounts on a device-class change); add a ResizeObserver if a resize inside a class matters.
  useLayoutEffect(() => {
    const el = textRef.current
    // Stryker disable next-line ConditionalExpression: the <p> renders unconditionally, so the ref is always set when a layout effect runs; `el` -> true cannot differ (the `el` -> false sibling is killed by the overflow tests)
    if (el) setOverflows(el.scrollHeight > el.clientHeight)
  }, [text])

  const clamped = overflows && !expanded
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-1.5">
      <h3
        id={`${id}-title`}
        className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
      >
        <Trans>Загальні нотатки</Trans>
      </h3>
      <p
        id={`${id}-text`}
        ref={textRef}
        className={cn(
          'whitespace-pre-wrap text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]',
          !expanded && 'line-clamp-3',
          clamped && '[mask-image:linear-gradient(to_bottom,black_45%,transparent)]',
        )}
      >
        {text}
      </p>
      {overflows && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={`${id}-text`}
          onClick={() => setExpanded((value) => !value)}
          className="inline-flex min-h-11 items-center self-start rounded-sm text-sm font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-6"
        >
          <Trans>Читати повністю</Trans>
        </button>
      )}
    </section>
  )
}

export function InterviewDetailView({
  interview,
  showSenior,
  canEdit,
  canMove,
  canDelete,
  onEdit,
  onStageClick,
  onDelete,
  children,
}: InterviewDetailViewProps): React.JSX.Element {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const id = useId()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [pending, setPending] = useState(false)

  const callHref = interview.callUrl ? safeHttpUrl(interview.callUrl) : null
  const vacancyHref = interview.vacancyUrl ? safeHttpUrl(interview.vacancyUrl) : null
  const stageLabel = i18n._(STAGE_LABEL_MESSAGES[interview.stage])
  const notes = filled(interview.notesGeneral)
  const seniorName = showSenior ? filled(interview.seniorName) : null

  const stageValue = canMove ? (
    <button
      type="button"
      onClick={onStageClick}
      // The name reads «Стадія Технічна»: the row label plus the value.
      aria-labelledby={`${id}-stage-label ${id}-stage-value`}
      className={cn(
        // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
        'inline-flex items-center gap-1 rounded-sm text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        TARGET,
      )}
    >
      <span id={`${id}-stage-value`}>{stageLabel}</span>
      <ChevronDown aria-hidden className="size-4 shrink-0" />
    </button>
  ) : (
    stageLabel
  )

  const hrName = filled(interview.hrName)
  const rows: Row[] = [
    {
      // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
      key: 'stage',
      label: t`Стадія`,
      value: stageValue,
      labelId: `${id}-stage-label`,
    },
    ...(seniorName
      ? [
          {
            // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
            key: 'senior',
            label: t`Сеньйор`,
            value: seniorName,
          },
        ]
      : []),
    ...(hrName
      ? [
          {
            // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
            key: 'hr',
            label: t`HR`,
            value: hrName,
          },
        ]
      : []),
    ...(vacancyHref
      ? [
          {
            // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
            key: 'vacancy',
            label: t`Вакансія`,
            value: (
              <a
                href={vacancyHref}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
                  'inline-flex items-center rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  TARGET,
                )}
              >
                <Trans>Відкрити вакансію</Trans>
              </a>
            ),
          },
        ]
      : []),
    ...(
      [
        // Raw value, as the current sheet's select shows the IT_DOMAINS entries.
        [
          // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
          'domain',
          t`Домен`,
          filled(interview.notesDomain),
        ],
        [
          // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
          'stack',
          t`Стек технологій`,
          filled(interview.notesTechStack),
        ],
        [
          // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
          'pay',
          t`Тип оплати`,
          filled(interview.notesPaymentType),
        ],
        [
          // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
          'team',
          t`Розмір команди`,
          filled(interview.notesTeamSize),
        ],
        [
          // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
          'benefits',
          t`Бенефіти`,
          filled(interview.notesBenefits),
        ],
        [
          // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
          'corpTech',
          t`Корпоративна техніка`,
          filled(interview.notesCorpTech),
        ],
        [
          // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
          'salaryReview',
          t`Перегляд зарплати`,
          filled(interview.notesSalaryReview),
        ],
      ] satisfies [string, string, string | null][]
    ).flatMap(([key, label, value]) => (value ? [{ key, label, value }] : [])),
    {
      // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
      key: 'created',
      label: t`Створено`,
      // Stryker disable next-line StringLiteral: '' names no style, and Intl's default for uk-UA and en-GB (the only tags formatDate maps) renders the same dd.mm.yyyy today
      value: formatDate(interview.createdAt, locale, 'shortYYYY'),
    },
  ]

  const confirmRows: Row[] = [
    {
      // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
      key: 'company',
      label: t`Компанія`,
      value: interview.companyName,
    },
    ...(seniorName
      ? [
          {
            // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
            key: 'senior',
            label: t`Сеньйор`,
            value: seniorName,
          },
        ]
      : []),
    {
      // Stryker disable next-line StringLiteral: a React key only; any value distinct from its siblings renders the same rows
      key: 'stage',
      label: t`Стадія`,
      value: stageLabel,
    },
  ]

  async function confirmDelete(): Promise<void> {
    setPending(true)
    try {
      await onDelete()
      setConfirmOpen(false)
    } catch {
      // The caller shows the error; the confirm stays open so the user can retry or cancel.
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex min-h-full min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h2 className="min-w-0 text-lg font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
          {interview.companyName}
        </h2>
        {isResubmitted(interview) && (
          <span
            className={cn(
              // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
              'inline-flex rounded-md border px-1.5 py-0.5 text-xs',
              STAGE_BADGE_COLORS.SUBMITTED,
            )}
          >
            <Trans>Подано повторно</Trans>
          </span>
        )}
      </div>

      {(callHref || canEdit) && (
        // The primary grows; «Редагувати» keeps its natural width and wraps to a new line when the
        // row is too narrow (the 375 frame clips it at the edge: a frame defect).
        <div className="flex flex-wrap gap-2">
          {callHref && (
            <Button
              asChild
              className="h-auto min-w-0 flex-auto whitespace-normal py-2 text-center font-semibold min-h-11 lg:min-h-9"
            >
              <a href={callHref} target="_blank" rel="noreferrer">
                <Video aria-hidden />
                <Trans>Приєднатися до дзвінка</Trans>
              </a>
            </Button>
          )}
          {canEdit && (
            <Button
              type="button"
              variant="secondary"
              onClick={onEdit}
              className="h-auto shrink-0 font-semibold min-h-11 lg:min-h-9"
            >
              <Pencil aria-hidden />
              <Trans>Редагувати</Trans>
            </Button>
          )}
        </div>
      )}

      <KeyValueGrid rows={rows} />

      {notes && <NotesBlock text={notes} />}

      {children}

      {canDelete && (
        <div className="mt-auto border-t border-border pt-2">
          <AlertDialog
            open={confirmOpen}
            onOpenChange={(open) => {
              // Escape or an outside press must not close the confirm mid-delete.
              if (!pending) setConfirmOpen(open)
            }}
          >
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="h-auto w-full font-semibold text-destructive min-h-11 hover:text-destructive lg:min-h-9"
              >
                <Trash2 aria-hidden />
                <Trans>Видалити співбесіду</Trans>
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent
              data-testid="confirm-delete-dialog"
              // Phone: anchored to the bottom like an action sheet (frame delete-confirm-320/375);
              // tablet and desktop: the centred dialog.
              className="gap-3 max-sm:bottom-0 max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-t-2xl max-sm:border-x-0 max-sm:border-b-0 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:max-w-md"
            >
              <AlertDialogHeader className="space-y-1 text-left">
                <AlertDialogTitle>
                  <Trans>Видалити співбесіду?</Trans>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <Trans>Співбесіду буде видалено безповоротно.</Trans>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <KeyValueGrid rows={confirmRows} />
              {/* Phone: stacked full width, «Видалити» on top (flex-col-reverse); tablet and
                  desktop: two equal halves, «Скасувати» left (spec §9 "Dialog footers"). */}
              <AlertDialogFooter className="gap-2 pt-1 sm:grid sm:grid-cols-2 sm:space-x-0">
                <AlertDialogCancel
                  data-testid="cancel-button"
                  disabled={pending}
                  className="mt-0 h-auto border-transparent bg-secondary font-semibold text-secondary-foreground min-h-11 lg:min-h-9"
                >
                  <Trans>Скасувати</Trans>
                </AlertDialogCancel>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={pending}
                  aria-busy={pending}
                  onClick={() => void confirmDelete()}
                  className="h-auto font-semibold text-destructive min-h-11 lg:min-h-9"
                >
                  {pending && <Loader2 aria-hidden className="animate-spin" />}
                  <Trans>Видалити</Trans>
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
    </div>
  )
}
