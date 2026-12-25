import type { ComponentProps } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/** The placeholder of a whole page or section: it says that something is on its way. */
export function LoadingSkeleton(props: ComponentProps<typeof Skeleton>) {
  const { t } = useLingui()
  return (
    <Skeleton
      role="status"
      aria-label={t(
        // Stryker disable next-line ObjectLiteral: Lingui's macro must read this object as a literal at compile time
        {
          // Stryker disable next-line StringLiteral: Lingui's macro reads it at compile time; busy-button.test pins the name in both languages
          message: 'Завантаження',
          // Stryker disable next-line StringLiteral: Lingui's macro reads it at compile time; busy-button.test pins the name in both languages
          context: 'a page on its way',
        },
      )}
      {...props}
    />
  )
}

/** A text on its way: a few lines, as the text will be, and not one block. */
export function SkeletonLines() {
  return (
    <div
      aria-hidden
      className={
        // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
        'flex flex-col gap-3 p-4'
      }
    >
      <Skeleton className="h-4 w-2/5" />
      <Skeleton className="h-3.5 w-full" />
      <Skeleton className="h-3.5 w-11/12" />
      <Skeleton className="h-3.5 w-full" />
      <Skeleton className="h-3.5 w-3/5" />
    </div>
  )
}

export function LoadingLines({ className, ...props }: ComponentProps<typeof Skeleton>) {
  return (
    <LoadingSkeleton
      className={cn(
        // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
        'animate-none border border-border bg-card',
        className,
      )}
      {...props}
    >
      <SkeletonLines />
    </LoadingSkeleton>
  )
}
