import { createEvent, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useDoublePress, useQuestion, useQuestionGuard } from '../use-double-press'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))
afterEach(() => vi.restoreAllMocks())

it('a press is too soon for half a second after the controls changed, also over a render', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
  const { result, rerender } = renderHook(() => useDoublePress())
  expect(result.current.tooSoon()).toBe(false)
  result.current.changed()
  rerender()
  expect(result.current.tooSoon()).toBe(true)
  now.mockReturnValue(10_499)
  expect(result.current.tooSoon()).toBe(true)
  now.mockReturnValue(10_500)
  expect(result.current.tooSoon()).toBe(false)
})

it('a press counts from the moment it was made, however late the page hears it', () => {
  let now = 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { result } = renderHook(() => useDoublePress())
  const seen: boolean[] = []
  const button = document.createElement('button')
  button.addEventListener('click', (e) => {
    // happy-dom does not set `window.event`, which every browser has.
    vi.stubGlobal('event', e)
    seen.push(result.current.tooSoon())
    vi.unstubAllGlobals()
  })
  document.body.append(button)
  result.current.changed()
  now = 10_900
  for (const madeAt of [10_499, 10_500]) {
    const click = createEvent.click(button)
    Object.defineProperty(click, 'timeStamp', { value: madeAt })
    fireEvent(button, click)
  }
  button.remove()
  expect(seen).toEqual([true, false])
})

// The sheet waits on the pressed element for the click; one that never comes spoils the next press.
it.each(['alertdialog', 'button'])(
  'a refused click in a sheet reaches the pressed %s and no handler of the page',
  (role) => {
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const answered = vi.fn()
    const waited = vi.fn()
    function Sheet() {
      return createElement(
        'div',
        useQuestion(true).sheet,
        createElement(
          'div',
          { role: 'alertdialog', onClick: answered },
          createElement('button', { type: 'submit' }),
        ),
      )
    }
    render(createElement(Sheet))
    const pressed = screen.getByRole(role)
    pressed.addEventListener('click', waited)
    now = 10_100
    expect(fireEvent.click(pressed)).toBe(false)
    expect(waited).toHaveBeenCalledOnce()
    expect(answered).not.toHaveBeenCalled()
    now = 10_600
    fireEvent.click(pressed)
    expect(waited).toHaveBeenCalledTimes(2)
    expect(answered).toHaveBeenCalledOnce()
  },
)

it('a refused click beside a sheet closes nothing, and the next way out of it does', () => {
  let now = 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const refused: boolean[] = []
  let question!: ReturnType<typeof useQuestion>
  function Sheet() {
    question = useQuestion(true)
    return createElement('div', question.sheet, createElement('div', { role: 'presentation' }))
  }
  render(createElement(Sheet))
  const backdrop = screen.getByRole('presentation')
  backdrop.addEventListener('click', () => refused.push(question.refused()))
  now = 10_100
  fireEvent.click(backdrop)
  // Escape asks to close it, too, and has no click.
  refused.push(question.refused())
  now = 10_600
  fireEvent.click(backdrop)
  expect(refused).toEqual([true, false, false])
})

it.each([
  ['Enter', false],
  [' ', false],
  ['Tab', true],
])('a held %j on a button of a question goes on to the page: %s', (key, goesOn) => {
  function Question() {
    const { onInteractOutside: _outside, ...guard } = useQuestionGuard(true)
    return createElement('div', guard, createElement('button'))
  }
  render(createElement(Question))
  expect(fireEvent.keyDown(screen.getByRole('button'), { key, repeat: true })).toBe(goesOn)
})

it('the half second starts when the question comes, not when it goes', () => {
  let now = 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { result, rerender } = renderHook(({ open }) => useQuestionGuard(open), {
    initialProps: { open: true },
  })
  const refuses = () => {
    const preventDefault = vi.fn()
    const detail = { originalEvent: { timeStamp: now } as Event }
    result.current.onInteractOutside({ detail, preventDefault } as never)
    return preventDefault.mock.calls.length > 0
  }
  expect(refuses()).toBe(true)
  now = 10_600
  rerender({ open: false })
  expect(refuses()).toBe(false)
  rerender({ open: true })
  expect(refuses()).toBe(true)
})

// A screen reader clicks without a press before it.
it.each([
  ['Tab', (on: Element) => fireEvent.keyDown(on, { key: 'Tab' }), 'keyup'],
  ['a scroll', (on: Element) => fireEvent.pointerDown(on), 'pointercancel'],
  ['a press that ends elsewhere', (on: Element) => fireEvent.pointerDown(on), 'pointerup'],
])('%s in the first half second does not refuse a later click', async (_, start, release) => {
  let now = 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const answered = vi.fn()
  function Question() {
    const { onInteractOutside: _outside, ...guard } = useQuestionGuard(true)
    return createElement('div', guard, createElement('button', { onClick: answered }))
  }
  render(createElement(Question))
  const button = screen.getByRole('button')
  now = 10_100
  start(button)
  // A control may keep the end of a press to itself.
  button.addEventListener(release, (e) => e.stopPropagation())
  fireEvent(button, new Event(release, { bubbles: true }))
  await new Promise((over) => setTimeout(over, 120))
  now = 11_000
  fireEvent.click(button)
  expect(answered).toHaveBeenCalledOnce()
})
