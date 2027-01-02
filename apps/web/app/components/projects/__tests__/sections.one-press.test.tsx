/**
 * Enter in a field submits the form past its button, so a form refuses a second save by itself while
 * the first one is on its way.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { api } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api }))

import { ProjectCredentialsSection } from '../ProjectCredentialsSection'
import { ProjectLegendSection } from '../ProjectLegendSection'

const show = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>{ui}</I18nTestProvider>
    </QueryClientProvider>,
  )
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)))

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
})
afterEach(cleanup)

it('the legend is written once however often the form is submitted', async () => {
  api.get.mockResolvedValue({ data: null })
  api.put.mockReturnValue(new Promise(() => {}))
  show(<ProjectLegendSection projectId="p-1" canAccess />)
  await userEvent.click(await screen.findByTestId('legend-edit-button'))
  await userEvent.type(screen.getByTestId('legend-input-fullname'), 'Anna Kit')
  const form = screen.getByTestId('legend-form')
  fireEvent.submit(form)
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1))
  fireEvent.submit(form)
  await settle()
  expect(api.put).toHaveBeenCalledTimes(1)
})

it('a new password is sent once however often the form is submitted', async () => {
  api.get.mockResolvedValue({ data: [] })
  api.post.mockReturnValue(new Promise(() => {}))
  show(<ProjectCredentialsSection projectId="p-1" canEdit />)
  await userEvent.click(await screen.findByTestId('credentials-add-btn'))
  await userEvent.type(await screen.findByLabelText(/Назва/), 'Mail')
  await userEvent.type(screen.getByLabelText(/Логін/), 'demo')
  await userEvent.type(screen.getByLabelText(/Пароль/), 'demo-secret')
  const field = screen.getByLabelText(/Назва/)
  fireEvent.submit(field)
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  fireEvent.submit(field)
  await settle()
  expect(api.post).toHaveBeenCalledTimes(1)
})
