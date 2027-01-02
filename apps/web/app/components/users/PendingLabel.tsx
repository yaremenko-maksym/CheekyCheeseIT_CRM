import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'

/**
 * The label of a button whose request runs: the words stay, the spinner stands in the button's own
 * padding, so nothing moves. The button itself says `aria-busy`.
 */
export function PendingLabel({
  pending,
  children,
}: {
  pending: boolean | undefined
  children: ReactNode
}) {
  return (
    <span className="relative">
      {pending ? (
        <Loader2
          aria-hidden
          className="absolute inset-y-0 right-full my-auto mr-0.5 h-3 w-3 animate-spin"
        />
      ) : null}
      {children}
    </span>
  )
}
