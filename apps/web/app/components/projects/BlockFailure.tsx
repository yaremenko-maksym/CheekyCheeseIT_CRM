import type { MouseEventHandler, ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'

/** One block of the page got no answer. The rest of the page stays; the retry asks for this block only. */
export function BlockFailure({
  testId,
  busy,
  onRetry,
  children,
}: {
  testId: string
  busy: boolean
  onRetry: MouseEventHandler
  children: ReactNode
}) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className="flex flex-wrap items-center gap-x-3 border-t border-border/60 py-1.5 text-[15px] leading-5"
    >
      <span className="min-w-0 flex-1 basis-48">{children}</span>
      <button
        type="button"
        aria-busy={busy || undefined}
        onClick={onRetry}
        className="min-h-11 rounded-md px-2 font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-8"
      >
        <Trans>Повторити</Trans>
      </button>
    </div>
  )
}
