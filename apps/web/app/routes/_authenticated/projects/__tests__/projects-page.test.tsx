/**
 * The states of `/projects` through the REAL page: phone, tablet and desktop controls, a failed or
 * offline read, empty views, a change of width or of account. Mocked: auth, router, axios.
 */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Role } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { viewer, route, team, get } = vi.hoisted(() => ({
  viewer: { role: 'ADMIN' as string, id: 'viewer-1' },
  route: {
    search: {} as Record<string, unknown>,
    navigate: vi.fn(),
    listeners: new Set<() => void>(),
  },
  team: { isTeamless: false, isLoading: false },
  get: vi.fn(),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: { id: viewer.id, role: viewer.role, displayName: 'Viewer' },
    isLoading: false,
  }),
}))
vi.mock('@/hooks/use-active-team', () => ({ useActiveTeam: () => team }))
vi.mock('@tanstack/react-router', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-router')>()
  const { useSyncExternalStore } = await import('react')
  const subscribe = (listener: () => void) => {
    route.listeners.add(listener)
    return () => route.listeners.delete(listener)
  }
  return {
    ...real,
    // The router's guard is tested in `use-leave-guard.test.tsx`; here nobody leaves.
    useBlocker: () => ({ status: 'idle' }),
    useNavigate: () => route.navigate,
    Link: ({ children }: { children?: React.ReactNode }) => <a href="#x">{children}</a>,
    createFileRoute: () => (options: unknown) => ({
      options,
      useSearch: () => useSyncExternalStore(subscribe, () => route.search),
    }),
  }
})
vi.mock('@/lib/axios', () => ({
  api: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

import { DOCK_ROOM } from '../components/ProjectFormPanel'
import { Route } from '../index'
import { project } from './project-fixture'

type Reply = () => Promise<{ data: unknown }>
const ok =
  (data: unknown): Reply =>
  () =>
    Promise.resolve({ data })
const down: Reply = () => Promise.reject(new Error('500'))
const never: Reply = () => new Promise(() => {})
let replies: { active: Reply; archived: Reply; users: Reply }

const ANNA = 'senior-anna'
const LEAD = 'admin-lead'
const ALPHA = project('Alpha', { rate: 1000 })
const BETA = project('Beta', { rate: 3000, seniorId: LEAD, seniorName: 'Lena Lead' })
const PEOPLE = [
  { id: 'admin-idle', role: 'ADMIN', displayName: 'Ivan Idle' },
  { id: LEAD, role: 'ADMIN', displayName: 'Lena Lead' },
  { id: ANNA, role: 'SENIOR', displayName: 'Anna Kit' },
  { id: 'drop', role: 'DROP', displayName: 'Dmytro' },
]

const setWidth = (width: number) =>
  act(() => {
    ;(
      window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
    ).happyDOM.setViewport({ width })
  })
const setOnline = (online: boolean) =>
  act(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  })

function renderPage(role: Role = 'ADMIN') {
  viewer.role = role
  const Page = (Route as unknown as { options: { component: React.ComponentType } }).options
    .component
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = () => (
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  )
  const view = render(tree(), { wrapper: I18nTestProvider })
  return { client, again: () => view.rerender(tree()) }
}
const rows = () =>
  screen.queryAllByTestId(/^project-row-[A-Za-z]+$/).map((r) => r.dataset.projectId)
const listReads = () => get.mock.calls.filter(([url]) => String(url).startsWith('/projects')).length
async function pick(testId: string, option: string) {
  await userEvent.click(screen.getByTestId(testId))
  await userEvent.click(await screen.findByRole('option', { name: option }))
}

beforeEach(async () => {
  await loadCatalog('uk')
  viewer.id = 'viewer-1'
  route.search = {}
  route.navigate.mockClear()
  team.isTeamless = false
  replies = { active: ok([BETA, ALPHA]), archived: ok([]), users: ok(PEOPLE) }
  get.mockReset()
  get.mockImplementation((url: string) =>
    url === '/projects'
      ? replies.active()
      : url === '/projects?archived=true'
        ? replies.archived()
        : url === '/users'
          ? replies.users()
          : Promise.resolve({ data: [] }),
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  setWidth(1024)
})

describe('controls by width', () => {
  it('desktop: a strip of views, a table and the count beside the controls', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toEqual(['Alpha', 'Beta']))
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(
      screen.getByRole('navigation', { name: 'Фільтр проєктів за статусом' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Активні' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Архів' })).not.toHaveAttribute('aria-current')
    expect(screen.getByTestId('projects-count')).toHaveTextContent('Показано 2 з 2')
    expect(screen.queryByTestId('projects-status-filter')).toBeNull()
    expect(screen.getByRole('button', { name: 'Новий проєкт' })).toHaveTextContent('Новий проєкт')
  })

  it.each([
    ['tablet', 768, 'Новий проєкт'],
    ['mobile', 375, ''],
  ])('%s: a list, the views behind a chip, one way to create', async (_name, width, text) => {
    setWidth(width)
    renderPage()
    await waitFor(() => expect(rows()).toEqual(['Alpha', 'Beta']))
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByTestId('projects-status-tabs')).toBeNull()
    expect(screen.getByRole('button', { name: 'Новий проєкт' })).toHaveTextContent(text)
    expect(screen.getByTestId('projects-count')).toHaveTextContent('Показано 2 з 2')
    expect(screen.getByTestId('projects-status-filter')).toHaveTextContent('Статус: активні')
    await pick('projects-status-filter', 'Архів')
    expect(route.navigate).toHaveBeenCalledWith({
      to: '/projects',
      search: { status: 'ARCHIVED' },
    })
  })

  it.each([
    ['PENDING', 'Статус: очікують рішення'],
    ['REJECTED', 'Статус: відхилені'],
    ['ARCHIVED', 'Статус: архів'],
  ])('the chip names the view %s', async (status, label) => {
    setWidth(375)
    route.search = { status }
    renderPage()
    expect(await screen.findByRole('combobox', { name: label })).toHaveTextContent(label)
  })

  it('a phone creates from the round button', async () => {
    setWidth(375)
    renderPage()
    await userEvent.click(screen.getByTestId('projects-create'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('a role with one view gets no chip', async () => {
    setWidth(375)
    renderPage('HR')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByTestId('projects-status-filter')).toBeNull()
  })

  it('crossing a breakpoint keeps the search and the order, and asks nothing', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    await pick('projects-sort', 'За ставкою, від більшої')
    await userEvent.type(screen.getByTestId('projects-search-input'), 'a')
    const reads = get.mock.calls.length
    for (const width of [768, 375, 1440]) {
      setWidth(width)
      expect(screen.getByTestId('projects-search-input')).toHaveValue('a')
      expect(rows()).toEqual(['Beta', 'Alpha'])
    }
    expect(get.mock.calls).toHaveLength(reads)
  })
})

describe('search, filter and order', () => {
  it('the sort control names its order and applies it', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toEqual(['Alpha', 'Beta']))
    expect(screen.getByRole('combobox', { name: 'Сортування: За компанією' })).toBeInTheDocument()
    await pick('projects-sort', 'За компанією, від Я до А')
    expect(rows()).toEqual(['Beta', 'Alpha'])
    expect(screen.getByTestId('projects-sort')).toHaveTextContent('За компанією, від Я до А')
  })

  it('offers the seniors by name, and an admin only when they lead a project here', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    await userEvent.click(screen.getByRole('combobox', { name: 'Відповідальний: усі' }))
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(names).toEqual(['Усі відповідальні', 'Anna Kit', 'Lena Lead (адміністратор)'])
    await userEvent.click(screen.getByRole('option', { name: 'Lena Lead (адміністратор)' }))
    expect(rows()).toEqual(['Beta'])
    expect(screen.getByTestId('projects-count')).toHaveTextContent('Показано 1 з 2')
    expect(screen.getByRole('combobox', { name: 'Відповідальний: Lena Lead' })).toBeInTheDocument()
  })

  it('in English the filter offers everyone responsible, not owners', async () => {
    await loadCatalog('en')
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    await userEvent.click(screen.getByTestId('projects-senior-filter'))
    const [everyone] = await screen.findAllByRole('option')
    expect(everyone).toHaveTextContent(/^Everyone responsible$/)
  })

  it('a senior without a project here can be picked too', async () => {
    replies.active = ok([BETA])
    renderPage()
    await waitFor(() => expect(rows()).toEqual(['Beta']))
    await userEvent.click(screen.getByRole('combobox', { name: 'Відповідальний: усі' }))
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(names).toEqual(['Усі відповідальні', 'Anna Kit', 'Lena Lead (адміністратор)'])
  })

  it('a control that narrows the list stands out, and only that one', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const owner = () => screen.getByTestId('projects-senior-filter')
    expect(owner()).toHaveClass('h-8', 'pointer-coarse:h-11')
    expect(owner()).not.toHaveClass('bg-yellow-subtle')
    await pick('projects-senior-filter', 'Anna Kit')
    expect(owner()).toHaveClass('bg-yellow-subtle')
    expect(screen.getByTestId('projects-sort')).not.toHaveClass('bg-yellow-subtle')
  })

  it('the same control on a phone is as high as a finger needs', async () => {
    setWidth(375)
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    await pick('projects-senior-filter', 'Anna Kit')
    expect(screen.getByTestId('projects-senior-filter')).toHaveClass('h-11', 'bg-yellow-subtle')
    expect(screen.getByTestId('projects-status-filter')).toHaveClass('h-11')
    expect(screen.getByTestId('projects-status-filter')).not.toHaveClass('bg-yellow-subtle')
  })

  it('the view chip of a phone stands out in every view but the usual one', async () => {
    setWidth(375)
    route.search = { status: 'ARCHIVED' }
    renderPage()
    expect(await screen.findByTestId('projects-status-filter')).toHaveClass('bg-yellow-subtle')
  })

  it.each([
    [1440, 'sr-only'],
    [375, 'px-4 pt-1 text-[28px] font-bold leading-9'],
  ])(
    'the title is drawn on a phone; a wide page has it for a screen reader: %i',
    async (w, look) => {
      setWidth(w)
      renderPage()
      const title = await screen.findByRole('heading', { level: 1, name: 'Проєкти' })
      expect(title).toHaveClass(look, { exact: true })
      // It takes the focus of a row that leaves, and is no stop of the Tab key.
      expect(title).toHaveAttribute('tabindex', '-1')
    },
  )

  it('the list makes room for the form that stands beside it', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const page = screen.getByTestId('projects-desk')
    expect(page).not.toHaveClass(DOCK_ROOM)
    await userEvent.click(screen.getByTestId('projects-create'))
    expect(page).toHaveClass(DOCK_ROOM)
  })

  it('the search says what it looks through and is made for a finger', async () => {
    renderPage()
    const field = await screen.findByRole('searchbox', {
      name: 'Пошук за компанією, проєктом, сеньйором або технологією',
    })
    expect(field).toHaveAttribute('placeholder', 'Компанія або проєкт')
    expect(field).toHaveClass('h-11')
    await userEvent.type(field, 'A')
    expect(screen.getByRole('button', { name: 'Очистити пошук' })).toHaveClass('size-11')
  })

  it('the clear button empties the field and gives it the focus', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const field = screen.getByTestId('projects-search-input')
    expect(screen.queryByRole('button', { name: 'Очистити пошук' })).toBeNull()
    await userEvent.type(field, 'Alpha')
    await userEvent.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(field).toHaveValue('')
    expect(field).toHaveFocus()
    expect(rows()).toHaveLength(2)
  })

  it('nothing found names what was asked, and the reset brings the list back', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    await pick('projects-senior-filter', 'Anna Kit')
    await userEvent.type(screen.getByTestId('projects-search-input'), 'zzz ')
    const block = screen.getByTestId('projects-no-match')
    expect(block).toHaveTextContent('Пошук «zzz» серед активних')
    expect(block).toHaveTextContent('Відповідальний: Anna Kit')
    expect(screen.queryByTestId('projects-count')).toBeNull()
    await userEvent.click(within(block).getByRole('button', { name: 'Скинути фільтри' }))
    expect(rows()).toEqual(['Alpha', 'Beta'])
    expect(screen.getByTestId('projects-search-input')).toHaveValue('')
  })

  describe('a chosen person and the list of people', () => {
    const chosen = async () => {
      const { client } = renderPage()
      await waitFor(() => expect(rows()).toHaveLength(2))
      await pick('projects-senior-filter', 'Anna Kit')
      expect(rows()).toEqual(['Alpha'])
      return client
    }
    const filter = () => screen.getByTestId('projects-senior-filter')

    it('a person gone from the list filters nothing, and every place says so', async () => {
      const client = await chosen()
      replies.users = ok(PEOPLE.filter((person) => person.id !== ANNA))
      await act(() => client.invalidateQueries({ queryKey: ['users'] }))
      await waitFor(() => expect(filter()).toHaveAccessibleName('Відповідальний: усі'))
      expect(filter()).not.toHaveClass('bg-yellow-subtle')
      expect(rows()).toEqual(['Alpha', 'Beta'])
      expect(screen.getByTestId('projects-count')).toHaveTextContent('Показано 2 з 2')
      await userEvent.type(screen.getByTestId('projects-search-input'), 'zzz')
      expect(screen.getByTestId('projects-no-match')).not.toHaveTextContent('Відповідальний')
      await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
      expect(rows()).toEqual(['Alpha', 'Beta'])
      await pick('projects-senior-filter', 'Lena Lead (адміністратор)')
      expect(rows()).toEqual(['Beta'])
    })

    it('while the list is loading the choice stays in force', async () => {
      const client = await chosen()
      replies.users = never
      act(() => void client.resetQueries({ queryKey: ['users'] }))
      expect(client.getQueryData(['users'])).toBeUndefined()
      expect(rows()).toEqual(['Alpha'])
      expect(screen.getByTestId('projects-count')).toHaveTextContent('Показано 1 з 2')
      expect(filter()).toHaveClass('bg-yellow-subtle')
    })

    it('a list that did not load leaves the choice in force, and names it once it is there', async () => {
      const client = await chosen()
      replies.users = down
      await act(() => client.resetQueries({ queryKey: ['users'] }))
      const again = await screen.findByTestId('projects-owners-retry')
      expect(rows()).toEqual(['Alpha'])
      replies.users = ok(PEOPLE)
      await userEvent.click(again)
      expect(await screen.findByTestId('projects-senior-filter')).toHaveAccessibleName(
        'Відповідальний: Anna Kit',
      )
      expect(rows()).toEqual(['Alpha'])
    })

    it('the reset brings every row back also without the list', async () => {
      const client = await chosen()
      replies.users = down
      await act(() => client.resetQueries({ queryKey: ['users'] }))
      await screen.findByTestId('projects-owners-retry')
      await userEvent.type(screen.getByTestId('projects-search-input'), 'zzz')
      await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
      expect(rows()).toEqual(['Alpha', 'Beta'])
    })

    it.each([
      ['read again', ok(PEOPLE)],
      ['not read again', down],
    ])('a person in the list stays chosen when it is %s', async (_how, reply) => {
      const client = await chosen()
      const reads = get.mock.calls.length
      replies.users = reply
      await act(() => client.invalidateQueries({ queryKey: ['users'] }))
      expect(get.mock.calls.length).toBeGreaterThan(reads)
      expect(filter()).toHaveAccessibleName('Відповідальний: Anna Kit')
      expect(filter()).toHaveClass('bg-yellow-subtle')
      expect(rows()).toEqual(['Alpha'])
    })
  })

  it('without the people the create form offers no drop', async () => {
    replies.users = down
    renderPage()
    await screen.findByTestId('projects-owners-retry')
    await userEvent.click(screen.getByTestId('projects-create'))
    await screen.findByRole('dialog')
    expect(screen.queryByTestId('create-project-drop-select')).toBeNull()
  })

  it('people who did not load leave the list alone and can be asked for again', async () => {
    replies.users = down
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const again = await screen.findByTestId('projects-owners-retry')
    const spinner = () => again.innerHTML.includes('animate-spin')
    for (const name of ['aria-busy', 'aria-disabled']) expect(again).not.toHaveAttribute(name)
    expect(spinner()).toBe(false)
    let answer!: (value: unknown) => void
    replies.users = vi.fn(() => new Promise<never>((resolve) => (answer = resolve as never)))
    await userEvent.click(again)
    for (const name of ['aria-busy', 'aria-disabled']) expect(again).toHaveAttribute(name, 'true')
    expect(spinner()).toBe(true)
    await userEvent.click(again)
    expect(replies.users).toHaveBeenCalledOnce()
    await act(async () => answer(await ok(PEOPLE)()))
    expect(await screen.findByTestId('projects-senior-filter')).toBeInTheDocument()
    expect(listReads()).toBe(1)
  })
})

