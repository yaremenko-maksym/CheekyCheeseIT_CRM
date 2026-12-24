import { useRef, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useFocusRescue } from '../use-focus-rescue'

/** «Go» unmounts on its press; «Other» is outside the page. */
function Host({ round = 1 }: { round?: number }) {
  const page = useRef<HTMLDivElement>(null)
  const [gone, setGone] = useState(false)
  useFocusRescue(page)
  return (
    <>
      <button type="button">Other</button>
      <div ref={page} tabIndex={-1} data-testid="page" data-round={round}>
        {gone ? null : (
          <button type="button" onClick={() => setGone(true)}>
            Go
          </button>
        )}
        <button type="button">Stays</button>
      </div>
    </>
  )
}

const button = (name: string) => screen.getByRole('button', { name })

describe('useFocusRescue', () => {
  it('a control that goes with its press leaves the focus on the page', () => {
    render(<Host />)
    act(() => button('Go').focus())
    fireEvent.click(button('Go'))
    expect(screen.queryByRole('button', { name: 'Go' })).toBeNull()
    expect(screen.getByTestId('page')).toHaveFocus()
  })

  it.each(['Stays', 'Other'])('the focus that moved to «%s» stays there', (name) => {
    render(<Host />)
    act(() => button('Go').focus())
    act(() => button(name).focus())
    fireEvent.click(button('Go'))
    expect(button(name)).toHaveFocus()
  })

  it('takes no focus when the control that went never had it', () => {
    render(<Host />)
    fireEvent.click(button('Go'))
    expect(screen.getByTestId('page')).not.toHaveFocus()
  })

  it('takes the focus once: a later render leaves the page alone', () => {
    const { rerender } = render(<Host />)
    act(() => button('Go').focus())
    fireEvent.click(button('Go'))
    act(() => screen.getByTestId('page').blur())
    rerender(<Host round={2} />)
    expect(screen.getByTestId('page')).toHaveAttribute('data-round', '2')
    expect(screen.getByTestId('page')).not.toHaveFocus()
  })
})
