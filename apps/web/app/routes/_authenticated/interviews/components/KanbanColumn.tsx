import type { KeyboardEvent, ReactNode } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { MoreHorizontal, Video } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { InterviewDto, InterviewStage } from '@crm/shared'
import { cn } from '@/lib/utils'
import { safeHttpUrl } from '@/lib/safe-http-url'
import { useLocale } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { STAGE_BADGE_COLORS, STAGE_LABEL_MESSAGES, isResubmitted } from '../constants'
import { interviewCardId } from '../focus-moved-card'
import { formatInterviewWhen } from '../interview-when'

// Stryker disable next-line StringLiteral: card surface only; no behaviour reads it.
const CARD_CLASS = 'rounded-lg border border-border/60 bg-card p-3 text-left'
// The selected edge of the house list row (components/ui/list-row.tsx SELECTED_CLASS).
const SELECTED_CLASS = 'bg-accent shadow-[inset_2px_0_0_var(--primary)]'

function ResubmittedMark({ interview }: { interview: InterviewDto }) {
  if (!isResubmitted(interview)) return null
  return (
    <span
      className={cn(
        // Stryker disable next-line StringLiteral: badge layout only (the specs assert the text); no behaviour reads it.
        'mt-1.5 inline-flex rounded-md border px-1.5 py-0.5 text-xs',
        STAGE_BADGE_COLORS.SUBMITTED,
      )}
    >
      <Trans>Подано повторно</Trans>
    </span>
  )
}

/** What a card shows (frame list-1440): company, senior, HR; `CardMeta` holds the last line. */
function CardBody({
  interview,
  showSenior,
  reserveActions = false,
}: {
  interview: InterviewDto
  showSenior: boolean
  reserveActions?: boolean
}) {
  const hrName = interview.hrName
  // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
  const line = 'mt-0.5 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]'

  return (
    <>
      <p
        className={cn(
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'text-sm font-medium leading-5 text-foreground [overflow-wrap:anywhere]',
          // the «Дії» slot is reserved at rest, so the name never runs under the button
          reserveActions && 'pr-7',
        )}
      >
        {interview.companyName}
      </p>
      <ResubmittedMark interview={interview} />
      {showSenior && (
        <p
          className={cn(
            line,
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'mt-1',
          )}
        >
          {interview.seniorName}
        </p>
      )}
      {hrName && (
        <p className={line}>
          <Trans>HR {hrName}</Trans>
        </p>
      )}
    </>
  )
}

/** The date and the call link. Beside the card's button: a button may not hold a link (WCAG 4.1.2). */
function CardMeta({ interview }: { interview: InterviewDto }) {
  const locale = useLocale()
  const callHref = interview.callUrl ? safeHttpUrl(interview.callUrl) : null
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="tabular-nums text-muted-foreground">
        {formatInterviewWhen(interview, locale)}
      </span>
      {callHref && (
        <a
          href={callHref}
          target="_blank"
          rel="noreferrer"
          // the card around the link opens the detail; the link only joins the call
          onClick={(event) => event.stopPropagation()}
          className={cn(
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'inline-flex min-h-6 items-center gap-1 rounded-sm text-primary',
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          )}
        >
          <Video aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <Trans>Дзвінок</Trans>
        </a>
      )}
    </div>
  )
}

/** «Дії» > «Перемістити»: the single-pointer twin of dragging (WCAG 2.5.7). */
function CardActions({
  onMove,
  visible,
  title,
}: {
  onMove: () => void
  visible: boolean
  /** primitives-v2 §12: the button is named «Дії: {title}», distinct per card. */
  title: string
}) {
  const { t } = useLingui()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t`Дії: ${title}`}
          className={cn(
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'absolute right-1.5 top-1.5 h-6 w-6',
            // shown on hover, focus, an open menu, the selected card and any coarse pointer;
            // opacity keeps it focusable and its slot reserved
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'opacity-0 focus-visible:opacity-100 group-hover/card:opacity-100 data-[state=open]:opacity-100',
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            '[@media(pointer:coarse)]:opacity-100',
            visible && 'opacity-100',
          )}
        >
          <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onMove}>
          <Trans>Перемістити</Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ── Sortable card ─────────────────────────────────────────────────────────

