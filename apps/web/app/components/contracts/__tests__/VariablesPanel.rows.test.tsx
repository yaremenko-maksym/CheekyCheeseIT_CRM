/** What a row of a variable shows, says to a screen reader and does. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { CustomVariable } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { VariablesPanel } from '../VariablesPanel'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}))

const CITY: CustomVariable = { key: 'city', label: 'Місто', defaultValue: 'Київ' }
const START: CustomVariable = { key: 'start', label: 'Початок' }
const change = vi.fn()
const insert = vi.fn()
const show = (body = '') =>
  render(
    <VariablesPanel
      body={body}
      customVariables={[CITY, START]}
      onCustomVariablesChange={change}
      onAddVariable={vi.fn()}
      onInsertToken={insert}
    />,
    { wrapper: I18nTestProvider },
  )
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
/** The variables of the system are folded at first. */
const openSystem = () => fireEvent.click(screen.getByTestId('system-vars-toggle'))
const customRow = (key: string) => screen.getByTestId(`custom-var-row-${key}`)

beforeEach(async () => {
  change.mockClear()
  insert.mockClear()
  await loadCatalog('uk')
})

it('a system variable is put into the text by its own button', () => {
  show()
  openSystem()
  const row = screen.getByTestId('system-var-row-registrationAddress')
  fireEvent.click(within(row).getByTestId('insert-var-registrationAddress'))
  expect(insert).toHaveBeenCalledExactlyOnceWith('{{registrationAddress}}')
})

it('every button of a custom variable names its variable', () => {
  show()
  press('Вставити {{city}}')
  expect(insert).toHaveBeenCalledExactlyOnceWith('{{city}}')
  press('Видалити змінну start')
  expect(screen.getByRole('dialog')).toHaveTextContent('{{start}}')
})

it('only a variable of the text is marked as used there', () => {
  show('{{city}} {{registrationAddress}}')
  const used = 'Використовується в тексті'
  expect(customRow('city')).toHaveTextContent(used)
  expect(customRow('start')).not.toHaveTextContent(used)
  expect(screen.getAllByText(used)).toHaveLength(1)
  openSystem()
  expect(screen.getByTestId('system-var-row-registrationAddress')).toHaveTextContent(used)
  expect(screen.getAllByText(used)).toHaveLength(2)
})

it('the default value has a line of its own, and only where there is one', () => {
  show()
  expect(within(customRow('city')).getByText('За замовчуванням: Київ')).toBeInTheDocument()
  expect(customRow('start')).toHaveTextContent('Початок')
  expect(screen.getAllByText(/За замовчуванням/)).toHaveLength(1)
})

describe('the name of a variable', () => {
  const edit = (typed: string) => {
    press('Змінити назву для форми: city')
    const input = screen.getByTestId('cv-label-edit-city')
    fireEvent.change(input, { target: { value: typed } })
    return input
  }

  it('can be typed at once after the press', () => {
    show()
    press('Змінити назву для форми: city')
    expect(screen.getByTestId('cv-label-edit-city')).toHaveFocus()
    expect(screen.getByTestId('cv-label-edit-city')).toHaveValue('Місто')
  })

  it('is written without the spaces around it', () => {
    show()
    fireEvent.blur(edit('  Місто підписання '))
    expect(change).toHaveBeenCalledExactlyOnceWith([{ ...CITY, label: 'Місто підписання' }, START])
    expect(screen.queryByTestId('cv-label-edit-city')).not.toBeInTheDocument()
  })

  it.each(['Місто', ' Місто ', '   '])('is not written when it says nothing new: «%s»', (typed) => {
    show()
    // Another text first: a field that says the same again tells of no change.
    edit('Інше')
    fireEvent.change(screen.getByTestId('cv-label-edit-city'), { target: { value: typed } })
    fireEvent.blur(screen.getByTestId('cv-label-edit-city'))
    expect(change).not.toHaveBeenCalled()
  })

  it('stays under the hand at every key but Enter and Escape', () => {
    show()
    const input = edit('Місто підписання')
    for (const key of ['a', 'Tab', 'ArrowLeft']) fireEvent.keyDown(input, { key })
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Місто підписання')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByTestId('cv-label-edit-city')).not.toBeInTheDocument()
    expect(change).not.toHaveBeenCalled()
  })
})
