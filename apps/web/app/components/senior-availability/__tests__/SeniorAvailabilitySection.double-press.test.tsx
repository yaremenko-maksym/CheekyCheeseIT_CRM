/** The form stays open after a save, so the button stands under the second tap of a double one. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

/** Long enough for a slow machine; none once the person has waited. */
const pace = vi.hoisted(() => ({ ms: 60_000 }))
vi.mock('@/lib/double-press', () => ({
  get DOUBLE_PRESS_MS() {
    return pace.ms
  },
}))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), put: vi.fn() } }))

import { api } from '@/lib/axios'
import { SeniorAvailabilitySection } from '../SeniorAvailabilitySection'

beforeEach(async () => {
  await loadCatalog('uk')
})

it('two presses save once, also when the first is answered between them', async () => {
  vi.mocked(api.get).mockResolvedValue({ data: { status: 'FREE', availableFrom: '2099-11-01' } })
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
  // The saved value draws the form anew, so the button is another one after the answer.
  const save = () => screen.findByTestId('senior-availability-save')
  fireEvent.click(await save())
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce())
  await act(async () => answer())
  await waitFor(() =>
    expect(screen.getByTestId('senior-availability-current')).toHaveTextContent('Зайнято'),
  )
  fireEvent.click(await save())
  await act(async () => {})
  expect(api.put).toHaveBeenCalledOnce()

  pace.ms = -Infinity
  fireEvent.click(await save())
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2))
})
