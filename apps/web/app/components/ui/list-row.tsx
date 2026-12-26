import type { MessageDescriptor } from '@lingui/core'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export interface ListRowSwipeAction {
  label: MessageDescriptor
  tone: 'default' | 'destructive'
  run: () => void
}

export interface ListRowProps {
  /** Line 1. Wraps with no line limit (OD-7); the row grows. */
  title: ReactNode
  /** Line 2 as one plain value (a settings value, a role). Use `type` / `project` for a money row instead. */
  subtitle?: ReactNode
  /** Trailing value on line 1 (amount, status word): right-aligned, `tabular-nums`, never truncated. */
  meta?: ReactNode
  /** Line 2, the kind label. Its presence makes this a money row: the lead tile shows only from 552 px. */
  type?: ReactNode
  /** Line 2, after the type: the project. */
  project?: ReactNode
  /** Line 2 at the trailing edge, under the amount: status chip, clip, time, as separate elements. */
  trailing?: ReactNode
  leading?: ReactNode
  /** The one selection cue of the two-pane list (≥ 900 px): accent fill, leading bar, `aria-current`. */
  selected?: boolean
  onPress?: () => void
  href?: string
  /** Typed for the call sites; the swipe gesture is not built in 0.11a. */
  swipeActions?: ListRowSwipeAction[]
}

/** The row root: a size container, so the ≥ 552 px variant follows the list's width, not the viewport. */
export const ROW_ROOT_CLASS = '@container block w-full text-left text-foreground'

const INTERACTIVE_CLASS =
  'transition-colors [-webkit-touch-callout:none] hover:bg-accent/50 active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'

/** The one selection cue (§12.0; `--accent` is the raised step, foundation §15): the bar and `aria-current` set it apart from pressed. */
const SELECTED_CLASS = 'bg-accent shadow-[inset_2px_0_0_var(--primary)]'

const AREAS =
  "[grid-template-areas:'title_amount'_'line2_trail'] grid-cols-[minmax(0,1fr)_max-content]"
const LEAD_AREAS =
  "[grid-template-areas:'lead_title_amount'_'lead_line2_trail'] grid-cols-[auto_minmax(0,1fr)_max-content]"
/**
 * Line 2 and the trailing text share one cell: an amount wider than the status takes no room from line 2.
 * Under a 320 px list a surname does not fit beside the amount, which goes under it.
 */
const ACTION_AREAS =
  "[grid-template-areas:'title_amount'_'line2_line2'] grid-cols-[minmax(0,1fr)_max-content] @max-[320px]:[grid-template-areas:'title_title'_'amount_amount'_'line2_line2']"
/** The tile and its column: from a 552 px list, or from 640 px where an action column takes the room. */
const WIDE_LEAD = {
  plain: {
    areas:
      "@min-[552px]:[grid-template-areas:'lead_title_amount'_'lead_line2_trail'] @min-[552px]:grid-cols-[36px_minmax(0,1fr)_max-content]",
    tile: 'hidden @min-[552px]:flex',
  },
  besideAction: {
    areas:
      // Stryker disable next-line StringLiteral: layout only; the browser spec drop-routing-hub measures it.
      "@min-[640px]:[grid-template-areas:'lead_title_amount'_'lead_line2_line2'] @min-[640px]:grid-cols-[36px_minmax(0,1fr)_max-content]",
    tile: 'hidden @min-[640px]:flex',
  },
}
/**
 * Under a 540 px list the type and the date do not fit beside the status: the date starts a line of its own
 * at the end of line 2, and the status stands beside it, or under it where both do not fit.
 */
export const DATE_LINE = '@max-[540px]:order-2'

/** Line-1 text: 15 / 20 under 552 px (title and amount the same size), 16 from 552 px. */
const LINE1_TEXT = 'min-h-5 text-[15px] leading-5 @min-[552px]:text-base'
const LINE2_TEXT = 'flex items-center text-[13px] leading-5 text-muted-foreground'

interface RowGridProps {
  title: ReactNode
  amount?: ReactNode
  /** Line 2, main track. */
  line2?: ReactNode
  trailing?: ReactNode
  leading?: ReactNode
  /** The lead tile shows only in a wide list (under it the type label names the kind). */
  leadFromWide: boolean
  /** A column with an action stands beside the grid: the tile comes later, the date (`DATE_LINE`) goes under. */
  besideAction?: boolean
  /** The trailing text may break into lines; in a narrow list it stands under the others. */
  trailingWraps?: boolean
  /** Reserve line 2 even when it is empty, so the row is 64 px. */
  twoLine: boolean
}

/**
 * The one row geometry (§4.1, §12.0), shared by `ListRow` and `RowSkeleton` so loading never shifts.
 * 12 + 20 + 20 + 12 = 64 px with line 2, 56 px minimum without; the amount sits on line 1.
 */
