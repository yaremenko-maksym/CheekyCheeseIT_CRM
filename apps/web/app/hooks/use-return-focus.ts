import { useRef } from 'react'
import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'

type AutoFocusHandler = ((event: Event) => void) | undefined

/** A row or card of a list: the unit an action on it removes. */
const ROW = '[data-list-row]'

/** Focus surfaces of this hook. A portalled calendar or menu is not one of them. */
const OPEN_SURFACE = '[data-returns-focus][data-state="open"]'
const CLOSING_SURFACE = '[data-returns-focus][data-state="closed"]'

/**
 * One modal at a time: a detail that closes as its footer button opens the next dialog takes that
 * button away. The detail cannot take the focus back from under the open dialog, so it hands its
 * own targets over, and the dialog returns there when the button is gone.
 */
const handedOver = new WeakMap<Element, HTMLElement[]>()

/**
 * Where focus may go on close, best first. A menu item leaves with its menu, so the menu's trigger
 * stands in for it; an action may take the opener or its whole row away (delete, archive, pay), so
 * the row, the rows after it, those before it and the surface or page around them follow.
 */
function returnTargets(opener: HTMLElement): HTMLElement[] {
  const menu = opener.closest('[role="menu"]')
  // A menu with a name of its own says which button opened it.
  const label = menu?.getAttribute('data-opened-by') ?? menu?.getAttribute('aria-labelledby')
  // Stryker disable next-line StringLiteral: equivalent, no element has an empty id nor the mutant's
  const trigger = document.getElementById(label ?? '')
  const from = trigger ?? opener
  const row = from.closest<HTMLElement>(ROW)
  const rows = [...document.querySelectorAll<HTMLElement>(ROW)]
  return [
    opener,
    trigger,
    // Then back from the end: the rows after it are gone by then, so the nearest before it wins.
    ...(row ? [...rows.slice(rows.indexOf(row)), ...rows.reverse()] : []),
    from.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ??
      document.getElementById(SHELL_CONTENT_ID),
  ].filter((el) => el !== null)
}

/** Focuses the first target that takes focus, and moves on when a reload of the list removes it. */
function focusFirst(targets: HTMLElement[]) {
  for (const target of targets) {
    if (document.activeElement !== document.body) break
    const inside = target.matches(ROW) && !target.hasAttribute('tabindex')
    const el = inside ? target.querySelector<HTMLElement>('a[href], button:not([disabled])') : target
    el?.focus()
  }
  const held = document.activeElement
  if (!held || held === document.body) return
  const observer = new MutationObserver(() => {
    if (held.isConnected) return
    observer.disconnect()
    if (document.activeElement === document.body) focusFirst(targets)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  // Some browsers send blur for a removal too, just before it: ask once the removal is done.
  const onBlur = () => queueMicrotask(() => held.isConnected && observer.disconnect())
  held.addEventListener('blur', onBlur, { once: true })
}

/**
 * The same for an action without a dialog: call it when the action is done, with the control that
 * started it. The control may be disabled by then, or leave with its row a moment later.
 */
export function returnFocusFrom(opener: HTMLElement) {
  focusFirst(returnTargets(opener))
}

/**
 * Focus return for a Radix dialog surface (`DialogContent`, `SheetContent`). Radix refocuses only
 * a `<Dialog.Trigger>`; a surface opened by state (the rail «Ще», ⌘K, a table row's name button)
 * would otherwise drop focus to <body> on close (shell-v2 §6). The opener is captured on open
 * (focus has not moved yet): the content wrapper stays mounted while the surface is closed.
 * <body> is no opener: leave it to Radix, which then focuses its trigger if there is one.
 * A caller's own handlers run first; a caller that prevents the close auto-focus keeps control.
 * The surface is gone from the DOM by then, so focus on anything but <body> was put there by the
 * page (the next row after an action, a heading): it stays. An opener that is gone by then, or
 * goes with the next reload of its list, hands focus on: see `returnTargets`.
 * Spread the result on the content: the attribute marks it as a surface that can take the targets
 * of another one over.
 */
export function useReturnFocus(
  onOpenAutoFocus: AutoFocusHandler,
  onCloseAutoFocus: AutoFocusHandler,
): {
  'data-returns-focus': ''
  onOpenAutoFocus: (event: Event) => void
  onCloseAutoFocus: (event: Event) => void
} {
  // Stryker disable next-line ArrayDeclaration: equivalent, a string is never connected, so no target
  const targetsRef = useRef<HTMLElement[]>([])
  const openedOverRef = useRef(new Set<Element>())
  return {
    // Stryker disable next-line StringLiteral: equivalent, only the presence of the attribute is asked.
    'data-returns-focus': '',
    onOpenAutoFocus: (event) => {
      const active = document.activeElement
      targetsRef.current =
        // Stryker disable next-line ArrayDeclaration: equivalent, a string is never connected, so no target
        active instanceof HTMLElement && active !== document.body ? returnTargets(active) : []
      openedOverRef.current = new Set(document.querySelectorAll(OPEN_SURFACE))
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus: (event) => {
      onCloseAutoFocus?.(event)
      const content = event.currentTarget as Element | null
      const own = targetsRef.current
      const targets = own.some((el) => el.isConnected)
        ? own
        : // Stryker disable next-line ArrayDeclaration: equivalent, a string is never connected, so no target
          ((content && handedOver.get(content)) ?? [])
      // Radix skips onOpenAutoFocus when focus is already inside the content, so a kept opener would be stale on the next close.
      // Stryker disable next-line ArrayDeclaration: equivalent, a string is never connected, so no target
      targetsRef.current = []
      if (event.defaultPrevented || !targets.some((el) => el.isConnected)) return
      event.preventDefault()
      // Portals append in open order, so the last one that opened after this surface is on top.
      const above = [...document.querySelectorAll(OPEN_SURFACE)]
        .filter((el) => !openedOverRef.current.has(el))
        .at(-1)
      if (above) {
        handedOver.set(above, targets)
        return
      }
      const active = document.activeElement
      // Focus left in a surface that is closing is about to be lost, not put there by the page.
      if (active instanceof HTMLElement && active.closest(CLOSING_SURFACE)) active.blur()
      if (document.activeElement === document.body) focusFirst(targets)
    },
  }
}
