import { act, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCoarsePointer, useElementWidth } from '../use-desk-layout'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A `matchMedia` whose answer for one query can change, telling the listeners. */
function stubMatchMedia(query: string, initial: boolean) {
  const listeners = new Set<() => void>()
  let matches = initial
  vi.stubGlobal(
    'matchMedia',
    vi.fn((asked: string) => ({
      get matches() {
        return asked === query && matches
      },
      addEventListener: (type: string, fn: () => void) => type === 'change' && listeners.add(fn),
      removeEventListener: (type: string, fn: () => void) =>
        type === 'change' && listeners.delete(fn),
    })),
  )
  return {
    listeners,
    set(next: boolean) {
      matches = next
      for (const fn of listeners) fn()
    },
  }
}

function Pointer() {
  return <p data-testid="pointer">{useCoarsePointer() ? 'coarse' : 'fine'}</p>
}

describe('useCoarsePointer', () => {
  it('reads `(pointer: coarse)` and follows a change', () => {
    const media = stubMatchMedia('(pointer: coarse)', false)
    const view = render(<Pointer />)
    expect(screen.getByTestId('pointer')).toHaveTextContent('fine')
    expect(media.listeners.size).toBe(1)
    act(() => media.set(true))
    expect(screen.getByTestId('pointer')).toHaveTextContent('coarse')
    act(() => media.set(false))
    expect(screen.getByTestId('pointer')).toHaveTextContent('fine')
    view.unmount()
    expect(media.listeners.size).toBe(0)
  })

  it('starts coarse on a touch device', () => {
    stubMatchMedia('(pointer: coarse)', true)
    render(<Pointer />)
    expect(screen.getByTestId('pointer')).toHaveTextContent('coarse')
  })
})

function Box({ mounted = true }: { mounted?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useElementWidth(ref)
  return (
    <>
      <p data-testid="width">{String(width)}</p>
      {mounted ? <div ref={ref} data-testid="box" /> : null}
    </>
  )
}

/** A `ResizeObserver` the test fires by hand. */
function stubResizeObserver() {
  const observers: Array<{ fire: () => void; targets: Element[]; live: boolean }> = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private entry: (typeof observers)[number]
      constructor(callback: () => void) {
        this.entry = { fire: callback, targets: [], live: true }
        observers.push(this.entry)
      }
      observe(target: Element) {
        this.entry.targets.push(target)
      }
      disconnect() {
        this.entry.live = false
      }
    },
  )
  return observers
}

describe('useElementWidth', () => {
  it('is null while the element has no width, then follows the observed width', () => {
    const observers = stubResizeObserver()
    let width = 0
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    const view = render(<Box />)
    expect(screen.getByTestId('width')).toHaveTextContent('null')
    expect(observers).toHaveLength(1)
    expect(observers[0]!.targets).toEqual([screen.getByTestId('box')])

    width = 726
    act(() => observers[0]!.fire())
    expect(screen.getByTestId('width')).toHaveTextContent('726')
    width = 982
    act(() => observers[0]!.fire())
    expect(screen.getByTestId('width')).toHaveTextContent('982')

    view.unmount()
    expect(observers[0]!.live).toBe(false)
  })

  it('has the width on the first paint when the element is already laid out', () => {
    stubResizeObserver()
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1142)
    render(<Box />)
    expect(screen.getByTestId('width')).toHaveTextContent('1142')
  })

  it('observes nothing without an element', () => {
    const observers = stubResizeObserver()
    render(<Box mounted={false} />)
    expect(screen.getByTestId('width')).toHaveTextContent('null')
    expect(observers).toHaveLength(0)
  })
})
