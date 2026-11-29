import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StickyActionBar } from '../sticky-action-bar'

class FakeVisualViewport extends EventTarget {
  height = 812
  offsetTop = 0
}
const originalVV = Object.getOwnPropertyDescriptor(window, 'visualViewport')
let vv: FakeVisualViewport

beforeEach(() => {
  vv = new FakeVisualViewport()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 812 })
})
afterEach(() => {
  if (originalVV) Object.defineProperty(window, 'visualViewport', originalVV)
  else Reflect.deleteProperty(window, 'visualViewport')
})

describe('StickyActionBar', () => {
  it('names the primary by its current label and stacks every label in one cell', () => {
    const { rerender } = render(<StickyActionBar label="Save" pendingLabel="Saving" />)
    const button = screen.getByRole('button', { name: 'Save' })
    // One grid cell: both labels occupy the same row and column, so the wider sets the width;
    // the inactive one is invisible but still takes its space.
    for (const text of ['Save', 'Saving']) {
      expect(button).toContainElement(screen.getByText(text))
      expect(screen.getByText(text).className).toContain('[grid-area:1/1]')
    }
    expect(screen.getByText('Saving').className).toContain('invisible')

    rerender(<StickyActionBar label="Save" pendingLabel="Saving" pending />)
    expect(screen.getByRole('button', { name: 'Saving' })).toBe(button)
    expect(screen.getByText('Save').className).toContain('invisible')
    expect(screen.getByText('Saving').className).not.toContain('invisible')
  })

  it('in flight: aria-disabled, never disabled, and a tap does nothing', () => {
    const onPress = vi.fn()
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault())
    render(
      <form onSubmit={onSubmit}>
        <StickyActionBar label="Save" pending onPress={onPress} type="submit" />
      </form>,
    )
    const button = screen.getByRole('button', { name: 'Save' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    fireEvent.click(button)
    expect(onPress).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('idle: enabled and a tap runs onPress', () => {
    const onPress = vi.fn()
    render(<StickyActionBar label="Add" onPress={onPress} />)
    const button = screen.getByRole('button', { name: 'Add' })
    expect(button).not.toHaveAttribute('aria-disabled')
    fireEvent.click(button)
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('rides on the keyboard: bottom offset equals the keyboard inset', () => {
    vv.height = 520
    render(<StickyActionBar label="Save" />)
    const bar = screen.getByTestId('sticky-action-bar')
    expect(bar.style.bottom).toBe('292px')
  })
})
