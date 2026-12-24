import type { ComponentProps } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Skeleton } from '@/components/ui/skeleton'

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
