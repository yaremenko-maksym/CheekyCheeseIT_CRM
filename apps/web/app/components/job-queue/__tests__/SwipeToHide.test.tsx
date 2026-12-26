/** The left swipe of a queue row on a touch screen (spec §3.3). */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SwipeToHide } from '../SwipeToHide'

const onHide = vi.fn()
const onOpen = vi.fn()
const capture = vi.fn()

function show() {
  render(
    <>
      <SwipeToHide onHide={onHide}>
        <button type="button" onClick={onOpen}>
          row
        </button>
      </SwipeToHide>
      <button type="button">elsewhere</button>
    </>,
    { wrapper: I18nTestProvider },
  )
  const row = screen.getByTestId('job-queue-swipe-row')
  row.setPointerCapture = capture
  // a row 400 px wide: half of it is 200
  // eslint-disable-next-line testing-library/no-node-access
  Object.defineProperty(row.parentElement!, 'offsetWidth', { value: 400 })
}

const row = () => screen.getByTestId('job-queue-swipe-row')
const action = () => screen.getByTestId('job-queue-swipe-hide')
const offset = () => row().style.transform
const finger = (over: object) => ({ pointerId: 7, pointerType: 'touch', ...over })
const down = (x: number, over: object = {}) =>
  fireEvent.pointerDown(screen.getByText('row'), finger({ clientX: x, clientY: 50, ...over }))
const move = (x: number, y = 50) => fireEvent.pointerMove(row(), finger({ clientX: x, clientY: y }))
const up = () => fireEvent.pointerUp(row(), finger({}))
/** A whole gesture from x = 300. */
const gesture = (dx: number) => {
  down(300)
  move(300 + dx)
  up()
}
/** The same with the click that a browser may send after it. */
const swipe = (dx: number) => {
  gesture(dx)
  fireEvent.click(screen.getByText('row'))
}

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(async () => {
  for (const spy of [onHide, onOpen, capture]) spy.mockReset()
  await loadCatalog('uk')
  show()
})

