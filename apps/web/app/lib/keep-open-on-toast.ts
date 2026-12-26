/**
 * A toast renders outside every dialog, so Radix reads a press on it as an outside press and closes
 * the dialog. This `onInteractOutside` keeps the dialog open then, and always runs the caller's own.
 * The same for a press on the backdrop of a question that stands over the dialog: Radix lets the
 * very first one through, before the question has taken its place as the top layer.
 */
export function keepOpenOnToast<E extends Event>(
  onInteractOutside?: ((event: E) => void) | undefined,
): (event: E) => void {
  return (event) => {
    // Not always an Element: the target can be the document, the window, a text node or null.
    const { target } = event
    const element = target instanceof Text ? target.parentElement : target
    const isToast = element instanceof Element && element.closest('[data-sonner-toaster]')
    if (isToast || document.querySelector('[role="alertdialog"][data-state="open"]')) {
      event.preventDefault()
    }
    onInteractOutside?.(event)
  }
}
