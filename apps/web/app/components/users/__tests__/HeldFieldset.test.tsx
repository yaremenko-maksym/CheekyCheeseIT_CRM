// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { HeldFieldset } from '../HeldFieldset'

const press = vi.fn()
const key = vi.fn()
const pointer = vi.fn()
const fields = (held: boolean, disabled?: boolean) => (
  <div onKeyDown={key} onPointerDown={pointer}>
    <HeldFieldset held={held} className="space-y-6" {...(disabled !== undefined && { disabled })}>
      <input aria-label="Імʼя" defaultValue="Олег" />
      <button type="button" onClick={press}>
        Роль
      </button>
    </HeldFieldset>
  </div>
)
const name = () => screen.getByRole('textbox')
const button = () => screen.getByRole('button')
/** `false`: the browser does not put the text in. */
const typeIn = () =>
  name().dispatchEvent(new Event('beforeinput', { bubbles: true, cancelable: true }))

describe('HeldFieldset', () => {
  it('holds every field while the save runs, and the focus stays where it was', () => {
    vi.clearAllMocks()
    const { rerender } = render(fields(false))
    name().focus()
    expect(typeIn()).toBe(true)
    rerender(fields(true))
    expect(screen.getByRole('group')).toHaveAttribute('aria-disabled', 'true')
    expect(name()).toHaveFocus()
    expect(name()).toBeEnabled()
    expect(typeIn()).toBe(false)
    fireEvent.click(button())
    fireEvent.pointerDown(button())
    fireEvent.keyDown(button(), { key: 'ArrowDown' })
    expect(press).not.toHaveBeenCalled()
    expect(pointer).not.toHaveBeenCalled()
    expect(key).not.toHaveBeenCalled()

    rerender(fields(false))
    expect(screen.getByRole('group')).not.toHaveAttribute('aria-disabled')
    expect(typeIn()).toBe(true)
    fireEvent.click(button())
    expect(press).toHaveBeenCalledOnce()
  })

  it.each([
    { key: 'Tab' },
    { key: 'Escape' },
    { key: 'Enter', metaKey: true },
    { key: 'Enter', ctrlKey: true },
  ])('%j still goes to the form', (init) => {
    vi.clearAllMocks()
    render(fields(true))
    fireEvent.keyDown(button(), init)
    expect(key).toHaveBeenCalledOnce()
  })

  // R2-CR-L-2: the browser drags a range by itself, with no `beforeinput`.
  it('a dragged range gives its value to nobody while held, and stands where it was', () => {
    const moved = vi.fn()
    function Share({ held }: { held: boolean }) {
      const [value, setValue] = useState(26)
      return (
        <HeldFieldset held={held}>
          <input
            type="range"
            aria-label="Частка"
            value={value}
            onChange={(e) => {
              moved()
              setValue(Number(e.target.value))
            }}
          />
        </HeldFieldset>
      )
    }
    const { rerender } = render(<Share held />)
    fireEvent.change(screen.getByRole('slider'), { target: { value: '40' } })
    expect(moved).not.toHaveBeenCalled()
    expect(screen.getByRole('slider')).toHaveValue('26')
    rerender(<Share held={false} />)
    fireEvent.change(screen.getByRole('slider'), { target: { value: '40' } })
    expect(moved).toHaveBeenCalledOnce()
    expect(screen.getByRole('slider')).toHaveValue('40')
  })

  it('the caret still moves in a text', () => {
    vi.clearAllMocks()
    render(fields(true))
    expect(fireEvent.keyDown(name(), { key: 'ArrowLeft' })).toBe(true)
    expect(key).toHaveBeenCalledOnce()
  })

  it('what cannot be used yet is disabled', () => {
    render(fields(false, true))
    expect(name()).toBeDisabled()
  })
})
