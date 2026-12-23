/**
 * useWideScreen: true at 1440 px and up, where the interview detail becomes a panel beside the board.
 * jsdom has no `matchMedia`, so each test installs a fake media query list (or none at all).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { useWideScreen } from '../use-wide-screen'

const WIDE = '(min-width: 90rem)'

/** A media query list that answers `matches` only for the wide query, with real listener bookkeeping. */
function installMatchMedia(matches: boolean) {
  const listeners = new Map<string, Set<() => void>>()
  const wide = {
    matches,
    addEventListener: (type: string, fn: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
  }
  const other = { matches: false, addEventListener: () => {}, removeEventListener: () => {} }
  const matchMedia = vi.fn((query: string) => (query === WIDE ? wide : other))
  vi.stubGlobal('matchMedia', matchMedia)
  const change = (next: boolean) => {
    wide.matches = next
    act(() => listeners.get('change')?.forEach((fn) => fn()))
  }
  const listening = () => listeners.get('change')?.size ?? 0
  return { matchMedia, change, listening }
}

function Probe() {
  return <>{String(useWideScreen())}</>
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useWideScreen', () => {
  it('asks for the 1440 px query and answers true on a wide screen', () => {
    // catches: a wrong breakpoint, or a wide screen read as narrow
    const { matchMedia } = installMatchMedia(true)

    const { result } = renderHook(() => useWideScreen())

    expect(result.current).toBe(true)
    expect(matchMedia).toHaveBeenCalledWith(WIDE)
  })

  it('answers false on a narrow screen', () => {
    // catches: a narrow screen getting the side panel
    installMatchMedia(false)

    const { result } = renderHook(() => useWideScreen())

    expect(result.current).toBe(false)
  })

  it('follows the screen across the breakpoint and stops listening on unmount', () => {
    // catches: a resize past 1440 px that keeps the old layout, or a listener left on the media query
    const { change, listening } = installMatchMedia(false)
    const { result, unmount } = renderHook(() => useWideScreen())
    expect(listening()).toBe(1)

    change(true)
    expect(result.current).toBe(true)
    change(false)
    expect(result.current).toBe(false)

    unmount()
    expect(listening()).toBe(0)
  })

  it('answers false, and mounts and unmounts cleanly, where matchMedia does not exist', () => {
    // catches: a crash in an environment without matchMedia, or a wide answer there
    vi.stubGlobal('matchMedia', undefined)

    const { result, unmount } = renderHook(() => useWideScreen())

    expect(result.current).toBe(false)
    expect(() => unmount()).not.toThrow()
  })

  it('answers false on the server, where there is no window', () => {
    // catches: reading window.matchMedia while rendering without a window
    vi.stubGlobal('window', undefined)

    expect(renderToString(<Probe />)).toBe('false')
  })
})
