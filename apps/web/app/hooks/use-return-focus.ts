import { useRef } from 'react'

type AutoFocusHandler = ((event: Event) => void) | undefined

/**
 * Focus return for a Radix dialog surface (`DialogContent`, `SheetContent`). Radix refocuses only
 * a `<Dialog.Trigger>`; a surface opened by state (the rail «Ще», ⌘K, a table row's name button)
 * would otherwise drop focus to <body> on close (shell-v2 §6). The opener is captured on open
 * (focus has not moved yet): the content wrapper stays mounted while the surface is closed.
 * <body> is no opener: leave it to Radix, which then focuses its trigger if there is one.
 * A caller's own handlers run first; a caller that prevents the close auto-focus keeps control.
 * The surface is gone from the DOM by then, so focus on anything but <body> was put there by the
 * page (the next row after an action, a heading): it stays.
 */
export function useReturnFocus(
  onOpenAutoFocus: AutoFocusHandler,
  onCloseAutoFocus: AutoFocusHandler,
): { onOpenAutoFocus: (event: Event) => void; onCloseAutoFocus: (event: Event) => void } {
  const openerRef = useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus: (event) => {
      const active = document.activeElement
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus: (event) => {
      onCloseAutoFocus?.(event)
      const opener = openerRef.current
      // Radix skips onOpenAutoFocus when focus is already inside the content, so a kept opener would be stale on the next close.
      openerRef.current = null
      if (event.defaultPrevented || !opener?.isConnected) return
      event.preventDefault()
      if (document.activeElement === document.body) opener.focus()
    },
  }
}
