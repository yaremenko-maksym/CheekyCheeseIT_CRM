/**
 * The legend and the passwords of a project when the API gives no answer. A legend that failed to
 * load used to look like one that was never written, with a button to write it over the real one.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosResponse } from 'axios'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({
  api: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

import { ProjectCredentialsSection } from '../ProjectCredentialsSection'
import { ProjectLegendSection } from '../ProjectLegendSection'

const refused = (status: number) =>
  new AxiosError('refused', 'ERR', undefined, undefined, { status } as AxiosResponse)

function show(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
}

beforeEach(async () => {
  await loadCatalog('uk')
  get.mockReset()
})

describe('a failed load', () => {
  // 400: the hooks give up at once on it, so the test does not wait for their retries.
  it('of the legend offers another try, not a new legend', async () => {
    get.mockRejectedValueOnce(refused(400)).mockResolvedValueOnce({ data: null })
    show(<ProjectLegendSection projectId="p-1" canAccess />)
    const error = await screen.findByTestId('legend-error')
    expect(error).toHaveTextContent('Не вдалося завантажити легенду.')
    expect(screen.queryByTestId('legend-edit-button')).toBeNull()
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('Легенда не заповнена')).toBeInTheDocument()
    expect(screen.queryByTestId('legend-error')).toBeNull()
  })

  it('of the passwords offers another try to those who keep them', async () => {
    get.mockRejectedValueOnce(refused(400)).mockResolvedValueOnce({ data: [] })
    show(<ProjectCredentialsSection projectId="p-1" canEdit />)
    const error = await screen.findByTestId('credentials-error')
    expect(error).toHaveTextContent('Не вдалося завантажити паролі проєкту.')
    expect(screen.queryByTestId('credentials-add-btn')).toBeNull()
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('Немає збережених паролів')).toBeInTheDocument()
    expect(screen.getByTestId('credentials-add-btn')).toBeInTheDocument()
  })

  it.each([
    ['a viewer who keeps none', 400, false],
    ['a viewer without access', 403, true],
  ])('of the passwords stays silent for %s', async (_who, status, canEdit) => {
    get.mockRejectedValue(refused(status))
    show(<ProjectCredentialsSection projectId="p-1" canEdit={canEdit} />)
    expect(screen.getByTestId('credentials-section')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('credentials-section')).toBeNull())
  })
})
