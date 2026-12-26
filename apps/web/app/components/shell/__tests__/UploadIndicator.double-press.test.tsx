/** One double press is one undo: the message that comes down under the finger does not take the rest. */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))

import { FEEDBACK_TIMING, clearSnackbars, snackbar, undoToast } from '@/lib/undo-toast'
import { UploadIndicator } from '../UploadIndicator'

const ROW = 60
const undone: string[] = []
const NAMES = ['first', 'second', 'third']

/** happy-dom has no layout: every message is 60 px high, and the stack stands on its lower edge. */
function layOut() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const all: Element[] = screen.queryAllByRole('group')
    const below = all.includes(this) ? all.length - 1 - all.indexOf(this) : 0
    return new DOMRect(0, 700 - ROW * (below + 1), 300, ROW)
  })
}

const button = (name: string) => screen.getByRole('button', { name })
const press = (on: Element) => {
  fireEvent.pointerDown(on)
  fireEvent.pointerUp(on)
  fireEvent.click(on)
}
/** The oldest message is the lowest one. */
const show = (names = NAMES) =>
  act(() => {
    for (const name of names)
      undoToast({
        message: { id: `m-${name}`, message: name },
        label: { id: `undo-${name}`, message: `undo ${name}` },
        undo: () => {
          undone.push(name)
          return Promise.resolve()
        },
      })
  })
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeAll(() => loadCatalog('uk'), 60_000)
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'],
  })
  undone.length = 0
  layOut()
  render(
    <I18nTestProvider>
      <button type="button">origin</button>
      <main id="app-content" tabIndex={-1} />
      <UploadIndicator />
    </I18nTestProvider>,
  )
})
afterEach(() => {
  act(() => clearSnackbars())
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([0, 100, 250, 450, 499])(
  'a second press %i ms after the undo does not undo the message that came down',
  (gap) => {
    show()
    pass(1000)
    press(button('undo first'))
    pass(gap)
    press(button('undo second'))
    press(button('undo third'))
    expect(undone).toEqual(['first'])
  },
)

it('half a second after the move a press counts', () => {
  show()
  pass(1000)
  press(button('undo first'))
  pass(500)
  press(button('undo second'))
  expect(undone).toEqual(['first', 'second'])
})

it('a message that did not move takes a press at once', () => {
  show()
  pass(1000)
  press(button('undo third'))
  press(button('undo first'))
  expect(undone).toEqual(['third', 'first'])
})

it('a new message on top moves nothing', () => {
  show(['first'])
  pass(1000)
  show(['second'])
  press(button('undo first'))
  expect(undone).toEqual(['first'])
})

it('a message that leaves by itself moves the others too', () => {
  show(['first'])
  pass(3000)
  show(['second'])
  pass(FEEDBACK_TIMING.undoWindowMs - 3000)
  expect(screen.queryByRole('button', { name: 'undo first' })).not.toBeInTheDocument()
  press(button('undo second'))
  expect(undone).toEqual([])
  pass(500)
  press(button('undo second'))
  expect(undone).toEqual(['second'])
})

it('the action of a plain message waits after a move as well', () => {
  const open = vi.fn()
  show(['first'])
  act(() => snackbar({ message: msg`Збережено`, action: { label: msg`Відкрити`, run: open } }))
  pass(1000)
  press(button('undo first'))
  press(button('Відкрити'))
  expect(open).not.toHaveBeenCalled()
  pass(500)
  press(button('Відкрити'))
  expect(open).toHaveBeenCalledOnce()
})

it('a press that began before the move counts', () => {
  show(['first'])
  pass(3000)
  show(['second'])
  pass(FEEDBACK_TIMING.undoWindowMs - 3050)
  fireEvent.pointerDown(button('undo second'))
  pass(50)
  fireEvent.pointerUp(button('undo second'))
  fireEvent.click(button('undo second'))
  expect(undone).toEqual(['second'])
})

it('a click without a start, as a screen reader makes it, counts at once', () => {
  show()
  pass(1000)
  fireEvent.click(button('undo first'))
  fireEvent.click(button('undo second'))
  expect(undone).toEqual(['first', 'second'])
})

it('Enter: the focus goes back to where it was before the messages, not to another message', () => {
  show()
  pass(1000)
  act(() => button('origin').focus())
  // Tab goes from message to message.
  act(() => button('undo third').focus())
  act(() => button('undo second').focus())
  act(() => button('undo first').focus())
  fireEvent.keyDown(button('undo first'), { key: 'Enter' })
  fireEvent.click(button('undo first'))
  expect(button('origin')).toHaveFocus()
  expect(undone).toEqual(['first'])
})

it('a second Enter on a message that came down, and a held one, undo nothing', () => {
  show()
  pass(1000)
  press(button('undo first'))
  const next = button('undo second')
  fireEvent.keyDown(next, { key: 'Enter' })
  fireEvent.click(next)
  expect(undone).toEqual(['first'])
  pass(1000)
  // The browser makes no click of a held key whose default is prevented.
  expect(fireEvent.keyDown(next, { key: 'Enter', repeat: true })).toBe(false)
})

it('held ⌘Z undoes one thing, a second press the next one', () => {
  show()
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
  expect(fireEvent.keyDown(document.body, { key: 'z', metaKey: true, repeat: true })).toBe(false)
  expect(undone).toEqual(['third'])
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
  expect(undone).toEqual(['third', 'second'])
})
