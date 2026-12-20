import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { AddCustomVariableDialog } from '../AddCustomVariableDialog'

beforeEach(async () => {
  await loadCatalog('uk')
})

it('a too long name of a variable is refused in the user language', () => {
  const onAdd = vi.fn()
  render(
    <AddCustomVariableDialog open onOpenChange={vi.fn()} existingCustomKeys={[]} onAdd={onAdd} />,
    { wrapper: I18nTestProvider },
  )
  fireEvent.change(screen.getByTestId('cv-key-input'), { target: { value: 'contractCity' } })
  fireEvent.change(screen.getByTestId('cv-label-input'), { target: { value: 'a'.repeat(201) } })
  fireEvent.click(screen.getByTestId('cv-add-button'))
  expect(screen.getByText('Один із текстів задовгий — скоротіть його')).toBeInTheDocument()
  expect(onAdd).not.toHaveBeenCalled()
})
