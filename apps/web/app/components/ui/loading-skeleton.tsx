import type { ComponentProps } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Skeleton } from '@/components/ui/skeleton'

/** The placeholder of a whole page or section: it says that something is on its way. */
export function LoadingSkeleton(props: ComponentProps<typeof Skeleton>) {
  const { t } = useLingui()
  return (
    <Skeleton
      role="status"
      aria-label={t({ message: 'Завантаження', context: 'a page on its way' })}
      {...props}
    />
  )
}
