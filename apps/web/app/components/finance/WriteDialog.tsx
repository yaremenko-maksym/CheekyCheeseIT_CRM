import type { ComponentProps, ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { CrmDialogFooter } from '@/components/ui/crm-dialog'
import { keepFieldFocus } from '@/lib/focus-first-invalid'
import { cn } from '@/lib/utils'

const FOOTER =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'pointer-coarse:[&>button]:min-h-11 sm:has-[>button~button]:[&>button]:flex-1 sm:has-[>button~button]:[&>button]:px-2'
const PENDING =
  // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
  'aria-disabled:cursor-default aria-disabled:bg-secondary aria-disabled:text-muted-foreground'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const SPINNER = 'absolute -left-4 top-1/2 -mt-1.5 size-3! animate-spin'

/** Two buttons share the footer in halves from the tablet up; the phone stacks them. */
export function WriteDialogFooter({ children }: { children: ReactNode }) {
  return (
    <CrmDialogFooter className={FOOTER} onMouseDown={keepFieldFocus}>
      {children}
    </CrmDialogFooter>
  )
}

/**
 * The button of a write. While its answer is awaited it keeps its label, width and focus,
 * and a press does nothing: a native `disabled` would drop the focus out of the dialog.
 */
export function WriteButton({
  isPending,
  pendingText,
  onClick,
  className,
  children,
  ...props
}: ComponentProps<typeof Button> & { isPending: boolean; pendingText?: string }) {
  return (
    <>
      <Button
        {...props}
        className={cn(PENDING, className)}
        aria-disabled={isPending}
        aria-busy={isPending}
        // `preventDefault` also stops the submit of a form.
        onClick={isPending ? (event) => event.preventDefault() : onClick}
      >
        {/* The spinner stands beside the label, so the label never moves. */}
        <span className="relative">
          {isPending && <Loader2 className={SPINNER} aria-hidden data-testid="write-spinner" />}
          {children}
        </span>
      </Button>
      <span aria-live="polite" className="sr-only" data-testid="write-live">
        {isPending && (pendingText ?? <Trans>Зберігаємо</Trans>)}
      </span>
    </>
  )
}
