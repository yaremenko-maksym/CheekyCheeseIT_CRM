/**
 * After a failed submit: move focus to the first control marked
 * `aria-invalid="true"` inside `root` and bring it into view, so a keyboard or
 * screen-reader user lands on the field that blocked the submit (UX-M-2).
 * Returns whether a control was found; with none, focus stays where it was.
 */
export function focusFirstInvalid(root: ParentNode | null | undefined): boolean {
  const el = root?.querySelector<HTMLElement>('[aria-invalid="true"]')
  if (!el) return false
  // preventScroll + an explicit centred scroll: the plain focus() scroll can
  // leave the field under a sticky dialog footer.
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'center' })
  return true
}

/** The same for the open dialog, in the next frame: an error set by this press is not rendered yet. */
export function focusFirstInvalidInDialog(): void {
  requestAnimationFrame(() => focusFirstInvalid(document.querySelector('[role="dialog"]')))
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
