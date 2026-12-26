/** The form stays open after a save, so the button stands under the second tap of a double one. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), put: vi.fn() } }))

import { api } from '@/lib/axios'
import { SeniorAvailabilitySection } from '../SeniorAvailabilitySection'

let now = 10_000
beforeEach(async () => {
  now += 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  await loadCatalog('uk')
})
afterEach(() => vi.restoreAllMocks())

it('two presses save once, also when the first is answered between them', async () => {
  vi.mocked(api.get).mockResolvedValue({ data: { status: 'BUSY' } })
  let answer!: () => void
  vi.mocked(api.put).mockImplementation(
    () => new Promise((resolve) => (answer = () => resolve({ data: { status: 'BUSY' } }))),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>
        <SeniorAvailabilitySection userId="5a110014-0000-4000-bb00-0000000000a2" canEdit />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  const press = async () => {
    fireEvent.click(await screen.findByTestId('senior-availability-save'))
    // The form checks its values before it sends.
    await act(async () => {})
  }
  await press()
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce())
  await press()
  expect(api.put).toHaveBeenCalledOnce()

  await act(async () => answer())
  now += 499
  await press()
  expect(api.put).toHaveBeenCalledOnce()

  now += 1
  await press()
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2))
})
