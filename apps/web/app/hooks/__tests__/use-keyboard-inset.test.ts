import { act, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useKeyboardInset } from '../use-keyboard-inset'

class FakeVisualViewport extends EventTarget {
  height = 812
  offsetTop = 0
}

let vv: FakeVisualViewport
const originalVV = Object.getOwnPropertyDescriptor(window, 'visualViewport')

function setInnerHeight(px: number) {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: px })
}

beforeEach(() => {
  vv = new FakeVisualViewport()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  setInnerHeight(812)
})

afterEach(() => {
  if (originalVV) Object.defineProperty(window, 'visualViewport', originalVV)
  else Reflect.deleteProperty(window, 'visualViewport')
})

describe('useKeyboardInset', () => {
  it('useKeyboardInset returns innerHeight - visualViewport.height', () => {
    vv.height = 476
    const { result } = renderHook(() => useKeyboardInset())
    expect(result.current).toBe(812 - 476)
  })

  it('is 0 when nothing covers the viewport (desktop)', () => {
    const { result } = renderHook(() => useKeyboardInset())
    expect(result.current).toBe(0)
  })

  it('follows the keyboard as it opens and closes', () => {
    const { result } = renderHook(() => useKeyboardInset())
    act(() => {
      vv.height = 520
      vv.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(292)
    act(() => {
      vv.height = 812
      vv.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(0)
  })

  it('subtracts the pan (offsetTop) so a bar placed by it sits on the keyboard', () => {
    vv.height = 520
    const { result } = renderHook(() => useKeyboardInset())
    act(() => {
      vv.offsetTop = 100
      vv.dispatchEvent(new Event('scroll'))
    })
    expect(result.current).toBe(192)
  })

  it('is never negative and rounds to whole px', () => {
    vv.height = 900.4
    const { result, rerender } = renderHook(() => useKeyboardInset())
    expect(result.current).toBe(0)
    act(() => {
      vv.height = 520.6
      vv.dispatchEvent(new Event('resize'))
    })
    rerender()
    expect(result.current).toBe(291)
  })

  it('is 0 without the VisualViewport API', () => {
    Reflect.deleteProperty(window, 'visualViewport')
    const { result } = renderHook(() => useKeyboardInset())
    expect(result.current).toBe(0)
  })

  it('stops listening on unmount', () => {
    const remove = vi.spyOn(vv, 'removeEventListener')
    const { unmount } = renderHook(() => useKeyboardInset())
    unmount()
    const removed = remove.mock.calls.map(([type]) => type)
    expect(removed).toEqual(expect.arrayContaining(['resize', 'scroll']))
  })

  it('renders 0 on the server', () => {
    vv.height = 400
    function Probe() {
      return createElement('span', null, useKeyboardInset())
    }
    expect(renderToString(createElement(Probe))).toBe('<span>0</span>')
  })
})