describe('nothing in the view', () => {
  it.each([
    ['ADMIN', undefined, 'Проєктів поки немає', 'Створіть перший проєкт'],
    ['JUNIOR', undefined, 'Проєктів поки немає', 'до яких вас додасть адміністратор'],
    ['ADMIN', 'PENDING', 'Немає проєктів, що очікують рішення', ''],
    ['SENIOR', 'PENDING', 'Немає проєктів, що очікують вашого рішення', ''],
    ['ADMIN', 'REJECTED', 'Відхилених проєктів немає', ''],
    ['ADMIN', 'ARCHIVED', 'Архів порожній', ''],
  ] as const)('%s, %s: «%s»', async (role, status, title, text) => {
    replies.active = ok([])
    route.search = status ? { status } : {}
    renderPage(role)
    const block = await screen.findByTestId('projects-empty')
    expect(block).toHaveTextContent(title)
    // Without a second line there is nothing but the title.
    expect(block).toHaveTextContent(text || new RegExp(`^${title}$`))
  })

  it.each([
    ['PENDING', { status: 'DRAFT' }, 'Пошук «zzz» серед тих, що очікують рішення'],
    ['REJECTED', { status: 'REJECTED' }, 'Пошук «zzz» серед відхилених'],
    ['ARCHIVED', { archivedAt: '2026-04-01' }, 'Пошук «zzz» в архіві'],
  ] as const)('a search in %s says where it looked', async (status, over, text) => {
    replies.active = replies.archived = ok([project('Alpha', over)])
    route.search = { status }
    renderPage()
    await waitFor(() => expect(rows()).toEqual(['Alpha']))
    await userEvent.type(screen.getByTestId('projects-search-input'), 'zzz')
    expect(screen.getByTestId('projects-no-match')).toHaveTextContent(text)
    expect(screen.getByTestId('projects-no-match')).not.toHaveTextContent('Відповідальний')
  })
})

