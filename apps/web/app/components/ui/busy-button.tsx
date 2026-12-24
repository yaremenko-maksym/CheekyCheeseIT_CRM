import type { ComponentProps } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** While it waits it keeps its label, its size and the focus, and takes no other press. */
export function BusyButton({
  busy,
  onClick,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'onClick'> & { busy: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      {...props}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={() => {
        if (!busy) onClick()
      }}
      className={cn(
        // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class
        'relative h-11 px-7 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 lg:pointer-fine:h-9',
        className,
      )}
    >
      {busy ? (
        <Loader2
          aria-hidden
          className="absolute left-2 h-4 w-4 animate-spin motion-reduce:animate-none"
        />
      ) : null}
      {children}
    </Button>
  )
}
