import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SENIOR_SELECTABLE_ROLES, type SeniorSelectableRole } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { RolesSection } from '../RolesSection'

/** A controlled host: the section is stateless, the caller owns the value. */
function Host({
  initial = [],
  onChange,
  ...rest
}: {
  initial?: SeniorSelectableRole[]
  onChange?: (next: SeniorSelectableRole[]) => void
  error?: string
  announce?: 'alert' | 'status'
  disabled?: boolean
}) {
  const [value, setValue] = useState<SeniorSelectableRole[]>(initial)
  return (
    <RolesSection
      value={value}
      onChange={(next) => {
        setValue(next)
        onChange?.(next)
      }}
      {...rest}
    />
  )
}

async function setup(props: Parameters<typeof Host>[0] = {}) {
  await loadCatalog('uk')
  const user = userEvent.setup()
  render(<Host {...props} />, { wrapper: I18nTestProvider })
  return user
}

const options = () => screen.queryAllByTestId(/^roles-section-option-/)

describe('RolesSection', () => {
  it('renders 33 options in their groups, never SOFTWARE_ENGINEER', async () => {
    const user = await setup()
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    expect(options()).toHaveLength(33)
    expect(screen.queryByTestId('roles-section-option-SOFTWARE_ENGINEER')).toBeNull()
    // The group headings are the translated group labels, in TECHNICAL_ROLE_GROUPS order.
    expect(screen.getByText('Розробка ПЗ')).toBeInTheDocument()
    expect(screen.getByText('Мобільна розробка')).toBeInTheDocument()
    expect(screen.getByText('Дані та ШІ')).toBeInTheDocument()
    expect(screen.getByTestId('roles-section-option-BACKEND_ENGINEER')).toHaveTextContent(
      'Бекенд-розробник',
    )
  })

  it('shows the empty hint and the plain label when nothing is selected', async () => {
    await setup()
    expect(screen.getByText('Нічого не обрано')).toBeInTheDocument()
    expect(screen.getByText('Технічні ролі')).not.toHaveClass('text-destructive')
    // The add/remove live region exists from the start and is silent until something changes.
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('labels the group and counts the selection', async () => {
    await setup({ initial: ['BACKEND_ENGINEER', 'QA_ENGINEER'] })
    const group = screen.getByRole('group', { name: /Технічні ролі \(обрано: 2\)/ })
    expect(group).toHaveAttribute('data-testid', 'roles-section')
    expect(screen.queryByText('Нічого не обрано')).toBeNull()
  })

  it('a pick adds the role in canonical order; its row stays in its place and says so', async () => {
    const onChange = vi.fn()
    const user = await setup({ initial: ['QA_ENGINEER'], onChange })
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    const before = options()
    const row = screen.getByTestId('roles-section-option-BACKEND_ENGINEER')
    expect(screen.getByTestId('roles-section-option-QA_ENGINEER')).toHaveTextContent(' вже обрано')
    expect(row).not.toHaveTextContent('вже обрано')
    await user.click(row)
    expect(onChange).toHaveBeenLastCalledWith(['BACKEND_ENGINEER', 'QA_ENGINEER'])
    expect(options()).toEqual(before)
    expect(row).toHaveTextContent('вже обрано')
    expect(row).toHaveAttribute('data-chosen', 'true')
    expect(screen.getByTestId('roles-section-chip-BACKEND_ENGINEER')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Додано: Бекенд-розробник')
  })

  it('a chosen row pressed again takes the role back, and the list stays open', async () => {
    const onChange = vi.fn()
    const user = await setup({ initial: ['BACKEND_ENGINEER', 'QA_ENGINEER'], onChange })
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    const row = screen.getByTestId('roles-section-option-BACKEND_ENGINEER')
    await user.click(row)
    expect(onChange).toHaveBeenLastCalledWith(['QA_ENGINEER'])
    expect(options()).toHaveLength(33)
    expect(row).not.toHaveTextContent('вже обрано')
    expect(row).toHaveAttribute('data-chosen', 'false')
    expect(screen.getByRole('status')).toHaveTextContent('Прибрано: Бекенд-розробник')
  })

  it('a keyboard pick leaves the highlight on its row, the arrows go on from there', async () => {
    const user = await setup()
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(screen.getByTestId('roles-section-chip-FULLSTACK_ENGINEER')).toBeInTheDocument()
    expect(screen.getByTestId('roles-section-option-FULLSTACK_ENGINEER')).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await user.keyboard('{ArrowDown}{Enter}')
    expect(screen.getByTestId('roles-section-chip-DESKTOP_ENGINEER')).toBeInTheDocument()
  })

  it('picking the last unselected role closes the picker and hides the trigger', async () => {
    const user = await setup({
      initial: SENIOR_SELECTABLE_ROLES.filter((r) => r !== 'BACKEND_ENGINEER'),
    })
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    await user.click(screen.getByTestId('roles-section-option-BACKEND_ENGINEER'))
    expect(screen.getByTestId('roles-section-chip-BACKEND_ENGINEER')).toBeInTheDocument()
    expect(screen.queryByTestId('roles-section-add-trigger')).toBeNull()
    expect(options()).toHaveLength(0)
  })

  it('a group whose roles are all selected keeps its place', async () => {
    const user = await setup({
      initial: ['IOS_ENGINEER', 'ANDROID_ENGINEER', 'CROSS_PLATFORM_MOBILE_ENGINEER'],
    })
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    expect(screen.getByText('Мобільна розробка')).toBeInTheDocument()
    expect(screen.getByText('Дані та ШІ')).toBeInTheDocument()
  })

  it('search matches the group name', async () => {
    const user = await setup()
    await user.click(screen.getByTestId('roles-section-add-trigger'))
    await user.type(screen.getByPlaceholderText('Пошук ролі'), 'Мобільна')
    expect(options().map((o) => o.dataset['testid'])).toEqual([
      'roles-section-option-IOS_ENGINEER',
      'roles-section-option-ANDROID_ENGINEER',
      'roles-section-option-CROSS_PLATFORM_MOBILE_ENGINEER',
    ])
  })

  it('a remove drops the role, announces it and moves focus to the next remove button', async () => {
    const onChange = vi.fn()
    const user = await setup({
      initial: ['BACKEND_ENGINEER', 'FRONTEND_ENGINEER', 'QA_ENGINEER'],
      onChange,
    })
    await user.click(screen.getByRole('button', { name: 'Прибрати роль Фронтенд-розробник' }))
    expect(onChange).toHaveBeenLastCalledWith(['BACKEND_ENGINEER', 'QA_ENGINEER'])
    expect(screen.getByTestId('roles-section-remove-QA_ENGINEER')).toHaveFocus()
    expect(screen.getByRole('status')).toHaveTextContent('Прибрано: Фронтенд-розробник')
  })

  it('removing the last chip moves focus to the previous one, then to the trigger', async () => {
    const user = await setup({ initial: ['BACKEND_ENGINEER', 'QA_ENGINEER'] })
    await user.click(screen.getByTestId('roles-section-remove-QA_ENGINEER'))
    expect(screen.getByTestId('roles-section-remove-BACKEND_ENGINEER')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('roles-section-add-trigger')).toHaveFocus()
    expect(screen.getByText('Нічого не обрано')).toBeInTheDocument()
  })

  it('an error is an alert by default and wires the trigger to it', async () => {
    await setup({ error: 'Сеньйору потрібна щонайменше одна технічна роль' })
    const err = screen.getByTestId('roles-section-error')
    expect(err).toHaveAttribute('role', 'alert')
    expect(err).toHaveTextContent('Сеньйору потрібна щонайменше одна технічна роль')
    const trigger = screen.getByTestId('roles-section-add-trigger')
    expect(trigger).toHaveAttribute('aria-invalid', 'true')
    expect(trigger).toHaveAttribute('aria-describedby', err.id)
  })

  it('an error turns the label destructive', async () => {
    await setup({ error: 'x' })
    expect(screen.getByText('Технічні ролі')).toHaveClass('text-destructive')
  })

  it('no error: no message and the trigger is not invalid', async () => {
    await setup()
    expect(screen.queryByTestId('roles-section-error')).toBeNull()
    const trigger = screen.getByTestId('roles-section-add-trigger')
    expect(trigger).not.toHaveAttribute('aria-invalid')
    expect(trigger).not.toHaveAttribute('aria-describedby')
  })

  it('hides the trigger when every role is selected', async () => {
    await setup({ initial: [...SENIOR_SELECTABLE_ROLES] })
    expect(screen.queryByTestId('roles-section-add-trigger')).toBeNull()
    expect(screen.getAllByTestId(/^roles-section-remove-/)).toHaveLength(33)
  })

  it('disabled: the trigger and the remove buttons are disabled', async () => {
    await setup({ initial: ['BACKEND_ENGINEER'], disabled: true })
    expect(screen.getByTestId('roles-section-add-trigger')).toBeDisabled()
    const chip = screen.getByTestId('roles-section-chip-BACKEND_ENGINEER')
    expect(within(chip).getByRole('button')).toBeDisabled()
  })
})
