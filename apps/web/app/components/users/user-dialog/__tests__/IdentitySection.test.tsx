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
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { IdentitySection } from '../IdentitySection'
import type { Role } from '../../constants'

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

interface HarnessProps {
  isCreate?: boolean
  locked?: boolean
  accountCreated?: boolean
  isEdit?: boolean
  hasEditingUser?: boolean
  hrOnly?: boolean
  isSelfAdminEdit?: boolean
  originalEmail?: string
  email?: string
  role?: string
  onEmailChangeIntent?: (email: string, next: HTMLElement | null) => void
}

function Harness({
  isCreate = false,
  locked,
  accountCreated,
  isEdit = !isCreate,
  hasEditingUser = isEdit,
  hrOnly = false,
  isSelfAdminEdit = false,
  originalEmail = 'old@example.com',
  email = 'old@example.com',
  role = 'SENIOR',
  onEmailChangeIntent = () => {},
}: HarnessProps) {
  const form = useForm({
    defaultValues: { email, personalEmail: '', displayName: '', role, locale: 'uk' },
  })
  return (
    <>
      <IdentitySection
        form={form}
        isCreate={isCreate}
        locked={locked}
        accountCreated={accountCreated}
        isEdit={isEdit}
        editingUser={hasEditingUser ? { id: 'u1', role: role as Role } : null}
        hrOnly={hrOnly}
        isSelfAdminEdit={isSelfAdminEdit}
        originalEmail={originalEmail}
        onEmailChangeIntent={onEmailChangeIntent}
      />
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

describe('IdentitySection — role options (RBAC)', () => {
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

describe('IdentitySection — email change intent (parent owns the warning)', () => {
  async function blurEmailWith(value: string, props: HarnessProps) {
    const onEmailChangeIntent = vi.fn()
    render(
      <div role="dialog">
        <Harness {...props} onEmailChangeIntent={onEmailChangeIntent} />
      </div>,
    )
    const input = screen.getByTestId('user-dialog-email')
    fireEvent.change(input, { target: { value } })
    fireEvent.blur(input)
    // let the field validators settle
    await screen.findByTestId('values')
    return onEmailChangeIntent
  }

  it('edit mode + changed email -> onEmailChangeIntent with the trimmed new value', async () => {
    const spy = await blurEmailWith('new@example.com', {})
    expect(spy).toHaveBeenCalledTimes(1)
    // Nothing is named as the next control (Safari, a click on a button): the edit dialog.
    expect(spy).toHaveBeenCalledWith('new@example.com', screen.getByRole('dialog'))
  })

  it('names the next control, and does so before the click on it can run', () => {
    const spy = vi.fn()
    render(<Harness onEmailChangeIntent={spy} />)
    const next = screen.getByTestId('user-dialog-role-trigger')
    const input = screen.getByTestId('user-dialog-email')
    fireEvent.change(input, { target: { value: 'new@example.com' } })
    fireEvent.blur(input, { relatedTarget: next })
    expect(spy).toHaveBeenCalledExactlyOnceWith('new@example.com', next)
  })

  it('edit mode + unchanged email -> no intent', async () => {
    const spy = await blurEmailWith('old@example.com', {})
    expect(spy).not.toHaveBeenCalled()
  })

  it('edit mode + empty email -> no intent', async () => {
    const spy = await blurEmailWith('', {})
    expect(spy).not.toHaveBeenCalled()
  })

  it('create mode + any email -> no intent', async () => {
    const spy = await blurEmailWith('new@example.com', { isCreate: true, email: '' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('edit mode without an editing user -> no intent', async () => {
    const spy = await blurEmailWith('new@example.com', { hasEditingUser: false })
    expect(spy).not.toHaveBeenCalled()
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

  // After "Back" the wizard saves without these fields, so a change was lost.
  it('the fields that a later save does not send are locked once the account exists', () => {
    render(<Harness isCreate locked accountCreated />)
    const note =
      'Користувача вже створено, тому заблоковані поля тут не змінити. Мову він змінює сам у своєму профілі.'
    expect(screen.getByText(note)).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-email')).toBeDisabled()
    expect(screen.getByTestId('user-dialog-personal-email')).toBeDisabled()
    for (const id of ['user-dialog-role-trigger', 'user-locale-select']) {
      expect(screen.getByTestId(id)).toBeDisabled()
      expect(screen.getByTestId(id)).toHaveAccessibleDescription(note)
    }
    // Saved again after "Back".
    expect(screen.getByTestId('user-dialog-name')).toBeEnabled()
    // The invitation went out with the first save.
    expect(screen.queryByText(/одразу піде запрошення/)).not.toBeInTheDocument()
  })

  it('while the create is on its way: the same fields are locked, no note, the hints stay', () => {
    render(<Harness isCreate locked accountCreated={false} />)
    for (const id of [
      'user-dialog-email',
      'user-dialog-personal-email',
      'user-dialog-role-trigger',
      'user-locale-select',
    ]) {
      expect(screen.getByTestId(id)).toBeDisabled()
    }
    expect(screen.queryByText(/Користувача вже створено/)).not.toBeInTheDocument()
    expect(screen.getByText(/одразу піде запрошення/)).toBeInTheDocument()
  })

  it.each([
    ['create, before the first save', { isCreate: true, accountCreated: false }],
    ['edit', { isCreate: false }],
  ])('%s: no field is locked and there is no note', (_name, props) => {
    render(<Harness {...props} />)
    expect(screen.queryByText(/Користувача вже створено/)).not.toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-email')).toBeEnabled()
    expect(screen.getByTestId('user-dialog-role-trigger')).toBeEnabled()
    expect(screen.getByTestId('user-dialog-role-trigger')).not.toHaveAttribute('aria-describedby')
  })

  it('the personal email is open, with its hint, before the first save', () => {
    render(<Harness isCreate accountCreated={false} />)
    expect(screen.getByTestId('user-dialog-personal-email')).toBeEnabled()
    expect(screen.getByText(/одразу піде запрошення/)).toBeInTheDocument()
  })

  it('the language is open before the first save', () => {
    render(<Harness isCreate accountCreated={false} />)
    const select = screen.getByTestId('user-locale-select')
    expect(select).toBeEnabled()
    expect(select).toHaveAccessibleDescription(
      'Мова інтерфейсу співробітника — він зможе змінити її у своєму профілі.',
    )
  })

  it('locale select offers Українська and English and writes the value', async () => {
    render(<Harness isCreate email="" />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('user-locale-select'))
    const listbox = await screen.findByRole('listbox')
    expect(optionNames(listbox)).toEqual(['Українська', 'English'])
    await user.click(within(listbox).getByRole('option', { name: 'English' }))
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
