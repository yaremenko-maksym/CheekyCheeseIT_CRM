import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { AnimatePresence, domAnimation, LazyMotion, m } from 'motion/react'
import { useRef, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRESS_GUARD } from '@/lib/press-guard'
import { QUIET_MS } from '../use-quiet-start'
import { noteChange, useChangeGuard, useDecisionGuard, usePressGuard } from '../use-press-guard'

const onPress = vi.fn()
const onType = vi.fn()

beforeEach(() => {
  PRESS_GUARD.ms = 500
  onPress.mockReset()
  onType.mockReset()
})
afterEach(() => {
  PRESS_GUARD.ms = 0
  vi.restoreAllMocks()
})

/** Something that appeared at 1000. */
function Question() {
  const guard = usePressGuard(useRef(1000))
  return (
    <div {...guard}>
      <button onClick={onPress}>Так</button>
      <input aria-label="Причина" onKeyDown={onType} />
    </div>
  )
}
const button = () => screen.getByRole('button', { name: 'Так' })

/** Dispatches the event as the browser stamps it; says whether its default action still runs. */
function at(
  ms: number,
  type: 'pointerDown' | 'pointerUp' | 'mouseDown' | 'keyDown' | 'keyUp' | 'click',
  init = {},
  on = button(),
) {
  const event = createEvent[type](on, init)
  Object.defineProperty(event, 'timeStamp', { value: ms })
  return fireEvent(on, event)
}

/** Long after every press, so that the next click has no start. */
const LATER = 600

/** A whole press of a finger; says whether the click still runs. */
function tap(ms: number) {
  at(ms, 'pointerDown')
  return at(ms, 'click')
}

it('the app holds a button as long as a question stays quiet', async () => {
  // `test/setup.ts` puts the time of the shared one to nothing.
  vi.resetModules()
  const { PRESS_GUARD: own } = await import('@/lib/press-guard')
  expect(own.ms).toBe(QUIET_MS)
})

