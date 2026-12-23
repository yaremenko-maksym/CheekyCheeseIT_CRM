import { useId, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

/** The box around the rows of a list on Home. */
export const HOME_BOX = 'overflow-hidden rounded-xl border border-border bg-card'

/** One block of Home: a heading row of a fixed height (so side-by-side blocks start level), then the content. */
export function HomeSection({
  title,
  icon,
  tone = 'muted',
  trailing,
  testId,
  className,
  children,
}: {
  title: ReactNode
  icon?: ReactNode
  /** `warning`: the block waits for the viewer. */
  tone?: 'muted' | 'warning'
  trailing?: ReactNode
  testId?: string
  className?: string
  children: ReactNode
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} data-testid={testId} className={className}>
      <div className="mb-2 flex h-6 items-center justify-between gap-3">
        <h2
          id={headingId}
          className={cn(
            'flex items-center gap-1.5 text-xs leading-4 font-medium tracking-wide uppercase',
            tone === 'warning' ? 'text-orange-400' : 'text-muted-foreground',
          )}
        >
          {icon}
          {title}
        </h2>
        {trailing}
      </div>
      {children}
    </section>
  )
}
