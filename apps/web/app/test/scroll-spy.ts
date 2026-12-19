import { act } from '@testing-library/react'
import { vi } from 'vitest'

/**
 * Records `scrollIntoView`. The returned function waits for the next frame, then gives the
 * elements that were scrolled into view since its last call, with the arguments used.
 */
export function spyOnScroll(): () => Promise<[unknown, ...unknown[]][]> {
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
  return async () => {
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    const calls = spy.mock.contexts.map((el, i): [unknown, ...unknown[]] => [
      el,
      ...(spy.mock.calls[i] ?? []),
    ])
    spy.mockClear()
    return calls
  }
}
