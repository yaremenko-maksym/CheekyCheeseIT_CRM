import { act, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useMediaQuery } from '../use-device-class'

afterEach(() => vi.unstubAllGlobals())

describe('useMediaQuery', () => {
  it('follows the query until it goes', () => {
    const target = new EventTarget()
    let matches = false
    Object.defineProperty(target, 'matches', { get: () => matches })
    vi.stubGlobal('matchMedia', () => target)
    const removed = vi.spyOn(target, 'removeEventListener')
    const { result, unmount } = renderHook(() => useMediaQuery('(any)'))
    expect(result.current).toBe(false)
    matches = true
    act(() => void target.dispatchEvent(new Event('change')))
    expect(result.current).toBe(true)
    unmount()
    expect(removed).toHaveBeenCalledWith('change', expect.any(Function))
  })

  it('is false on a server, where there is no window to ask', () => {
    const Probe = () => String(useMediaQuery('(any)'))
    expect(renderToString(createElement(Probe))).toBe('false')
  })

  it.each([
    [899, false],
    [900, true],
  ])('answers for the window as it is: %i px, %s', (width, matches) => {
    const { happyDOM } = window as unknown as { happyDOM: { setViewport: (v: object) => void } }
    happyDOM.setViewport({ width, height: 768 })
    try {
      const { result } = renderHook(() => useMediaQuery('(min-width: 900px)'))
      expect(result.current).toBe(matches)
    } finally {
      happyDOM.setViewport({ width: 1024, height: 768 })
    }
  })
})
