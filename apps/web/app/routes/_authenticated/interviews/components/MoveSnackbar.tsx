import { useEffect, useState } from 'react'
import { toast } from 'sonner'

/** The undo window (foundation F0-03, R10-05). */
export const MOVE_SNACKBAR_MS = 6000

interface MoveSnackbarProps {
  /** The sonner id this markup renders in (`toast.custom((id) => …)`). */
  toastId: string | number
  message: string
  actionLabel?: string | undefined
  onAction?: (() => void) | undefined
}

/**
 * The one-line undo snackbar of an interview stage move, rendered through `toast.custom` so sonner
 * still stacks it. Sonner pauses its own timer only on pointer hover, never while focus is inside a
 * toast, so sonner gets `duration: Infinity` and this component owns the window: paused while hovered,
 * focused or the page is hidden, restarted from the full 6 s when the pause ends (WCAG 2.2.1).
 *
 * A dialog opened after it ends it early: on a phone the snackbar would cover that dialog's buttons,
 * and a tap meant for the dialog's «Скасувати» would undo the move. Over a dialog that was already
 * open (the card detail) it stays.
 * shortcut: a move answered only after the next dialog opened still shows over that dialog; tell
 * use-interview-move about open dialogs if slow connections make that common.
 */
export function MoveSnackbar({ toastId, message, actionLabel, onAction }: MoveSnackbarProps) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hidden, setHidden] = useState(() => document.hidden)

  useEffect(
    () => {
      const onVisibility = () => setHidden(document.hidden)
      document.addEventListener('visibilitychange', onVisibility)
      return () => document.removeEventListener('visibilitychange', onVisibility)
    },
    // Stryker disable next-line ArrayDeclaration: a constant string in the deps never changes between renders, so the effect still runs once, exactly as with []
    [],
  )

  const paused = hovered || focused || hidden
  useEffect(() => {
    if (paused) return
    const timer = setTimeout(() => toast.dismiss(toastId), MOVE_SNACKBAR_MS)
    return () => clearTimeout(timer)
  }, [paused, toastId])

  useEffect(() => {
    const dialogs = () => [...document.querySelectorAll('[role=dialog],[role=alertdialog]')]
    const before = dialogs()
    const observer = new MutationObserver(() => {
      if (dialogs().some((dialog) => !before.includes(dialog))) toast.dismiss(toastId)
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [toastId])

  return (
    <div
      role="status"
      data-move-snackbar
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      className="bg-card text-foreground border-border relative flex min-h-12 w-full items-center gap-3 lg:min-h-10 overflow-hidden rounded-[14px] border py-1 pr-1 pl-4 shadow-lg"
    >
      <span className="min-w-0 flex-1 text-sm">{message}</span>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={() => {
            onAction()
            toast.dismiss(toastId)
          }}
          className="text-primary hover:bg-accent focus-visible:ring-ring min-h-11 shrink-0 rounded-[10px] px-3 text-sm font-semibold focus-visible:ring-2 focus-visible:outline-none lg:min-h-8"
        >
          {actionLabel}
        </button>
      ) : null}
      {!paused ? (
        <span
          aria-hidden="true"
          data-testid="move-snackbar-time"
          className="snackbar-drain absolute inset-x-0 bottom-0 h-0.5 bg-primary"
          style={{ animationDuration: `${MOVE_SNACKBAR_MS}ms` }}
        />
      ) : null}
    </div>
  )
}
