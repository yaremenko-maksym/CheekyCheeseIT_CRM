import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AFTER_RELEASE_MS } from '@/lib/press-start'
import { QUIET_MS, useQuietList } from '../use-quiet-list'

const answer = vi.fn()

function List() {
  const { hush, guard } = useQuietList()
  return (
    <>
      <button type="button" onClick={hush}>
        Move
      </button>
      <div {...guard}>
        <button type="button" onClick={answer}>
          Go
        </button>
        {createPortal(<button type="button">Form</button>, document.body)}
      </div>
    </>
  )
}

type Type = 'pointerDown' | 'pointerUp' | 'mouseDown' | 'mouseUp' | 'keyDown' | 'keyUp' | 'click'
/** Sends one event of the browser with its own time; true when nothing prevented it. */
function send(type: Type, at: number, name = 'Go') {
  const button = screen.getByRole('button', { name })
  const event = createEvent[type](button, { key: 'Enter' })
  Object.defineProperty(event, 'timeStamp', { value: at })
  return fireEvent(button, event)
}

// The list moves here; every case is far from the press of the one before.
let base = 0
let early = 0
let late = 0

function move() {
  vi.spyOn(performance, 'now').mockReturnValue(base)
  fireEvent.click(screen.getByRole('button', { name: 'Move' }))
}

beforeEach(() => {
  base += 100_000
  early = base + QUIET_MS - 1
  late = base + QUIET_MS
  render(<List />)
})
afterEach(() => {
  send('pointerUp', base + 10_000)
  vi.restoreAllMocks()
  answer.mockReset()
})

describe('useQuietList', () => {
  it('takes every press until something moves', () => {
    send('pointerDown', base)
    expect(send('mouseDown', base)).toBe(true)
    send('click', base)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('an early press does nothing and moves no focus; one after it works', () => {
    move()
    send('pointerDown', early)
    expect(send('mouseDown', early)).toBe(false)
    expect(send('click', late)).toBe(false)
    expect(answer).not.toHaveBeenCalled()
    send('pointerDown', late)
    expect(send('mouseDown', late)).toBe(true)
    expect(send('click', late)).toBe(true)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it.each(['Go', 'Move'])(
    'a press on «%s» that lies there since before the move does nothing, however late it is lifted',
    (name) => {
      send('pointerDown', base - 1, name)
      move()
      send('pointerUp', late + 1000)
      expect(send('mouseDown', late + 1001)).toBe(false)
      expect(send('click', late + 1001)).toBe(false)
      expect(answer).not.toHaveBeenCalled()
    },
  )

  it('a click alone counts, as a screen reader may send it', () => {
    move()
    const failed = vi.fn()
    window.addEventListener('error', failed, { once: true })
    send('click', early)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(failed).not.toHaveBeenCalled()
  })

  it('it counts also after an early press was let go', () => {
    move()
    send('pointerDown', early)
    send('pointerUp', early)
    send('click', early)
    expect(answer).not.toHaveBeenCalled()
    send('click', early + AFTER_RELEASE_MS)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('so it does after a key whose end went to another window', () => {
    send('keyDown', base - 10)
    fireEvent.blur(window)
    move()
    send('click', early)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('mouse events without a pointer are a press: refused early, taken later', () => {
    move()
    expect(send('mouseDown', early)).toBe(false)
    send('mouseUp', early)
    send('click', early)
    expect(answer).not.toHaveBeenCalled()
    const again = early + AFTER_RELEASE_MS
    expect(send('mouseDown', again)).toBe(true)
    send('mouseUp', again)
    send('click', again)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('a key is judged as a press is', () => {
    move()
    send('keyDown', early)
    send('click', late)
    expect(answer).not.toHaveBeenCalled()
    send('keyDown', late)
    send('click', late)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('a form that a row opened elsewhere takes every press', () => {
    move()
    send('pointerDown', early, 'Form')
    expect(send('mouseDown', early, 'Form')).toBe(true)
    expect(send('click', early, 'Form')).toBe(true)
  })
})
