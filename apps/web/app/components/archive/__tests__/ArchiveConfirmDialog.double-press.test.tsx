/** The press that opened the question about the archive may be the first of a double one. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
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

it('a held space still types into the name', () => {
  const name = screen.getByTestId('archive-confirm-input')
  expect(fireEvent.keyDown(name, { key: ' ', repeat: true })).toBe(true)
})
