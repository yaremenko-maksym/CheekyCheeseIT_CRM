/**
 * `/legend`: the cards, the two forms that write the whole legend by its changed fields, the log
 * entry that asks first, and what each write says when it was refused, unanswered or overtaken.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { pressAt } from '@/test/press-at'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useLingui } from '@lingui/react'
import { kyivToday, type Legend } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { viewer, route, get, put, post, toastError } = vi.hoisted(() => ({
  viewer: { role: 'JUNIOR' as string, id: 'junior-1' },
  route: { search: {} as { project?: string }, navigate: vi.fn() },
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewer.id ? { id: viewer.id, role: viewer.role, displayName: 'Viewer' } : null,
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => route.navigate,
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => route.search }),
}))
vi.mock('@/lib/axios', () => ({
  api: { get, put, post, patch: vi.fn(), delete: vi.fn() },
}))

import { clearSnackbars, useVisibleFeedback } from '@/lib/undo-toast'
import { Route } from '../legend'
import { project } from '../projects/__tests__/project-fixture'
import { clearWrites } from '../projects/project-writes'
import { DOCK_ROOM } from '../projects/components/ProjectFormPanel'

const failure = (status?: number) =>
  Object.assign(new Error('failed'), status ? { response: { status } } : {})
const uuid = (n: number) => `3c0f2a9e-8f0b-4c39-9d0a-1f3f6d1c000${n}`
const entry = (n: number, over: Partial<Legend['entries'][number]> = {}) => ({
  id: uuid(n),
  legendId: uuid(1),
  authorId: uuid(9),
  authorName: 'Ihor Sydorenko',
  text: `Entry ${n}`,
  eventDate: `2026-11-0${n}`,
  createdAt: `2026-12-0${n}T10:00:00.000Z`,
  ...over,
})
const LEGEND: Legend = {
  id: uuid(1),
  projectId: uuid(2),
  fullName: 'Maksym Karpenko',
  dateOfBirth: '1994-03-14',
  address: 'Lviv',
  presentedRole: 'Senior Frontend Engineer',
  presentedStack: 'React',
  backstory: 'Six years in product teams',
  hobbies: null,
  notes: 'kept',
  entries: [entry(3), entry(4, { eventDate: null, authorName: null })],
  createdAt: '2026-09-01T10:00:00.000Z',
  updatedAt: '2026-09-01T10:00:00.000Z',
}

/** What the server holds; `put` and `post` write into it like the API does. */
let server: Legend | null
let readLegend: () => Promise<Legend | null>

/** The snackbars live in the shell; a plain list of them is enough here. */
function Feedback() {
  const { i18n } = useLingui()
  return (
    <ul data-testid="feedback">
      {useVisibleFeedback().map(({ id, message, action }) => (
        <li key={id}>
          {i18n._(message)}
          {action ? <button onClick={action.run}>{i18n._(action.label)}</button> : null}
        </li>
      ))}
    </ul>
  )
}

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const tree = () => (
    <QueryClientProvider client={client}>
      <Page />
      <Feedback />
    </QueryClientProvider>
  )
  const view = render(tree(), { wrapper: I18nTestProvider })
  return { client, again: () => view.rerender(tree()) }
}
const openForm = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name }))
  await screen.findByRole('dialog')
}
const retype = async (field: HTMLElement, text: string) => {
  await userEvent.clear(field)
  await userEvent.type(field, text)
}
const submit = () => userEvent.click(screen.getByTestId('project-form-submit'))
/** Day `day` of the month the calendar of `field` opens on. */
const pickDay = async (field: HTMLElement, day: number) => {
  await userEvent.click(field)
  await userEvent.click(
    within(await screen.findByRole('grid')).getByText(String(day), { selector: 'button' }),
  )
}
/** A day of this month that is not today. */
const pickOtherDay = async () => {
  const day = kyivToday().endsWith('-15') ? 16 : 15
  await pickDay(screen.getByLabelText('Дата події, необов’язково'), day)
  return `${kyivToday().slice(0, 8)}${day}`
}
const setOnline = (online: boolean) =>
  act(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  })
const formClosed = () =>
  waitFor(() => expect(screen.queryByTestId('project-form-submit')).toBeNull())

