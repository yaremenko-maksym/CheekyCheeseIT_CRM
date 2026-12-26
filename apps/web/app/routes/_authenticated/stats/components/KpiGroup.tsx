import type { ReactNode } from 'react'

import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/** Holds the third line of a tile while it has no text, so the tile keeps its height. */
const BLANK = '\u00a0'

export interface Kpi {
  label: string
  /** Undefined while it loads: a bar of the same height stands in. */
  value: string | undefined
  /** Third line; null keeps the line empty (a loading or missing caption). Omit it for a KPI without one. */
  sub?: string | null
  /** The third line wraps at 1024 to 1279 px, a `longest` one up to 1359 px: keep two lines there from the start. */
  longSub?: boolean | 'longest'
  /** Shown in the loss colour. */
  negative?: boolean
  testId?: string
}

/** The small capitals over a block. */
export const OVERLINE =
  // Stryker disable next-line StringLiteral: look only; the browser spec drop-routing-hub reads the computed style.
  'text-xs leading-4 font-medium tracking-wide whitespace-nowrap text-muted-foreground uppercase'

/** One heading of the page with an optional value at the trailing edge. */
export function StatsHeading({
  children,
  trailing,
}: {
  children: ReactNode
  trailing?: ReactNode
}) {
  return (
    <div className="flex min-h-5 items-center justify-between gap-3">
      <h2 className={OVERLINE}>{children}</h2>
      {trailing && <span className="text-[13px] text-muted-foreground">{trailing}</span>}
    </div>
  )
}

/**
 * Key / value rows in one box on the phone, tiles from 640 px: four stand 2 x 2 and in one row from
 * 1024 px, three always in one row. One DOM for all of them.
 */
export function KpiGroup({
  items,
  testId,
  counts = false,
}: {
  items: Kpi[]
  testId: string
  /** No money in the group: on the phone the labels take the room a money figure would need. */
  counts?: boolean
}) {
  // Over 15 characters (a 7-digit amount) the whole group steps its size up later.
  const long = items.some((item) => (item.value ?? '').length > 15)
  return (
    <dl
      data-testid={testId}
      className={cn(
        // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
        'overflow-hidden rounded-xl border border-border bg-card sm:grid sm:gap-3 sm:overflow-visible sm:rounded-none sm:border-0 sm:bg-transparent',
        // Three narrow tiles: a third line may wrap in one of them, so all keep two lines for it. The
        // counts have the longest ones: from 768 px, with the sidebar beside, they still wrap.
        items.length === 3
          ? 'sm:grid-cols-3 sm:max-md:[&_[data-slot=kpi-sub]]:min-h-9 md:max-[58rem]:*:data-counts:[&_[data-slot=kpi-sub]]:min-h-9'
          : 'sm:grid-cols-2 lg:grid-cols-4',
      )}
    >
      {items.map((item) => (
        <div
          key={item.label}
          data-slot="kpi"
          data-testid={item.testId}
          data-counts={counts || undefined}
          // The one box a pair may have inside a `dl`. With a third line the label takes the slack:
          // beside wrapped labels a one-line label still leaves the figures of the row on one line. A
          // count without a third line does the same: its empty row is the rest of the least height.
          className="@container ml-4 grid grid-cols-[minmax(0,1fr)_minmax(150px,max-content)] max-sm:data-counts:grid-cols-[minmax(0,1fr)_minmax(24px,max-content)] content-start gap-x-3 border-border py-3 pr-4 not-first:border-t sm:ml-0 sm:min-h-[106px] sm:grid-cols-1 sm:gap-1 sm:rounded-xl sm:border sm:bg-card sm:p-4 sm:not-first:border-t sm:has-data-[slot=kpi-sub]:grid-rows-[1fr_auto_auto] sm:not-has-data-[slot=kpi-sub]:data-counts:grid-rows-[1fr_auto_0.75rem] lg:max-xl:px-3"
        >
          <dt className="text-[15px] leading-[22px] text-foreground sm:text-[13px] sm:leading-5 sm:text-muted-foreground">
            {item.label}
          </dt>
          {/* One line at any size: a money figure never wraps or truncates. The size follows the
                tile, not the screen: `+241 600,00 USD` needs ~197 px at 24 px, a signed 8-digit
                amount ~139 px at 14 px. */}
          <dd
            data-slot="kpi-value"
            className={cn(
              // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
              'text-right font-semibold whitespace-nowrap tabular-nums sm:text-left sm:font-bold',
              long
                ? 'text-sm tracking-tight sm:@min-[10.5rem]:text-base sm:@min-[11.75rem]:text-lg sm:@min-[13.25rem]:text-xl sm:@min-[15.75rem]:text-2xl'
                : 'text-base sm:@min-[9.5rem]:text-lg sm:@min-[10.75rem]:text-xl sm:@min-[13rem]:text-2xl',
              // After the sizes: `cn` drops a line height that stands before one.
              // Stryker disable next-line StringLiteral: line height only, no test can tell these classes from none.
              'leading-[22px] sm:leading-8',
              item.negative ? 'text-red-400' : 'text-foreground',
            )}
          >
            {item.value ?? (
              <Skeleton
                data-slot="value-skeleton"
                className="ml-auto h-[22px] w-full max-w-[150px] sm:ml-0 sm:h-8 sm:max-w-none"
              />
            )}
          </dd>
          {item.sub !== undefined && (
            <dd
              data-slot="kpi-sub"
              data-long={item.longSub}
              className="col-span-2 text-[13px] leading-[18px] text-muted-foreground sm:col-span-1 lg:max-xl:data-long:min-h-9 xl:max-[85rem]:data-[long=longest]:min-h-9"
            >
              {item.sub ?? BLANK}
            </dd>
          )}
        </div>
      ))}
    </dl>
  )
}
