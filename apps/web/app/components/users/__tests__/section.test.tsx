import { i18n } from '@lingui/core'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TECHNICAL_ROLE_LABELS } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { FieldNotesContext } from '../form-issues'
import { Field, FieldNote, Section } from '../section'

describe('FieldNote', () => {
  it('says what was typed: texts as they are, messages in the language of the person', async () => {
    await loadCatalog('uk')
    const roles = [TECHNICAL_ROLE_LABELS.BACKEND_ENGINEER, TECHNICAL_ROLE_LABELS.QA_ENGINEER]
    render(
      <FieldNotesContext value={{ techStack: ['Go {x}', 'Rust'], technicalRoles: roles }}>
        <FieldNote name="techStack" />
        <FieldNote name="technicalRoles" />
      </FieldNotesContext>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('field-note-techStack')).toHaveTextContent('Ваше: Go {x}, Rust')
    expect(screen.getByTestId('field-note-technicalRoles').textContent).toBe(
      `Ваше: ${roles.map((role) => i18n._(role)).join(', ')}`,
    )
  })

  it('says so when the field was left empty', async () => {
    await loadCatalog('uk')
    render(
      <FieldNotesContext value={{ phone: [''] }}>
        <FieldNote name="phone" />
      </FieldNotesContext>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('field-note-phone')).toHaveTextContent('Ваше: Не вказано')
  })
})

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
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('Телефон')).not.toHaveClass('text-destructive')
    rerender(field({ hint: 'З кодом країни', error: 'Неправильний номер' }))
    expect(input).toHaveAccessibleDescription('Неправильний номер')
    expect(screen.getByRole('alert')).toHaveTextContent('Неправильний номер')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Телефон')).toHaveClass('text-destructive')
    // The hint keeps its room, so nothing moves.
    expect(screen.getByText('З кодом країни')).toHaveClass('invisible')
    expect(screen.getByText('З кодом країни')).not.toHaveAttribute('id')
  })

  it('without a hint and an error there is nothing to describe it by', () => {
    render(field({}))
    expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByText('*')).toBeNull()
  })

  it('a field with several controls leaves their names and descriptions to them', () => {
    render(
      <Field label="Ролі" error="Оберіть роль">
        <input aria-label="Перша" aria-describedby="own" />
        <input aria-label="Друга" />
      </Field>,
    )
    expect(screen.getByRole('textbox', { name: 'Перша' })).toHaveAttribute(
      'aria-describedby',
      'own',
    )
    expect(screen.getByRole('textbox', { name: 'Друга' })).not.toHaveAttribute('aria-describedby')
    expect(screen.getByRole('alert')).toHaveTextContent('Оберіть роль')
  })

  it('a required field has a mark', () => {
    render(field({ required: true }))
    expect(screen.getByText('*')).toBeInTheDocument()
  })
})