beforeEach(async () => {
  await loadCatalog('uk')
  viewer.role = 'JUNIOR'
  viewer.id = 'junior-1'
  route.search = {}
  route.navigate.mockClear()
  toastError.mockClear()
  clearWrites()
  clearSnackbars()
  server = LEGEND
  readLegend = async () => server
  get.mockReset()
  get.mockImplementation(async (url: string) => ({
    data: url === '/projects' ? [project('Alpha'), project('Beta')] : await readLegend(),
  }))
  put.mockReset()
  put.mockImplementation(async (_url: string, body: Partial<Legend>) => {
    server = { ...(server ?? { ...LEGEND, entries: [] }), ...body }
    return { data: server }
  })
  post.mockReset()
  post.mockImplementation(async (_url: string, body: { text: string; eventDate: string }) => {
    server = { ...LEGEND, entries: [...LEGEND.entries, entry(5, body)] }
    return { data: server }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  // Whatever a test did to the connection, the next one starts with it.
  onlineManager.setOnline(true)
})

describe('/legend: what it shows', () => {
  it('shows the persona, the cover story and the log, the newest entry first', async () => {
    renderPage()
    const persona = await screen.findByTestId('legend-persona-block')
    expect(persona).toHaveTextContent('ПІБMaksym Karpenko')
    expect(persona).toHaveTextContent('Дата народження14.03.1994')
    expect(persona).toHaveTextContent('АдресаLviv')
    expect(persona).toHaveTextContent('ХобіНе вказано')
    const cover = screen.getByTestId('legend-cover-block')
    expect(cover).toHaveTextContent('Посада для клієнтаSenior Frontend Engineer')
    expect(cover).toHaveTextContent('Стек для клієнтаReact')
    expect(cover).toHaveTextContent('Six years in product teams')
    const [first, second] = screen.getAllByTestId('legend-entry-item')
    expect(first).toHaveTextContent('04.12.2026Entry 4Невідомо')
    expect(second).toHaveTextContent('03.11.2026Entry 3Ihor Sydorenko')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('says of each part that it is empty, and offers to fill it in', async () => {
    server = null
    renderPage()
    expect(await screen.findByText('Персону ще не заповнено')).toBeVisible()
    expect(screen.getByText('Кавер-сторі ще не заповнено')).toBeVisible()
    expect(screen.getByText('Записів ще немає')).toBeVisible()
    for (const name of ['Заповнити персону', 'Заповнити кавер-сторі'])
      expect(screen.getByRole('button', { name })).toHaveTextContent(/^Заповнити$/)
  })

  it.each(['presentedRole', 'presentedStack', 'backstory'] as const)(
    'shows a cover story of the %s alone',
    async (field) => {
      server = { ...LEGEND, presentedRole: null, presentedStack: null, backstory: null }
      server[field] = 'only this'
      renderPage()
      const cover = await screen.findByTestId('legend-cover-block')
      expect(cover).toHaveTextContent('only this')
      expect(within(cover).getAllByText('Не вказано')).toHaveLength(2)
    },
  )

  it('does not call a failed load an empty legend', async () => {
    readLegend = () => Promise.reject(failure(400))
    renderPage()
    const error = await screen.findByTestId('legend-error')
    expect(screen.queryByText('Персону ще не заповнено')).toBeNull()
    readLegend = async () => server
    await userEvent.click(within(error).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId('legend-persona-block')).toBeVisible()
  })

  it('offers no writes to a viewer the API gives no legend', async () => {
    readLegend = () => Promise.reject(failure(403))
    renderPage()
    await screen.findByText('Персону ще не заповнено')
    expect(screen.queryByRole('button', { name: /Заповнити|Редагувати|Додати/ })).toBeNull()
  })

  it('shows the project of the address and keeps the choice there', async () => {
    route.search = { project: 'Beta' }
    renderPage()
    await screen.findByTestId('legend-persona-block')
    expect(get).toHaveBeenCalledWith('/projects/Beta/legend')
    await userEvent.click(within(screen.getByTestId('project-switcher')).getByText('Alpha'))
    expect(route.navigate).toHaveBeenCalledWith({
      to: '/legend',
      search: { project: 'Alpha' },
      replace: true,
    })
  })

  describe('a project of the address that is not among the own ones', () => {
    const projects = (answer: () => Promise<unknown>) =>
      get.mockImplementation(async (url: string) => ({
        data: url === '/projects' ? await answer() : LEGEND,
      }))
    const openedLegends = () =>
      get.mock.calls.map(([url]) => url as string).filter((url) => url.endsWith('/legend'))

    it('opens nothing by itself, says so and offers the own projects', async () => {
      route.search = { project: 'Foreign' }
      renderPage()
      const block = await screen.findByTestId('my-project-unavailable')
      expect(block).toHaveTextContent('Цей проєкт недоступний')
      expect(block).toHaveTextContent('Відкрийте один зі своїх проєктів.')
      expect(
        within(block)
          .getAllByRole('button')
          .map((b) => b.textContent),
      ).toEqual(['Alpha', 'Beta'])
      expect(screen.queryByTestId('project-switcher')).toBeNull()
      expect(openedLegends()).toEqual([])
      await userEvent.click(within(block).getByRole('button', { name: 'Beta' }))
      expect(route.navigate).toHaveBeenCalledWith({
        to: '/legend',
        search: { project: 'Beta' },
        replace: true,
      })
    })

    it('one own project is one button, and the title takes the focus after it', async () => {
      projects(async () => [project('Alpha')])
      route.search = { project: 'Foreign' }
      const { again } = renderPage()
      const own = await screen.findByRole('button', { name: 'Alpha' })
      await userEvent.click(own)
      route.search = { project: 'Alpha' }
      again()
      await screen.findByTestId('legend-persona-block')
      const heading = screen.getByRole('heading', { level: 1 })
      expect(heading).toHaveFocus()
      // It takes the focus from the page, and is no stop of the Tab key.
      expect(heading).toHaveAttribute('tabindex', '-1')
    })

    it('a project the person has left is not replaced by another one', async () => {
      route.search = { project: 'Beta' }
      const { client } = renderPage()
      await screen.findByTestId('legend-persona-block')
      projects(async () => [project('Alpha')])
      await act(() => client.invalidateQueries())
      expect(await screen.findByTestId('my-project-unavailable')).toBeInTheDocument()
      expect(screen.queryByTestId('legend-persona-block')).toBeNull()
      expect(openedLegends()).not.toContain('/projects/Alpha/legend')
    })

    it('waits for a list that is still loading, and for one from before', async () => {
      let answer: (list: unknown) => void = () => {}
      const later = () => new Promise((done) => (answer = done))
      projects(later)
      route.search = { project: 'Gamma' }
      const { client } = renderPage()
      expect(screen.queryByTestId('my-project-unavailable')).toBeNull()
      await act(async () => answer([project('Alpha')]))
      expect(await screen.findByTestId('my-project-unavailable')).toBeInTheDocument()

      cleanup()
      projects(later)
      renderPage(client)
      expect(screen.queryByTestId('my-project-unavailable')).toBeNull()
      expect(screen.getByTestId('legend-page')).toHaveAttribute('aria-busy', 'true')
      await act(async () => answer([project('Alpha'), project('Gamma')]))
      expect(await screen.findByTestId('legend-persona-block')).toBeInTheDocument()
      expect(openedLegends()).toEqual(['/projects/Gamma/legend'])
    })

    it('does not wait where nothing can change what is on the screen', async () => {
      const never = () => new Promise(() => {})
      route.search = { project: 'Alpha' }
      const { client } = renderPage()
      await screen.findByTestId('legend-persona-block')

      // A known project shows at once, though the list is being read again.
      cleanup()
      projects(never)
      await act(async () => void client.invalidateQueries({ refetchType: 'none' }))
      renderPage(client)
      expect(screen.getByTestId('legend-persona-block')).toBeInTheDocument()

      // Without a connection no newer list comes.
      cleanup()
      await act(() => client.cancelQueries())
      onlineManager.setOnline(false)
      route.search = { project: 'Foreign' }
      renderPage(client)
      expect(screen.getByTestId('my-project-unavailable')).toBeInTheDocument()
    })

    it('stays on the screen while the list is read once more', async () => {
      route.search = { project: 'Foreign' }
      const { client } = renderPage()
      await screen.findByTestId('my-project-unavailable')
      projects(() => new Promise(() => {}))
      // react-query tells the page a tick later.
      await act(async () => {
        void client.invalidateQueries()
        await new Promise((done) => setTimeout(done, 20))
      })
      expect(client.isFetching()).toBe(1)
      expect(screen.getByTestId('my-project-unavailable')).toBeInTheDocument()
      expect(screen.getByTestId('legend-page')).not.toHaveAttribute('aria-busy', 'true')
    })

    it('takes no press under a form that is still open', async () => {
      route.search = { project: 'Beta' }
      const { client } = renderPage()
      await openForm('Редагувати персону')
      projects(async () => [project('Alpha')])
      await act(() => client.invalidateQueries())
      const block = await screen.findByTestId('my-project-unavailable')
      expect(block.matches('[inert] *')).toBe(true)
    })

    it('a known project of a fresh list is not read again', async () => {
      route.search = { project: 'Alpha' }
      const { client } = renderPage()
      await screen.findByTestId('legend-persona-block')
      cleanup()
      get.mockClear()
      renderPage(client)
      expect(get).not.toHaveBeenCalledWith('/projects')
      route.search = {}
      cleanup()
      renderPage(client)
      expect(get).not.toHaveBeenCalledWith('/projects')
    })

    it('a list from long ago is read again', async () => {
      route.search = {}
      const { client } = renderPage()
      await screen.findByTestId('legend-persona-block')
      cleanup()
      client.setQueryData(['junior', 'projects'], [project('Alpha')], {
        updatedAt: Date.now() - 6 * 60_000,
      })
      get.mockClear()
      renderPage(client)
      expect(get).toHaveBeenCalledWith('/projects')
    })

    it('without any own project it says that there is none yet', async () => {
      projects(async () => [])
      route.search = { project: 'Foreign' }
      renderPage()
      expect(await screen.findByTestId('my-project-none')).toBeInTheDocument()
      expect(screen.queryByTestId('my-project-unavailable')).toBeNull()
    })
  })

  it.each(['SENIOR', 'DROP'])('sends a %s to the profile', (role) => {
    viewer.role = role
    renderPage()
    expect(route.navigate).toHaveBeenCalledWith({ to: '/profile', replace: true })
    expect(screen.queryByTestId('legend-page')).toBeNull()
  })

  it('sends them there as soon as it is known who they are', () => {
    viewer.id = ''
    const { again } = renderPage()
    expect(route.navigate).not.toHaveBeenCalled()
    viewer.id = 'senior-1'
    viewer.role = 'SENIOR'
    again()
    expect(route.navigate).toHaveBeenCalledWith({ to: '/profile', replace: true })
  })

  it.each(['JUNIOR', 'ADMIN', 'HR'])('lets a %s stay', async (role) => {
    viewer.role = role
    renderPage()
    expect(await screen.findByTestId('legend-persona-block')).toBeVisible()
    expect(route.navigate).not.toHaveBeenCalled()
  })

  it('shows nothing while nobody is signed in', () => {
    viewer.id = ''
    renderPage()
    expect(screen.queryByTestId('legend-page')).toBeNull()
    expect(route.navigate).not.toHaveBeenCalled()
  })

  it('reads any address without an error', () => {
    const { validateSearch } = (
      Route as unknown as { options: { validateSearch: (s: unknown) => unknown } }
    ).options
    expect(validateSearch({ project: 'p1', other: 1 })).toEqual({ project: 'p1' })
  })

  it('names a cover story that is there «Редагувати»', async () => {
    renderPage()
    expect(await screen.findByRole('button', { name: 'Редагувати кавер-сторі' })).toHaveTextContent(
      /^Редагувати$/,
    )
  })

  it('names what is there «Редагувати» and what is not «Заповнити»', async () => {
    server = { ...LEGEND, presentedRole: null, presentedStack: null, backstory: null }
    renderPage()
    expect(await screen.findByRole('button', { name: 'Редагувати персону' })).toHaveTextContent(
      /^Редагувати$/,
    )
    expect(screen.getByRole('button', { name: 'Заповнити кавер-сторі' })).toHaveTextContent(
      /^Заповнити$/,
    )
  })

  it('says offline that changes are not saved, and nothing of passwords', async () => {
    renderPage()
    await screen.findByTestId('legend-persona-block')
    setOnline(false)
    expect(screen.getByTestId('projects-offline')).toHaveTextContent(
      'Немає з’єднання. Показано останні завантажені дані. Зміни зараз не збережуться.',
    )
  })

  it('says which part did not load', async () => {
    readLegend = () => Promise.reject(failure(400))
    renderPage()
    expect(await screen.findByTestId('legend-error')).toHaveTextContent(
      'Не вдалося завантажити легенду.',
    )
  })

  it('makes room for an open form, and only for an open one', async () => {
    renderPage()
    const column = screen.getByTestId('legend-page-column')
    await screen.findByTestId('legend-persona-block')
    expect(column).not.toHaveClass(...DOCK_ROOM.split(' '))
    await openForm('Редагувати персону')
    expect(column).toHaveClass(...DOCK_ROOM.split(' '))
  })

  it('closes an open form when another account comes', async () => {
    const { again } = renderPage()
    await openForm('Редагувати персону')
    viewer.id = 'junior-2'
    again()
    await formClosed()
    expect(screen.getByTestId('legend-page')).toBeInTheDocument()
  })
})

describe('/legend: saving the persona', () => {
  it('sends the changed field over what the server has now, and says so', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    // A colleague changed another field meanwhile.
    server = { ...LEGEND, presentedStack: 'Vue' }
    await submit()
    await formClosed()
    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0]).toEqual([
      '/projects/Alpha/legend',
      {
        fullName: 'Maksym Karpenko',
        dateOfBirth: '1994-03-14',
        address: 'Kyiv',
        presentedRole: 'Senior Frontend Engineer',
        presentedStack: 'Vue',
        backstory: 'Six years in product teams',
        hobbies: null,
        notes: 'kept',
      },
    ])
    expect(screen.getByTestId('legend-persona-block')).toHaveTextContent('АдресаKyiv')
    expect(screen.getByTestId('feedback')).toHaveTextContent('Персону збереженоСкасувати')
  })

  it('puts the old text back, and leaves alone what others wrote since', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    await submit()
    await formClosed()
    server = { ...server!, hobbies: 'Chess' }
    await userEvent.click(
      within(screen.getByTestId('feedback')).getByRole('button', { name: 'Скасувати' }),
    )
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(server).toMatchObject({ address: 'Lviv', hobbies: 'Chess' })
    await waitFor(() =>
      expect(screen.getByTestId('legend-persona-block')).toHaveTextContent('АдресаLviv'),
    )
  })

  it('does not undo over the text of somebody else', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    await submit()
    await formClosed()
    server = { ...server!, address: 'Odesa' }
    await userEvent.click(
      within(screen.getByTestId('feedback')).getByRole('button', { name: 'Скасувати' }),
    )
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('Не скасовано: ці поля вже змінив хтось інший.'),
    )
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('has nothing to put back after the first save', async () => {
    server = null
    renderPage()
    await openForm('Заповнити персону')
    await userEvent.type(screen.getByLabelText('ПІБ'), 'Anna Kit')
    await submit()
    await formClosed()
    expect(put.mock.calls[0]?.[1]).toMatchObject({ fullName: 'Anna Kit', address: null })
    expect(screen.getByTestId('feedback')).toHaveTextContent(/^Персону збережено$/)
  })

  it('offers the known name and address, and takes them as they are', async () => {
    viewer.role = 'ADMIN'
    server = {
      ...LEGEND,
      fullName: 'Set',
      address: null,
      defaults: { fullName: 'Offered', address: 'Offered street' },
    }
    renderPage()
    await openForm('Редагувати персону')
    expect(screen.getByLabelText('ПІБ')).toHaveValue('Set')
    expect(screen.getByLabelText('Адреса')).toHaveValue('Offered street')
    await submit()
    await formClosed()
    expect(put.mock.calls[0]?.[1]).toMatchObject({ fullName: 'Set', address: 'Offered street' })
  })

  it('wants a name, and points at the field', async () => {
    renderPage()
    await openForm('Редагувати персону')
    const name = screen.getByLabelText('ПІБ')
    await retype(name, '  ')
    await submit()
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть ПІБ персони')
    expect(name).toBeInvalid()
    expect(name).toHaveFocus()
    expect(name).toHaveAccessibleDescription('Вкажіть ПІБ персони')
    expect(put).not.toHaveBeenCalled()
    await userEvent.type(name, 'A')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes without a question and without a request when nothing changed', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await submit()
    await formClosed()
    expect(put).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledTimes(2)
    await openForm('Редагувати персону')
    await userEvent.click(screen.getByTestId('project-form-cancel'))
    expect(screen.queryByTestId('project-form-discard')).toBeNull()
    await formClosed()
  })

  it('asks before typed text is lost, and starts afresh the next time', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    await userEvent.click(screen.getByTestId('project-form-cancel'))
    const question = within(await screen.findByTestId('project-form-discard'))
    await userEvent.click(question.getByRole('button', { name: 'Закрити' }))
    await formClosed()
    await openForm('Редагувати персону')
    expect(screen.getByLabelText('Адреса')).toHaveValue('Lviv')
  })
})

