import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AFTER_RELEASE_MS, pressStart } from '../press-start'

function send(type: string, at: number, repeat = false, key = 'Enter') {
  const button = screen.getByRole('button')
  // A handler that stops the event must not hide the press.
  button.addEventListener(type, (event) => event.stopPropagation(), { once: true })
  const event = type.startsWith('key')
    ? new KeyboardEvent(type, { bubbles: true, repeat, key })
    : new Event(type, { bubbles: true })
  Object.defineProperty(event, 'timeStamp', { value: at })
  fireEvent(button, event)
}
const startAt = (at: number) => pressStart({ timeStamp: at })?.at

let time = 0
beforeEach(() => {
  render(<button type="button">Go</button>)
  // Far from the press of the case before.
  time += 100_000
})

describe('pressStart', () => {
  it('knows none before the first press, also when something is let go', () => {
    expect(pressStart({ timeStamp: time })).toBeNull()
    const failed = vi.fn()
    window.addEventListener('error', failed)
    send('pointerup', time)
    send('keyup', time, false, 'Meta')
    window.removeEventListener('error', failed)
    expect(failed).not.toHaveBeenCalled()
    expect(pressStart({ timeStamp: time })).toBeNull()
  })

  it.each([
    ['pointerdown', 'pointerup'],
    ['pointerdown', 'pointercancel'],
    ['touchstart', 'touchend'],
    ['touchstart', 'touchcancel'],
    ['mousedown', 'mouseup'],
    ['keydown', 'keyup'],
  ])('knows a press from its %s until a moment after its %s', (down, up) => {
    send(down, time)
    expect(pressStart({ timeStamp: time + 90_000 })).toMatchObject({
      at: time,
      target: screen.getByRole('button'),
    })
    send(up, time + 9000)
    expect(startAt(time + 9000 + AFTER_RELEASE_MS - 1)).toBe(time)
    expect(startAt(time + 9000 + AFTER_RELEASE_MS)).toBeUndefined()
  })

  it('the events a browser makes of a touch are the same press; a pointer is a new one', () => {
    send('pointerdown', time)
    send('touchstart', time + 1)
    send('pointerup', time + 700)
    send('mousedown', time + 701)
    expect(startAt(time + 702)).toBe(time)
    send('pointerdown', time + 800)
    expect(startAt(time + 801)).toBe(time + 800)
    send('pointerup', time + 802)
  })

  it.each([
    ['the window loses the focus', window, 'blur'],
    ['the page is hidden', document, 'visibilitychange'],
  ] as const)('forgets a press when %s: its end may never be heard', (_when, target, type) => {
    send('keydown', time)
    fireEvent(target, new Event(type))
    expect(pressStart({ timeStamp: time + 1 })).toBeNull()
  })

  it('Space presses, a key that presses nothing begins no press', () => {
    send('keydown', time, false, ' ')
    expect(startAt(time + 1)).toBe(time)
    send('keyup', time + 2, false, ' ')
    for (const key of ['Control', 'Alt', 'Shift', 'Tab', 'a'])
      send('keydown', time + 600, false, key)
    expect(startAt(time + 9000)).toBeUndefined()
  })

  it('letting go of a key that presses nothing does not bring an old press back', () => {
    send('pointerdown', time)
    send('pointerup', time + 50)
    for (const key of ['Control', 'Alt', 'Shift', 'Tab', 'Meta'])
      send('keyup', time + 1100, false, key)
    expect(startAt(time + 1300)).toBeUndefined()
    send('keydown', time + 1400, false, ' ')
    send('keyup', time + 2000, false, ' ')
    expect(startAt(time + 2300)).toBe(time + 1400)
  })

  it('Cmd let go ends the press of a key whose own end never comes', () => {
    send('keydown', time)
    send('keyup', time + 80, false, 'Meta')
    expect(startAt(time + 80 + AFTER_RELEASE_MS - 1)).toBe(time)
    expect(startAt(time + 80 + AFTER_RELEASE_MS)).toBeUndefined()
  })

  it('a held Enter stays held when another key is let go', () => {
    send('keydown', time)
    for (const key of ['Control', 'Alt', 'Shift', 'Tab']) send('keyup', time + 100, false, key)
    expect(startAt(time + 9000)).toBe(time)
  })

  it('a finger that is down while Cmd is let go is one press until it is lifted', () => {
    send('pointerdown', time)
    send('keyup', time + 100, false, 'Meta')
    send('pointerup', time + 2000)
    expect(startAt(time + 2001)).toBe(time)
  })

  it('a held key came down once; another key is a new press', () => {
    send('keydown', time)
    send('keydown', time + 600, true)
    expect(startAt(time + 601)).toBe(time)
    send('keydown', time + 700)
    expect(startAt(time + 701)).toBe(time + 700)
  })
})
