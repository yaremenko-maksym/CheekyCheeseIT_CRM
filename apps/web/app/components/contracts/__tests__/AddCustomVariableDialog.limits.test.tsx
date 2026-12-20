import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { AddCustomVariableDialog } from '../AddCustomVariableDialog'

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
  expect(fields.filter((field) => field.classList.contains('border-destructive'))).toEqual([wrong])
  expect(onAdd).not.toHaveBeenCalled()

  fireEvent.change(wrong, { target: { value: 'Kyiv' } })
  expect(screen.queryByText(TOO_LONG)).not.toBeInTheDocument()
  expect(wrong).not.toHaveClass('border-destructive')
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
