import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** The centred empty / error block of the interviews screens: icon tile, title, text, one action. */
export function StateBlock({
  role,
  icon,
  title,
  children,
  className,
  'data-testid': testId,
}: {
  role?: 'alert'
  icon: ReactNode
  title: ReactNode
  children: ReactNode
  className?: string
  'data-testid'?: string
}): React.JSX.Element {
  return (
    <div
      role={role}
      data-testid={testId}
      // Stryker disable next-line StringLiteral: style classes only — no unit test can observe a look; manual-qa checks it
      className={cn('flex flex-col items-center gap-1 px-4 py-12 text-center', className)}
    >
      <span
        aria-hidden
        className="mb-3 flex size-12 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground"
      >
        {icon}
      </span>
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </div>
  )
}