describe('usePressGuard', () => {
  it.each([
    [1000, 1010, 0],
    [1100, 1140, 0],
    [1250, 1499, 0],
    [1450, 1900, 0],
    [800, 1100, 0],
    [1499, 1501, 0],
    [1500, 1560, 1],
    [3000, 3050, 1],
  ])('down at %i, up at %i: pressed %i times', (down, up, times) => {
    render(<Question />)
    at(down, 'pointerDown')
    expect(at(up, 'click')).toBe(times === 1)
    expect(onPress).toHaveBeenCalledTimes(times)
  })

  it.each([
    ['at once', 1100, 1100, false],
    ['by a finger that is lifted late', 1450, 1900, false],
    ['that a busy page hears first', 800, 1499, false],
    ['later', 1500, 1500, true],
  ])('a press %s: the focus moves to it, down at %i, mouse at %i: %s', (_, down, mouse, moves) => {
    render(<Question />)
    at(down, 'pointerDown')
    expect(at(mouse, 'mouseDown')).toBe(moves)
  })

  it.each([
    [990, 1100],
    [990, 9000],
    [1450, 9000],
  ])('a finger that came down elsewhere at %i presses nothing here at %i', (down, up) => {
    render(<Question />)
    at(down, 'pointerDown', {}, document.body)
    at(up, 'pointerUp')
    expect(at(up, 'mouseDown')).toBe(false)
    expect(at(up, 'click')).toBe(false)
    expect(onPress).not.toHaveBeenCalled()
  })

  it('a normal press after a swallowed one works', () => {
    render(<Question />)
    at(1100, 'pointerDown')
    at(1150, 'click')
    at(1600, 'pointerDown')
    at(1650, 'click')
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('a click that nothing started, as a screen reader sends it, counts at once', () => {
    const failed = vi.fn()
    window.addEventListener('error', failed)
    render(<Question />)
    expect(at(1100, 'click')).toBe(true)
    window.removeEventListener('error', failed)
    expect(onPress).toHaveBeenCalledTimes(1)
    expect(failed).not.toHaveBeenCalled()
  })

  it('so it does when the press before it is over', () => {
    render(<Question />)
    at(500, 'pointerDown')
    at(520, 'pointerUp')
    expect(at(520 + LATER, 'click')).toBe(true)
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('a click while a key that presses nothing is held counts after the half second', () => {
    render(<Question />)
    // The keys of a screen reader stay down from before the question.
    at(900, 'keyDown', { key: 'Control' })
    expect(at(1501, 'click')).toBe(true)
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('a click right after Control is let go counts, also when a tap opened the question', () => {
    render(<Question />)
    at(900, 'pointerDown', {}, document.body)
    at(950, 'pointerUp', {}, document.body)
    at(2000, 'keyDown', { key: 'Control' })
    at(2100, 'keyUp', { key: 'Control' })
    expect(at(2300, 'click')).toBe(true)
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('a click without a start counts after Cmd and Enter opened the question', () => {
    render(<Question />)
    // A Mac tells of no end of Enter while Cmd is held.
    at(900, 'keyDown', { key: 'Enter', metaKey: true }, document.body)
    at(980, 'keyUp', { key: 'Meta' }, document.body)
    expect(at(1600, 'click')).toBe(true)
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('a key that is up again does not count as the beginning of a press', () => {
    render(<Question />)
    at(1100, 'keyDown', { key: 'Enter' })
    at(1110, 'keyUp', { key: 'Enter' })
    at(1110 + LATER, 'click')
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it.each(['Enter', ' '])(
    'the key %j that went down early does nothing when it comes up',
    (key) => {
      render(<Question />)
      at(1400, 'keyDown', { key })
      expect(at(1700, 'click')).toBe(false)
      at(1800, 'keyDown', { key })
      at(1801, 'click')
      expect(onPress).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['Enter', ' '])('a held %j presses no button, however long it is held', (key) => {
    render(<Question />)
    expect(at(9000, 'keyDown', { key, repeat: true })).toBe(false)
    expect(at(9000, 'keyDown', { key })).toBe(true)
  })

  it('another key is not a press, and typing is free from the first moment', () => {
    render(<Question />)
    const field = screen.getByRole('textbox')
    expect(at(1010, 'keyDown', { key: 'а', repeat: true }, field)).toBe(true)
    expect(at(1020, 'keyDown', { key: ' ', repeat: true }, field)).toBe(true)
    expect(onType).toHaveBeenCalledTimes(2)
    at(1600, 'pointerDown')
    // A held Tab walks on through the buttons.
    expect(at(1030, 'keyDown', { key: 'Tab', repeat: true })).toBe(true)
    at(1640, 'click')
    expect(onPress).toHaveBeenCalledTimes(1)
  })
})

describe('noteChange', () => {
  const frames: (() => void)[] = []
  let now = 0
  beforeEach(() => {
    frames.length = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => frames.push(() => run(0)))
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames[id - 1] = () => {}
    })
  })

  it('notes now, and again after the frame that shows the change', () => {
    const at = { current: 0 }
    now = 1000
    noteChange(at)
    expect(at.current).toBe(1000)
    now = 1040
    // The frame begins before it is drawn: the time still counts from the change.
    frames[0]!()
    expect(at.current).toBe(1000)
    now = 1120
    frames[1]!()
    expect(at.current).toBe(1120)
  })

  it.each([0, 1])('stopped after %i frames it notes nothing more', (drawn) => {
    const at = { current: 0 }
    now = 1000
    const stop = noteChange(at)
    if (drawn) frames[0]!()
    stop()
    now = 2000
    for (let next = drawn; next < frames.length; next++) frames[next]!()
    expect(at.current).toBe(1000)
  })
})

describe('useChangeGuard', () => {
  function Rows({ state, fromStart }: { state: string; fromStart?: boolean }) {
    return (
      <div {...useChangeGuard(state, fromStart)}>
        <button onClick={onPress}>Так</button>
      </div>
    )
  }
  let now = 0
  beforeEach(() => {
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
  })

  it('holds the buttons for half a second after every change, and only then', () => {
    now = 1000
    const { rerender } = render(<Rows state="a" />)
    expect(tap(1001)).toBe(true)
    now = 2000
    rerender(<Rows state="a" />)
    expect(tap(2001)).toBe(true)
    rerender(<Rows state="b" />)
    expect(tap(2499)).toBe(false)
    expect(tap(2500)).toBe(true)
    now = 3000
    rerender(<Rows state="a" />)
    expect(tap(3100)).toBe(false)
  })

  it('a press that began before the change does not answer what came under it', () => {
    now = 1000
    const { rerender } = render(<Rows state="a" />)
    now = 5000
    at(4990, 'pointerDown')
    rerender(<Rows state="b" />)
    expect(at(5040, 'click')).toBe(false)
    expect(onPress).not.toHaveBeenCalled()
  })

  it('from the start: holds the buttons as they come', () => {
    now = 1000
    render(<Rows state="a" fromStart />)
    expect(tap(1499)).toBe(false)
    expect(tap(1500)).toBe(true)
  })
})

describe('useDecisionGuard', () => {
  function Decision({ name }: { name: string }) {
    const guard = useDecisionGuard()
    return (
      <div {...guard}>
        <button onClick={() => onPress(name)}>{name}</button>
      </div>
    )
  }
  const press = (name: string, ms: number) => {
    const target = screen.getByRole('button', { name })
    at(ms, 'pointerDown', {}, target)
    at(ms + 40, 'click', {}, target)
  }
  let now = 0
  beforeEach(() => {
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  })

  it('the answers take a press at once while nothing has left', () => {
    now = 10_000
    render(<Decision name="A" />)
    press('A', 10_010)
    expect(onPress).toHaveBeenCalledExactlyOnceWith('A')
  })

  it('after a decision has left, the next one takes no press for half a second', () => {
    const list = (names: string[]): ReactNode =>
      names.map((name) => <Decision key={name} name={name} />)
    const { rerender } = render(<>{list(['A', 'B', 'C'])}</>)
    now = 20_000
    rerender(<>{list(['B', 'C'])}</>)
    press('B', 20_100)
    press('C', 20_450)
    expect(onPress).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'B' })).not.toHaveAttribute('aria-disabled')
    press('B', 20_500)
    expect(onPress).toHaveBeenCalledExactlyOnceWith('B')
  })

  it('counts from the moment a row begins to fade, before it has given up its place', () => {
    const list = (names: string[]) => (
      <LazyMotion features={domAnimation}>
        <AnimatePresence>
          {names.map((name) => (
            <m.div key={name} exit={{ opacity: 0 }} transition={{ duration: 60 }}>
              <Decision name={name} />
            </m.div>
          ))}
        </AnimatePresence>
      </LazyMotion>
    )
    const { rerender } = render(list(['A', 'B']))
    now = 30_000
    rerender(list(['B']))
    expect(screen.getByRole('button', { name: 'A' })).toBeInTheDocument()
    press('B', 30_300)
    expect(onPress).not.toHaveBeenCalled()
    press('B', 30_600)
    expect(onPress).toHaveBeenCalledExactlyOnceWith('B')
  })
})