export function InterviewCard({
  interview,
  onClick,
  draggable = true,
  showSenior,
  selected,
  onMove,
}: {
  interview: InterviewDto
  onClick: () => void
  draggable?: boolean
  showSenior: boolean
  selected: boolean
  onMove?: () => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: interview.id,
    disabled: !draggable,
  })
  // the pointer grabs the whole card, the keyboard only its button
  const { onKeyDown: onDragKeyDown, ...pointerListeners } = listeners ?? {}

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Space picks the card up; Enter opens it, unless it is in the air (then Enter drops it)
    if (draggable && (isDragging || event.key !== 'Enter')) {
      onDragKeyDown?.(event)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onClick()
    }
  }

  return (
    // the menu sits beside the card, not inside it: its pointer and click events never reach the
    // drag listeners or the card's onClick
    <div ref={setNodeRef} style={style} className="group/card relative">
      <div
        {...(draggable ? pointerListeners : {})}
        // a click anywhere on the card opens it; the button inside is its keyboard and AT twin
        onClick={onClick}
        className={cn(
          CARD_CLASS,
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'cursor-pointer select-none transition-colors duration-150',
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'hover:border-border hover:bg-accent/40',
          // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
          'has-[[role=button]:focus-visible]:ring-2 has-[[role=button]:focus-visible]:ring-ring',
          selected && SELECTED_CLASS,
        )}
      >
        <div
          ref={setActivatorNodeRef}
          id={interviewCardId(interview.id)}
          {...(draggable ? attributes : { role: 'button', tabIndex: 0 })}
          aria-current={selected ? 'true' : undefined}
          onKeyDown={onKeyDown}
          className="min-h-6 focus-visible:outline-none"
        >
          <CardBody interview={interview} showSenior={showSenior} reserveActions={!!onMove} />
        </div>
        <CardMeta interview={interview} />
      </div>
      {onMove && <CardActions onMove={onMove} visible={selected} title={interview.companyName} />}
    </div>
  )
}

// ── Static overlay card used during drag ─────────────────────────────────

export function InterviewCardStatic({
  interview,
  showSenior = false,
}: {
  interview: InterviewDto
  showSenior?: boolean
}) {
  return (
    // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
    <div className={cn(CARD_CLASS, 'cursor-grabbing select-none opacity-95 shadow-2xl')}>
      <CardBody interview={interview} showSenior={showSenior} />
      <CardMeta interview={interview} />
    </div>
  )
}

function CardSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-testid="interview-card-skeleton"
      // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
      className={cn(CARD_CLASS, 'space-y-2')}
    >
      <Skeleton className="h-3.5 w-3/4" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-1/3" />
    </div>
  )
}

// ── Kanban column ─────────────────────────────────────────────────────────

export function KanbanColumn({
  stage,
  interviews: cards,
  onCardClick,
  canDrag = true,
  showSenior = false,
  selectedId = null,
  onMove,
  canMove = () => true,
  isLoading = false,
}: {
  stage: InterviewStage
  interviews: InterviewDto[]
  onCardClick: (interview: InterviewDto) => void
  /** One answer for every card, or per card (MANAGER writes only on the seniors marked canWrite). */
  canDrag?: boolean | ((interview: InterviewDto) => boolean)
  showSenior?: boolean
  selectedId?: string | null
  onMove?: (interview: InterviewDto) => void
  /** Per card: whether its «Дії» > «Перемістити» menu is shown when `onMove` is given. */
  canMove?: (interview: InterviewDto) => boolean
  isLoading?: boolean
}) {
  const { i18n } = useLingui()
  const { setNodeRef, isOver } = useDroppable({ id: stage })
  const label = i18n._(STAGE_LABEL_MESSAGES[stage])

  return (
    <div
      role="listitem"
      aria-label={label}
      className="flex max-h-full w-[236px] shrink-0 flex-col rounded-xl border border-border/60 bg-background p-2.5"
    >
      {/* Column header — stage label + card count (E2E selects stages by this text) */}
      <div className="flex shrink-0 items-baseline gap-2 px-1.5 pb-2.5 pt-1">
        <span className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
          {label}
        </span>
        {!isLoading && (
          <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
            {cards.length}
          </span>
        )}
      </div>

      {/* Drop zone + card list; min height keeps an empty column a drop target */}
      <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <div
          ref={setNodeRef}
          role="list"
          aria-busy={isLoading || undefined}
          className={cn(
            // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
            'flex min-h-12 flex-col gap-2 overflow-y-auto rounded-lg p-0.5 transition-colors duration-150',
            isOver && 'bg-accent/30 ring-1 ring-primary/40',
          )}
        >
          {isLoading
            ? [0, 1, 2].map((i) => <CardSkeleton key={i} />)
            : cards.map((card) => (
                <div role="listitem" key={card.id}>
                  <InterviewCard
                    interview={card}
                    onClick={() => onCardClick(card)}
                    draggable={typeof canDrag === 'function' ? canDrag(card) : canDrag}
                    showSenior={showSenior}
                    selected={card.id === selectedId}
                    {...(onMove && canMove(card) && { onMove: () => onMove(card) })}
                  />
                </div>
              ))}
        </div>
      </SortableContext>
    </div>
  )
}

// ── Board region ──────────────────────────────────────────────────────────

/** The row of stage columns; it scrolls sideways inside its own region, never the page. */
export function KanbanBoard({ isEmpty, children }: { isEmpty: boolean; children: ReactNode }) {
  const { t } = useLingui()
  return (
    <div
      role="list"
      aria-label={t`Стадії`}
      // An empty board has nothing else to focus, so without this the keyboard cannot scroll it.
      tabIndex={isEmpty ? 0 : undefined}
      className="flex items-start gap-3 overflow-x-auto pb-2"
    >
      {children}
    </div>
  )
}
