import type { ReactNode } from 'react'
import { Skeleton } from '@/components/ui/skeleton'

/** A block that is on its way: its frame and the line of its heading, over the grey lines of its rows. */
export function BarCard({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div
      data-testid={testId}
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card px-4 py-1"
    >
      <div className="flex h-11 items-center">
        <Skeleton className="h-3 w-28" />
      </div>
      {children}
    </div>
  )
}
