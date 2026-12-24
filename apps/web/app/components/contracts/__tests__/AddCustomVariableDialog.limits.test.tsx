import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { AddCustomVariableDialog, DeleteCustomVariableDialog } from '../AddCustomVariableDialog'

beforeEach(async () => {
  await loadCatalog('uk')
})

const TOO_LONG = 'Один із текстів задовгий — скоротіть його'

it.each([
  ['name', 'cv-label-input', 201],
  ['default value', 'cv-default-input', 501],
])('a too long %s is refused at its field, until it changes', (_name, testId, length) => {
  const onAdd = vi.fn()
  render(
    <AddCustomVariableDialog open onOpenChange={vi.fn()} existingCustomKeys={[]} onAdd={onAdd} />,
    { wrapper: I18nTestProvider },
  )
  const fields = ['cv-label-input', 'cv-default-input'].map((id) => screen.getByTestId(id))
  const wrong = screen.getByTestId(testId)
  fireEvent.change(screen.getByTestId('cv-key-input'), { target: { value: 'contractCity' } })
  fireEvent.change(fields[0]!, { target: { value: 'City' } })
  fireEvent.change(wrong, { target: { value: 'a'.repeat(length) } })
  fireEvent.click(screen.getByTestId('cv-add-button'))
  expect(screen.getByText(TOO_LONG)).toHaveClass('text-destructive')
  expect(fields.filter((field) => field.getAttribute('aria-invalid') === 'true')).toEqual([wrong])
  expect(wrong).toHaveAccessibleDescription(TOO_LONG)
  expect(onAdd).not.toHaveBeenCalled()

  fireEvent.change(wrong, { target: { value: 'Kyiv' } })
  expect(screen.queryByText(TOO_LONG)).not.toBeInTheDocument()
  expect(wrong).not.toHaveAttribute('aria-invalid')
  expect(wrong).not.toHaveAttribute('aria-describedby')
})

it('a closed dialog forgets the refused default value', () => {
  const tree = (
    <AddCustomVariableDialog open onOpenChange={vi.fn()} existingCustomKeys={[]} onAdd={vi.fn()} />
  )
  render(tree, { wrapper: I18nTestProvider })
  fireEvent.change(screen.getByTestId('cv-key-input'), { target: { value: 'contractCity' } })
  fireEvent.change(screen.getByTestId('cv-label-input'), { target: { value: 'City' } })
  fireEvent.change(screen.getByTestId('cv-default-input'), { target: { value: 'a'.repeat(501) } })
  fireEvent.click(screen.getByTestId('cv-add-button'))
  expect(screen.getByText(TOO_LONG)).toBeInTheDocument()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByText(TOO_LONG)).not.toBeInTheDocument()
})

const RULE = 'Латинські літери, цифри та «_». Перша має бути літера, не більше 50 символів'

it('names its fields and says what a key looks like before it is refused', () => {
  render(
    <AddCustomVariableDialog
      open
      onOpenChange={vi.fn()}
      existingCustomKeys={['city']}
      onAdd={vi.fn()}
    />,
    { wrapper: I18nTestProvider },
  )
  expect(screen.getByRole('dialog', { name: 'Нова змінна' })).toHaveAccessibleDescription(
    'Додайте власну змінну. Її значення адміністратор заповнить у профілі співробітника, на вкладці «Контракт».',
  )
  const key = screen.getByRole('textbox', { name: 'Ключ' })
  const name = screen.getByRole('textbox', { name: 'Назва' })
  expect(
    screen.getByRole('textbox', { name: 'Значення за замовчуванням (необов’язково)' }),
  ).toBeInTheDocument()
  expect(name).toHaveAttribute('placeholder', 'Місто підписання')
  expect(screen.getByTestId('cv-default-input')).toHaveAttribute('placeholder', 'Київ')
  for (const id of ['cv-cancel-button', 'cv-add-button'])
    expect(screen.getByTestId(id)).toHaveClass('h-11')
  expect(key).toHaveAccessibleDescription(RULE)
  expect(key).not.toHaveAttribute('aria-invalid')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Додати' }))
  expect(key).toHaveAttribute('aria-invalid', 'true')
  expect(key).toHaveAccessibleDescription(RULE)
  expect(name).toHaveAccessibleDescription('Назва обов’язкова')
  expect(screen.getAllByRole('alert')).toHaveLength(2)

  // The refusal takes the place of the rule, so nothing moves.
  fireEvent.change(key, { target: { value: 'city' } })
  expect(key).not.toHaveAttribute('aria-invalid')
  fireEvent.click(screen.getByRole('button', { name: 'Додати' }))
  expect(key).toHaveAccessibleDescription('Змінна з таким ключем уже існує')
  expect(screen.queryByText(RULE)).not.toBeInTheDocument()
  fireEvent.change(key, { target: { value: 'employeeName' } })
  fireEvent.click(screen.getByRole('button', { name: 'Додати' }))
  expect(key).toHaveAccessibleDescription('Ключ зарезервовано системою')
})

it('says what is left in the text when a variable is deleted', () => {
  render(
    <DeleteCustomVariableDialog
      open
      onOpenChange={vi.fn()}
      variableKey="city"
      onConfirm={vi.fn()}
    />,
    { wrapper: I18nTestProvider },
  )
  // the description a reader gets has its own spaces, the text on the screen needs these
  expect(screen.getByRole('dialog')).toHaveTextContent('Змінну {{city}} буде видалено')
  expect(screen.getByRole('dialog', { name: 'Видалити змінну?' })).toHaveAccessibleDescription(
    'Змінну {{city}} буде видалено зі списку власних. У тексті вона лишиться нерозпізнаною. Видаліть її з тексту вручну.',
  )
})
