import { ROW_ROOT_CLASS, RowGrid, type LeadFrom } from './list-row'
import { Skeleton } from './skeleton'

/**
 * Loading placeholders built from the loaded layout, so the content does not shift on arrival.
 * Shimmer is the existing pulse, off under reduced motion. Each root is `aria-hidden`; the
 * consumer announces loading with its own `role="status"` line.
 */

const PULSE_CLASS = 'motion-reduce:animate-none'

function Bar({ width }: { width: string }) {
  return <Skeleton className={`h-3.5 ${width} ${PULSE_CLASS}`} />
}

/**
 * A money row's placeholder: the loaded row's own grid (OD-4), so the height and every track match.
 * `lead` adds the 36 px tile the loaded list shows from 552 px, or from `leadFrom`; under it there is none.
 */
export function RowSkeleton({
  lead = false,
  leadFrom = 552,
}: {
  lead?: boolean
  leadFrom?: LeadFrom
}) {
  return (
    <div aria-hidden="true" data-slot="skeleton-row" className={ROW_ROOT_CLASS}>
      <RowGrid
        leading={lead ? <Skeleton className={`size-9 rounded-lg ${PULSE_CLASS}`} /> : undefined}
        leadFromWide
        leadFrom={leadFrom}
        twoLine
        title={<Bar width="w-3/5" />}
        amount={<Bar width="w-24" />}
        line2={
          <>
            <Bar width="w-14" />
            <Bar width="w-28" />
          </>
        }
        trailing={<Bar width="w-10" />}
      />
    </div>
  )
}

export function CardSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-slot="skeleton-card"
      className="flex flex-col gap-3 rounded-xl border border-border p-4"
    >
      <Skeleton className={`h-5 w-1/2 ${PULSE_CLASS}`} />
      <Skeleton className={`h-4 w-full ${PULSE_CLASS}`} />
      <Skeleton className={`h-4 w-4/5 ${PULSE_CLASS}`} />
    </div>
  )
}

export function ChartSkeleton() {
  return (
    <div aria-hidden="true" data-slot="skeleton-chart" className="flex flex-col gap-3 p-4">
      <Skeleton className={`h-8 w-24 ${PULSE_CLASS}`} />
      <Skeleton className={`h-40 w-full rounded-lg ${PULSE_CLASS}`} />
    </div>
  )
}

export function FormSkeleton({ fields = 3 }: { fields?: number }) {
  return (
    <div aria-hidden="true" data-slot="skeleton-form" className="flex flex-col gap-5 px-4 py-4">
      {Array.from({ length: fields }, (_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <Skeleton className={`h-3.5 w-1/3 ${PULSE_CLASS}`} />
          <Skeleton className={`h-12 w-full ${PULSE_CLASS}`} />
        </div>
      ))}
    </div>
  )
}

export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden="true" data-slot="skeleton-list">
      {Array.from({ length: rows }, (_, index) => (
        <RowSkeleton key={index} />
      ))}
    </div>
  )
}
