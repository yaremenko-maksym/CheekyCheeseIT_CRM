import { Skeleton } from './skeleton'

/**
 * Loading placeholders built from the loaded layout, so the content does not shift on arrival.
 * Shimmer is the existing pulse, off under reduced motion. Each root is `aria-hidden`; the
 * consumer announces loading with its own `role="status"` line.
 */

const PULSE_CLASS = 'motion-reduce:animate-none'

export function RowSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-slot="skeleton-row"
      className="flex min-h-11 items-center gap-3 px-4 py-[17px]"
    >
      <Skeleton className={`size-8 shrink-0 rounded-full ${PULSE_CLASS}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton className={`h-4 w-3/5 ${PULSE_CLASS}`} />
        <Skeleton className={`h-3.5 w-2/5 ${PULSE_CLASS}`} />
      </div>
      <Skeleton className={`h-4 w-16 shrink-0 ${PULSE_CLASS}`} />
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
