/**
 * Characterization tests for `IdentitySection` (email, personal email, name, role,
 * locale) after it moved out of `UserDialog.tsx` verbatim. SECURITY-SENSITIVE: the
 * role field encodes RBAC — create omits ADMIN (ut-12), self-ADMIN edit locks the
 * role Select (ut-11). Expected values are literals, not derived from the code.
 */
import { render as rtlRender, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { IdentitySection, RoleField } from '../IdentitySection'
import type { Role } from '../../constants'

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

interface HarnessProps {
  isCreate?: boolean
  hrOnly?: boolean
  isSelfAdminEdit?: boolean
  email?: string
  role?: string
  locked?: boolean
}

function Harness({
  isCreate = false,
  hrOnly = false,
  isSelfAdminEdit = false,
  email = 'old@example.com',
  role = 'SENIOR',
  locked = false,
}: HarnessProps) {
  const form = useForm({
    defaultValues: { email, personalEmail: '', displayName: '', role, locale: 'uk' },
  })
  return (
    <>
      <IdentitySection form={form} isCreate={isCreate} locked={locked}>
        <RoleField
          form={form}
          isCreate={isCreate}
          editingUser={isCreate ? null : { id: 'u1', role: role as Role }}
          hrOnly={hrOnly}
          isSelfAdminEdit={isSelfAdminEdit}
          locked={locked}
        />
      </IdentitySection>
      <form.Subscribe selector={(s) => s.values}>
        {(v) => <output data-testid="values">{JSON.stringify(v)}</output>}
      </form.Subscribe>
    </>
  )
}

async function openRoleOptions() {
  const user = userEvent.setup()
  await user.click(screen.getByTestId('user-dialog-role-trigger'))
  const listbox = await screen.findByRole('listbox')
  return { user, listbox }
}

function optionNames(listbox: HTMLElement) {
  return within(listbox)
    .getAllByRole('option')
    .map((o) => o.textContent)
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('RoleField — role options (RBAC)', () => {
  it('create mode omits ADMIN and lists exactly the five create-allowed roles (no retired accountant)', async () => {
    render(<Harness isCreate role="SENIOR" />)
    const { listbox } = await openRoleOptions()
    expect(optionNames(listbox)).toEqual(['Сеньйор', 'Джуніор', 'HR', 'Дроп', 'Менеджер'])
    expect(within(listbox).queryByRole('option', { name: 'Адміністратор' })).toBeNull()
  })

  it('edit mode lists the five roles including ADMIN, never MANAGER (plan PR 2)', async () => {
    render(<Harness role="SENIOR" />)
    const { listbox } = await openRoleOptions()
    expect(optionNames(listbox)).toEqual(['Адміністратор', 'Сеньйор', 'Джуніор', 'HR', 'Дроп'])
  })

  it("edit mode locks a MANAGER's role (plan PR 2)", () => {
    render(<Harness role="MANAGER" />)
    expect(screen.getByTestId('user-dialog-role-trigger')).toBeDisabled()
    expect(screen.getByTestId('user-dialog-role-trigger')).toHaveTextContent('Менеджер')
  })

  it("edit mode explains a MANAGER's locked role with a hint linked to the picker (QA-L-4)", () => {
    render(<Harness role="MANAGER" />)
    const hint = screen.getByText(
      'Роль менеджера задають лише під час створення профілю — змінити її не можна',
    )
    expect(hint.id).not.toBe('')
    expect(screen.getByTestId('user-dialog-role-trigger')).toHaveAttribute(
      'aria-describedby',
      hint.id,
    )
  })

  it('edit mode for a non-MANAGER role renders no manager hint and no aria-describedby (QA-L-4)', () => {
    render(<Harness role="SENIOR" />)
    expect(
      screen.queryByText(
        'Роль менеджера задають лише під час створення профілю — змінити її не можна',
      ),
    ).toBeNull()
    expect(screen.getByTestId('user-dialog-role-trigger')).not.toHaveAttribute('aria-describedby')
  })

  it('selecting an option writes the role into the form', async () => {
    render(<Harness isCreate role="SENIOR" />)
    const { user, listbox } = await openRoleOptions()
    await user.click(within(listbox).getByRole('option', { name: 'Дроп' }))
    await waitFor(() => expect(screen.getByTestId('values').textContent).toContain('"role":"DROP"'))
  })

  it('isSelfAdminEdit disables the role Select and shows the lock hint', () => {
    render(<Harness role="ADMIN" isSelfAdminEdit />)
    expect(screen.getByTestId('user-dialog-role-trigger')).toBeDisabled()
    const hint = screen.getByText('Свою роль змінити не можна')
    expect(screen.getByTestId('user-dialog-role-trigger')).toHaveAttribute(
      'aria-describedby',
      hint.id,
    )
  })

  it('without isSelfAdminEdit the role Select is enabled and shows no lock hint', () => {
    render(<Harness role="SENIOR" />)
    expect(screen.getByTestId('user-dialog-role-trigger')).toBeEnabled()
    expect(screen.queryByText('Свою роль змінити не можна')).toBeNull()
  })

  it('hrOnly renders a fixed SENIOR badge instead of the Select', () => {
    render(<Harness isCreate hrOnly role="SENIOR" />)
    expect(screen.queryByTestId('user-dialog-role-trigger')).toBeNull()
    expect(screen.getByText('(HR може створювати лише сеньйорів)')).toBeInTheDocument()
    expect(screen.getByText('Сеньйор')).toBeInTheDocument()
  })
})

describe('IdentitySection — fields and validation', () => {
  it('renders the section title and field labels (edit: no personal email / locale)', () => {
    render(<Harness />)
    expect(screen.getByText('Основне')).toBeInTheDocument()
    expect(screen.getByText('Email')).toBeInTheDocument()
    expect(screen.getByText('Ім’я та прізвище')).toBeInTheDocument()
    expect(screen.getByText('Роль')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-personal-email')).toBeNull()
    expect(screen.queryByTestId('user-locale-select')).toBeNull()
  })

  it('create mode adds the personal-email field and the locale select', () => {
    render(<Harness isCreate email="" />)
    expect(screen.getByTestId('user-dialog-personal-email')).toBeInTheDocument()
    expect(screen.getByTestId('user-locale-select')).toBeInTheDocument()
    expect(screen.getByText('Мова інтерфейсу')).toBeInTheDocument()
  })

  it('the languages are a named group, and the section title is shown', () => {
    render(<Harness isCreate />)
    expect(screen.getByRole('radiogroup', { name: 'Мова інтерфейсу' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading')[0]).not.toHaveClass('sr-only')
  })

  it('locale select offers Українська and English and writes the value', async () => {
    render(<Harness isCreate email="" />)
    const options = within(screen.getByTestId('user-locale-select')).getAllByRole('radio')
    expect(options.map((o) => o.textContent)).toEqual(['Українська', 'English'])
    fireEvent.click(options[1]!)
    await waitFor(() => expect(screen.getByTestId('values').textContent).toContain('"locale":"en"'))
  })

  it('an edited-then-blurred empty email shows the required error', async () => {
    render(<Harness />)
    const input = screen.getByTestId('user-dialog-email')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(await screen.findByText('Введіть email')).toBeInTheDocument()
    expect(input).toHaveClass('border-destructive')
  })

  it('an edited-then-blurred malformed email shows the format error', async () => {
    render(<Harness />)
    const input = screen.getByTestId('user-dialog-email')
    fireEvent.change(input, { target: { value: 'not-an-email' } })
    fireEvent.blur(input)
    expect(await screen.findByText('Введіть email у форматі name@domain')).toBeInTheDocument()
    expect(input).toHaveClass('border-destructive')
  })

  it('an untouched email blur shows no error', async () => {
    render(<Harness />)
    fireEvent.blur(screen.getByTestId('user-dialog-email'))
    await screen.findByTestId('values')
    expect(screen.getByTestId('user-dialog-email')).not.toHaveClass('border-destructive')
  })

  it('an untouched blur of an empty email leaves no stale error once the user types', async () => {
    // The validator bails while the field is pristine; otherwise this blur would
    // store "required" and it would surface as soon as the field turned dirty.
    render(<Harness email="" />)
    const input = screen.getByTestId('user-dialog-email')
    fireEvent.blur(input)
    fireEvent.change(input, { target: { value: 'ok@example.com' } })
    await screen.findByTestId('values')
    expect(screen.queryByText('Введіть email')).toBeNull()
    expect(input).not.toHaveClass('border-destructive')
  })

  it('the email input is configured for no autofill, correction or spellcheck', () => {
    render(<Harness />)
    const input = screen.getByTestId('user-dialog-email')
    expect(input).toHaveAttribute('type', 'email')
    expect(input).toHaveAttribute('spellcheck', 'false')
    expect(input).toHaveAttribute('autocapitalize', 'off')
    expect(input).toHaveAttribute('autocorrect', 'off')
    expect(input).toHaveAttribute('autocomplete', 'off')
  })

  it('a too-short display name shows the min error after edit + blur', async () => {
    render(<Harness />)
    const input = screen.getByTestId('user-dialog-name')
    fireEvent.change(input, { target: { value: 'А' } })
    fireEvent.blur(input)
    expect(await screen.findByText('Ім’я — мінімум 2 символи')).toBeInTheDocument()
    expect(input).toHaveClass('border-destructive')
  })

  it('a display name is trimmed before the length check', async () => {
    render(<Harness />)
    const input = screen.getByTestId('user-dialog-name')
    fireEvent.change(input, { target: { value: ' А ' } })
    fireEvent.blur(input)
    expect(await screen.findByText('Ім’я — мінімум 2 символи')).toBeInTheDocument()
  })

  it('an untouched blur of the display name leaves no stale error once the user types', async () => {
    render(<Harness />)
    const input = screen.getByTestId('user-dialog-name')
    fireEvent.blur(input)
    fireEvent.change(input, { target: { value: 'Іван Петренко' } })
    await screen.findByTestId('values')
    expect(screen.queryByText('Ім’я — мінімум 2 символи')).toBeNull()
    expect(input).not.toHaveClass('border-destructive')
  })

  it('personal email equal to the work email shows the must-differ error', async () => {
    render(<Harness isCreate email="same@example.com" />)
    const input = screen.getByTestId('user-dialog-personal-email')
    fireEvent.change(input, { target: { value: 'SAME@example.com' } })
    fireEvent.blur(input)
    await waitFor(() => expect(input).toHaveClass('border-destructive'))
  })

  it('an invalid personal email shows an error; a valid distinct one does not', async () => {
    render(<Harness isCreate email="a@example.com" />)
    const input = screen.getByTestId('user-dialog-personal-email')
    fireEvent.change(input, { target: { value: 'not-an-email' } })
    fireEvent.blur(input)
    // type="email" sanitization leaves the raw string; the zod validator flags it
    await waitFor(() => expect(input).toHaveClass('border-destructive'))
    fireEvent.change(input, { target: { value: 'b@example.com' } })
    fireEvent.blur(input)
    await waitFor(() => expect(input).not.toHaveClass('border-destructive'))
  })
})

// M-1: what only the create request carries is read-only once it was sent; the name is not.
describe('IdentitySection of a created user', () => {
  it('email, personal email, role and language can be read, not changed', () => {
    render(<Harness isCreate locked email="daryna@example.com" role="HR" />)
    for (const [label, value] of [
      ['Email', 'daryna@example.com'],
      ['Особистий email (необов’язково)', 'Не вказано'],
      ['Роль', 'HR'],
      ['Мова інтерфейсу', 'Українська'],
    ] as const) {
      const field = screen.getByLabelText(label)
      expect(field).toHaveAttribute('readonly')
      expect(field).toHaveValue(value)
      expect(field).toHaveAttribute('aria-describedby', 'user-form-lock-note')
    }
    expect(screen.getByTestId('user-dialog-name')).not.toHaveAttribute('readonly')
    expect(screen.queryAllByTestId('user-dialog-personal-email')).toHaveLength(1)
  })
})
