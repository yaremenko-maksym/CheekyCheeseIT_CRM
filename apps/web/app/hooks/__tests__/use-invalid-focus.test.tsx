import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { useInvalidFocus } from '../use-invalid-focus'

function Form({ answered }: { answered: number }) {
  const box = useInvalidFocus<HTMLFormElement>(answered)
  return (
    <form ref={box}>
      <input aria-label="Назва" aria-invalid="true" />
    </form>
  )
}

it('the wrong field gets the focus after an answered submit, not before one', () => {
  const { rerender } = render(<Form answered={0} />)
  expect(document.body).toHaveFocus()
  rerender(<Form answered={1} />)
  expect(screen.getByLabelText('Назва')).toHaveFocus()
})