describe('/legend: the two forms', () => {
  it.each([
    ['Редагувати персону', 'Персона', 'Ім’я, дата народження, адреса й хобі для клієнта.', 'ПІБ'],
    [
      'Редагувати кавер-сторі',
      'Кавер-сторі',
      'Посада, стек і бекстори для клієнта.',
      'Посада для клієнта',
    ],
  ])('«%s» opens its own form, without an error in it', async (open, title, what, field) => {
    renderPage()
    await openForm(open)
    const form = screen.getByRole('dialog', { name: title })
    expect(form).toHaveAccessibleDescription(what)
    expect(within(form).getByLabelText(field)).toBeInTheDocument()
    expect(within(form).queryByRole('alert')).toBeNull()
    expect(within(form).getByRole('button', { name: 'Зберегти' })).toBeInTheDocument()
  })

  it('a missing name is marked until a name is typed, not until any field is', async () => {
    renderPage()
    await openForm('Редагувати персону')
    const name = screen.getByLabelText('ПІБ')
    await userEvent.clear(name)
    await submit()
    expect(name).toBeInvalid()
    await userEvent.type(screen.getByLabelText('Хобі'), 'Chess')
    expect(screen.getByRole('alert')).toHaveTextContent('Вкажіть ПІБ персони')
    await userEvent.type(name, 'A')
    expect(name).toBeValid()
  })

  it('offers nothing where the API offers nothing', async () => {
    server = { ...LEGEND, address: null }
    renderPage()
    await openForm('Редагувати персону')
    expect(screen.getByLabelText('Адреса')).toHaveValue('')
  })

  it('offers the known address for an empty one; the cover story does not take it', async () => {
    viewer.role = 'ADMIN'
    server = {
      ...LEGEND,
      address: null,
      defaults: { fullName: 'Offered', address: 'Offered street' },
    }
    renderPage()
    await openForm('Редагувати персону')
    expect(screen.getByLabelText('Адреса')).toHaveValue('Offered street')
    await userEvent.click(screen.getByTestId('project-form-cancel'))
    await formClosed()
    await openForm('Редагувати кавер-сторі')
    await retype(screen.getByLabelText('Стек для клієнта'), 'Vue')
    await submit()
    await formClosed()
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      address: null,
      presentedStack: 'Vue',
    })
  })

  it('the day of birth goes with the rest', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await pickDay(screen.getByLabelText('Дата народження'), 15)
    await submit()
    await formClosed()
    expect(put.mock.calls[0]?.[1]).toMatchObject({ dateOfBirth: '1994-03-15' })
  })
})

