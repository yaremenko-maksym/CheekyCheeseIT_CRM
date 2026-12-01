import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FormField } from '../form-field'
import { Input } from '../input'

describe('FormField', () => {
  it('FormField links label, hint and error', () => {
    render(
      <FormField label="Email" hint="Invite goes here" error="Enter a full address" required>
        <Input />
      </FormField>,
    )
    const input = screen.getByLabelText('Email')
    const hint = screen.getByText('Invite goes here')
    const error = screen.getByText('Enter a full address')
    const describedBy = input.getAttribute('aria-describedby')?.split(' ') ?? []
    expect(describedBy).toContain(hint.id)
    expect(describedBy).toContain(error.id)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-required', 'true')
  })

  it('without an error the control is not invalid and only the hint describes it', () => {
    render(
      <FormField label="Phone" hint="For the team">
        <Input />
      </FormField>,
    )
    const input = screen.getByLabelText('Phone')
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).not.toHaveAttribute('aria-required')
    expect(input.getAttribute('aria-describedby')).toBe(screen.getByText('For the team').id)
  })

  it('without hint and error the control has no aria-describedby', () => {
    render(
      <FormField label="Name">
        <Input />
      </FormField>,
    )
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-describedby')
  })

  it("keeps the child's own id and aria-describedby", () => {
    render(
      <FormField label="Name" hint="Shown on invoices">
        <Input id="own-id" aria-describedby="external" />
      </FormField>,
    )
    const input = screen.getByLabelText('Name')
    expect(input.id).toBe('own-id')
    expect(input.getAttribute('aria-describedby')?.split(' ')).toEqual([
      'external',
      screen.getByText('Shown on invoices').id,
    ])
  })

  it('input text is 16 px at every width under a coarse pointer (no iOS zoom)', () => {
    render(
      <FormField label="Name">
        <Input />
      </FormField>,
    )
    const cls = screen.getByLabelText('Name').className.split(' ')
    // Input's own `md:text-sm` would drop a tablet to 14 px; FormField overrides it.
    expect(cls).toContain('text-base')
    expect(cls).toContain('md:text-base')
    expect(cls).not.toContain('md:text-sm')
    // 14 px only for a fine pointer on desktop.
    expect(cls).toContain('lg:pointer-fine:text-sm')
    // The v2 outline token (>= 3:1, SC 1.4.11) replaces Input's own decorative border colour.
    expect(cls).toContain('border-input-border')
    expect(cls).not.toContain('border-border')
    // Focus, error and disabled states (primitives-v2 §4): yellow border + 3 px soft ring, a red
    // ring, a dashed outline. jsdom has no CSS, so the check is the variant class.
    expect(cls).toEqual(
      expect.arrayContaining([
        'focus-visible:border-ring',
        'focus-visible:ring-[3px]',
        'aria-invalid:border-destructive',
        'aria-invalid:ring-destructive/25',
        'disabled:border-dashed',
      ]),
    )
  })

  it('hint and error sit after the control, so neither moves the input box', () => {
    render(
      <FormField label="Email" hint="Hint" error="Error">
        <Input />
      </FormField>,
    )
    const input = screen.getByLabelText('Email')
    for (const text of ['Hint', 'Error']) {
      const node = screen.getByText(text)
      expect(input.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('a one-line error does not move the next field (OD-4): the error slot is reserved', () => {
    const fields = (error?: string) => (
      <>
        <FormField label="Email" {...(error ? { error } : {})}>
          <Input />
        </FormField>
        <FormField label="Phone">
          <Input />
        </FormField>
      </>
    )
    const { rerender } = render(fields())
    const slot = screen.getAllByTestId('form-field-message-slot')[0] as HTMLElement
    // jsdom has no layout: the reservation is the slot's one-line min height per pointer class.
    const reserved = slot.className
    expect(reserved.split(' ')).toEqual(
      expect.arrayContaining(['min-h-[18px]', 'lg:pointer-fine:min-h-4']),
    )
    expect(slot).toBeEmptyDOMElement()

    rerender(fields('Enter a full address'))
    // Same node, same reserved height: the error fills the slot instead of inserting a line.
    expect(screen.getAllByTestId('form-field-message-slot')[0]).toBe(slot)
    expect(slot.className).toBe(reserved)
    expect(slot).toContainElement(screen.getByText('Enter a full address'))
    expect(screen.getByLabelText('Phone')).not.toHaveAttribute('aria-describedby')
  })

  it("keeps the child's own aria-invalid and aria-required when FormField sets none", () => {
    render(
      <FormField label="Name">
        <Input aria-invalid aria-required />
      </FormField>,
    )
    const input = screen.getByLabelText('Name')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-required', 'true')
  })
  it('hint and error share one reserved line: the error replaces the hint (OD-4, F1)', () => {
    const field = (error?: string) => (
      <FormField label="Email" hint="Invite goes here" {...(error ? { error } : {})}>
        <Input />
      </FormField>
    )
    const { rerender } = render(field())
    const slot = screen.getByTestId('form-field-message-slot')
    const reserved = slot.className
    expect(reserved.split(' ')).toEqual(
      expect.arrayContaining(['min-h-[18px]', 'leading-[18px]', 'lg:pointer-fine:min-h-4']),
    )
    // The hint lives inside the slot: there is no separate hint line.
    expect(slot).toContainElement(screen.getByText('Invite goes here'))
    // A shown hint is muted ink; only the error is destructive.
    expect(screen.getByText('Invite goes here').className.split(' ')).toContain(
      'text-muted-foreground',
    )

    rerender(field('Enter a full address'))
    // Same node, same classes: the field height does not change.
    expect(screen.getByTestId('form-field-message-slot')).toBe(slot)
    expect(slot.className).toBe(reserved)
    expect(slot).toHaveTextContent('Enter a full address')
    // The error is announced: aria-describedby points at the error inside the slot.
    const input = screen.getByLabelText('Email')
    const error = screen.getByText('Enter a full address')
    expect(slot).toContainElement(error)
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(error.id)
    // The hint stays in the description as a visually hidden copy, still inside the one slot.
    const hint = screen.getByText('Invite goes here')
    expect(slot).toContainElement(hint)
    expect(hint.className.split(' ')).toContain('sr-only')
    // The actionable message is read first: error, then hint (CR L1).
    expect(input.getAttribute('aria-describedby')?.split(' ')).toEqual([error.id, hint.id])
  })

  it('optional marks the label with a muted localized suffix (F3)', () => {
    render(
      <I18nProvider i18n={i18n}>
        <FormField label="Телефон" optional>
          <Input />
        </FormField>
      </I18nProvider>,
    )
    const input = screen.getByLabelText('Телефон (необов’язково)')
    expect(input).not.toHaveAttribute('aria-required')
    const suffix = screen.getByText('(необов’язково)')
    expect(suffix.tagName).toBe('SPAN')
    expect(suffix.className.split(' ')).toContain('font-normal')
    expect(screen.getByText('Телефон', { exact: false }).className.split(' ')).toContain(
      'font-medium',
    )
  })

  it('without optional the label has no suffix', () => {
    render(
      <FormField label="Телефон">
        <Input />
      </FormField>,
    )
    expect(screen.queryByText('(необов’язково)')).toBeNull()
    expect(screen.getByLabelText('Телефон')).toBeInTheDocument()
  })

  it('the error row fits the slot under both pointers, so the field never grows (CR M1)', () => {
    render(
      <FormField label="Email" hint="Hint" error="Error">
        <Input />
      </FormField>,
    )
    const slot = screen.getByTestId('form-field-message-slot').className.split(' ')
    // Coarse: 18 px line; fine: 16 px line.
    expect(slot).toEqual(
      expect.arrayContaining([
        'min-h-[18px]',
        'leading-[18px]',
        'lg:pointer-fine:min-h-4',
        'lg:pointer-fine:leading-4',
      ]),
    )
    // The 16 px icon: 1 + 16 = 17 fits 18 under a coarse pointer; the offset is dropped on a fine
    // pointer, where 1 + 16 would overflow the 16 px line by 1 px.
    const icon = screen.getByTestId('form-field-error-icon').getAttribute('class')?.split(' ')
    expect(icon).toEqual(expect.arrayContaining(['size-4', 'mt-px', 'lg:pointer-fine:mt-0']))
  })
})
