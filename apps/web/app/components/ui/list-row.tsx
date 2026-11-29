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
  title: ReactNode
  /** Second line under the title (muted, wraps to two lines at most). */
  subtitle?: ReactNode
  /** Trailing value (amount, status word), right-aligned, `tabular-nums`, never truncated. */
  meta?: ReactNode
  leading?: ReactNode
  onPress?: () => void
  href?: string
  /** Typed for the call sites; the swipe gesture is not built in 0.11a. */
  swipeActions?: ListRowSwipeAction[]
}

const ROW_CLASS =
  'flex min-h-11 w-full items-center gap-3 px-4 py-[17px] text-left text-foreground transition-colors [-webkit-touch-callout:none] hover:bg-accent/50 active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'

export function ListRow({ title, subtitle, meta, leading, onPress, href }: ListRowProps) {
  const content = (
    <>
      {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-2 break-words text-base leading-[22px]">{title}</span>
        {subtitle ? (
          <span className="line-clamp-2 break-words text-[15px] leading-5 text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </span>
      {meta ? (
        <span className="shrink-0 whitespace-nowrap text-right text-[15px] tabular-nums">
          {meta}
        </span>
      ) : null}
    </>
  )

  if (href?.startsWith('/')) {
    // In-app path: the router navigates, so the SPA does not reload the document.
    return (
      <Link data-slot="list-row" to={href} className={cn(ROW_CLASS)}>
        {content}
      </Link>
    )
  }
  if (href) {
    return (
      <a data-slot="list-row" href={href} className={cn(ROW_CLASS)}>
        {content}
      </a>
    )
  }
  if (onPress) {
    return (
      <button type="button" data-slot="list-row" onClick={onPress} className={cn(ROW_CLASS)}>
        {content}
      </button>
    )
  }
  return (
    <div data-slot="list-row" className={cn(ROW_CLASS)}>
      {content}
    </div>
  )
}