export function RowGrid({
  title,
  amount,
  line2,
  trailing,
  leading,
  leadFromWide,
  besideAction = false,
  trailingWraps = false,
  twoLine,
}: RowGridProps) {
  const wideLead = WIDE_LEAD[besideAction ? 'besideAction' : 'plain']
  const base = besideAction ? ACTION_AREAS : AREAS
  const areas = leading == null ? base : leadFromWide ? `${base} ${wideLead.areas}` : LEAD_AREAS
  const second =
    line2 == null ? null : (
      <span
        className={cn(
          'min-h-5 flex-wrap gap-x-3 [overflow-wrap:anywhere] @min-[552px]:gap-x-2',
          LINE2_TEXT,
          // Facts of two lines: the type stands beside the first one, not between them.
          besideAction ? 'min-w-0 flex-1 items-start @max-[540px]:contents' : '[grid-area:line2]',
        )}
      >
        {line2}
      </span>
    )
  const status =
    trailing == null ? null : (
      <span
        className={cn(
          // A fixed 20 px box: a chip, clip or time never grows line 2, so the row stays at the skeleton's 64 px.
          trailingWraps ? 'min-h-5' : 'h-5',
          'gap-2 justify-self-end whitespace-nowrap tabular-nums',
          besideAction ? 'shrink-0 @max-[540px]:order-2 @max-[540px]:ml-auto' : '[grid-area:trail]',
          besideAction && trailingWraps && '@max-[540px]:shrink',
          LINE2_TEXT,
        )}
      >
        {trailing}
      </span>
    )
  return (
    <span
      data-slot="list-row-grid"
      className={cn(
        'grid w-full content-center items-start gap-x-2 px-4 py-3',
        twoLine ? 'min-h-16' : 'min-h-14',
        areas,
      )}
    >
      {leading == null ? null : (
        <span
          className={cn(
            'mr-1 items-center self-center [grid-area:lead]',
            leadFromWide ? wideLead.tile : 'flex',
          )}
        >
          {leading}
        </span>
      )}
      <span className={cn('[grid-area:title] [overflow-wrap:anywhere]', LINE1_TEXT)}>{title}</span>
      {amount == null ? null : (
        <span
          className={cn(
            'self-start whitespace-nowrap text-right tabular-nums [grid-area:amount]',
            besideAction && 'font-semibold @max-[320px]:text-left',
            LINE1_TEXT,
          )}
        >
          {amount}
        </span>
      )}
      {besideAction ? (
        // In a narrow list one wrapping line of all parts; the empty `after` starts the line of the date.
        <span className="flex items-start gap-x-2 [grid-area:line2] @max-[540px]:flex-wrap @max-[540px]:gap-x-3 @max-[540px]:text-[13px] @max-[540px]:leading-5 @max-[540px]:text-muted-foreground @max-[540px]:after:order-1 @max-[540px]:after:basis-full">
          {second}
          {status}
        </span>
      ) : (
        <>
          {second}
          {status}
        </>
      )}
    </span>
  )
}

export function ListRow({
  title,
  subtitle,
  meta,
  type,
  project,
  trailing,
  leading,
  selected = false,
  onPress,
  href,
}: ListRowProps) {
  const isMoneyRow = type != null
  const line2 = isMoneyRow ? (
    <>
      <span className="font-medium @min-[552px]:w-18 @min-[552px]:shrink-0">{type}</span>
      {project == null ? null : <span className="min-w-0">{project}</span>}
    </>
  ) : (
    subtitle
  )
  const content = (
    <RowGrid
      title={title}
      amount={meta}
      line2={line2}
      trailing={trailing}
      leading={leading}
      leadFromWide={isMoneyRow}
      twoLine={line2 != null || trailing != null}
    />
  )
  const interactiveClass = cn(ROW_ROOT_CLASS, INTERACTIVE_CLASS, selected && SELECTED_CLASS)
  const ariaCurrent = selected ? ('true' as const) : undefined

  if (href?.startsWith('/')) {
    // In-app path: the router navigates, so the SPA does not reload the document.
    return (
      <Link data-slot="list-row" to={href} aria-current={ariaCurrent} className={interactiveClass}>
        {content}
      </Link>
    )
  }
  if (href) {
    return (
      <a data-slot="list-row" href={href} aria-current={ariaCurrent} className={interactiveClass}>
        {content}
      </a>
    )
  }
  if (onPress) {
    return (
      <button
        type="button"
        data-slot="list-row"
        aria-current={ariaCurrent}
        onClick={onPress}
        className={interactiveClass}
      >
        {content}
      </button>
    )
  }
  return (
    <div
      data-slot="list-row"
      aria-current={ariaCurrent}
      className={cn(ROW_ROOT_CLASS, selected && SELECTED_CLASS)}
    >
      {content}
    </div>
  )
}
