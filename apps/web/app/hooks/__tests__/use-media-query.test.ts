import { act, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PANE_QUERY, useMediaQuery } from '../use-device-class'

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
  ])('at %i px the list and the detail stand side by side: %s', (width, beside) => {
    const { happyDOM } = window as unknown as { happyDOM: { setViewport: (v: object) => void } }
    happyDOM.setViewport({ width, height: 768 })
    try {
      expect(window.matchMedia(PANE_QUERY).matches).toBe(beside)
    } finally {
      happyDOM.setViewport({ width: 1024, height: 768 })
    }
  })
})
