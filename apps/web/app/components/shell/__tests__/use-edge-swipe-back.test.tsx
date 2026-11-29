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
})
