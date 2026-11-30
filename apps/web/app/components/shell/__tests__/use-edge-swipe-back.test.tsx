import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { useEdgeSwipeBack } from '../use-edge-swipe-back'

const back = vi.fn()
let canGoBack = true
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: { back, canGoBack: () => canGoBack } }),
}))

let dialogOpen = false
vi.mock('@/hooks/use-any-dialog-open', () => ({
  useAnyDialogOpen: () => dialogOpen,
}))

function Harness({ enabled = true }: { enabled?: boolean }) {
  useEdgeSwipeBack(enabled)
  return (
    <div>
      <div data-testid="plain">content</div>
      <div data-testid="scroller" style={{ overflowX: 'auto' }}>
        <div data-testid="inside">wide row</div>
      </div>
    </div>
  )
}

function touch(target: Element, type: 'touchstart' | 'touchmove' | 'touchend', x: number, y = 300) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const point = { clientX: x, clientY: y, target }
  Object.assign(event, { touches: type === 'touchend' ? [] : [point], changedTouches: [point] })
  target.dispatchEvent(event)
}

function swipe(target: Element, fromX: number, toX: number) {
  touch(target, 'touchstart', fromX)
  touch(target, 'touchmove', toX)
  touch(target, 'touchend', toX)
}

beforeEach(() => {
  back.mockClear()
  dialogOpen = false
  canGoBack = true
})
afterEach(cleanup)

describe('useEdgeSwipeBack', () => {
  it('edge swipe goes back only from the edge', () => {
    render(<Harness />)
    swipe(screen.getByTestId('plain'), 10, 120)
    expect(back).toHaveBeenCalledTimes(1)

    back.mockClear()
    swipe(screen.getByTestId('plain'), 60, 170)
    expect(back).not.toHaveBeenCalled()
  })

  it('ignores a swipe that is mostly vertical or too short', () => {
    render(<Harness />)
    const el = screen.getByTestId('plain')
    touch(el, 'touchstart', 10, 100)
    touch(el, 'touchend', 120, 400)
    swipe(el, 10, 60)
    expect(back).not.toHaveBeenCalled()
  })

  it('ignores a swipe that starts inside a horizontal scroller', () => {
    render(<Harness />)
    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollWidth', { value: 900 })
    Object.defineProperty(scroller, 'clientWidth', { value: 300 })
    swipe(screen.getByTestId('inside'), 10, 120)
    expect(back).not.toHaveBeenCalled()
  })

  it('ignores a swipe while a dialog or sheet is open', () => {
    dialogOpen = true
    render(<Harness />)
    swipe(screen.getByTestId('plain'), 10, 120)
    expect(back).not.toHaveBeenCalled()
  })

  it('does nothing without history to go back to', () => {
    canGoBack = false
    render(<Harness />)
    swipe(screen.getByTestId('plain'), 10, 120)
    expect(back).not.toHaveBeenCalled()
  })

  it('does nothing while disabled (a Safari tab has its own back swipe)', () => {
    render(<Harness enabled={false} />)
    swipe(screen.getByTestId('plain'), 10, 120)
    expect(back).not.toHaveBeenCalled()
  })

  it('goes back from exactly the 20 px edge', () => {
    render(<Harness />)
    swipe(screen.getByTestId('plain'), 20, 130)
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('needs more than 80 px of travel, measured from the start point', () => {
    render(<Harness />)
    swipe(screen.getByTestId('plain'), 10, 90)
    swipe(screen.getByTestId('plain'), 20, 95)
    expect(back).not.toHaveBeenCalled()
  })

  it('needs the travel to be more than twice the vertical drift', () => {
    render(<Harness />)
    const el = screen.getByTestId('plain')
    touch(el, 'touchstart', 10, 100)
    touch(el, 'touchend', 110, 150)
    expect(back).not.toHaveBeenCalled()
  })

  it('a scroller that does not overflow does not block the swipe', () => {
    render(<Harness />)
    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollWidth', { value: 300 })
    Object.defineProperty(scroller, 'clientWidth', { value: 300 })
    swipe(screen.getByTestId('inside'), 10, 120)
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('overflowing content that is not scrollable (overflow visible) does not block the swipe', () => {
    render(<Harness />)
    const scroller = screen.getByTestId('scroller')
    scroller.style.overflowX = 'visible'
    Object.defineProperty(scroller, 'scrollWidth', { value: 900 })
    Object.defineProperty(scroller, 'clientWidth', { value: 300 })
    swipe(screen.getByTestId('inside'), 10, 120)
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('an overflow: scroll scroller blocks the swipe too', () => {
    render(<Harness />)
    const scroller = screen.getByTestId('scroller')
    scroller.style.overflowX = 'scroll'
    Object.defineProperty(scroller, 'scrollWidth', { value: 900 })
    Object.defineProperty(scroller, 'clientWidth', { value: 300 })
    swipe(screen.getByTestId('inside'), 10, 120)
    expect(back).not.toHaveBeenCalled()
  })

  it('the search for a scroller stops at <body>', () => {
    const body = document.body
    const prev = body.style.overflowX
    body.style.overflowX = 'auto'
    Object.defineProperty(body, 'scrollWidth', { value: 900, configurable: true })
    Object.defineProperty(body, 'clientWidth', { value: 300, configurable: true })
    try {
      render(<Harness />)
      swipe(screen.getByTestId('plain'), 10, 120)
      expect(back).toHaveBeenCalledTimes(1)
    } finally {
      body.style.overflowX = prev
      Reflect.deleteProperty(body, 'scrollWidth')
      Reflect.deleteProperty(body, 'clientWidth')
    }
  })

  it('listens passively and removes both listeners on unmount', () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const { unmount } = render(<Harness />)
    expect(add).toHaveBeenCalledWith('touchstart', expect.any(Function), { passive: true })
    expect(add).toHaveBeenCalledWith('touchend', expect.any(Function), { passive: true })
    const startFn = add.mock.calls.find((c) => c[0] === 'touchstart')![1]
    const endFn = add.mock.calls.find((c) => c[0] === 'touchend')![1]
    unmount()
    expect(remove).toHaveBeenCalledWith('touchstart', startFn)
    expect(remove).toHaveBeenCalledWith('touchend', endFn)
    swipe(document.body, 10, 120)
    expect(back).not.toHaveBeenCalled()
    add.mockRestore()
    remove.mockRestore()
  })

  it('turning it off after mount stops the swipe', () => {
    const { rerender } = render(<Harness />)
    rerender(<Harness enabled={false} />)
    swipe(screen.getByTestId('plain'), 10, 120)
    expect(back).not.toHaveBeenCalled()
  })
})
