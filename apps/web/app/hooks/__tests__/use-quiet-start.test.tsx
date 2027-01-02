import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_MS, QuietStart, useQuietStart } from '../use-quiet-start'

const pressed = vi.fn()
let api: ReturnType<typeof useQuietStart>
function Question({ isQuiet }: { isQuiet: boolean }) {
  const quiet = useQuietStart(isQuiet)
  useEffect(() => {
    api = quiet
  })
  return (
    <div data-testid="box" className={quiet.className} onKeyDownCapture={quiet.onKeyDownCapture}>
      <button onKeyDown={() => pressed('button')}>так</button>
      <textarea data-testid="area" onKeyDown={() => pressed('text')} />
      <input data-testid="field" onKeyDown={() => pressed('field')} />
    </div>
  )
}

let now = 0
/** A key at a moment of the page's own clock; whether the page let it through. */
function key(target: HTMLElement, at: number, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(event, 'timeStamp', { value: at })
  fireEvent(target, event)
  const isHeard = pressed.mock.calls.length > 0
  expect(event.defaultPrevented).toBe(!isHeard)
  pressed.mockClear()
  return isHeard
}
const outside = (at: number) => {
  const originalEvent = new Event('pointerdown')
  Object.defineProperty(originalEvent, 'timeStamp', { value: at })
  return new CustomEvent('outside', { detail: { originalEvent } })
}

beforeEach(() => {
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
  pressed.mockClear()
})

/** One event of a press at a moment of the page's own clock; whether the page let it through. */
const press = (target: HTMLElement, type: string, at: number, detail = 1) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail })
  Object.defineProperty(event, 'timeStamp', { value: at })
  fireEvent(target, event)
  return !event.defaultPrevented
}

describe('a box that stays in the page while it leaves the screen', () => {
  function Box({ state }: { state: string }) {
    const quiet = useQuietStart(true)
    return (
      <div className={quiet.className} data-state={state} onKeyDownCapture={quiet.onKeyDownCapture}>
        <QuietStart onAppear={quiet.open} />
        <button onKeyDown={() => pressed()}>так</button>
      </div>
    )
  }

  it('starts quiet again when it is opened again on its way out', async () => {
    const view = render(<Box state="open" />)
    const button = screen.getByRole('button')
    // The time counts from the frame that shows the box.
    await new Promise((shown) => requestAnimationFrame(shown))
    now += 5_000
    await act(async () => view.rerender(<Box state="closed" />))
    now += 100
    expect(key(button, now, { key: 'Enter' })).toBe(true)
    await act(async () => view.rerender(<Box state="open" />))
    expect(key(button, now + QUIET_MS - 1, { key: 'Enter' })).toBe(false)
    press(button, 'pointerdown', now + QUIET_MS - 1)
    expect(press(button, 'click', now + QUIET_MS)).toBe(false)
    expect(key(button, now + QUIET_MS, { key: 'Enter' })).toBe(true)
  })

  it('a dialog that is no question has no box to watch, and still tells that it appeared', () => {
    const onAppear = vi.fn()
    render(<QuietStart onAppear={onAppear} />)
    expect(onAppear).toHaveBeenCalledTimes(1)
  })

  it('is watched no longer than it is in the page', async () => {
    const stop = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const view = render(<Box state="open" />)
    stop.mockClear()
    view.unmount()
    expect(stop).toHaveBeenCalled()
  })
})

describe('a panel beside a list', () => {
  const open = () => {
    function Page() {
      const quiet = useQuietStart(true, true)
      return (
        <>
          <button>рядок</button>
          <div className={quiet.className}>
            <QuietStart onAppear={quiet.open} />
            <button>так</button>
          </div>
        </>
      )
    }
    render(<Page />)
    return {
      row: screen.getByRole('button', { name: 'рядок' }),
      answer: screen.getByRole('button', { name: 'так' }),
    }
  }

  it('refuses an early press inside it, however late it is lifted', () => {
    const { answer } = open()
    expect(press(answer, 'mousedown', now)).toBe(false)
    press(answer, 'pointerdown', now + QUIET_MS - 1)
    expect(press(answer, 'mousedown', now + QUIET_MS)).toBe(false)
    expect(press(answer, 'click', now + QUIET_MS)).toBe(false)
  })

  it('leaves the list to every press, and is still quiet after one', () => {
    const { row, answer } = open()
    for (const type of ['pointerdown', 'mousedown', 'click'])
      expect(press(row, type, now + 100)).toBe(true)
    press(answer, 'pointerdown', now + 200)
    expect(press(answer, 'click', now + QUIET_MS)).toBe(false)
  })
})

