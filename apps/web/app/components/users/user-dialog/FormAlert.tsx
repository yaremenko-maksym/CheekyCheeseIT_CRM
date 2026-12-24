import { CircleAlert, CircleHelp, Info } from 'lucide-react'
import type React from 'react'
import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const TONES = {
  error: {
    role: 'alert',
    Icon: CircleAlert,
    // Stryker disable next-line StringLiteral: colours only; the role and the icon tell the tones apart
    look: ['border-destructive/40 bg-destructive/10', 'text-destructive'],
  },
  unknown: {
    role: 'alert',
    Icon: CircleHelp,
    // Stryker disable next-line StringLiteral: colours only; the role and the icon tell the tones apart
    look: ['border-amber-500/40 bg-amber-500/10', 'text-amber-300'],
  },
  notice: {
    role: 'status',
    Icon: Info,
    // Stryker disable next-line StringLiteral: colours only; the role and the icon tell the tones apart
    look: ['border-border bg-muted/40', 'text-muted-foreground'],
  },
} as const

/**
 * What the last request ended with, at the top of the form. It takes the focus when it appears, so
 * it is on the screen and read out wherever the form was scrolled to.
 */
export function FormAlert({
  tone = 'error',
  title,
  children,
  actions = [],
  testId,
}: {
  /** `notice` is a fact, not a failure; `unknown` waits for a look at the data. */
  tone?: keyof typeof TONES
  title: React.ReactNode
  children?: React.ReactNode
  actions?: { label: React.ReactNode; onClick: () => void; testId: string }[]
  testId: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: equivalent, the alert is mounted when effects run, and a constant list runs them once
  useEffect(() => ref.current?.focus(), [])
  const { role, Icon, look } = TONES[tone]
  const [box, icon] = look
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role={role}
      data-testid={testId}
      className={cn(
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'mb-4 flex scroll-mt-4 gap-3 rounded-lg border p-3 text-sm outline-none',
        box,
      )}
    >
      {/* Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout */}
      <Icon aria-hidden className={cn('mt-0.5 h-4 w-4 shrink-0', icon)} />
      <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
        <p className="font-medium">{title}</p>
        {children ? <div className="text-muted-foreground">{children}</div> : null}
        <div className="flex flex-wrap gap-2 pt-2 empty:hidden">
          {actions.map((action) => (
            <Button
              key={action.testId}
              type="button"
              variant="secondary"
              className="h-auto min-h-11 whitespace-normal lg:pointer-fine:min-h-9"
              onClick={action.onClick}
              data-testid={action.testId}
            >
              {action.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}
