import type { ComponentProps, MouseEventHandler } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * A button of a write. While the answer is on its way it keeps its words, width and focus and only
 * ignores the press; `blocked` is the same without the spinner, when another write is not over.
 */
export function PendingButton({
  pending,
  blocked,
  className,
  onClick,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'asChild' | 'disabled' | 'onClick'> & {
  pending?: boolean
  blocked?: boolean
  /** Absent on the submit button of a form. */
  onClick?: MouseEventHandler<HTMLButtonElement>
}) {
  const stopped = pending || blocked
  return (
    <Button
      type="button"
      {...props}
      className={cn(
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        'relative h-11 shrink-0 px-7 aria-disabled:cursor-default aria-disabled:not-aria-busy:opacity-45 lg:pointer-fine:h-9',
        className,
      )}
      aria-busy={pending || undefined}
      aria-disabled={stopped || undefined}
      onClick={(event) => {
        if (stopped) event.preventDefault()
        else onClick?.(event)
      }}
    >
      {pending ? (
        <Loader2 aria-hidden className="absolute left-2 h-4 w-4 motion-safe:animate-spin" />
      ) : null}
      {children}
    </Button>
  )
}
