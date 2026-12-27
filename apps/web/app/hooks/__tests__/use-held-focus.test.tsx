/** A surface takes the focus when the focused element in it goes away. */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useHeldFocus } from '../use-held-focus'

const control = { set: (_rows: string[]): void => undefined }
const set = (rows: string[]) => act(() => control.set(rows))

function Surface() {
  const ref = useRef<HTMLDivElement>(null)
  const held = useHeldFocus(ref)
  const [rows, setRows] = useState(['a', 'b'])
  useEffect(() => {
    control.set = setRows
  }, [])
  if (rows.includes('gone')) return null
  return (
    <>
      <div ref={ref} tabIndex={-1} data-testid="surface" {...held}>
        {rows.map((row) => (
          <button key={row}>{row}</button>
        ))}
        {rows.includes('menu') ? createPortal(<button>outside</button>, document.body) : null}
      </div>
      <button>other</button>
    </>
  )
}
const button = (name: string) => screen.getByRole('button', { name })
const focus = (name: string) => act(() => button(name).focus())

describe('useHeldFocus', () => {
  it('the focused row goes away: the surface has the focus', () => {
    render(<Surface />)
    focus('a')
    set(['b'])
    expect(screen.getByTestId('surface')).toHaveFocus()
  })

  it('another row goes away: the focus stays', () => {
    render(<Surface />)
    focus('b')
    set(['b'])
    expect(button('b')).toHaveFocus()
  })

  it('the focus had left before: it is not taken back', () => {
    render(<Surface />)
    focus('a')
    focus('other')
    set(['b'])
    expect(button('other')).toHaveFocus()
  })

  it('the surface goes away with the focused row: there is nothing to focus', () => {
    render(<Surface />)
    focus('a')
    set(['gone'])
    expect(document.body).toHaveFocus()
  })

  it('a menu drawn elsewhere on the page gives the focus back by itself', () => {
    render(<Surface />)
    set(['a', 'menu'])
    focus('outside')
    set(['a'])
    expect(screen.getByTestId('surface')).not.toHaveFocus()
  })
})