describe('/legend: what is read again, and when', () => {
  const legendReads = () => get.mock.calls.filter(([url]) => url !== '/projects').length
  const kyiv = async () => {
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
  }

  it('the answer of a save is on the screen before the next read is', async () => {
    renderPage()
    await kyiv()
    put.mockImplementationOnce(async (_url: string, body: Partial<Legend>) => {
      readLegend = () => new Promise(() => {})
      return { data: { ...LEGEND, ...body } }
    })
    await submit()
    await formClosed()
    expect(screen.getByTestId('legend-persona-block')).toHaveTextContent('АдресаKyiv')
    // One when the page opened, one right before the write, one after it.
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/projects',
      ...Array(3).fill('/projects/Alpha/legend'),
    ])
  })

  it('the answer of a new entry is on the screen before the next read is', async () => {
    renderPage()
    await openForm('Додати запис')
    await userEvent.type(screen.getByLabelText('Запис'), 'Call')
    post.mockImplementationOnce(async (_url: string, body: { text: string }) => {
      readLegend = () => new Promise(() => {})
      return { data: { ...LEGEND, entries: [...LEGEND.entries, entry(5, body)] } }
    })
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    await formClosed()
    expect(screen.getAllByTestId('legend-entry-item')).toHaveLength(3)
    expect(legendReads()).toBe(2)
  })

  it('a refused save says so, reads the legend again and keeps the old one meanwhile', async () => {
    renderPage()
    await kyiv()
    put.mockImplementationOnce(() => {
      readLegend = () => new Promise(() => {})
      return Promise.reject({ response: { status: 403 } })
    })
    await submit()
    await waitFor(() =>
      expect(toastError.mock.calls).toEqual([['Не вдалося зберегти легенду. Спробуйте ще раз']]),
    )
    expect(legendReads()).toBe(3)
    expect(screen.getByTestId('legend-persona-block')).toHaveTextContent('АдресаLviv')
  })

  it('a refused entry says so, reads the legend again and keeps the old one meanwhile', async () => {
    renderPage()
    await openForm('Додати запис')
    await userEvent.type(screen.getByLabelText('Запис'), 'Call')
    post.mockImplementationOnce(() => {
      readLegend = () => new Promise(() => {})
      return Promise.reject({ response: { status: 403 } })
    })
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    await waitFor(() =>
      expect(toastError.mock.calls).toEqual([['Не вдалося додати запис. Спробуйте ще раз']]),
    )
    expect(legendReads()).toBe(2)
    expect(screen.getAllByTestId('legend-entry-item')).toHaveLength(2)
    expect(screen.getByTestId('feedback')).toHaveTextContent(/^$/)
  })

  it('what was not sent asks for nothing', async () => {
    renderPage()
    await kyiv()
    setOnline(false)
    await submit()
    await userEvent.click(screen.getByTestId('project-form-cancel'))
    await userEvent.click(await screen.findByRole('button', { name: 'Закрити' }))
    await formClosed()
    await openForm('Додати запис')
    await userEvent.type(screen.getByLabelText('Запис'), 'Call')
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('feedback')).toHaveTextContent(/^$/)
    setOnline(true)
    expect(legendReads()).toBe(1)
  })

  it('an undo says when another save is on its way, and nothing when it went through', async () => {
    renderPage()
    await kyiv()
    await submit()
    await formClosed()
    await openForm('Додати запис')
    await userEvent.type(screen.getByLabelText('Запис'), 'Call')
    let answer!: () => void
    post.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({ data: server }))),
    )
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    const undo = () =>
      act(async () => {
        fireEvent.click(within(screen.getByTestId('feedback')).getByText('Скасувати'))
      })
    await undo()
    await waitFor(() =>
      expect(toastError.mock.calls).toEqual([['Не скасовано: ще триває інший запис.']]),
    )
    await act(async () => answer())
    await formClosed()
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('an undo that went through brings no error', async () => {
    renderPage()
    await kyiv()
    await submit()
    await formClosed()
    await userEvent.click(within(screen.getByTestId('feedback')).getByText('Скасувати'))
    await waitFor(() =>
      expect(screen.getByTestId('legend-persona-block')).toHaveTextContent('АдресаLviv'),
    )
    expect(toastError).not.toHaveBeenCalled()
  })
})

