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
  /** The interactive row's accessible name when its visual order is not the reading order. */
  label?: string
  href?: string
  /** Typed for the call sites; the swipe gesture is not built in 0.11a. */
  swipeActions?: ListRowSwipeAction[]
}

/** The row root: a size container, so the ≥ 552 px variant follows the list's width, not the viewport. */
export const ROW_ROOT_CLASS = '@container block w-full text-left text-foreground'

const INTERACTIVE_CLASS =
  'relative transition-colors [-webkit-touch-callout:none] hover:bg-accent/50 active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'

/** The one selection cue (§12.0; `--accent` is the raised step, foundation §15): the bar and `aria-current` set it apart from pressed. */
const SELECTED_CLASS = 'bg-accent shadow-[inset_2px_0_0_var(--primary)]'

const AREAS =
  "[grid-template-areas:'title_amount'_'line2_trail'] grid-cols-[minmax(0,1fr)_max-content]"
const LEAD_AREAS =
  "[grid-template-areas:'lead_title_amount'_'lead_line2_trail'] grid-cols-[auto_minmax(0,1fr)_max-content]"
const WIDE_LEAD_AREAS =
  "@min-[552px]:[grid-template-areas:'lead_title_amount'_'lead_line2_trail'] @min-[552px]:grid-cols-[36px_minmax(0,1fr)_max-content]"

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
  /** The lead tile shows only in a list ≥ 552 px (under it the type label names the kind). */
  leadFromWide: boolean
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
  twoLine,
}: RowGridProps) {
  const areas = leading == null ? AREAS : leadFromWide ? `${AREAS} ${WIDE_LEAD_AREAS}` : LEAD_AREAS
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
            leadFromWide ? 'hidden @min-[552px]:flex' : 'flex',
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
            LINE1_TEXT,
          )}
        >
          {amount}
        </span>
      )}
      {line2 == null ? null : (
        <span
          className={cn(
            'min-h-5 flex-wrap gap-x-3 [grid-area:line2] [overflow-wrap:anywhere] @min-[552px]:gap-x-2',
            LINE2_TEXT,
          )}
        >
          {line2}
        </span>
      )}
      {trailing == null ? null : (
        <span
          className={cn(
            // A fixed 20 px box: a chip, clip or time never grows line 2, so the row stays at the skeleton's 64 px.
            // Two chips one above the other (`data-stack`) take their own height, under the amount.
            'h-5 gap-2 has-[[data-stack]]:h-auto justify-self-end whitespace-nowrap tabular-nums [grid-area:trail]',
            LINE2_TEXT,
          )}
        >
          {trailing}
        </span>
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
  label,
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
    // The sentence is text and not an `aria-label`, which would have to repeat the visible words in
    // their visual order (WCAG 2.5.3); it starts with the title, so voice control finds the row.
    return (
      <button
        type="button"
        data-slot="list-row"
        aria-current={ariaCurrent}
        onClick={onPress}
        className={interactiveClass}
      >
        {label ? (
          <>
            <span className="sr-only">{label}</span>
            <span aria-hidden="true" className="contents">
              {content}
            </span>
          </>
        ) : (
          content
        )}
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
