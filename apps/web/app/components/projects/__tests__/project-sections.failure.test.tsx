/**
 * The legend and the passwords of a project when the API gives no answer. A legend that failed to
 * load used to look like one that was never written, with a button to write it over the real one.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

function show(node: React.ReactNode, client = new QueryClient()) {
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  })
}
const LEGEND = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  fullName: 'Persona Kit',
  dateOfBirth: null,
  address: null,
  presentedRole: null,
  presentedStack: null,
  backstory: null,
  hobbies: null,
  notes: null,
  entries: [],
  defaults: null,
  createdAt: '2026-02-03T10:00:00.000Z',
  updatedAt: '2026-02-03T10:00:00.000Z',
}
const PASSWORD = {
  id: '33333333-3333-4333-8333-333333333333',
  projectId: '22222222-2222-4222-8222-222222222222',
  label: 'Mail',
  login: null,
  url: null,
  notes: null,
  createdAt: '2026-02-03T10:00:00.000Z',
  updatedAt: '2026-02-03T10:00:00.000Z',
}
/** A client that already holds an old answer. */
const holding = (key: 'legend' | 'credentials', data: unknown) => {
  const client = new QueryClient()
  client.setQueryData([key, 'p-1'], data, { updatedAt: 1 })
  return client
}
afterEach(() => onlineManager.setOnline(true))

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

  it('of the legend offers no new one while the request waits for a connection', async () => {
    onlineManager.setOnline(false)
    show(<ProjectLegendSection projectId="p-1" canAccess />)
    expect(await screen.findByTestId('legend-error')).toBeInTheDocument()
    expect(screen.queryByTestId('legend-edit-button')).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it('of the passwords says so while the request waits for a connection', async () => {
    onlineManager.setOnline(false)
    show(<ProjectCredentialsSection projectId="p-1" canEdit />)
    expect(await screen.findByTestId('credentials-error')).toBeInTheDocument()
    expect(screen.queryByTestId('credentials-add-btn')).toBeNull()
  })

  it.each([403, 404])(
    'of the legend with %d hides it: a refusal is not "none yet"',
    async (status) => {
      get.mockRejectedValue(refused(status))
      show(<ProjectLegendSection projectId="p-1" canAccess />)
      expect(screen.getByTestId('legend-section')).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByTestId('legend-section')).toBeNull())
    },
  )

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

describe('a failed refresh', () => {
  it('keeps the old legend, says it is old and asks again', async () => {
    get.mockRejectedValueOnce(refused(400)).mockResolvedValueOnce({ data: LEGEND })
    show(<ProjectLegendSection projectId="p-1" canAccess />, holding('legend', LEGEND))
    const stale = await screen.findByTestId('legend-stale')
    expect(stale).toHaveTextContent('Не вдалося оновити легенду. Показано завантажену раніше.')
    expect(screen.getByTestId('legend-fullname')).toHaveTextContent('Persona Kit')
    // The notice stays over the open form too: the form was filled from the old answer.
    await userEvent.click(screen.getByTestId('legend-edit-button'))
    await userEvent.click(
      within(screen.getByTestId('legend-stale')).getByRole('button', { name: 'Повторити' }),
    )
    await waitFor(() => expect(screen.queryByTestId('legend-stale')).toBeNull())
    expect(screen.getByDisplayValue('Persona Kit')).toBeInTheDocument()
  })

  it('after "none yet" offers no new legend: somebody may have written it since', async () => {
    get.mockRejectedValueOnce(refused(400))
    show(<ProjectLegendSection projectId="p-1" canAccess />, holding('legend', null))
    expect(await screen.findByTestId('legend-error')).toBeInTheDocument()
    expect(screen.queryByTestId('legend-edit-button')).toBeNull()
  })

  it('does not close a new legend that is being typed', async () => {
    const client = holding('legend', null)
    get.mockResolvedValueOnce({ data: null })
    show(<ProjectLegendSection projectId="p-1" canAccess />, client)
    await userEvent.click(await screen.findByTestId('legend-edit-button'))
    await userEvent.type(screen.getAllByRole('textbox')[0]!, 'half')
    get.mockRejectedValueOnce(refused(400))
    await client.invalidateQueries()
    expect(await screen.findByTestId('legend-stale')).toBeInTheDocument()
    expect(screen.getByDisplayValue('half')).toBeInTheDocument()
  })

  it('keeps the old passwords, says they are old and asks again', async () => {
    get.mockRejectedValueOnce(refused(400)).mockResolvedValueOnce({ data: [] })
    show(<ProjectCredentialsSection projectId="p-1" canEdit />, holding('credentials', [PASSWORD]))
    const stale = await screen.findByTestId('credentials-stale')
    expect(stale).toHaveTextContent('Не вдалося оновити паролі. Показано завантажені раніше.')
    expect(screen.getByText('Mail')).toBeInTheDocument()
    await userEvent.click(within(stale).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('Немає збережених паролів')).toBeInTheDocument()
    expect(screen.queryByTestId('credentials-stale')).toBeNull()
  })

  it.each([
    ['legend', LEGEND, <ProjectLegendSection key="l" projectId="p-1" canAccess />],
    ['credentials', [PASSWORD], <ProjectCredentialsSection key="c" projectId="p-1" canEdit />],
  ] as const)('that is refused hides the old %s', async (key, data, node) => {
    get.mockRejectedValue(refused(403))
    show(node, holding(key, data))
    await waitFor(() => expect(screen.queryByTestId(`${key}-section`)).toBeNull())
  })
})
