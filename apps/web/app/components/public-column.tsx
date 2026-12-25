import type { ReactNode } from 'react'
import { BrandMark } from '@/components/brand-mark'
import { cn } from '@/lib/utils'

/**
 * The page column outside the shell: the brand row, then the content. The top offset is fixed
 * (never centred vertically), so content that grows does not move the brand.
 */
export function PublicColumn({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <main className="min-h-dvh bg-background px-6 pt-[calc(var(--safe-top)+40px)] pb-[calc(var(--safe-bottom)+24px)] sm:pt-[calc(var(--safe-top)+120px)] lg:pt-[calc(var(--safe-top)+96px)]">
      <div
        // Stryker disable next-line StringLiteral: presentational classes, no browser check
        className={cn('mx-auto w-full max-w-[400px]', className)}
      >
        <div className="mb-10 flex items-center gap-3">
          {/* The wedge has 7 px of air inside its box: pull it to the edge of the column. */}
          <BrandMark className="-ml-1.5 h-10 w-10 shrink-0 text-primary" />
          <span className="text-[15px] font-semibold">CheekyCheeseIT CRM</span>
        </div>
        {children}
      </div>
    </main>
  )
}
