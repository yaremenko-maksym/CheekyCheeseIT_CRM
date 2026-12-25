import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmCard } from '../ConfirmCard'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))

const card = () =>
  render(
    <ConfirmCard
      open
      title="Питання"
      description="Пояснення"
      safe="Назад"
      act="Так"
      onSafe={vi.fn()}
      onAct={vi.fn()}
      testId="card"
    />,
  )

beforeEach(() => vi.useFakeTimers())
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
