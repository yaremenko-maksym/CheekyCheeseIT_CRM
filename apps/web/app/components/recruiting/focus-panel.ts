import { useRef } from 'react'

/** The title of the `SidePanel` that opened last: the one it takes the place of can still stand. */
export const openPanelTitle = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[role="dialog"][data-state="open"] [data-panel-title]',
    ),
  ].at(-1)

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
