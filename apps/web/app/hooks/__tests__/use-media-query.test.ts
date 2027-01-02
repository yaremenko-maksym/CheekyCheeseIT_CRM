import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useMediaQuery } from '../use-device-class'

const WIDE = '(min-width: 900px)'
let width = 768
const listeners = new Set<() => void>()

function install() {
  vi.stubGlobal('matchMedia', (query: string) => {
    const px = /^\(min-width: (\d+)px\)$/.exec(query)
    if (!px) throw new Error(`unsupported query ${query}`)
    return {
      get matches() {
        return width >= Number(px[1])
      },
      addEventListener: (type: string, cb: () => void) => type === 'change' && listeners.add(cb),
      removeEventListener: (type: string, cb: () => void) =>
        type === 'change' && listeners.delete(cb),
    }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  listeners.clear()
})

describe('useMediaQuery', () => {
  it('answers for the query it was given', () => {
    install()
    width = 899
    expect(renderHook(() => useMediaQuery(WIDE)).result.current).toBe(false)
    width = 900
    expect(renderHook(() => useMediaQuery(WIDE)).result.current).toBe(true)
  })

  it('follows a change and unsubscribes on unmount', () => {
    install()
    width = 768
    const { result, unmount } = renderHook(() => useMediaQuery(WIDE))
    expect(result.current).toBe(false)
    width = 1000
    act(() => listeners.forEach((cb) => cb()))
    expect(result.current).toBe(true)
    unmount()
    expect(listeners.size).toBe(0)
  })
})
