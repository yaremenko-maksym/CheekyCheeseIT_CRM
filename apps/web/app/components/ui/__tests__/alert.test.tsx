import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { AlertTitle } from '../alert'

it('the title stands apart from the reason under it', () => {
  render(<AlertTitle>Title</AlertTitle>)
  expect(screen.getByText('Title')).toHaveClass('mb-2', 'font-semibold')
})
