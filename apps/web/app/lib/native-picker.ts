const DOCUMENTED_REJECTIONS = new Set(['NotAllowedError', 'InvalidStateError', 'NotSupportedError'])

/**
 * The one way to call `HTMLInputElement.showPicker()`. It throws NotAllowedError without a user
 * gesture (telemetry #140, #91, #67), InvalidStateError for a disabled input, NotSupportedError for
 * a type with no picker, and the method is missing in older browsers. Returns whether it opened;
 * any other error is a real bug and still throws.
 */
export function openNativePicker(input: HTMLInputElement | null | undefined): boolean {
  if (!input || typeof input.showPicker !== 'function') return false
  try {
    input.showPicker()
    return true
  } catch (error) {
    if (error instanceof DOMException && DOCUMENTED_REJECTIONS.has(error.name)) return false
    throw error
  }
}
