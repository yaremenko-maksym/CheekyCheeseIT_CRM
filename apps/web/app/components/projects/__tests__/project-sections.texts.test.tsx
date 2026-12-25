/** The legend and the passwords of the project page: what stands where, and what the forms ask for. */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { api } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ api }))

import { ProjectCredentialsSection } from '../ProjectCredentialsSection'
import { ProjectLegendSection } from '../ProjectLegendSection'

const id = (n: number) => `${n}0000000-0000-4000-8000-000000000000`
const LEGEND = {
  id: id(1),
  projectId: id(2),
  fullName: 'Maksym Karpenko',
  dateOfBirth: '1994-03-14',
  address: 'Lviv',
  presentedRole: 'Lead Engineer',
  presentedStack: 'React',
  backstory: 'Six years',
  hobbies: 'Chess',
  notes: 'Kept',
  entries: [
    {
      id: id(3),
      legendId: id(1),
      authorId: id(4),
      authorName: 'Ihor Sydorenko',
      text: 'Client called',
      eventDate: null,
      createdAt: '2026-12-03T10:00:00.000Z',
    },
  ],
  createdAt: '2026-02-03T10:00:00.000Z',
  updatedAt: '2026-02-03T10:00:00.000Z',
}
const refused = (status: number) => Object.assign(new Error('refused'), { response: { status } })
const show = (node: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {node}
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
const legend = () => show(<ProjectLegendSection projectId="p-1" canAccess />)
const heading = (name: string) => screen.getByRole('heading', { name })

beforeEach(async () => {
  await loadCatalog('uk')
  vi.resetAllMocks()
  api.get.mockResolvedValue({ data: LEGEND })
})
afterEach(cleanup)

describe('the legend of the project page', () => {
  it('shows every field under its name, and the log with its day and author', async () => {
    legend()
    await screen.findByTestId('legend-readonly')
    expect(heading('Легенда')).toBeInTheDocument()
    const rows = screen.getAllByTestId('project-info-row').map((row) => row.textContent)
    expect(rows).toEqual([
      'ПІБMaksym Karpenko',
      'Дата народження14.03.1994',
      'АдресаLviv',
      'Посада для клієнтаLead Engineer',
      'Стек для клієнтаReact',
      'БексториSix years',
      'ХобіChess',
      'ПриміткиKept',
    ])
    expect(screen.getByTestId('legend-entries')).toHaveTextContent('Журнал')
    expect(screen.getByTestId('legend-entry')).toHaveTextContent(
      /^03\.12\.26, Ihor Sydorenko:Client called$|^03\.12\.2026, Ihor Sydorenko:Client called$/,
    )
  })

  it('offers no new legend while the first answer is on its way', async () => {
    api.get.mockReturnValue(new Promise(() => {}))
    legend()
    expect(heading('Легенда')).toBeInTheDocument()
    expect(screen.queryByTestId('legend-edit-button')).toBeNull()
    expect(screen.queryByTestId('legend-error')).toBeNull()
  })

  it('keeps its heading when it did not load', async () => {
    api.get.mockRejectedValue(refused(400))
    legend()
    await screen.findByTestId('legend-error')
    expect(heading('Легенда')).toBeInTheDocument()
  })

  it('the form keeps the heading and says what goes where', async () => {
    legend()
    await userEvent.click(await screen.findByTestId('legend-edit-button'))
    expect(heading('Легенда')).toBeInTheDocument()
    for (const hint of [
      'Коротка історія для клієнтської компанії',
      'Читання, плавання',
      'Додаткова інформація',
    ])
      expect(screen.getByPlaceholderText(hint)).toBeInTheDocument()
  })

  it('«Зберегти запис» sends a text once and keeps its words and focus meanwhile', async () => {
    let answer!: (value: unknown) => void
    api.post.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    legend()
    await userEvent.click(await screen.findByTestId('legend-add-entry-button'))
    const save = screen.getByRole('button', { name: 'Зберегти запис' })
    await userEvent.type(screen.getByPlaceholderText('Новий запис у журнал легенди'), '  ')
    await userEvent.click(save)
    expect(api.post).not.toHaveBeenCalled()

    await userEvent.type(screen.getByTestId('legend-entry-input'), '  ')
    expect(screen.getByRole('button', { name: 'Зберегти запис' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await userEvent.clear(screen.getByTestId('legend-entry-input'))
    await userEvent.type(screen.getByTestId('legend-entry-input'), 'Call ')
    await userEvent.click(save)
    expect(save).toHaveAttribute('aria-busy', 'true')
    expect(save).toHaveFocus()
    expect(save).toHaveTextContent(/^Зберегти запис$/)
    await userEvent.click(save)
    expect(api.post.mock.calls).toEqual([['/projects/p-1/legend/entries', { text: 'Call' }]])

    await act(async () => answer({ data: LEGEND }))
    await waitFor(() => expect(screen.queryByTestId('legend-entry-form')).toBeNull())
    await userEvent.click(screen.getByTestId('legend-add-entry-button'))
    expect(screen.getByTestId('legend-entry-input')).toHaveValue('')
  })

  it('a refused entry keeps its text', async () => {
    api.post.mockRejectedValueOnce(refused(400))
    legend()
    await userEvent.click(await screen.findByTestId('legend-add-entry-button'))
    await userEvent.type(screen.getByTestId('legend-entry-input'), 'Call')
    const save = screen.getByRole('button', { name: 'Зберегти запис' })
    await userEvent.click(save)
    await waitFor(() => expect(save).not.toHaveAttribute('aria-busy'))
    expect(screen.getByTestId('legend-entry-input')).toHaveValue('Call')
  })
})

describe('the passwords of the project page', () => {
  const passwords = (canEdit = true) =>
    show(<ProjectCredentialsSection projectId="p-1" canEdit={canEdit} />)

  it('are not there for a viewer the API refuses', async () => {
    api.get.mockRejectedValue(refused(403))
    passwords()
    await waitFor(() => expect(screen.queryByRole('heading')).toBeNull())
    expect(screen.queryByTestId('credentials-section')).toBeNull()
  })

  it('have a heading, and one warning when they did not load', async () => {
    api.get.mockRejectedValue(refused(400))
    passwords()
    await screen.findByTestId('credentials-error')
    expect(heading('Паролі проєкту')).toBeInTheDocument()
    expect(screen.queryByTestId('credentials-stale')).toBeNull()
  })

  it('the form says what the notes are for', async () => {
    api.get.mockResolvedValue({ data: [] })
    passwords()
    await userEvent.click(await screen.findByTestId('credentials-add-btn'))
    const form = within(await screen.findByRole('dialog'))
    expect(form.getByPlaceholderText('Додаткова інформація')).toBeInTheDocument()
  })
})
