/**
 * Characterization tests for `TechStackSection` after it moved out of
 * `UserDialog.tsx` verbatim. Pins title, label, placeholder, and that the chip
 * field reads from / writes into the form's `techStack` value.
 */
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { FormIssuesContext } from '../../form-issues'
import { TechStackSection } from '../TechStackSection'

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

function Harness({ techStack = [] }: { techStack?: string[] }) {
  const form = useForm({ defaultValues: { techStack } })
  return (
    <>
      <TechStackSection form={form} />
      <form.Subscribe selector={(s) => s.values}>
        {(v) => <output data-testid="values">{JSON.stringify(v)}</output>}
      </form.Subscribe>
    </>
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('TechStackSection', () => {
  it('renders the section title, field label and placeholder', () => {
    render(<Harness />)
    expect(screen.getByText('Професія')).toBeInTheDocument()
    expect(screen.getByText('Технології')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Почніть вводити: React, Node.js')).toBeInTheDocument()
  })

  it('renders prefilled form values as chips', () => {
    render(<Harness techStack={['React', 'Node.js']} />)
    expect(screen.getByText('React')).toBeInTheDocument()
    expect(screen.getByText('Node.js')).toBeInTheDocument()
  })

  it('writes an added tag into the form value', () => {
    render(<Harness />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Zzcustomtech' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    const values = JSON.parse(screen.getByTestId('values').textContent ?? '{}')
    expect(values.techStack).toEqual(['Zzcustomtech'])
  })

  it('names a technology over 50 characters as soon as it is added, until it is removed', async () => {
    render(<Harness techStack={['React']} />)
    const input = screen.getByRole('textbox', { name: 'Технології' })
    const add = (value: string) => {
      fireEvent.change(input, { target: { value } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    add('я'.repeat(50))
    await Promise.resolve()
    expect(input).not.toHaveAttribute('aria-invalid')
    add('ю'.repeat(51))
    const error = await screen.findByText('Один із текстів задовгий — скоротіть його')
    expect(input).toHaveAccessibleDescription(error.textContent ?? '')
    fireEvent.click(screen.getByRole('button', { name: new RegExp('ю{51}') }))
    await waitFor(() => expect(error).not.toBeInTheDocument())
  })
})

describe('TechStackSection — SENIOR gets technical roles instead of the stack', () => {
  const ISSUE = 'Сеньйору потрібна щонайменше одна технічна роль'

  function RoleHarness({ role = 'SENIOR' }: { role?: string }) {
    const form = useForm({
      defaultValues: { role, techStack: [] as string[], technicalRoles: [] as string[] },
    })
    return (
      <FormIssuesContext.Provider value={{ technicalRoles: ISSUE }}>
        <TechStackSection form={form} />
        <button data-testid="to-senior" onClick={() => form.setFieldValue('role', 'SENIOR')} />
        <form.Subscribe selector={(s) => s.values}>
          {(v) => <output data-testid="values">{JSON.stringify(v)}</output>}
        </form.Subscribe>
      </FormIssuesContext.Provider>
    )
  }

  it('switching the role swaps the sections instantly', () => {
    render(<RoleHarness role="JUNIOR" />)
    expect(screen.queryByTestId('roles-section')).toBeNull()
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    expect(screen.queryByText(ISSUE)).toBeNull()
    fireEvent.click(screen.getByTestId('to-senior'))
    expect(screen.getByTestId('roles-section')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('the issue the form found is an alert tied to the trigger; a pick lands in the form', () => {
    render(<RoleHarness />)
    const error = screen.getByText(ISSUE)
    expect(error).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('roles-section-add-trigger')).toHaveAttribute(
      'aria-describedby',
      error.id,
    )
    fireEvent.click(screen.getByTestId('roles-section-add-trigger'))
    fireEvent.click(screen.getByTestId('roles-section-option-QA_ENGINEER'))
    const values = JSON.parse(screen.getByTestId('values').textContent ?? '{}')
    expect(values.technicalRoles).toEqual(['QA_ENGINEER'])
  })
})
