import { afterEach, describe, expect, it, vi } from 'vitest'
import { navigateWithTransition } from '@/lib/view-transition'

type DocWithVT = Document & { startViewTransition?: (cb: () => void) => unknown }

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: reduce && query.includes('reduce'), media: query })),
  )
}

afterEach(() => {
  delete (document as DocWithVT).startViewTransition
  vi.unstubAllGlobals()
})

describe('navigateWithTransition', () => {
  it('navigateWithTransition falls back when startViewTransition is missing', () => {
    mockReducedMotion(false)
    const go = vi.fn()
    navigateWithTransition(go)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('wraps the navigation in a view transition when supported', () => {
    mockReducedMotion(false)
    const start = vi.fn((cb: () => void) => cb())
    ;(document as DocWithVT).startViewTransition = start
    const go = vi.fn()
    navigateWithTransition(go)
    expect(start).toHaveBeenCalledTimes(1)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('skips the view transition under reduced motion', () => {
    mockReducedMotion(true)
    const start = vi.fn()
    ;(document as DocWithVT).startViewTransition = start
    const go = vi.fn()
    navigateWithTransition(go)
    expect(start).not.toHaveBeenCalled()
    expect(go).toHaveBeenCalledTimes(1)
  })
})