describe('/legend: saving the cover story', () => {
  it('sends the three fields of the cover story', async () => {
    renderPage()
    await openForm('Редагувати кавер-сторі')
    expect(screen.queryByLabelText('ПІБ')).toBeNull()
    await retype(screen.getByLabelText('Посада для клієнта'), 'Lead')
    await retype(screen.getByLabelText('Стек для клієнта'), 'Go')
    await userEvent.clear(screen.getByLabelText('Бекстори'))
    await submit()
    await formClosed()
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      fullName: 'Maksym Karpenko',
      presentedRole: 'Lead',
      presentedStack: 'Go',
      backstory: null,
    })
    expect(screen.getByTestId('feedback')).toHaveTextContent('Кавер-сторі збережено')
  })

  it('gives a cover story without a persona a name, as the API wants one', async () => {
    server = null
    renderPage()
    await openForm('Заповнити кавер-сторі')
    await userEvent.type(screen.getByLabelText('Посада для клієнта'), 'Lead')
    await submit()
    await formClosed()
    expect(put.mock.calls[0]?.[1]).toMatchObject({ fullName: 'Персона', presentedRole: 'Lead' })
  })
})

describe('/legend: a save that did not go through', () => {
  it('shows what somebody else wrote and sends nothing until the user presses again', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    server = { ...LEGEND, address: 'Odesa', hobbies: 'Chess' }
    await submit()
    expect(await screen.findByTestId('legend-clash')).toHaveTextContent('Odesa')
    expect(put).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Адреса')).toHaveValue('Kyiv')
    expect(screen.getByLabelText('Хобі')).toHaveValue('Chess')
    await submit()
    await formClosed()
    expect(put.mock.calls[0]?.[1]).toMatchObject({ address: 'Kyiv', hobbies: 'Chess' })
  })

  it('keeps the text after a refusal and can be sent again', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    put.mockRejectedValueOnce(failure(403))
    await submit()
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('Адреса')).toHaveValue('Kyiv')
    await submit()
    await formClosed()
    expect(put).toHaveBeenCalledTimes(2)
  })

  it('is not in doubt when the read before it got no answer: nothing was sent', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    readLegend = () => Promise.reject(failure(500))
    await submit()
    await waitFor(() =>
      expect(toastError.mock.calls[0]?.[0]).toBe(
        'Не вдалося звірити легенду з сервером. Нічого не надіслано.',
      ),
    )
    expect(screen.queryByTestId('project-write-unanswered')).toBeNull()
    expect(put).not.toHaveBeenCalled()
  })

  it('sends nothing offline, neither now nor on reconnect', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    setOnline(false)
    await submit()
    expect(toastError).toHaveBeenCalledWith('Немає з’єднання. Нічого не надіслано.')
    setOnline(true)
    expect(put).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Адреса')).toHaveValue('Kyiv')
  })

  it('without an answer blocks the next write until a check finds it', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    put.mockImplementationOnce(async (_url: string, body: Partial<Legend>) => {
      server = { ...LEGEND, ...body }
      throw failure(502)
    })
    await submit()
    const notice = await screen.findByTestId('project-write-unanswered')
    // One for the page, one before the write: nobody has asked for the check yet.
    const reads = () => get.mock.calls.filter(([url]) => url !== '/projects').length
    expect(reads()).toBe(2)
    await submit()
    expect(put).toHaveBeenCalledTimes(1)
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await formClosed()
    expect(screen.getByTestId('legend-persona-block')).toHaveTextContent('АдресаKyiv')
  })

  it('text typed while the save was in doubt stays, over what the check found', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    put.mockImplementationOnce(async (_url: string, body: Partial<Legend>) => {
      server = { ...LEGEND, ...body, fullName: 'Maksym Kit' }
      throw failure(502)
    })
    await submit()
    const notice = await screen.findByTestId('project-write-unanswered')
    await userEvent.type(screen.getByLabelText('Хобі'), 'Go')
    // The check compares only what was sent, so a name changed by somebody else is no obstacle.
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(screen.getByLabelText('ПІБ')).toHaveValue('Maksym Kit'))
    expect(screen.getByLabelText('Адреса')).toHaveValue('Kyiv')
    expect(screen.getByLabelText('Хобі')).toHaveValue('Go')
  })

  it('an entry without an answer asks for nothing until the check', async () => {
    renderPage()
    await openForm('Додати запис')
    await userEvent.type(screen.getByLabelText('Запис'), 'Call')
    post.mockRejectedValueOnce(failure(502))
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    expect(await screen.findByTestId('project-write-unanswered')).toBeVisible()
    expect(get.mock.calls.filter(([url]) => url !== '/projects')).toHaveLength(1)
    expect(screen.getByTestId('feedback')).toHaveTextContent(/^$/)
  })

  it.each([
    ['both changes', { address: 'Kyiv', hobbies: 'Chess' }, true],
    ['one change of the two', { address: 'Kyiv' }, false],
    ['none of them', {}, false],
  ])('a check that finds %s', async (_what, landed, closes) => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    await userEvent.type(screen.getByLabelText('Хобі'), 'Chess')
    put.mockImplementationOnce(async () => {
      server = { ...LEGEND, ...landed }
      throw failure(502)
    })
    await submit()
    const notice = await screen.findByTestId('project-write-unanswered')
    // Long after the press: the server is not busy with it any more.
    const later = Date.now() + 80_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(screen.queryByTestId('project-write-unanswered')).toBeNull())
    const field = screen.queryByLabelText('Адреса')
    expect(field === null).toBe(closes)
    expect(toastError.mock.calls).toEqual(
      closes ? [] : [['Зміни не збереглися. Можна спробувати ще раз.']],
    )
  })

  it('a slow read before the save takes nothing from the time the server may need', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now')
    get.mockImplementationOnce(async () => {
      clock.mockReturnValue(start + 40_000)
      return { data: LEGEND }
    })
    put.mockRejectedValueOnce(failure(502))
    await submit()
    const notice = await screen.findByTestId('project-write-unanswered')
    clock.mockReturnValue(start + 80_000)
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    expect(await within(notice).findByText(/Сервер ще може зберегти зміни/)).toBeVisible()
  })

  it('an unanswered write is still said when the page is opened again', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    put.mockRejectedValueOnce(failure())
    await submit()
    await screen.findByTestId('project-write-unanswered')
    cleanup()
    renderPage()
    expect(await screen.findByTestId('project-write-unanswered')).toBeVisible()
  })

  it('keeps the block of an unanswered write on the page after the form is closed', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    put.mockRejectedValueOnce(failure())
    await submit()
    await screen.findByTestId('project-write-unanswered')
    await userEvent.click(screen.getByTestId('project-form-cancel'))
    await userEvent.click(await screen.findByRole('button', { name: 'Закрити' }))
    await formClosed()
    const notice = screen.getByTestId('project-write-unanswered')
    // The server does not have it, and may still be busy with it.
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    expect(await within(notice).findByText(/Сервер ще може зберегти зміни/)).toBeVisible()
  })

  it('takes two fast presses for one', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    const button = screen.getByTestId('project-form-submit')
    act(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    await formClosed()
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('keeps the text typed after the press, over what was saved', async () => {
    renderPage()
    await openForm('Редагувати персону')
    await retype(screen.getByLabelText('Адреса'), 'Kyiv')
    let answer = () => {}
    put.mockImplementationOnce(
      (_url: string, body: Partial<Legend>) =>
        new Promise((resolve) => {
          server = { ...LEGEND, ...body, notes: 'theirs' }
          answer = () => resolve({ data: server })
        }),
    )
    await submit()
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    await userEvent.type(screen.getByLabelText('Хобі'), 'Chess')
    await act(async () => answer())
    expect(screen.getByLabelText('Хобі')).toHaveValue('Chess')
    await submit()
    await formClosed()
    expect(put.mock.calls[1]?.[1]).toMatchObject({
      address: 'Kyiv',
      hobbies: 'Chess',
      notes: 'theirs',
    })
  })
})

