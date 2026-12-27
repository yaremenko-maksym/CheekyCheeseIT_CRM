/** The press that opened the question about the archive may be the first of a double one. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(() => new Promise(() => {})) } }))

import { ArchiveConfirmDialog } from '../ArchiveConfirmDialog'

const onClose = vi.fn()
let now = 10_000

beforeEach(async () => {
  vi.clearAllMocks()
  now = 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  await loadCatalog('uk')
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>
        <ArchiveConfirmDialog entityType="team" entityId="t" entityName="Альфа" onClose={onClose} />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  // The layer of the dialog hears presses outside from the next task on.
  await new Promise((resolve) => setTimeout(resolve, 5))
})
afterEach(() => vi.restoreAllMocks())

it.each([
  ['«Скасувати»', () => fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))],
  [
    'a press outside',
    () => {
      fireEvent.pointerDown(document.body)
      fireEvent.click(document.body)
    },
  ],
])('%s closes it only half a second after it came', (_name, leave) => {
  now += 499
  leave()
  expect(onClose).not.toHaveBeenCalled()
  now += 1
  leave()
  expect(onClose).toHaveBeenCalledOnce()
})

it('whoever has typed the name has read the question: a press answers at once', () => {
  fireEvent.change(screen.getByTestId('archive-confirm-input'), { target: { value: 'А' } })
  now += 100
  fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
  expect(onClose).toHaveBeenCalledOnce()
})

it('a held space still types into the name', () => {
  const name = screen.getByTestId('archive-confirm-input')
  expect(fireEvent.keyDown(name, { key: ' ', repeat: true })).toBe(true)
})

/** A press as a busy page hears it: `late` milliseconds after it was made. */
function pressed(target: Element, late: number) {
  const press = createEvent.pointerDown(target)
  Object.defineProperty(press, 'timeStamp', { value: performance.now() - late })
  fireEvent(target, press)
}

it('a press made too soon answers nothing, however late a busy page hears it', () => {
  const cancel = screen.getByRole('button', { name: 'Скасувати' })
  now += 900
  pressed(cancel, 500)
  fireEvent.click(cancel)
  pressed(document.body, 500)
  fireEvent.click(document.body)
  expect(onClose).not.toHaveBeenCalled()
  pressed(cancel, 300)
  fireEvent.click(cancel)
  expect(onClose).toHaveBeenCalledOnce()
})

it('a press made too soon moves no focus, a later one does', () => {
  const cancel = screen.getByRole('button', { name: 'Скасувати' })
  now += 499
  fireEvent.pointerDown(cancel)
  expect(fireEvent.mouseDown(cancel)).toBe(false)
  expect(fireEvent.mouseDown(screen.getByTestId('archive-confirm-input'))).toBe(true)
  now += 1
  fireEvent.pointerDown(cancel)
  expect(fireEvent.mouseDown(cancel)).toBe(true)
})
