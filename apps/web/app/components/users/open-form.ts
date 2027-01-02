import { useEffect } from 'react'

type Ask = (go: () => void) => void

/** The user form on the screen; a page shows one at a time. */
let onScreen: Ask | null = null

/** While `open`, `ask` decides when something else may take the place of this form. */
export function useOpenForm(open: boolean, ask: Ask): void {
  // After every render: `ask` reads what is typed by now.
  useEffect(() => {
    if (!open) return undefined
    onScreen = ask
    return () => {
      onScreen = null
    }
  })
}

/**
 * For every action that opens another container in the place of the form: with unsaved values the
 * form asks «Вийти без збереження?» first, whatever pressed the action (mouse, keyboard, screen
 * reader), and `go` runs only after «Вийти».
 */
export const replaceOpenForm = (go: () => void): void => (onScreen ? onScreen(go) : go())
