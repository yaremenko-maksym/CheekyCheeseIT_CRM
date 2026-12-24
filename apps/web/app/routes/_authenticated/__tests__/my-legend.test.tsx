/**
 * `/legend`: the cards, the two forms that write the whole legend by its changed fields, the log
 * entry that asks first, and what each write says when it was refused, unanswered or overtaken.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
    user: { id: viewer.id, role: viewer.role, displayName: 'Viewer' },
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

function renderPage() {
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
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
    expect(screen.getByRole('button', { name: 'Заповнити персону' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Заповнити кавер-сторі' })).toBeVisible()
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

  it.each(['SENIOR', 'DROP'])('sends a %s to the profile', (role) => {
    viewer.role = role
    renderPage()
    expect(route.navigate).toHaveBeenCalledWith({ to: '/profile', replace: true })
    expect(screen.queryByTestId('legend-page')).toBeNull()
  })

  it.each(['JUNIOR', 'ADMIN', 'HR'])('lets a %s stay', async (role) => {
    viewer.role = role
    renderPage()
    expect(await screen.findByTestId('legend-persona-block')).toBeVisible()
    expect(route.navigate).not.toHaveBeenCalled()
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
    await submit()
    expect(put).toHaveBeenCalledTimes(1)
    await userEvent.click(within(notice).getByRole('button', { name: 'Перевірити' }))
    await formClosed()
    expect(screen.getByTestId('legend-persona-block')).toHaveTextContent('АдресаKyiv')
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
      fireEvent.click(add)
      fireEvent.click(add)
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

  it('goes back from the question to the text', async () => {
    renderPage()
    await write('Client asked')
    await submit()
    const question = within(await screen.findByTestId('legend-entry-confirm'))
    await userEvent.click(question.getByRole('button', { name: 'Скасувати' }))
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

  const sendUnanswered = async (now: Legend) => {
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
    server = { ...LEGEND, entries: [entry(3, same())] }
    const notice = await sendUnanswered({ ...LEGEND, entries: [other()] })
    expect(await within(notice).findByText(/Сервер ще може/)).toBeVisible()
    expect(screen.getByLabelText('Запис')).toHaveValue('Client asked')
  })
})
