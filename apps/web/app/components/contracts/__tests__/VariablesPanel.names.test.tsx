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
const panel = (...variables: CustomVariable[]) => (
  <VariablesPanel
    body=""
    customVariables={variables}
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

it('does not bring back a variable that a reload has removed', () => {
  const start: CustomVariable = { key: 'start', label: 'Початок' }
  const { rerender } = render(panel(CITY, start), { wrapper: I18nTestProvider })
  typeName('Місто підписання')
  rerender(panel(start))
  expect(screen.queryByTestId('cv-label-edit-city')).not.toBeInTheDocument()
  expect(change).not.toHaveBeenCalled()
})

it('changes the newest list, when a reload has brought other variables', () => {
  const start: CustomVariable = { key: 'start', label: 'Початок' }
  const { rerender, unmount } = render(panel(CITY), { wrapper: I18nTestProvider })
  typeName('Місто підписання')
  rerender(panel(CITY, start))
  unmount()
  expect(change).toHaveBeenCalledExactlyOnceWith([{ ...CITY, label: 'Місто підписання' }, start])
})

// The side panel of a tablet hears the key first and closes: the row is gone before its field knows.
it.each([
  ['Escape', 0],
  ['a', 1],
])('a row that leaves right after %s writes %i times', (key, times) => {
  const { unmount } = render(panel(CITY), { wrapper: I18nTestProvider })
  typeName('Місто підписання')
  fireEvent.keyDown(document.body, { key })
  unmount()
  expect(change).toHaveBeenCalledTimes(times)
})

it('a name typed after a dropped one is kept again', () => {
  const { unmount } = render(panel(CITY), { wrapper: I18nTestProvider })
  typeName('Місто')
  fireEvent.keyDown(screen.getByTestId('cv-label-edit-city'), { key: 'Escape' })
  typeName('Місто підписання')
  unmount()
  expect(change).toHaveBeenCalledExactlyOnceWith([{ ...CITY, label: 'Місто підписання' }])
})

it('listens before everything else for that key, and only while its row is there', () => {
  const [add, remove] = [
    vi.spyOn(window, 'addEventListener'),
    vi.spyOn(window, 'removeEventListener'),
  ]
  const { unmount } = render(panel(CITY), { wrapper: I18nTestProvider })
  typeName('Місто')
  unmount()
  const keys = (spy: typeof add | typeof remove) =>
    spy.mock.calls.filter(([, , capture]) => capture === true)
  expect(keys(add)).toHaveLength(2)
  expect(keys(add).map(([type]) => type)).toEqual(['keydown', 'keydown'])
  expect(keys(remove)).toEqual(keys(add))
})
