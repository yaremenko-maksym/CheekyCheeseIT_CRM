import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmCard } from '../ConfirmCard'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))

const onSafe = vi.fn()
const onAct = vi.fn()
const card = () =>
  render(
    <ConfirmCard
      open
      title="Питання"
      description="Пояснення"
      safe="Назад"
      act="Так"
      onSafe={onSafe}
      onAct={onAct}
      testId="card"
    />,
  )

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => vi.useRealTimers())

it('the answer waits out a double press, and leaves no timer when the question goes', () => {
  const { unmount } = card()
  const answer = screen.getByTestId('card-act')
  expect(answer).toHaveAttribute('aria-disabled', 'true')
  act(() => vi.advanceTimersByTime(499))
  expect(answer).toHaveAttribute('aria-disabled', 'true')
  act(() => vi.advanceTimersByTime(1))
  expect(answer).not.toHaveAttribute('aria-disabled')
  unmount()

  card().unmount()
  // What the dialog itself still had to do.
  act(() => vi.advanceTimersByTime(10))
  expect(vi.getTimerCount()).toBe(0)
})

it('both answers are finger targets and wrap a long label', () => {
  card()
  for (const end of ['safe', 'act']) {
    expect(screen.getByTestId(`card-${end}`)).toHaveClass('min-h-11', 'whitespace-normal')
  }
})

describe.each([
  ['safe', onSafe],
  ['act', onAct],
])('the %s answer', (end, answered) => {
  const later = (ms: number) => act(() => vi.advanceTimersByTime(ms))
  const button = () => screen.getByTestId(`card-${end}`)

  it('takes no press that ends in the first half a second', () => {
    card()
    later(499)
    fireEvent.pointerDown(button())
    fireEvent.click(button())
    expect(answered).not.toHaveBeenCalled()
  })

  it.each(['pointerDown', 'keyDown'] as const)(
    'takes no press that begins in it and ends after it (%s)',
    (begin) => {
      card()
      later(450)
      fireEvent[begin](button(), { key: 'Enter' })
      later(100)
      fireEvent.click(button())
      expect(answered).not.toHaveBeenCalled()
      // The next one is an answer.
      fireEvent[begin](button(), { key: 'Enter' })
      fireEvent.click(button())
      expect(answered).toHaveBeenCalledOnce()
    },
  )

  it.each(['Enter', ' '])('takes no repeat of a held key: %j', (key) => {
    card()
    later(2_000)
    expect(fireEvent.keyDown(button(), { key, repeat: true })).toBe(false)
    expect(fireEvent.keyDown(button(), { key })).toBe(true)
    expect(fireEvent.keyDown(button(), { key: 'Tab', repeat: true })).toBe(true)
  })

  it('takes a click with no press before it, as a screen reader sends it', () => {
    card()
    later(500)
    fireEvent.click(button())
    expect(answered).toHaveBeenCalledOnce()
  })
})