describe('a read that failed', () => {
  it('first load: the reason, and one press asks once more', async () => {
    replies.active = down
    renderPage()
    const block = await screen.findByRole('alert')
    expect(block).toHaveTextContent('Не вдалося завантажити проєкти')
    expect(screen.getByRole('status')).toHaveTextContent('')

    replies.active = never
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).not.toHaveAttribute('aria-busy')
    await userEvent.click(retry)
    // The failure and its button stay while the answer is on its way.
    expect(screen.getByRole('button', { name: 'Повторити' })).toBe(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveFocus()
    expect(listReads()).toBe(2)
  })

  it('a refresh: the old rows stay under a warning until a retry succeeds', async () => {
    const { client } = renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByTestId('projects-stale')).toBeNull()
    replies.active = down
    await act(() => client.invalidateQueries({ queryKey: ['projects'] }))
    const notice = await screen.findByTestId('projects-stale')
    expect(notice).toHaveAttribute('role', 'alert')
    expect(rows()).toHaveLength(2)
    replies.active = ok([ALPHA])
    await userEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(rows()).toEqual(['Alpha']))
    expect(screen.queryByTestId('projects-stale')).toBeNull()
  })

  it('offline with rows: they stay, and the page says why they may be old', async () => {
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    setOnline(false)
    expect(screen.getByTestId('projects-offline')).toHaveAttribute('role', 'status')
    expect(rows()).toHaveLength(2)
    setOnline(true)
    expect(screen.queryByTestId('projects-offline')).toBeNull()
  })

  it('offline without rows: no error and no button that cannot help', async () => {
    replies.active = down
    setOnline(false)
    renderPage()
    expect(await screen.findByTestId('projects-offline-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('projects-fetch-error')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Повторити' })).toBeNull()
  })
})

