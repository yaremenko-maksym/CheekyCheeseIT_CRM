/** A name that is being changed when its row leaves the page: the width changed under it. */
import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { CustomVariable } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { VariablesPanel } from '../VariablesPanel'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}))

const CITY: CustomVariable = { key: 'city', label: 'Місто', defaultValue: 'Київ' }
const change = vi.fn()
const panel = (city: CustomVariable) => (
  <VariablesPanel
    body=""
    customVariables={[city]}
    onCustomVariablesChange={change}
    onAddVariable={vi.fn()}
    onInsertToken={vi.fn()}
  />
)
const typeName = (value: string) => {
  fireEvent.click(screen.getByTestId('edit-cv-label-city'))
  fireEvent.change(screen.getByTestId('cv-label-edit-city'), { target: { value } })
}

beforeEach(async () => {
  change.mockClear()
  await loadCatalog('uk')
})

it('is kept, as when the field is left', () => {
  const { unmount } = render(panel(CITY), { wrapper: I18nTestProvider })
  typeName('Місто підписання')
  expect(change).not.toHaveBeenCalled()
  unmount()
  expect(change).toHaveBeenCalledExactlyOnceWith([{ ...CITY, label: 'Місто підписання' }])
})

it('is dropped when Escape has dropped it', () => {
  const { unmount } = render(panel(CITY), { wrapper: I18nTestProvider })
  typeName('Місто підписання')
  fireEvent.keyDown(screen.getByTestId('cv-label-edit-city'), { key: 'Escape' })
  unmount()
  expect(change).not.toHaveBeenCalled()
})

it('nothing is written for a name that nobody changes', () => {
  const { rerender, unmount } = render(panel(CITY), { wrapper: I18nTestProvider })
  // Another version of the template came in.
  rerender(panel({ ...CITY, label: 'Місто роботи' }))
  unmount()
  expect(change).not.toHaveBeenCalled()
})
