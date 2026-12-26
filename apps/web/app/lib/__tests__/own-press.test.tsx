import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isOwnPress } from '../own-press'
import { AFTER_RELEASE_MS } from '../press-start'

const run = vi.fn()

type Type = 'pointerDown' | 'pointerUp' | 'mouseDown' | 'mouseUp' | 'click'
function send(type: Type, at: number, target = 'Undo', detail = 1) {
  const element = screen.getByText(target)
  const event = createEvent[type](element, { detail })
  Object.defineProperty(event, 'timeStamp', { value: at })
  fireEvent(element, event)
}

// Every case is far from the press of the one before.
let time = 0
beforeEach(() => {
  time += 100_000
  render(
    <>
      <p>Beside</p>
      <button type="button" onClick={(event) => isOwnPress(event) && run()}>
        <span>Undo</span>
      </button>
    </>,
  )
})
afterEach(() => {
  send('pointerUp', time + 10_000)
  run.mockReset()
})

describe('isOwnPress', () => {
  it('a click alone counts', () => {
    const failed = vi.fn()
    window.addEventListener('error', failed, { once: true })
    send('click', time)
    expect(run).toHaveBeenCalledTimes(1)
    expect(failed).not.toHaveBeenCalled()
  })

  it('so do mouse events without a pointer', () => {
    send('mouseDown', time)
    send('mouseUp', time)
    send('click', time)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a finger that came down beside the button does nothing, lifted late too; the next one works', () => {
    send('pointerDown', time, 'Beside')
    send('pointerUp', time + 900)
    send('mouseDown', time + 901)
    send('click', time + 901)
    expect(run).not.toHaveBeenCalled()
    send('pointerDown', time + 950)
    send('pointerUp', time + 951)
    send('click', time + 952)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('such a finger is forgotten once it was lifted', () => {
    send('pointerDown', time, 'Beside')
    send('pointerUp', time + 900)
    send('click', time + 900 + AFTER_RELEASE_MS)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a key counts wherever the press before it began', () => {
    send('pointerDown', time, 'Beside')
    send('click', time + 1, 'Undo', 0)
    expect(run).toHaveBeenCalledTimes(1)
  })
})
