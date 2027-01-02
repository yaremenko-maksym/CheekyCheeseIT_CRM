/**
 * Characterization tests for `ContractDataSection` (legalFullName +
 * registrationAddress) after it moved out of `UserDialog.tsx` verbatim. Pins the
 * ADMIN gate, labels, the onBlur validator and the error-visibility gating through a real
 * TanStack form. "Required for a contract" is a rule of the request (`requests.test.ts`).
 */
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { FormIssuesContext } from '../../form-issues'
import { ContractDataSection } from '../ContractDataSection'

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

function Harness({
  role = 'SENIOR',
  isCreate = true,
  legalFullName = '',
  registrationAddress = '',
}: {
  role?: string
  isCreate?: boolean
  legalFullName?: string
  registrationAddress?: string
}) {
  const form = useForm({ defaultValues: { role, legalFullName, registrationAddress } })
  return (
    <>
      <ContractDataSection form={form} isCreate={isCreate} />
      <form.Subscribe selector={(s) => s.values}>
        {(v) => <output data-testid="values">{JSON.stringify(v)}</output>}
      </form.Subscribe>
      <form.Subscribe selector={(s) => s.isFieldsValid}>
        {(valid) => <output data-testid="valid">{String(valid)}</output>}
      </form.Subscribe>
    </>
  )
}

const legal = () => screen.getByTestId('user-dialog-legal-full-name') as HTMLInputElement
const address = () => screen.getByTestId('user-dialog-registration-address') as HTMLInputElement
const values = () => JSON.parse(screen.getByTestId('values').textContent ?? '{}')

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('ContractDataSection', () => {
  it('renders title, labels, hints and placeholders for a non-ADMIN role', () => {
    render(<Harness />)
    expect(screen.getByText('Дані для контракту')).toBeInTheDocument()
    expect(screen.getByText('Юридичне ПІБ')).toBeInTheDocument()
    expect(screen.getByText('Адреса реєстрації (ФОП)')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Використовується в MSA-контракті замість імені та прізвища. Формат, як у паспорті: прізвище, ім’я, по батькові.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Ця адреса підставляється в текст контракту')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Іваненко Іван Іванович')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('м. Київ, вул. Хрещатик, 1')).toBeInTheDocument()
    expect(legal().getAttribute('autocapitalize')).toBe('words')
    expect(legal().getAttribute('autocomplete')).toBe('off')
  })

  // Owner 2026-12-09 (PR #1611 round 1, SPEC-M-1): a MANAGER signs no contract either.
  it.each([
    ['ADMIN', false],
    ['MANAGER', true],
    ['MANAGER', false],
  ])('renders nothing for the %s role (create %s)', (role, isCreate) => {
    render(<Harness role={role} isCreate={isCreate} />)
    expect(screen.queryByText('Дані для контракту')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-legal-full-name')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-registration-address')).not.toBeInTheDocument()
  })

  it('writes both inputs into the form values', () => {
    render(<Harness />)
    fireEvent.change(legal(), { target: { value: 'Іваненко Іван Іванович' } })
    fireEvent.change(address(), { target: { value: 'м. Київ' } })
    expect(values().legalFullName).toBe('Іваненко Іван Іванович')
    expect(values().registrationAddress).toBe('м. Київ')
  })

  it('flags a too-short legal name only after it is dirty and blurred', async () => {
    render(<Harness />)
    expect(legal().getAttribute('aria-invalid')).toBeNull()
    fireEvent.change(legal(), { target: { value: 'abc' } })
    fireEvent.blur(legal())
    await waitFor(() => expect(legal().getAttribute('aria-invalid')).toBe('true'))
    expect(legal()).toHaveAccessibleDescription(screen.getByRole('alert').textContent ?? '')
  })

  it('accepts a legal name of exactly 5 characters', async () => {
    render(<Harness />)
    fireEvent.change(legal(), { target: { value: 'abcde' } })
    fireEvent.blur(legal())
    await Promise.resolve()
    expect(legal().getAttribute('aria-invalid')).toBeNull()
  })

  it('trims before validating (padding does not make a short name valid)', async () => {
    render(<Harness />)
    fireEvent.change(legal(), { target: { value: '  abc  ' } })
    fireEvent.blur(legal())
    await waitFor(() => expect(legal().getAttribute('aria-invalid')).toBe('true'))
  })

  it('treats whitespace-only as empty on blur (no error)', async () => {
    render(<Harness />)
    fireEvent.change(legal(), { target: { value: '     ' } })
    fireEvent.blur(legal())
    await Promise.resolve()
    expect(legal().getAttribute('aria-invalid')).toBeNull()
  })

  it('does not validate a pristine prefilled short value on blur', async () => {
    render(<Harness legalFullName="abc" />)
    fireEvent.blur(legal())
    await Promise.resolve()
    expect(legal().getAttribute('aria-invalid')).toBeNull()
    expect(screen.getByTestId('valid').textContent).toBe('true')
  })

  it('clearing a dirty invalid legal name removes the error', async () => {
    render(<Harness />)
    fireEvent.change(legal(), { target: { value: 'abc' } })
    fireEvent.blur(legal())
    await waitFor(() => expect(legal().getAttribute('aria-invalid')).toBe('true'))
    fireEvent.change(legal(), { target: { value: '' } })
    fireEvent.blur(legal())
    await waitFor(() => expect(legal().getAttribute('aria-invalid')).toBeNull())
  })

  it('shows the issue the form found, and marks the name required on create only', () => {
    const { unmount } = render(
      <FormIssuesContext.Provider value={{ legalFullName: 'Вкажіть ПІБ' }}>
        <Harness />
      </FormIssuesContext.Provider>,
    )
    expect(screen.getByText('Вкажіть ПІБ')).toBeInTheDocument()
    expect(legal()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Юридичне ПІБ')).toHaveTextContent('Юридичне ПІБ*')
    unmount()
    render(<Harness isCreate={false} />)
    expect(screen.getByText('Юридичне ПІБ')).toHaveTextContent(/^Юридичне ПІБ$/)
  })

  it.each([
    ['legal name', legal, 200],
    ['registration address', address, 500],
  ])('the %s is refused on blur one character over its maximum', async (_n, input, max) => {
    render(<Harness />)
    fireEvent.change(input(), { target: { value: ` ${'а'.repeat(max)} ` } })
    fireEvent.blur(input())
    await Promise.resolve()
    expect(input().getAttribute('aria-invalid')).toBeNull()
    fireEvent.change(input(), { target: { value: 'а'.repeat(max + 1) } })
    fireEvent.blur(input())
    expect(await screen.findByText('Один із текстів задовгий — скоротіть його')).toBeInTheDocument()
    expect(input().getAttribute('aria-invalid')).toBe('true')
  })

  it('a stored address over the maximum is not flagged before it is edited', async () => {
    render(<Harness registrationAddress={'а'.repeat(501)} />)
    fireEvent.blur(address())
    await Promise.resolve()
    expect(address().getAttribute('aria-invalid')).toBeNull()
  })

  it('a short registrationAddress is accepted', async () => {
    render(<Harness />)
    fireEvent.change(address(), { target: { value: 'x' } })
    fireEvent.blur(address())
    await Promise.resolve()
    expect(address().getAttribute('aria-invalid')).toBeNull()
    expect(values().registrationAddress).toBe('x')
  })
})