describe('views and accounts', () => {
  it('the archive never shows the rows of the view before while it loads', async () => {
    replies.archived = never
    renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    screen.getByTestId('projects-scroller').scrollTop = 300
    await userEvent.click(screen.getByTestId('toggle-archived-projects'))
    expect(screen.getByTestId('projects-scroller').scrollTop).toBe(0)
    act(() => {
      route.search = { status: 'ARCHIVED' }
      for (const listener of route.listeners) listener()
    })
    expect(rows()).toEqual([])
    expect(await screen.findByTestId('projects-skeleton')).toBeInTheDocument()
  })

  it('another account starts with its own empty search', async () => {
    const { again } = renderPage()
    await waitFor(() => expect(rows()).toHaveLength(2))
    await userEvent.type(screen.getByTestId('projects-search-input'), 'Alpha')
    viewer.id = 'viewer-2'
    again()
    expect(screen.getByTestId('projects-search-input')).toHaveValue('')
  })

  it.each([1024, 375])('a senior without a team is shown the way back into one, at %s', (width) => {
    setWidth(width)
    team.isTeamless = true
    renderPage('SENIOR')
    expect(screen.getByTestId('projects-teamless-empty-state')).toBeInTheDocument()
    expect(screen.queryByTestId('projects-search-input')).toBeNull()
  })

  it('the way back into a team opens', async () => {
    team.isTeamless = true
    renderPage('SENIOR')
    await userEvent.click(screen.getByRole('button', { name: 'Створити або обрати команду' }))
    expect(await screen.findByTestId('rejoin-team-dialog')).toBeInTheDocument()
  })

  it('an address that turns into a view the role does not have is corrected', async () => {
    renderPage('SENIOR')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(route.navigate).not.toHaveBeenCalled()
    route.search = { status: 'REJECTED' }
    act(() => route.listeners.forEach((listener) => listener()))
    expect(route.navigate).toHaveBeenCalledWith({ to: '/projects', search: {}, replace: true })
  })

  it('both reads live under the keys the rest of the app refreshes', async () => {
    const active = renderPage().client
    await waitFor(() =>
      expect(active.getQueryData(['projects', { archived: 'active' }])).toHaveLength(2),
    )
    cleanup()
    route.search = { status: 'ARCHIVED' }
    const archived = renderPage().client
    await waitFor(() =>
      expect(archived.getQueryData(['projects', { archived: 'true' }])).toEqual([]),
    )
  })

  it('the one who owes a decision gets its buttons, without an icon', async () => {
    viewer.id = ANNA
    route.search = { status: 'PENDING' }
    replies.active = ok([project('Alpha', { status: 'DRAFT' })])
    renderPage('SENIOR')
    const approve = await screen.findByTestId('project-approval-approve-Alpha')
    expect(approve.innerHTML).toBe('Підтвердити')
  })

  it('a missing reason is awaited only while the list is being read', async () => {
    route.search = { status: 'REJECTED' }
    replies.active = ok([project('Alpha', { status: 'REJECTED' })])
    const { client } = renderPage()
    await waitFor(() => expect(rows()).toEqual(['Alpha']))
    expect(screen.queryByTestId('project-row-Alpha-status-reason-loading')).toBeNull()
    replies.active = never
    act(() => void client.invalidateQueries({ queryKey: ['projects'] }))
    expect(await screen.findByTestId('project-row-Alpha-status-reason-loading')).toBeInTheDocument()
  })

  it('nothing is counted before the list is there', () => {
    replies.active = never
    renderPage()
    expect(screen.queryByTestId('projects-count')).toBeNull()
  })

  it('only a senior can be without a team', async () => {
    team.isTeamless = true
    renderPage('HR')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByTestId('projects-teamless-empty-state')).toBeNull()
  })
})
