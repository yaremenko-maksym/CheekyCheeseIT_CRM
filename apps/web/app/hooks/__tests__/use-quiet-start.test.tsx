import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_MS, useQuietStart } from '../use-quiet-start'

const pressed = vi.fn()
let api: ReturnType<typeof useQuietStart>
function Question({ isQuiet }: { isQuiet: boolean }) {
  api = useQuietStart(isQuiet)
  return (
    <div data-testid="box" className={api.className} onKeyDownCapture={api.onKeyDownCapture}>
      <button onKeyDown={() => pressed('button')}>так</button>
      <textarea aria-label="text" onKeyDown={() => pressed('text')} />
      <input aria-label="field" onKeyDown={() => pressed('field')} />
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

describe('a question about money keeps its first moments to itself', () => {
  const open = (isQuiet = true) => {
    render(<Question isQuiet={isQuiet} />)
    api.open()
    return {
      button: screen.getByRole('button'),
      area: screen.getByRole('textbox', { name: 'text' }),
      field: screen.getByRole('textbox', { name: 'field' }),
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

  it('takes every press before it was opened at all', () => {
    render(<Question isQuiet />)
    expect(api.isTooEarly(outside(1))).toBe(false)
    expect(key(screen.getByRole('button'), 1, { key: 'Enter' })).toBe(true)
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
