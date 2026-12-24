import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { cn } from '@/lib/utils'

/** One block of the project page (spec §3): a quiet heading, an optional action, the content. */
export function Section({
  title,
  action,
  testId,
  children,
}: {
  title: ReactNode
  action?: ReactNode
  testId?: string
  children: ReactNode
}) {
  return (
    <section
      data-testid={testId}
      className="min-w-0 rounded-xl border border-border bg-card px-4 py-1"
    >
      <div className="flex min-h-11 items-center justify-between gap-x-3 [&>:last-child:not(h2)]:shrink-0">
        <h2 className="min-w-0 text-xs font-semibold uppercase leading-4 tracking-wider text-muted-foreground">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  )
}

// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
const TWO_COLUMNS = 'grid-cols-[104px_minmax(0,1fr)] min-[375px]:grid-cols-[136px_minmax(0,1fr)]'

/** One label and its value; every key of a page sits on the same track. Lives inside a `dl`. */
export function InfoRow({
  label,
  stacked,
  children,
}: {
  label: ReactNode
  /** On a phone the value stands under its label: it holds a button as wide as its place. */
  stacked?: boolean
  children: ReactNode
}) {
  return (
    <div
      data-testid="project-info-row"
      className={cn(
        // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
        'grid gap-x-4 gap-y-1 border-t border-border/60 py-2.5 text-[15px] leading-5',
        // Stryker disable next-line ConditionalExpression,StringLiteral: no layout in happy-dom, the E2E measures it
        stacked ? 'sm:grid-cols-[136px_minmax(0,1fr)]' : TWO_COLUMNS,
      )}
    >
      <dt className="text-muted-foreground wrap-anywhere">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  )
}

/** A field nobody filled in: said in words, not with a dash. */
export function NotSet() {
  return (
    <span className="text-muted-foreground">
      <Trans>Не вказано</Trans>
    </span>
  )
}
