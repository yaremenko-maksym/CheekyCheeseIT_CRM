/** The press that closed a dialog or a sheet is over with it: its second tap presses nothing behind. */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_MS } from '../use-quiet-start'

const heard = vi.fn()
let now = 0

type Place = { x: number; y: number }
const HERE = { x: 100, y: 200 }

/** An event at the moment of the page's own clock; whether the page let it through. */
function send(target: HTMLElement, event: Event) {
  Object.defineProperty(event, 'timeStamp', { value: now })
  fireEvent(target, event)
  const isHeard = heard.mock.calls.length > 0
  expect(event.defaultPrevented).toBe(!isHeard)
  heard.mockClear()
  return isHeard
}
/** Everything the browser sends for one press, and what of it the page has heard. */
const PARTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const
function press(
  target: HTMLElement,
  { x, y }: Place = HERE,
  parts: readonly (typeof PARTS)[number][] = PARTS,
) {
  return parts.filter((type) => {
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: y }
    return send(
      target,
      type.startsWith('pointer')
        ? new PointerEvent(type, init)
        : new MouseEvent(type, { ...init, detail: 1 }),
    )
  })
}
const key = (target: HTMLElement, name: string, repeat = false) =>
  send(target, new KeyboardEvent('keydown', { key: name, repeat, bubbles: true, cancelable: true }))

const listen = Object.fromEntries(
  ['onPointerDown', 'onMouseDown', 'onPointerUp', 'onMouseUp', 'onClick', 'onKeyDown'].map(
    (name) => [name, () => heard()],
  ),
)