describe('/legend: a log entry', () => {
  const write = async (text: string) => {
    await openForm('Додати запис')
    await userEvent.type(screen.getByLabelText('Запис'), text)
  }

  it('asks first, shows the entry and sends it once', async () => {
    renderPage()
    await write('  Client asked  ')
    await submit()
    const question = within(await screen.findByTestId('legend-entry-confirm'))
    expect(question.getByText('Client asked')).toBeVisible()
    expect(question.getByText('Змінити чи видалити запис потім не вийде.')).toBeVisible()
    expect(post).not.toHaveBeenCalled()
    const add = question.getByRole('button', { name: 'Додати' })
    act(() => {
      pressAt(add, performance.now())
      pressAt(add, performance.now())
    })
    await formClosed()
    expect(post.mock.calls).toEqual([
      ['/projects/Alpha/legend/entries', { text: 'Client asked', eventDate: kyivToday() }],
    ])
    expect(screen.getAllByTestId('legend-entry-item')).toHaveLength(3)
    expect(screen.getByTestId('feedback')).toHaveTextContent(/^Запис додано$/)
  })

  it('wants a text, and holds it to the limit', async () => {
    renderPage()
    await openForm('Додати запис')
    const field = screen.getByLabelText('Запис')
    expect(field).toHaveAttribute('maxlength', '2000')
    await submit()
    expect(screen.getByRole('alert')).toHaveTextContent('Напишіть, що сталося')
    expect(field).toHaveFocus()
    expect(screen.queryByTestId('legend-entry-confirm')).toBeNull()
    await userEvent.type(field, 'A')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('takes spaces for no text, and has no error before the first press', async () => {
    renderPage()
    await openForm('Додати запис')
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.type(
      screen.getByPlaceholderText('Що сталося? Наприклад, клієнт запитав про освіту.'),
      '   ',
    )
    await submit()
    expect(screen.getByRole('alert')).toHaveTextContent('Напишіть, що сталося')
    expect(screen.getByRole('button', { name: 'Зберегти' })).toBeInTheDocument()
  })

  it.each([
    ['nothing', () => Promise.resolve(), false],
    ['a text', () => userEvent.type(screen.getByLabelText('Запис'), 'A'), true],
    ['another day', () => pickOtherDay(), true],
  ])('asks before %s is lost: %#', async (_what, change, asks) => {
    renderPage()
    await openForm('Додати запис')
    await change()
    await userEvent.click(screen.getByTestId('project-form-cancel'))
    expect(screen.queryByTestId('project-form-discard') !== null).toBe(asks)
  })

  it('sends the day that was picked', async () => {
    renderPage()
    await write('Call')
    const day = await pickOtherDay()
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    await formClosed()
    expect(post.mock.calls[0]?.[1]).toEqual({ text: 'Call', eventDate: day })
  })

  it('the question has a name, and its button waits for the answer', async () => {
    renderPage()
    await write('  Call  ')
    await submit()
    const question = await screen.findByRole('alertdialog', { name: 'Додати запис до журналу?' })
    expect(within(question).getByText('Call', { normalizer: (text) => text })).toBeInTheDocument()
    let answer!: () => void
    post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ data: LEGEND })
        }),
    )
    const add = within(question).getByRole('button', { name: 'Додати' })
    await userEvent.click(add)
    expect(add).toHaveAttribute('aria-busy', 'true')
    await act(async () => answer())
    await formClosed()
  })

  it('goes back from the question to the text', async () => {
    renderPage()
    await write('Client asked')
    await submit()
    const question = within(await screen.findByTestId('legend-entry-confirm'))
    await userEvent.click(question.getByRole('button', { name: 'Скасувати' }))
    await waitFor(() => expect(screen.queryByTestId('legend-entry-confirm')).toBeNull())
    expect(screen.getByLabelText('Запис')).toHaveValue('Client asked')
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps the text after a refusal', async () => {
    renderPage()
    await write('Client asked')
    post.mockRejectedValueOnce(failure(403))
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('legend-entry-confirm')).toBeNull()
    expect(screen.getByLabelText('Запис')).toHaveValue('Client asked')
  })

  const sendUnanswered = async (now: Legend | null) => {
    renderPage()
    await write('Client asked')
    post.mockImplementationOnce(async () => {
      server = now
      throw failure(504)
    })
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    const notice = await screen.findByTestId('project-write-unanswered')
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    return notice
  }
  const same = () => ({ text: 'Client asked', eventDate: kyivToday() })

  it('does not close over another text when a check finds the entry', async () => {
    renderPage()
    await write('Call')
    post.mockImplementationOnce(async () => {
      server = { ...LEGEND, entries: [...LEGEND.entries, entry(5, { ...same(), text: 'Call' })] }
      throw failure(504)
    })
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    const notice = await screen.findByTestId('project-write-unanswered')
    await userEvent.type(screen.getByLabelText('Запис'), ' back')
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(screen.queryByTestId('project-write-unanswered')).toBeNull())
    expect(screen.getByLabelText('Запис')).toHaveValue('Call back')
  })

  it('stays open with the text when the entry never came', async () => {
    renderPage()
    await write('Call')
    post.mockRejectedValueOnce(failure(504))
    await submit()
    await userEvent.click(await screen.findByTestId('legend-entry-confirm-add'))
    const notice = await screen.findByTestId('project-write-unanswered')
    const later = Date.now() + 80_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(screen.queryByTestId('project-write-unanswered')).toBeNull())
    expect(screen.getByLabelText('Запис')).toHaveValue('Call')
  })

  it('finds the first entry of a legend that was not there before', async () => {
    server = null
    await sendUnanswered({ ...LEGEND, entries: [entry(5, same())] })
    await formClosed()
    expect(screen.getAllByTestId('legend-entry-item')).toHaveLength(1)
  })

  it('a legend that is gone is no answer and no crash', async () => {
    const notice = await sendUnanswered(null)
    expect(await within(notice).findByText(/Сервер ще може/)).toBeVisible()
  })

  it('closes when a check finds the entry of an unanswered write', async () => {
    await sendUnanswered({ ...LEGEND, entries: [...LEGEND.entries, entry(5, same())] })
    await formClosed()
    expect(screen.getAllByTestId('legend-entry-item')).toHaveLength(3)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['an older entry with the same text', () => entry(3, same())],
    ['the same text on another day', () => entry(5, { ...same(), eventDate: null })],
    ['another text on the same day', () => entry(5, { ...same(), text: 'Other' })],
  ])('does not take %s for the unanswered one', async (_name, other) => {
    server = { ...LEGEND, entries: [entry(3, same()), entry(4)] }
    const notice = await sendUnanswered({ ...LEGEND, entries: [other()] })
    expect(await within(notice).findByText(/Сервер ще може/)).toBeVisible()
    expect(screen.getByLabelText('Запис')).toHaveValue('Client asked')
  })
})
