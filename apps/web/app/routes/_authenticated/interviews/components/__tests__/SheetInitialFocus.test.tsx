/**
 * SheetInitialFocus moves a side sheet's first focus from its ✕ to the content, one frame after
 * Radix focused the ✕. The frames are queued by hand, so each case runs them inside an assertion:
 * a throw in a frame fails the case instead of surfacing as an unhandled error.
 */
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SheetInitialFocus } from '../SheetInitialFocus'

let frames: Map<number, FrameRequestCallback>
let nextFrame: number

beforeEach(() => {
  frames = new Map()
  nextFrame = 1
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(nextFrame, callback)
    return nextFrame++
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function runFrames() {
  const pending = [...frames.values()]
  frames.clear()
  for (const callback of pending) callback(0)
}

/** A ✕ and a content target outside the component, as in the sheet. */
function sheetParts() {
  const close = document.createElement('button')
  close.dataset.testid = 'dialog-close'
  const other = document.createElement('button')
  const target = document.createElement('div')
  target.tabIndex = -1
  document.body.append(close, other, target)
  const ref: { current: HTMLElement | null } = { current: target }
  return { close, other, target, ref }
}

describe('SheetInitialFocus', () => {
  it('moves the focus from the ✕ to the target after a frame', () => {
    const { close, target, ref } = sheetParts()
    close.focus()
    render(<SheetInitialFocus targetRef={ref} />)
    expect(close).toHaveFocus()
    expect(runFrames).not.toThrow()
    expect(target).toHaveFocus()
  })

  it('leaves a focus that is not on the ✕ where it is', () => {
    const { other, ref } = sheetParts()
    other.focus()
    render(<SheetInitialFocus targetRef={ref} />)
    expect(runFrames).not.toThrow()
    expect(other).toHaveFocus()
  })

  it('does nothing when no element has the focus', () => {
    const { target, ref } = sheetParts()
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(null)
    render(<SheetInitialFocus targetRef={ref} />)
    expect(runFrames).not.toThrow()
    expect(target).not.toHaveFocus()
  })

  it('keeps the ✕ focused when the target is not mounted', () => {
    const { close, ref } = sheetParts()
    ref.current = null
    close.focus()
    render(<SheetInitialFocus targetRef={ref} />)
    expect(runFrames).not.toThrow()
    expect(close).toHaveFocus()
  })

  it('an unmount before the frame cancels the move', () => {
    const { close, ref } = sheetParts()
    close.focus()
    const view = render(<SheetInitialFocus targetRef={ref} />)
    view.unmount()
    expect(runFrames).not.toThrow()
    expect(close).toHaveFocus()
  })

  it('a new target ref moves the focus again', () => {
    const first = sheetParts()
    first.close.focus()
    const view = render(<SheetInitialFocus targetRef={first.ref} />)
    runFrames()
    expect(first.target).toHaveFocus()

    const second = sheetParts()
    second.close.focus()
    view.rerender(<SheetInitialFocus targetRef={second.ref} />)
    expect(runFrames).not.toThrow()
    expect(second.target).toHaveFocus()
  })
})
