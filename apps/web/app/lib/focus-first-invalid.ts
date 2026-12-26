/**
 * After a failed submit: move focus to the first control marked
 * `aria-invalid="true"` inside `root` and bring it into view, so a keyboard or
 * screen-reader user lands on the field that blocked the submit (UX-M-2).
 * A plain button (the file picker) cannot carry `aria-invalid`; it says `data-invalid`.
 * Returns whether a control was found; with none, focus stays where it was.
 */
export function focusFirstInvalid(root: ParentNode | null | undefined): boolean {
  const el = root?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]')
  if (!el) return false
  // preventScroll + an explicit centred scroll: the plain focus() scroll can
  // leave the field under a sticky dialog footer.
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'center' })
  return true
}

/**
 * `onMouseDown` for the buttons of a form whose field is checked on blur. The field keeps the focus
 * until the click: an error line that appears on blur moves the button away between the press and
 * the release, and the click is lost.
 */
export function keepFieldFocus(event: { preventDefault: () => void }): void {
  event.preventDefault()
}

/**
 * The same for the open dialog, from the press on its submit button. Never on blur: the scroll
 * between the press and the release of a button loses the click.
 */
export function focusRefusedField(): void {
  // In the next frame: an error set by this press is not rendered yet.
  requestAnimationFrame(() => {
    // The one opened last: beside a docked form a question stands over it.
    const open = document.querySelectorAll('[role="dialog"][data-state="open"]')
    focusFirstInvalid([...open].at(-1) ?? null)
  })
}
