import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
      </div>
    </>
  )
}

/** Sends one event of the browser with its own time; true when nothing prevented it. */
function send(type: 'pointerDown' | 'mouseDown' | 'keyDown' | 'click', at: number) {
  const button = screen.getByRole('button', { name: 'Go' })
  const event = createEvent[type](button, { key: 'Enter' })
  Object.defineProperty(event, 'timeStamp', { value: at })
  return fireEvent(button, event)
}

const MOVED = 1000
const EARLY = MOVED + QUIET_MS - 1
const LATE = MOVED + QUIET_MS

function moved() {
  render(<List />)
  vi.spyOn(performance, 'now').mockReturnValue(MOVED)
  fireEvent.click(screen.getByRole('button', { name: 'Move' }))
}

afterEach(() => {
  vi.restoreAllMocks()
  answer.mockReset()
})

describe('useQuietList', () => {
  it('takes every press until something moves', () => {
    render(<List />)
    expect(send('mouseDown', 1)).toBe(true)
    send('click', 1)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('an early press does nothing and moves no focus; one after it works', () => {
    moved()
    send('pointerDown', EARLY)
    expect(send('mouseDown', EARLY)).toBe(false)
    expect(send('click', EARLY)).toBe(false)
    expect(answer).not.toHaveBeenCalled()
    send('pointerDown', LATE)
    expect(send('mouseDown', LATE)).toBe(true)
    expect(send('click', LATE)).toBe(true)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('a press that came down early and is lifted late does nothing', () => {
    moved()
    send('pointerDown', EARLY)
    expect(send('mouseDown', LATE)).toBe(false)
    send('click', LATE)
    expect(answer).not.toHaveBeenCalled()
    // The next one is judged by itself.
    send('click', LATE)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('a press without a pointer is judged by its own time', () => {
    moved()
    expect(send('mouseDown', EARLY)).toBe(false)
    send('click', EARLY)
    expect(answer).not.toHaveBeenCalled()
  })

  it('a key is judged as a press is', () => {
    moved()
    send('keyDown', EARLY)
    send('click', LATE)
    expect(answer).not.toHaveBeenCalled()
    // A finger that slid off the button leaves no press behind for the key after it.
    send('pointerDown', EARLY)
    send('keyDown', LATE)
    send('click', LATE)
    expect(answer).toHaveBeenCalledTimes(1)
  })
})
