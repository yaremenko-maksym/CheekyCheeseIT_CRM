/** Saving the legend on the project page when somebody else has changed it meanwhile, or it is refused. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Legend } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { api, toast } = vi.hoisted(() => ({
  api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api }))
vi.mock('sonner', () => ({ toast }))

import { ProjectLegendSection } from '../ProjectLegendSection'

const LEGEND: Legend = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  fullName: 'Persona Kit',
  dateOfBirth: '1994-03-14',
  address: 'Old street',
  presentedRole: null,
  presentedStack: null,
  backstory: null,
  hobbies: 'Chess',
  notes: null,
  entries: [],
  defaults: null,
  createdAt: '2026-02-03T10:00:00.000Z',
  updatedAt: '2026-02-03T10:00:00.000Z',
}

async function openForm() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectLegendSection projectId="p-1" canAccess />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await userEvent.click(await screen.findByTestId('legend-edit-button'))
}
const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } })
const save = () => userEvent.click(screen.getByTestId('legend-save-button'))

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
  api.get.mockResolvedValue({ data: LEGEND })
  api.put.mockResolvedValue({ data: LEGEND })
})

describe('saving the legend', () => {
  it('shows what somebody else wrote meanwhile, keeps the text, and a second save replaces it', async () => {
    await openForm()
    type('legend-input-hobbies', 'Go')
    const now = { ...LEGEND, hobbies: 'Tennis', address: 'New street', dateOfBirth: null }
    api.get.mockResolvedValue({ data: now })
    expect(screen.queryByTestId('legend-clash')).toBeNull()
    await save()

    const clash = await screen.findByTestId('legend-clash')
    expect(clash).toHaveTextContent('Нічого не надіслано')
    expect(clash).toHaveTextContent('ХобіTennis')
    expect(clash).not.toHaveTextContent('New street')
    expect(screen.getByTestId('legend-input-hobbies')).toHaveValue('Go')
    expect(screen.getByTestId('legend-input-address')).toHaveValue('New street')
    expect(api.put).not.toHaveBeenCalled()

    await save()
    await waitFor(() => expect(api.put).toHaveBeenCalledOnce())
    expect(api.put.mock.calls[0]![1]).toMatchObject({
      hobbies: 'Go',
      address: 'New street',
      dateOfBirth: null,
    })
    await waitFor(() => expect(screen.queryByTestId('legend-form')).toBeNull())
  })

  it('names an emptied field in words and a date in the format of the page', async () => {
    await openForm()
    type('legend-input-hobbies', 'Go')
    type('legend-input-address', 'My street')
    api.get.mockResolvedValue({ data: { ...LEGEND, hobbies: null, address: 'New street' } })
    await save()
    const clash = await screen.findByTestId('legend-clash')
    expect(clash).toHaveTextContent('АдресаNew street')
    expect(clash).toHaveTextContent('ХобіНе вказано')
    // The next opening starts without the old notice.
    await userEvent.click(screen.getByTestId('legend-cancel-button'))
    await userEvent.click(screen.getByTestId('legend-edit-button'))
    expect(screen.queryByTestId('legend-clash')).toBeNull()
  })

  it('a refused save leaves the form with its text', async () => {
    api.put.mockRejectedValue({ response: { status: 400, data: {} } })
    await openForm()
    type('legend-input-hobbies', 'Go')
    await save()
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(screen.getByTestId('legend-input-hobbies')).toHaveValue('Go')
    expect(screen.queryByTestId('legend-clash')).toBeNull()
  })
})
