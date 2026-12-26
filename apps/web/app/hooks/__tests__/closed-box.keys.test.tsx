/** Which keys count as the press that closed a dialog. */
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import '../use-quiet-start'

beforeEach(() => {
  vi.spyOn(performance, 'now').mockReturnValue(1000)
  return () => vi.restoreAllMocks()
})

/** Whether the page behind may still act on the key. */
const enter = (target: HTMLElement, repeat = false, key = 'Enter') => {
  const event = createEvent.keyDown(target, { key, repeat })
  Object.defineProperty(event, 'timeStamp', { value: 1000 })
  return fireEvent(target, event)
}
const page = (isOpen: boolean) => (
  <>
    <button>behind</button>
    <textarea aria-label="page" />
    {isOpen ? (
      <div role="dialog">
        <button>answer</button>
        <textarea aria-label="reason" />
      </div>
    ) : null}
  </>
)
const button = (name: string) => screen.getByRole('button', { name })
const field = (name: string) => screen.getByRole('textbox', { name })

it('a held key is still the press that closed the dialog after the focus has moved', async () => {
  const { rerender } = render(page(true))
  enter(button('answer'))
  enter(field('page'), true)
  rerender(page(false))
  await Promise.resolve()
  expect(enter(button('behind'), true)).toBe(false)
})

it('Enter typed in a text is not a press: the next one counts at once', async () => {
  const { rerender } = render(page(true))
  enter(field('reason'))
  rerender(page(false))
  await Promise.resolve()
  expect(enter(button('behind'))).toBe(true)
})

it.each(['Enter', 'a finger'])(
  'another key counts at once after %s closed the dialog',
  async (by) => {
    const { rerender } = render(page(true))
    if (by === 'Enter') enter(button('answer'))
    else fireEvent.pointerDown(button('answer'))
    rerender(page(false))
    await Promise.resolve()
    expect(enter(button('behind'), false, ' ')).toBe(true)
  },
)
