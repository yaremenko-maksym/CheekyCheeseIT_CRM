import { useRef, useState, type RefObject } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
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

/** The page is another element, or none, whenever the test says so. */
function Outer({ page }: { page: RefObject<HTMLElement | null> }) {
  useFocusRescue(page)
  return null
}
const element = (html: string) => {
  const host = document.createElement('div')
  host.tabIndex = -1
  host.innerHTML = html
  document.body.append(host)
  return host
}

describe('useFocusRescue', () => {
  it('the page keeps its place: the focus scrolls nothing', () => {
    render(<Host />)
    const focus = vi.spyOn(screen.getByTestId('page'), 'focus')
    act(() => button('Go').focus())
    fireEvent.click(button('Go'))
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  })

  it('a screen with no page yet, or no page any more, is left alone', () => {
    const errors = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener('error', errors)
    const page: RefObject<HTMLElement | null> = { current: null }
    const host = element('<button type="button">In</button>')
    const { rerender } = render(<Outer page={page} />)
    act(() => button('In').focus())
    page.current = host
    act(() => button('In').blur())
    act(() => button('In').focus())
    button('In').remove()
    page.current = null
    rerender(<Outer page={page} />)
    expect(document.body).toHaveFocus()
    expect(errors).not.toHaveBeenCalled()
    window.removeEventListener('error', errors)
    host.remove()
  })

  it('follows another page, and nothing after it is gone', () => {
    const first = element('')
    const second = element('<button type="button">In</button>')
    const added = vi.spyOn(document, 'addEventListener')
    const removed = vi.spyOn(document, 'removeEventListener')
    const { rerender, unmount } = render(<Outer page={{ current: first }} />)
    const page = { current: second }
    rerender(<Outer page={page} />)
    act(() => button('In').focus())
    button('In').remove()
    rerender(<Outer page={page} />)
    expect(second).toHaveFocus()
    unmount()
    const mine = (calls: unknown[][]) =>
      calls.filter(([type]) => type === 'focusin').map(([, note]) => note)
    expect(mine(added.mock.calls)).toHaveLength(2)
    expect(mine(removed.mock.calls)).toEqual(mine(added.mock.calls))
    first.remove()
    second.remove()
  })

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