describe('a question about money keeps its first moments to itself', () => {
  const open = (isQuiet = true) => {
    render(<Question isQuiet={isQuiet} />)
    api.open()
    return {
      button: screen.getByRole('button'),
      area: screen.getByTestId('area'),
      field: screen.getByTestId('field'),
    }
  }

  it('hears no Enter and no Space on a button until the time is over', () => {
    const { button } = open()
    for (const press of [{ key: 'Enter' }, { key: ' ' }]) {
      expect(key(button, now, press)).toBe(false)
      expect(key(button, now + QUIET_MS - 1, press)).toBe(false)
      expect(key(button, now + QUIET_MS, press)).toBe(true)
    }
  })

  it('never hears a held key', () => {
    const { button } = open()
    expect(key(button, now + 5_000, { key: 'Enter', repeat: true })).toBe(false)
    expect(key(button, now + 5_000, { key: ' ', repeat: true })).toBe(false)
  })

  it('leaves typing alone from the first moment, but no Enter that sends a form', () => {
    const { button, area, field } = open()
    expect(key(area, now, { key: 'Enter' })).toBe(true)
    expect(key(area, now, { key: ' ' })).toBe(true)
    expect(key(field, now, { key: ' ' })).toBe(true)
    expect(key(field, now, { key: '7' })).toBe(true)
    expect(key(button, now, { key: 'Tab' })).toBe(true)
    expect(key(field, now, { key: 'Enter' })).toBe(false)
  })

  it('a press outside counts from its beginning', () => {
    open()
    expect(api.isTooEarly(outside(now))).toBe(true)
    expect(api.isTooEarly(outside(now + QUIET_MS - 1))).toBe(true)
    expect(api.isTooEarly(outside(now + QUIET_MS))).toBe(false)
  })

  it('an early press, inside or outside, leaves the focus where it is', () => {
    const { button } = open()
    for (const target of [button, document.body]) {
      expect(press(target, 'mousedown', now)).toBe(false)
      expect(press(target, 'mousedown', now + QUIET_MS - 1)).toBe(false)
      expect(press(target, 'mousedown', now + QUIET_MS)).toBe(true)
    }
  })

  it('an early press is not told to a field that takes the focus itself', () => {
    const { field } = open()
    const heard = vi.fn()
    field.addEventListener('mousedown', heard)
    press(field, 'mousedown', now + QUIET_MS - 1)
    expect(heard).not.toHaveBeenCalled()
    press(field, 'mousedown', now + QUIET_MS)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('a finger that came down early presses nothing, however long it stays', () => {
    const { button } = open()
    const clicked = vi.fn()
    button.addEventListener('click', clicked)
    // Nothing on the way to the button may hide the press.
    screen.getByTestId('box').addEventListener('pointerdown', (e) => e.stopPropagation(), true)
    expect(press(button, 'pointerdown', now + QUIET_MS - 1)).toBe(true)
    expect(press(button, 'mousedown', now + QUIET_MS)).toBe(false)
    expect(press(button, 'click', now + QUIET_MS)).toBe(false)
    // A quick one that a busy page hears late: its own time is still early.
    expect(press(button, 'click', now + QUIET_MS - 1)).toBe(false)
    expect(clicked).not.toHaveBeenCalled()
    // A key on the same button is another press.
    expect(press(button, 'click', now + QUIET_MS, 0)).toBe(true)
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it.each([[['mousedown', 'mouseup', 'click']], [['click']]])(
    'a later press that nobody saw start counts: %s',
    (parts) => {
      const { button } = open()
      press(button, 'pointerdown', now)
      press(button, 'pointerup', now)
      expect(press(button, 'click', now + 99)).toBe(false)
      for (const type of parts) expect(press(button, type, now + QUIET_MS)).toBe(true)
    },
  )

  it('the first later press ends it', () => {
    const { button } = open()
    press(button, 'pointerdown', now)
    expect(press(button, 'pointerdown', now + QUIET_MS)).toBe(true)
    expect(press(button, 'mousedown', now + QUIET_MS)).toBe(true)
    expect(press(button, 'click', now + QUIET_MS)).toBe(true)
    // Nothing listens any more.
    expect(press(button, 'mousedown', now)).toBe(true)
  })

  it.each([
    ['still leaves the screen', (box: HTMLElement) => box.setAttribute('data-state', 'closed')],
    ['is gone', (box: HTMLElement) => box.parentElement?.remove()],
  ])('a box closed early that %s takes no press from the page', (_name, close) => {
    open()
    const page = document.createElement('button')
    document.body.append(page)
    close(screen.getByTestId('box'))
    expect(press(page, 'pointerdown', now + 300)).toBe(true)
    expect(press(page, 'mousedown', now + 300)).toBe(true)
    expect(press(page, 'click', now + 300)).toBe(true)
    page.remove()
  })

  it('a press that began before the box closed reaches nothing', () => {
    open()
    const page = document.createElement('button')
    document.body.append(page)
    press(page, 'pointerdown', now + 90)
    screen.getByTestId('box').setAttribute('data-state', 'closed')
    expect(press(page, 'click', now + 300)).toBe(false)
    page.remove()
  })

  it('ends with the page that asked, however often it asked', () => {
    const { button } = open()
    api.open()
    cleanup()
    document.body.append(button)
    expect(press(button, 'mousedown', now)).toBe(true)
    button.remove()
  })

  it('an ordinary dialog leaves every press to the browser', () => {
    const { button } = open(false)
    press(button, 'pointerdown', now)
    expect(press(button, 'mousedown', now)).toBe(true)
    expect(press(button, 'click', now + QUIET_MS)).toBe(true)
  })

  it('an ordinary dialog over a question leaves every press to the browser too', () => {
    render(
      <>
        <Question isQuiet />
        <Question isQuiet={false} />
      </>,
    )
    api.open()
    const button = screen.getAllByRole('button')[1]!
    press(button, 'pointerdown', now)
    expect(press(button, 'mousedown', now)).toBe(true)
    expect(press(button, 'click', now)).toBe(true)
  })

  it('a question that has no box on the page takes no press from it', () => {
    render(<Question isQuiet />)
    screen.getByTestId('box').classList.remove('quiet-start')
    api.open()
    const button = screen.getByRole('button')
    press(button, 'pointerdown', now)
    expect(press(button, 'mousedown', now)).toBe(true)
  })

  it('takes every press before it was opened at all', () => {
    render(<Question isQuiet />)
    expect(api.isTooEarly(outside(1))).toBe(false)
    expect(key(screen.getByRole('button'), 1, { key: 'Enter' })).toBe(true)
  })

  it('counts from the frame that shows the box, not from the one that built it', () => {
    let show: FrameRequestCallback = () => undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => {
      show = run
      return 1
    })
    open()
    expect(api.isTooEarly(outside(now))).toBe(true)
    const frame = now + 80
    // The styles count from the frame; the page is told of it a little later.
    now = frame + 9
    show(frame)
    expect(api.isTooEarly(outside(frame + QUIET_MS - 1))).toBe(true)
    expect(api.isTooEarly(outside(frame + QUIET_MS))).toBe(false)
  })

  it('starts again with every opening', () => {
    const { button } = open()
    now += 60_000
    expect(key(button, now, { key: 'Enter' })).toBe(true)
    api.open()
    expect(key(button, now, { key: 'Enter' })).toBe(false)
  })

  it('marks its box for the styles, and leaves an ordinary dialog alone', () => {
    const { button } = open(false)
    expect(screen.getByTestId('box')).not.toHaveClass('quiet-start')
    expect(key(button, now, { key: 'Enter' })).toBe(true)
    expect(api.isTooEarly(outside(now))).toBe(false)
  })
  it('the box of a question carries the class the styles read', () => {
    open()
    expect(screen.getByTestId('box')).toHaveClass('quiet-start')
  })
})
