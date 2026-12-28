/**
 * After a failed submit: move focus to the first control marked
 * `aria-invalid="true"` inside `root` and bring it into view, so a keyboard or
 * screen-reader user lands on the field that blocked the submit (UX-M-2).
 * A button must not carry `aria-invalid`, so a wrong one is marked `data-invalid-field="true"`.
 * `fields` narrows it to the fields that the pressed button sends.
 * Returns whether a control was found; with none, focus stays where it was.
 */
export function focusFirstInvalid(root: ParentNode | null | undefined, fields = '*'): boolean {
  const el = root?.querySelector<HTMLElement>(
    `:is(${fields}):is([aria-invalid="true"], [data-invalid-field="true"])`,
  )
  if (!el) return false
  // preventScroll + an explicit centred scroll: the plain focus() scroll can
  // leave the field under a sticky dialog footer.
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'center' })
  return true
}

/**
 * The same for the open dialogs (a sheet can stand over a dialog), in the next frame: an error set
 * by this press is not rendered yet. A receipt whose file is already chosen has no field to focus,
 * so with no wrong field its error is brought into view instead.
 * Never call it on blur: a scroll between the press and the release of a button loses the click.
 */
export function focusFirstInvalidInDialog(fields?: string): void {
  requestAnimationFrame(() => {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')]
    if (dialogs.some((dialog) => focusFirstInvalid(dialog, fields))) return
    document.querySelector('[data-receipt-error]')?.scrollIntoView({ block: 'nearest' })
  })
}

/**
 * `onMouseDown` for the buttons of a form whose field is checked on blur. The field keeps the focus
 * until the click: an error line that appears on blur moves the button away between the press and
 * the release, and the click is lost.
 */
export function keepFieldFocus(event: { preventDefault: () => void }): void {
  event.preventDefault()
}
