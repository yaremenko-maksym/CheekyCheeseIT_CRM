import { describe, expect, it, vi } from 'vitest'
import { openNativePicker } from './native-picker'

function inputWith(showPicker: unknown): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'month'
  Object.defineProperty(input, 'showPicker', { value: showPicker, configurable: true })
  return input
}

describe('openNativePicker', () => {
  it('opens the picker and says so', () => {
    const showPicker = vi.fn()
    expect(openNativePicker(inputWith(showPicker))).toBe(true)
    expect(showPicker).toHaveBeenCalledTimes(1)
  })

  // Telemetry #140, #91, #67: Chrome throws NotAllowedError when the call is not tied to a user gesture.
  it.each(['NotAllowedError', 'InvalidStateError', 'NotSupportedError'])(
    'absorbs the documented %s rejection',
    (name) => {
      const input = inputWith(() => {
        throw new DOMException('Failed to execute showPicker', name)
      })
      expect(openNativePicker(input)).toBe(false)
    },
  )

  it('does nothing in a browser without showPicker', () => {
    expect(openNativePicker(inputWith(undefined))).toBe(false)
  })

  it('does nothing without an input', () => {
    expect(openNativePicker(null)).toBe(false)
  })

  it('still throws an error it does not know', () => {
    const input = inputWith(() => {
      throw new TypeError('not a picker problem')
    })
    expect(() => openNativePicker(input)).toThrow('not a picker problem')
  })
})
