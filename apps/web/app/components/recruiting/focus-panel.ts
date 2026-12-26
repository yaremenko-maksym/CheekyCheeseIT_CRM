import { useRef } from 'react'

/** On the title of every `SidePanel`: it takes the focus, and marks the panel for `focusPanel`. */
export const PANEL_TITLE = 'data-panel-title'

/** The title of the panel that is open now. */
export const openPanelTitle = () =>
  document.querySelector<HTMLElement>(`[role="dialog"][data-state="open"] [${PANEL_TITLE}]`)

/** The first field of a form, the title of anything else; never the close button. */
export function focusPanel(): void {
  const title = openPanelTitle()
  const field = title
    ?.closest('[role="dialog"]')!
    .querySelector<HTMLElement>('form :is(input, textarea, [role="combobox"])')
  ;(field ?? title)?.focus()
}

/**
 * For a menu with an item that opens a panel. A closing menu gives the focus back to its button,
 * over a panel that already has it; after such an item it goes to the panel instead.
 */
export function usePanelItem() {
  const opening = useRef(false)
  return {
    /** Wraps the handler of the item. */
    opens: (open: () => void) => () => {
      opening.current = true
      open()
    },
    onCloseAutoFocus: (event: Event) => {
      if (!opening.current) return
      opening.current = false
      event.preventDefault()
      focusPanel()
    },
  }
}
