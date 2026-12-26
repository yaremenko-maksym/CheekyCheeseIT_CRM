/**
 * After a failed submit: move focus to the first control marked
 * `aria-invalid="true"` inside `root` and bring it into view, so a keyboard or
 * screen-reader user lands on the field that blocked the submit (UX-M-2).
 * `fields` narrows it to the fields that the pressed button sends.
 * Returns whether a control was found; with none, focus stays where it was.
 */
export function focusFirstInvalid(root: ParentNode | null | undefined, fields = '*'): boolean {
  const el = root?.querySelector<HTMLElement>(`:is(${fields})[aria-invalid="true"]`)
  if (!el) return false
  // preventScroll + an explicit centred scroll: the plain focus() scroll can
  // leave the field under a sticky dialog footer.
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'center' })
  return true
}

/** The same for the open dialog, in the next frame: an error set by this press is not rendered yet. */
export function focusFirstInvalidInDialog(fields?: string): void {
  requestAnimationFrame(() => focusFirstInvalid(document.querySelector('[role="dialog"]'), fields))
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
 * Bring the error text of `ReceiptInput` into view: on a short screen it can be under the footer
 * of the dialog. Call it from the press on the submit button, when the receipt is the first field
 * that blocks the form. Never on blur: a scroll between the press and the release of a button
 * loses the click.
 */
export function scrollToReceiptError(): void {
  // In the next frame: an error set by this press is not rendered yet.
  requestAnimationFrame(() => {
    document.querySelector('[data-receipt-error]')?.scrollIntoView({ block: 'nearest' })
  })
}
