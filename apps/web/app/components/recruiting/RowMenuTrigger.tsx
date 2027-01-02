import { Ellipsis, Loader2 } from 'lucide-react'
import { DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

/**
 * The «…» button of one row. The menu stays shut while a write of the row is not over; the button
 * keeps its place and its focus.
 */
export function RowMenuTrigger({
  label,
  pending,
  blocked,
  testId,
  className,
}: {
  label: string
  /** A write is on its way. */
  pending: boolean
  /** The last write is not over, on its way or without an answer. */
  blocked: boolean
  testId: string
  className?: string | undefined
}) {
  return (
    <DropdownMenuTrigger
      aria-label={label}
      aria-busy={pending || undefined}
      aria-disabled={blocked || undefined}
      onPointerDown={(event) => blocked && event.preventDefault()}
      onKeyDown={(event) => blocked && event.key !== 'Tab' && event.preventDefault()}
      data-testid={testId}
      className={cn(
        'flex size-11 items-center justify-center rounded-lg text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-45 lg:pointer-fine:size-8',
        className,
      )}
    >
      {pending ? (
        <Loader2 aria-hidden className="size-5 animate-spin" />
      ) : (
        <Ellipsis aria-hidden className="size-5" />
      )}
    </DropdownMenuTrigger>
  )
}
