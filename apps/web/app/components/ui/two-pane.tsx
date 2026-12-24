import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface TwoPaneProps {
  list: ReactNode
  /** The selected record's detail; `null` shows `emptyDetail`. */
  detail: ReactNode | null
  emptyDetail: ReactNode
  /** The width of the list, when the screen's spec asks for another one than 440 px. */
  listClassName?: string
}

/**
 * List and detail side by side. Used only on tablet and desktop; the phone pushes a route instead.
 * The caller mounts it, so the device switch lives above this component.
 */
export function TwoPane({ list, detail, emptyDetail, listClassName }: TwoPaneProps) {
  return (
    <div data-slot="two-pane" className="flex h-full min-h-0 w-full">
      <div
        className={cn(
          'flex min-h-0 w-[440px] shrink-0 flex-col overflow-y-auto border-r border-border [scrollbar-gutter:stable]',
          listClassName,
        )}
      >
        {list}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable]">
        {detail ?? emptyDetail}
      </div>
    </div>
  )
}
