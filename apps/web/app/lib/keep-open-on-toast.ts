/**
 * A toast renders outside every dialog, so Radix reads a press on it as an outside press and closes
 * the dialog. This `onInteractOutside` keeps the dialog open then, and always runs the caller's own.
 */
export function keepOpenOnToast<E extends Event>(
  onInteractOutside?: ((event: E) => void) | undefined,
): (event: E) => void {
  return (event) => {
    // Not always an Element: the target can be the document, the window, a text node or null.
    const { target } = event
    const element = target instanceof Text ? target.parentElement : target
    if (element instanceof Element && element.closest('[data-sonner-toaster]')) {
      event.preventDefault()
    }
    onInteractOutside?.(event)
  }
}
