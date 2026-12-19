/**
 * A toast renders outside every dialog, so Radix reads a press on it as an outside press and closes
 * the dialog. This `onInteractOutside` keeps the dialog open then, and always runs the caller's own.
 */
export function keepOpenOnToast<E extends Event>(
  onInteractOutside?: ((event: E) => void) | undefined,
): (event: E) => void {
  return (event) => {
    if ((event.target as Element).closest('[data-sonner-toaster]')) event.preventDefault()
    onInteractOutside?.(event)
  }
}
