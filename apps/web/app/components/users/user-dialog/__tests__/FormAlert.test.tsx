import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FormAlert } from '../FormAlert'

describe('FormAlert', () => {
  it('a failure is an alert with the focus on it, and no buttons of its own', () => {
    render(<FormAlert testId="a" title="Не вдалося" />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveFocus()
    expect(alert).toHaveAttribute('tabindex', '-1')
    expect(alert).toHaveClass('outline-none')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('a fact is a status', () => {
    render(<FormAlert testId="a" tone="notice" title="Уже створено" />)
    expect(screen.getByRole('status')).toHaveFocus()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an unknown outcome is read out like a failure', () => {
    render(<FormAlert testId="a" tone="unknown" title="Невідомо" />)
    expect(screen.getByRole('alert')).toHaveFocus()
  })

  it('takes the focus once, not on every render', () => {
    const ui = (title: string) => (
      <>
        <FormAlert testId="a" title={title} />
        <input data-testid="field" />
      </>
    )
    const { rerender } = render(ui('Не вдалося'))
    screen.getByTestId('field').focus()
    rerender(ui('Не вдалося знову'))
    expect(screen.getByTestId('field')).toHaveFocus()
  })

  it('its actions are buttons', () => {
    const onClick = vi.fn()
    render(
      <FormAlert
        testId="a"
        title="Не вдалося"
        actions={[{ label: 'Ще раз', onClick, testId: 'b' }]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Ще раз' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
