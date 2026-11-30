import * as React from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useKeyboardInset } from '@/hooks/use-keyboard-inset'
import { cn } from '@/lib/utils'

export interface StickyActionBarProps {
  label: React.ReactNode
  /** Shown while `pending`; the button is sized for the longer of the two labels. */
  pendingLabel?: React.ReactNode
  /** Its own request is in flight: `aria-disabled`, never `disabled` (keeps focus and name). */
  pending?: boolean
  onPress?: () => void
  type?: 'button' | 'submit'
  /** Id of the form to submit when the bar sits outside it. */
  form?: string
}

const LABEL_CELL = '[grid-area:1/1]'

/**
 * The form's bottom bar (primitives-v2 §4, foundation «Mobile form chrome»): one full-width primary
 * in a fixed place, 8 + 48 + 8 above the home indicator, riding on the keyboard while it is open
 * (`useKeyboardInset`). Sticky, so it stays in flow and the last field always scrolls above it.
 * The primary is always enabled; a host form validates on submit and sets `aria-busy` itself.
 *
 * Host layout: sticky pins only once the content overflows, so the host lays out a flex column
 * (`flex min-h-dvh flex-col`, or the panel's full height) with the content `flex-1` and this bar
 * last. Then a short form keeps the primary at the bottom edge too, in the same place as a long one.
 */
export function StickyActionBar({
  label,
  pendingLabel,
  pending = false,
  onPress,
  type = 'button',
  form,
}: StickyActionBarProps): React.JSX.Element {
  const keyboardInset = useKeyboardInset()
  const showPending = pending && pendingLabel !== undefined

  function handleClick(event: React.MouseEvent<HTMLButtonElement>) {
    if (pending) {
      event.preventDefault() // no double submit
      return
    }
    onPress?.()
  }

  return (
    <div
      data-testid="sticky-action-bar"
      className="sticky z-10 border-t border-border bg-background px-4 pt-2"
      style={{
        bottom: keyboardInset,
        // On the keyboard there is no home indicator to clear.
        paddingBottom: keyboardInset > 0 ? 8 : 'calc(8px + var(--safe-bottom, 0px))',
      }}
    >
      <Button
        type={type}
        form={form}
        aria-disabled={pending || undefined}
        onClick={handleClick}
        className="relative grid h-12 w-full text-base font-semibold aria-disabled:cursor-progress lg:pointer-fine:h-9 lg:pointer-fine:text-sm"
      >
        {pending ? <LoaderCircle aria-hidden className="absolute left-4 animate-spin" /> : null}
        <span className={cn(LABEL_CELL, showPending && 'invisible')} aria-hidden={showPending}>
          {label}
        </span>
        <span className={cn(LABEL_CELL, !showPending && 'invisible')} aria-hidden={!showPending}>
          {pendingLabel}
        </span>
      </Button>
    </div>
  )
}