describe('SwipeToHide', () => {
  it('a click with no finger before it, as from the keyboard, opens the row', () => {
    // moves of a finger that never touched the row do nothing
    move(-100)
    expect(capture).not.toHaveBeenCalled()
    expect(offset()).toBe('translateX(0px)')
    // it gives the sideways moves only: up and down the browser scrolls the list
    expect(row()).toHaveClass('touch-pan-y', 'bg-background', 'transition-transform')
    fireEvent.click(screen.getByText('row'))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('a row that is aside goes over half of its width and is hidden, not put back', () => {
    gesture(-100)
    expect(offset()).toBe('translateX(-96px)')
    gesture(-150)
    expect(onHide).toHaveBeenCalledTimes(1)
  })

  it('a mouse on a row that is aside puts it back and opens nothing', () => {
    vi.useFakeTimers()
    gesture(-100)
    vi.advanceTimersByTime(500)
    down(300, { pointerType: 'mouse' })
    fireEvent.click(screen.getByText('row'))
    expect(offset()).toBe('translateX(0px)')
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('row'))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('a keyboard press after a short swipe opens the row', () => {
    swipe(-20)
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('row'))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('a short swipe with no click after it: Enter or a screen reader opens the row', () => {
    vi.useFakeTimers()
    gesture(-20)
    expect(offset()).toBe('translateX(0px)')
    expect(action()).toHaveAttribute('inert')
    // a click this soon is still the finger's
    vi.advanceTimersByTime(499)
    fireEvent.click(screen.getByText('row'))
    expect(onOpen).not.toHaveBeenCalled()
    gesture(-20)
    vi.advanceTimersByTime(500)
    fireEvent.click(screen.getByText('row'))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onHide).not.toHaveBeenCalled()
  })

  it('a second swipe soon after the first one still opens nothing with its click', () => {
    vi.useFakeTimers()
    gesture(-20)
    vi.advanceTimersByTime(400)
    down(300)
    move(280)
    vi.advanceTimersByTime(200)
    up()
    fireEvent.click(screen.getByText('row'), { detail: 1 })
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('a row on the move stays under its finger, whatever another finger or a slant does', () => {
    down(300)
    move(250)
    fireEvent.pointerDown(screen.getByText('elsewhere'), finger({ pointerId: 8 }))
    expect(offset()).toBe('translateX(-50px)')
    move(240, 200)
    expect(offset()).toBe('translateX(-60px)')
    // back to where it began, less than the start of a swipe
    move(295, 200)
    expect(offset()).toBe('translateX(-5px)')
    up()
    move(100)
    expect(offset()).toBe('translateX(0px)')
  })

  it('a finger that first slips 10 px down can still swipe', () => {
    down(300)
    move(295, 60)
    move(250, 60)
    expect(offset()).toBe('translateX(-50px)')
  })

  it('a tap opens the row, and the action behind it cannot be reached', () => {
    swipe(0)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(action()).toHaveAttribute('inert')
    expect(offset()).toBe('translateX(0px)')
  })

  it('a finger that moved 10 px is still a tap; 11 px is a swipe that opens nothing', () => {
    down(300)
    move(290)
    expect(offset()).toBe('translateX(0px)')
    expect(capture).not.toHaveBeenCalled()
    move(289)
    expect(offset()).toBe('translateX(-11px)')
    expect(capture).toHaveBeenCalledExactlyOnceWith(7)
    up()
    fireEvent.click(screen.getByText('row'))
    expect(onOpen).not.toHaveBeenCalled()
    // the next tap works again
    swipe(0)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it.each([
    [-47, '0', false],
    [-48, '-96', true],
    [-200, '-96', true],
  ])('let go at %i px the row rests at %s px', (dx, rest, open) => {
    swipe(dx)
    expect(offset()).toBe(`translateX(${rest}px)`)
    expect(action().hasAttribute('inert')).toBe(!open)
    expect(onHide).not.toHaveBeenCalled()
  })

  it('the revealed action hides once and the row goes back', () => {
    swipe(-100)
    expect(action()).toHaveTextContent('Приховати')
    fireEvent.click(action())
    expect(onHide).toHaveBeenCalledTimes(1)
    expect(offset()).toBe('translateX(0px)')
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('a swipe over half of the row hides at once', () => {
    swipe(-201)
    expect(onHide).toHaveBeenCalledTimes(1)
    expect(offset()).toBe('translateX(0px)')
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('a row that is aside goes back on a tap, which opens nothing, and on a press elsewhere', () => {
    swipe(-100)
    down(300)
    up()
    fireEvent.click(screen.getByText('row'))
    expect(offset()).toBe('translateX(0px)')
    expect(onOpen).not.toHaveBeenCalled()
    swipe(-100)
    fireEvent.pointerDown(action(), finger({}))
    expect(offset()).toBe('translateX(-96px)')
    fireEvent.pointerDown(screen.getByText('elsewhere'), finger({}))
    expect(offset()).toBe('translateX(0px)')
  })

  it('a tap on a row that is aside needs no click: the row goes back, and a late click opens nothing', () => {
    vi.useFakeTimers()
    gesture(-100)
    down(300)
    expect(offset()).toBe('translateX(-96px)')
    up()
    expect(offset()).toBe('translateX(0px)')
    vi.advanceTimersByTime(499)
    fireEvent.click(screen.getByText('row'))
    expect(onOpen).not.toHaveBeenCalled()
    expect(onHide).not.toHaveBeenCalled()
    // the row is in its place, so the next tap opens it
    swipe(0)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('keeps the moves of a swipe from the browser, and leaves it those of a tap or a scroll', () => {
    const on = vi.spyOn(HTMLElement.prototype, 'addEventListener')
    const off = vi.spyOn(HTMLElement.prototype, 'removeEventListener')
    // true: the browser may act on the move
    const touchMove = () => fireEvent.touchMove(screen.getByText('row'), { cancelable: true })
    down(300)
    move(290)
    expect(touchMove()).toBe(true)
    move(250)
    expect(touchMove()).toBe(false)
    up()
    expect(touchMove()).toBe(true)
    down(300)
    move(299, 80)
    expect(touchMove()).toBe(true)
    cleanup()
    expect(off).toHaveBeenCalledWith('touchmove', expect.any(Function))
    // a passive listener could keep nothing
    show()
    expect(on).toHaveBeenCalledWith('touchmove', expect.any(Function), { passive: false })
    on.mockRestore()
    off.mockRestore()
  })

  it('goes on from where the row rests, and never to the right of its place', () => {
    swipe(-100)
    down(100)
    move(120)
    expect(offset()).toBe('translateX(-76px)')
    move(300)
    expect(offset()).toBe('translateX(0px)')
  })

  it('a scroll of the list, straight down or slanted, is not a swipe', () => {
    down(300)
    move(289, 61)
    move(200, 61)
    expect(offset()).toBe('translateX(0px)')
    up()
    // more sideways than down is one
    down(300)
    move(280, 65)
    expect(offset()).toBe('translateX(-20px)')
  })

  it('a gesture the browser took over puts the row back', () => {
    down(300)
    move(200)
    fireEvent.pointerCancel(row(), finger({}))
    expect(offset()).toBe('translateX(0px)')
    move(100)
    expect(offset()).toBe('translateX(0px)')
    expect(onHide).not.toHaveBeenCalled()
  })

  it('the row follows the finger without easing and eases back', () => {
    down(300)
    move(250)
    expect(row().className).not.toContain('transition-transform')
    up()
    expect(row().className).toContain('transition-transform')
  })

  it('a mouse does not swipe, nor does a pointer with no press on the row', () => {
    down(300, { pointerType: 'mouse' })
    move(100)
    expect(offset()).toBe('translateX(0px)')
    move(50)
    expect(offset()).toBe('translateX(0px)')
    cleanup()
  })
})
