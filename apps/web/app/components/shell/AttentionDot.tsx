import { cn } from '@/lib/utils'

/** The red needs-attention dot of a destination; its name says why (`navItemName`). */
export function AttentionDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      data-testid="nav-attention-dot"
      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
      className={cn('h-2 w-2 shrink-0 rounded-full bg-destructive', className)}
    />
  )
}