function Page({
  state,
  role = 'dialog',
}: {
  state?: string | undefined
  role?: string | undefined
}) {
  return (
    <div {...listen}>
      <button>behind</button>
      <textarea aria-label="text" />
      {state ? (
        <div role={role} data-state={state}>
          <button>answer</button>
          <div data-radix-popper-content-wrapper="">
            <div role="dialog">
              <button>day</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
const button = (name: string) => screen.getByRole('button', { name })
const text = () => screen.getByRole('textbox')
/** The box is told closed in a microtask, as the observer of the page is. */
const settle = () => Promise.resolve()

function open(role?: string) {
  const view = render(<Page state="open" role={role} />)
  return {
    /** It leaves the page, or plays its way out first. */
    close: async (state?: string) => {
      view.rerender(<Page state={state} role={role} />)
      await settle()
    },
  }
}

beforeEach(() => {
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
  heard.mockClear()
  // The next test starts with a page nobody has pressed.
  fireEvent.keyDown(document.body, { key: 'Shift' })
})

describe.each(['dialog', 'alertdialog'])('after a press closed a %s', (role) => {
  it.each([undefined, 'closed'])(
    'the same place takes no press for a while (%s)',
    async (state) => {
      const { close } = open(role)
      expect(press(button('answer'))).toEqual([...PARTS])
      // The answer of a server comes later; the time counts from the close.
      now += 5_000
      await close(state)
      now += QUIET_MS - 1
      expect(press(button('behind'))).toEqual([])
      now += 1
      expect(press(button('behind'))).toEqual([...PARTS])
    },
  )
})

it('a press that meets the document itself is no trouble', () => {
  const failed = vi.fn((event: ErrorEvent) => event.preventDefault())
  window.addEventListener('error', failed)
  const pressDocument = () => document.dispatchEvent(new PointerEvent('pointerdown'))
  expect(pressDocument).not.toThrow()
  window.removeEventListener('error', failed)
  expect(failed).not.toHaveBeenCalled()
})

it('after a press closed a menu the same place takes no press for a while', async () => {
  const page = (isOpen: boolean) => (
    <div {...listen}>
      <button>behind</button>
      {isOpen ? (
        <div data-radix-popper-content-wrapper="">
          <div role="menu" data-state="open">
            <button>delete</button>
          </div>
        </div>
      ) : null}
    </div>
  )
  const view = render(page(true))
  expect(press(button('delete'))).toEqual([...PARTS])
  view.rerender(page(false))
  await settle()
  expect(press(button('behind'))).toEqual([])
  now += QUIET_MS
  expect(press(button('behind'))).toEqual([...PARTS])
})

it('a press 40 px away is still on the same place, one farther counts at once', async () => {
  const { close } = open()
  press(button('answer'))
  await close()
  expect(press(button('behind'), { x: HERE.x + 24, y: HERE.y - 32 })).toEqual([])
  expect(press(button('behind'), { x: HERE.x + 25, y: HERE.y - 32 })).toEqual([...PARTS])
  // That was the last press now, and it closed nothing.
  expect(press(button('behind'))).toEqual([...PARTS])
})

it('a press of a screen reader has no place and always counts', async () => {
  const { close } = open()
  press(button('answer'), { x: 0, y: 0 })
  await close()
  expect(press(button('behind'), { x: 0, y: 0 })).toEqual([...PARTS])
})

it.each([
  { x: 0, y: 30 },
  { x: 30, y: 0 },
])('the edge of the screen is a place: %o', async (place) => {
  const { close } = open()
  press(button('answer'), place)
  await close()
  expect(press(button('behind'), place)).toEqual([])
})

it('a key and a script click while the second tap is refused', async () => {
  const { close } = open()
  press(button('answer'))
  await close()
  expect(press(button('behind'))).toEqual([])
  expect(send(button('behind'), new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(
    true,
  )
})

it('a box that stays open hears every press, a box closed by Escape leaves the page alone', async () => {
  const { close } = open()
  press(button('answer'))
  expect(press(button('answer'))).toEqual([...PARTS])
  key(button('answer'), 'Escape')
  await close()
  expect(press(button('behind'))).toEqual([...PARTS])
})

it('another change of the page is not the close of the box', async () => {
  const { close } = open()
  press(button('answer'))
  await close('open')
  document.body.append(document.createElement('i'))
  await settle()
  expect(press(button('behind'))).toEqual([...PARTS])
})

it('the second press beside a box that closed presses nothing behind it', async () => {
  const { close } = open()
  expect(press(button('behind'))).toEqual([...PARTS])
  await close()
  expect(press(button('behind'))).toEqual([])
  now += QUIET_MS
  expect(press(button('behind'))).toEqual([...PARTS])
})

it('beside a box that asks before it closes, or a second one, only the top box counts', async () => {
  const page = (states: (string | undefined)[]) => (
    <div {...listen}>
      <button>behind</button>
      {states.map((state, i) => state && <div key={i} role="dialog" data-state={state} />)}
    </div>
  )
  const { rerender } = render(page(['open', undefined]))
  press(button('behind'))
  // It asks: nothing has closed.
  rerender(page(['open', 'open']))
  await settle()
  expect(press(button('behind'))).toEqual([...PARTS])
  rerender(page(['open', 'closed']))
  await settle()
  expect(press(button('behind'))).toEqual([])
  now += QUIET_MS
  // The one on its way out is no box any more: it leaves, and the other still stands.
  press(button('behind'))
  rerender(page(['open', undefined]))
  await settle()
  expect(press(button('behind'))).toEqual([...PARTS])
  rerender(page([undefined, undefined]))
  await settle()
  expect(press(button('behind'))).toEqual([])
})

it('a press on a page that stays in use beside the box, or in a popover, closes nothing', async () => {
  const root = document.createElement('div')
  root.id = 'root'
  document.body.append(root)
  const view = render(<Page state="open" />, { container: root })
  press(button('behind'))
  view.rerender(<Page />)
  await settle()
  expect(press(button('behind'))).toEqual([...PARTS])
  view.unmount()
  root.remove()
  const second = open()
  press(button('day'))
  await second.close()
  expect(press(button('behind'))).toEqual([...PARTS])
})

it('a popover alone is no box that a press beside it closes', async () => {
  const page = (isOpen: boolean) => (
    <div {...listen}>
      <button>behind</button>
      {isOpen ? (
        <div data-radix-popper-content-wrapper="">
          <div role="dialog" />
        </div>
      ) : null}
    </div>
  )
  const { rerender } = render(page(true))
  press(button('behind'))
  rerender(page(false))
  await settle()
  expect(press(button('behind'))).toEqual([...PARTS])
})

describe('a finger that is down while the box closes', () => {
  const UP = PARTS.slice(1)
  it.each(['answer', 'beside'])(
    'presses nothing behind, however long it is held (%s)',
    async (on) => {
      const { close } = open()
      press(on === 'beside' ? button('behind') : button('answer'), HERE, ['pointerdown'])
      await close()
      now += 5_000
      // Another place too: the page may have moved under it.
      expect(press(button('behind'), { x: 300, y: 500 }, UP)).toEqual(['pointerup'])
      // The next press is a new one.
      expect(press(button('behind'), { x: 300, y: 500 })).toEqual([...PARTS])
    },
  )

  it('that closed it has pressed what it closed', async () => {
    const { close } = open()
    expect(press(button('answer'))).toEqual([...PARTS])
    await close()
    now += 200
    // A screen reader sends a click alone.
    expect(press(button('behind'), { x: 300, y: 500 }, ['click'])).toEqual(['click'])
  })

  it('has ended also when the page hides its end', async () => {
    const { close } = open()
    button('answer').addEventListener('pointerup', (event) => event.stopPropagation())
    press(button('answer'), HERE, ['pointerdown', 'mousedown'])
    const up = new PointerEvent('pointerup', { bubbles: true, cancelable: true })
    Object.defineProperty(up, 'timeStamp', { value: now })
    fireEvent(button('answer'), up)
    press(button('answer'), HERE, ['mouseup', 'click'])
    await close()
    now += 200
    expect(press(button('behind'), { x: 300, y: 500 }, ['click'])).toEqual(['click'])
  })

  it('and scrolls the page is no press any more', async () => {
    const { close } = open()
    press(button('answer'), HERE, ['pointerdown'])
    fireEvent.pointerCancel(document.body)
    await close()
    expect(press(button('behind'), HERE, ['click'])).toEqual(['click'])
  })

  it('that came down on the page behind is a press of its own', async () => {
    const { close } = open()
    press(button('answer'), HERE, ['pointerdown'])
    await close()
    now += QUIET_MS
    press(button('behind'), HERE, ['pointerdown'])
    expect(press(button('behind'), HERE, UP)).toEqual([...UP])
  })

  it('leaves the key that clicks behind alone', async () => {
    const { close } = open()
    press(button('answer'), HERE, ['pointerdown'])
    await close()
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    expect(send(button('behind'), click)).toBe(true)
  })
})

/** What a screen reader may send: a press without its start, or a click alone. */
const NO_START = [['mousedown', 'mouseup', 'click'], ['click']] as const

it.each(NO_START.map((parts) => ({ parts })))(
  'a press that nobody saw start counts beside a closed box: $parts',
  async ({ parts }) => {
    const { close } = open()
    press(button('answer'))
    await close()
    expect(press(button('behind'))).toEqual([])
    now += QUIET_MS
    expect(press(button('behind'), HERE, parts)).toEqual([...parts])
  },
)

it('the mark of a refused press is over 100 ms after its release, or when it is called off', async () => {
  const { close } = open()
  press(button('answer'))
  await close()
  expect(press(button('behind'), HERE, ['pointerdown', 'pointerup'])).toEqual([])
  now += 99
  expect(press(button('behind'), HERE, ['click'])).toEqual([])
  now += 1
  expect(press(button('behind'), HERE, ['click'])).toEqual(['click'])
  expect(press(button('behind'), HERE, ['pointerdown'])).toEqual([])
  fireEvent.pointerCancel(button('behind'))
  expect(press(button('behind'), HERE, ['click'])).toEqual(['click'])
})

describe.each(['data-feedback', 'data-sonner-toast'])('a message with a button (%s)', (mark) => {
  /** The styles let a press through a button for the first moments. */
  const show = (isQuiet: boolean) => {
    render(
      <div {...listen}>
        <div {...{ [mark]: '' }}>
          <span>saved</span>
          <button style={isQuiet ? { pointerEvents: 'none' } : undefined}>undo</button>
        </div>
        <p>page</p>
      </div>,
    )
    return button('undo')
  }

  it('a finger that came down early presses nothing, however late it is lifted', () => {
    const undo = show(true)
    expect(press(screen.getByText('saved'), HERE, ['pointerdown'])).toEqual([])
    now += 700
    undo.style.pointerEvents = ''
    expect(press(undo, HERE, ['pointerup', 'mousedown', 'mouseup', 'click'])).toEqual([])
    expect(press(undo)).toEqual([...PARTS])
  })

  it('a press on another place of the page counts at once', () => {
    show(true)
    expect(press(screen.getByText('page'))).toEqual([...PARTS])
  })

  it.each([PARTS, ...NO_START].map((parts) => ({ parts })))(
    'later every press counts: $parts',
    ({ parts }) => {
      const undo = show(true)
      press(screen.getByText('saved'))
      now += QUIET_MS
      undo.style.pointerEvents = ''
      expect(press(undo, HERE, parts)).toEqual([...parts])
    },
  )
})

describe('a key that closed a box', () => {
  it.each(['Enter', ' '])(
    'presses nothing behind while it is held, nor again at once: "%s"',
    async (name) => {
      const { close } = open()
      expect(key(button('answer'), name)).toBe(true)
      await close()
      now += 5_000
      expect(key(button('behind'), name, true)).toBe(false)
      now -= 5_000 - QUIET_MS + 1
      expect(key(button('behind'), name)).toBe(false)
      now += 1
      expect(key(button('behind'), name)).toBe(true)
      expect(key(button('behind'), name, true)).toBe(true)
    },
  )

  it('leaves another key, a text and a press of a finger alone', async () => {
    const { close } = open()
    key(button('answer'), 'Enter')
    await close()
    expect(key(text(), 'Enter')).toBe(true)
    const second = open()
    key(screen.getAllByRole('button', { name: 'answer' })[0]!, 'Enter')
    await second.close()
    expect(press(screen.getAllByRole('button', { name: 'behind' })[0]!, { x: 1, y: 1 })).toEqual([
      ...PARTS,
    ])
  })

  it('while the box is open a held key is its own affair', async () => {
    const { close } = open()
    key(button('answer'), 'Enter')
    expect(key(button('answer'), 'Enter', true)).toBe(true)
    await close()
    expect(key(button('behind'), 'Enter', true)).toBe(false)
  })
})
