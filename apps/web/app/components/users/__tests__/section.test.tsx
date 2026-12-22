import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Field, Section } from '../section'

describe('Section', () => {
  it('names its group; a hidden title stays for screen readers', () => {
    const { rerender } = render(<Section title="Особа">x</Section>)
    expect(screen.getByRole('region', { name: 'Особа' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Особа' })).not.toHaveClass('sr-only')
    rerender(
      <Section title="Особа" hideTitle>
        x
      </Section>,
    )
    expect(screen.getByRole('heading', { name: 'Особа' })).toHaveClass('sr-only')
  })
})

describe('Field', () => {
  const field = (props: { hint?: string; error?: string; required?: boolean }) => (
    <Field label="Телефон" {...props}>
      {(control) => <input {...control} />}
    </Field>
  )

  it('ties the hint to the control, and the error in its place', () => {
    const { rerender } = render(field({ hint: 'З кодом країни' }))
    const input = screen.getByRole('textbox', { name: 'Телефон' })
    expect(input).toHaveAccessibleDescription('З кодом країни')
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(screen.getByText('З кодом країни')).not.toHaveClass('invisible')
    rerender(field({ hint: 'З кодом країни', error: 'Неправильний номер' }))
    expect(input).toHaveAccessibleDescription('Неправильний номер')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    // The hint keeps its room, so nothing moves.
    expect(screen.getByText('З кодом країни')).toHaveClass('invisible')
    expect(screen.getByText('З кодом країни')).not.toHaveAttribute('id')
  })

  it('without a hint and an error there is nothing to describe it by', () => {
    render(field({}))
    expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByText('*')).toBeNull()
  })

  it('a required field has a mark', () => {
    render(field({ required: true }))
    expect(screen.getByText('*')).toBeInTheDocument()
  })
})
