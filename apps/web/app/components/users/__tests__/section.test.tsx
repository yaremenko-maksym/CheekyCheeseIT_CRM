import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Field } from '../section'

function renderField(props: { error?: string; hint?: string } = {}) {
  render(
    <Field label="Email" {...props}>
      {(control) => <input {...control} />}
    </Field>,
  )
  return screen.getByRole('textbox', { name: 'Email' })
}

describe('Field', () => {
  it('names the control by its label and describes it by nothing when there is no line below', () => {
    expect(renderField()).not.toHaveAttribute('aria-describedby')
    expect(screen.getByText('Email')).not.toHaveClass('text-destructive')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('describes the control by the hint, which is not announced', () => {
    expect(renderField({ hint: 'Work address' })).toHaveAccessibleDescription('Work address')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an error replaces the hint, describes the control and is announced', () => {
    const input = renderField({ hint: 'Work address', error: 'Enter an email' })
    expect(input).toHaveAccessibleDescription('Enter an email')
    expect(screen.getByText('Email')).toHaveClass('text-destructive')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an email')
    expect(screen.queryByText('Work address')).toBeNull()
  })

  it('a field with several controls keeps the ids it was given', () => {
    render(
      <Field label="Roles" error="Pick a role" errorId="roles-error">
        <input aria-label="One" aria-describedby="roles-error" />
        <input aria-label="Two" />
      </Field>,
    )
    expect(screen.getByRole('textbox', { name: 'One' })).toHaveAccessibleDescription('Pick a role')
    expect(screen.getByRole('alert')).toHaveAttribute('id', 'roles-error')
  })
})
