/** The team list on every device class: rows, states, address, focus. */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { skeletonOnScreen } from '@/test/route-pending'

const { viewer, device, get, navigate, track } = vi.hoisted(() => ({
  viewer: { role: 'ADMIN' as string },
  device: { current: 'desktop' as string, turned: () => {} },
  get: vi.fn(),
  navigate: vi.fn(),
  track: vi.fn(),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'viewer-1', role: viewer.role }, isLoading: false }),
}))
vi.mock('@/hooks/use-device-class', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (turned: () => void) => {
    device.turned = turned
    return () => {}
  }
  return { useDeviceClass: () => useSyncExternalStore(subscribe, () => device.current) }
})
vi.mock('@/lib/axios', () => ({ api: { get } }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: track }))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({
    to,
    params,
    children,
    ...rest
  }: {
    to: string
    params: { teamId: string }
    children?: ReactNode
  }) => (
    <a href={to.replace('$teamId', params.teamId)} {...rest}>
      {children}
    </a>
  ),
}))
vi.mock('../components/HrCreateSeniorDialog', () => ({
  HrCreateSeniorDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>close-senior</button> : null,
}))

import { TeamsPage } from '../TeamsPage'
import { patchTeamsSearch, type TeamsSearch } from '../teams-search'
import { useTeamsCreate } from '../use-teams-create'

const member = (role: string, displayName: string) => ({
  id: `m-${displayName}`,
  userId: `u-${displayName}`,
  role,
  displayName,
})
const ALPHA = {
  id: 'alpha',
  name: 'Альфа',
  type: 'SENIOR',
  archivedAt: null,
  members: [member('SENIOR', 'Олексій Коваленко'), member('HR', 'Оксана Бойко')],
}
const BETA = {
  id: 'beta',
  name: 'Бета',
  type: 'DROP',
  archivedAt: null,
  members: [
    member('SENIOR', 'Роман Шевчук'),
    member('DROP', 'Денис Мороз'),
    member('HR', 'Оксана Бойко'),
    member('HR', 'Тарас Мельничук'),
  ],
}
const OLD = { ...ALPHA, id: 'old', name: 'Дельта', archivedAt: '2026-01-01T00:00:00.000Z' }
const EMPTY = { ...ALPHA, id: 'empty', name: 'Омега', members: [] }
const PROJECTS = [
  { archivedAt: null, seniorId: 'u-Роман Шевчук' },
  { archivedAt: null, seniorId: 'u-Роман Шевчук' },
]

type Reply = unknown[] | Promise<never>
let replies: Record<string, Reply>
const change = vi.fn()

function renderPage({
  as = 'ADMIN',
  on = 'desktop',
  from = {},
  selectedId,
}: { as?: string; on?: DeviceClass; from?: TeamsSearch; selectedId?: string } = {}) {
  viewer.role = as
  device.current = on
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Host() {
    const [search, setSearch] = useState(from)
    const { button, ask, forms } = useTeamsCreate()
    return (
      <>
        <TeamsPage
          createButton={button}
          onCreate={ask}
          search={search}
          selectedId={selectedId}
          onSearchChange={(patch, opts) => {
            change(patch, opts)
            setSearch((now) => patchTeamsSearch(now, patch))
          }}
        />
        {forms}
      </>
    )
  }
  const page = (
    <QueryClientProvider client={client}>
      <Host />
    </QueryClientProvider>
  )
  return { ...render(page, { wrapper: I18nTestProvider }), client }
}
const urls = () => get.mock.calls.map(([url]) => url as string)
const card = (id: string) => screen.findByTestId(`team-card-${id}`)
const names = () => screen.getAllByTestId('team-name').map((name) => name.textContent)

beforeEach(async () => {
  vi.clearAllMocks()
  replies = {
    '/teams': [BETA, ALPHA],
    '/teams?archived=all': [BETA, OLD, ALPHA],
    '/teams?archived=true': [OLD],
    '/projects': PROJECTS,
  }
  get.mockImplementation(async (url: string) => ({ data: await replies[url] }))
  await loadCatalog('uk')
})
afterEach(() => onlineManager.setOnline(true))

const refused = () => {
  const reply = Promise.reject<never>(new Error('500'))
  reply.catch(() => {})
  return reply
}

describe.each(['mobile', 'tablet'] as const)('the rows on a %s', (on) => {
  it('one link for a team: its name, lead, size and HRs', async () => {
    renderPage({ on })
    const alpha = within(await card('alpha')).getByRole('link')
    expect(alpha).toHaveAttribute('href', '/team/alpha')
    expect(alpha).toHaveTextContent('АЛАльфаСеньйор: Олексій Коваленко2 учасникиHR: Оксана Бойко')
    expect(await card('beta')).toHaveTextContent(
      'БЕБетаДропДроп: Денис Мороз4 учасникиHR: Оксана Бойко, Тарас Мельничук',
    )
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('says who is missing, and that a team is archived', async () => {
    replies['/teams'] = [EMPTY, { ...EMPTY, id: 'drop', type: 'DROP' }, OLD]
    renderPage({ on })
    expect(await card('empty')).toHaveTextContent(
      'ОМОмегаСеньйора не призначено0 учасниківHR не призначено',
    )
    expect(await card('drop')).toHaveTextContent('Дропа не призначено')
    const old = await card('old')
    expect(old).toHaveTextContent('В архіві')
    expect(old).toHaveAttribute('data-archived', 'true')
    expect(await card('empty')).toHaveAttribute('data-archived', 'false')
  })
})

describe('the desktop table', () => {
  const cells = async (id: string) =>
    within(await card(id))
      .getAllByRole('cell')
      .map((cell) => cell.textContent)

  it('has a column for each fact', async () => {
    renderPage({ from: { status: 'all' } })
    await waitFor(async () =>
      expect(await cells('beta')).toEqual([
        'Бета',
        'Денис МорозДроп',
        'Оксана Бойко, Тарас Мельничук',
        '4',
        '2',
        'Активна',
      ]),
    )
    expect(await cells('old')).toEqual([
      'Дельта',
      'Олексій КоваленкоСеньйор',
      'Оксана Бойко',
      '2',
      '0',
      'В архіві',
    ])
    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).toEqual([
      'Команда',
      'Сеньйор або дроп',
      'HR',
      'Учасники',
      'Проєкти',
      'Статус',
    ])
  })

  it('claims no number of projects before they are loaded', async () => {
    replies['/projects'] = new Promise<never>(() => {})
    renderPage()
    expect((await cells('beta'))[4]).toBe('')
  })

  it('says who is missing', async () => {
    replies['/teams'] = [EMPTY]
    renderPage()
    expect((await cells('empty')).slice(1, 4)).toEqual([
      'Сеньйора не призначено',
      'HR не призначено',
      '0',
    ])
  })

  it('a press anywhere in the row opens the team once; the name is a link', async () => {
    const user = userEvent.setup()
    renderPage()
    const row = await card('alpha')
    const link = within(row).getByRole('link', { name: 'Альфа' })
    expect(link).toHaveAttribute('href', '/team/alpha')
    link.addEventListener('click', (event) => event.preventDefault())
    await user.click(link)
    expect(navigate).not.toHaveBeenCalled()
    await user.click(within(row).getByText('Оксана Бойко'))
    expect(navigate.mock.calls).toEqual([
      [{ to: '/team/$teamId', params: { teamId: 'alpha' }, search: true }],
    ])
  })
})

describe('the tools', () => {
  it('the tabs load their status and are told to the telemetry', async () => {
    const user = userEvent.setup()
    renderPage()
    await card('alpha')
    await user.click(screen.getByRole('tab', { name: 'Усі' }))
    await card('old')
    expect(names()).toEqual(['Альфа', 'Бета', 'Дельта'])
    await user.click(screen.getByRole('tab', { name: 'Архів' }))
    await waitFor(() => expect(names()).toEqual(['Дельта']))
    expect(change.mock.calls).toEqual([
      [{ status: 'all' }, undefined],
      [{ status: 'archived' }, undefined],
    ])
    expect(track.mock.calls).toEqual([['team-filter-change'], ['team-filter-change']])
    // The chosen tab again changes nothing.
    await user.click(screen.getByRole('tab', { name: 'Архів' }))
    expect(change).toHaveBeenCalledTimes(2)
    expect(urls()).toEqual(['/teams', '/projects', '/teams?archived=all', '/teams?archived=true'])
  })

  it('one tab stop; the arrows step, wrap and take the focus with them', async () => {
    const user = userEvent.setup()
    renderPage()
    const tab = (name: string) => screen.getByRole('tab', { name })
    const stops = () => screen.getAllByRole('tab').map((one) => one.tabIndex)
    expect(tab('Активні')).toHaveAttribute('aria-selected', 'true')
    expect(stops()).toEqual([0, -1, -1])
    tab('Активні').focus()
    await user.keyboard('{ArrowLeft}')
    expect(tab('Архів')).toHaveFocus()
    expect(tab('Архів')).toHaveAttribute('aria-selected', 'true')
    expect(stops()).toEqual([-1, -1, 0])
    await user.keyboard('{ArrowRight}')
    expect(tab('Активні')).toHaveFocus()
    await user.keyboard('a')
    expect(tab('Активні')).toHaveAttribute('aria-selected', 'true')
  })

  it('search and sort send no request', async () => {
    const user = userEvent.setup()
    renderPage()
    await card('alpha')
    const count = screen.getByTestId('teams-count')
    expect(count).toHaveTextContent('2 команди')
    await user.click(screen.getByTestId('teams-sort'))
    await user.click(screen.getByRole('menuitemradio', { name: /Проєкти/ }))
    await waitFor(() => expect(names()).toEqual(['Бета', 'Альфа']))
    expect(screen.getByTestId('teams-sort')).toHaveAccessibleName(
      'Сортування: Проєкти, Спочатку найбільше',
    )
    await user.type(screen.getByRole('searchbox', { name: 'Пошук команд' }), 'а')
    expect(change).toHaveBeenLastCalledWith({ q: 'а' }, { replace: true })
    await user.type(screen.getByRole('searchbox'), 'ль')
    expect(names()).toEqual(['Альфа'])
    expect(count).toHaveTextContent('1 з 2')
    await user.click(screen.getByRole('button', { name: 'Очистити пошук' }))
    expect(screen.getByRole('searchbox')).toHaveFocus()
    expect(names()).toEqual(['Бета', 'Альфа'])
    expect(change).toHaveBeenLastCalledWith({ q: undefined }, { replace: true })
    expect(screen.queryByRole('button', { name: 'Очистити пошук' })).toBeNull()
    expect(urls()).toEqual(['/teams', '/projects'])
  })

  it('a turned tablet asks nothing again', async () => {
    renderPage({ on: 'tablet' })
    await card('alpha')
    device.current = 'desktop'
    act(() => device.turned())
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(urls()).toEqual(['/teams', '/projects'])
  })

  it('a status the viewer has no tab for loads the active teams', async () => {
    renderPage({ as: 'HR', from: { status: 'archived' } })
    await card('alpha')
    expect(urls()).toEqual(['/teams', '/projects'])
  })
})

describe('the states', () => {
  it.each([
    ['HR', 'Створіть сеньйора, і команда з’явиться тут.'],
    ['ADMIN', 'Команда з’являється, коли в систему додають сеньйора.'],
  ])('no teams, for %s', async (as, hint) => {
    replies['/teams'] = []
    renderPage({ as })
    const state = await screen.findByTestId('teams-state-empty')
    expect(state).toHaveTextContent(`Команд поки немає${hint}`)
    expect(screen.getByTestId('teams-count')).toBeEmptyDOMElement()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an empty archive', async () => {
    replies['/teams?archived=true'] = []
    renderPage({ from: { status: 'archived' } })
    expect(await screen.findByTestId('teams-state-empty-archive')).toHaveTextContent(
      /^В архіві немає команд$/,
    )
  })

  it('nothing found: the reset empties the search and takes the focus to it', async () => {
    const user = userEvent.setup()
    renderPage({ from: { q: 'zzz', sort: 'members' } })
    expect(await screen.findByTestId('teams-state-no-results')).toHaveTextContent(
      'Змініть запит або скиньте фільтр.',
    )
    await user.click(screen.getByRole('button', { name: 'Скинути' }))
    expect(change).toHaveBeenLastCalledWith({ q: undefined }, undefined)
    expect(await card('alpha')).toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveFocus()
  })

  it('a failed load keeps its message in place while it is tried again', async () => {
    const user = userEvent.setup()
    replies['/teams'] = refused()
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити команди')
    let land = (_: unknown[]) => {}
    replies['/teams'] = new Promise<unknown[]>((resolve) => (land = resolve)) as Promise<never>
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).not.toHaveAttribute('aria-busy')
    await user.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    await user.click(retry)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(skeletonOnScreen()).toBe(false)
    await act(async () => land([ALPHA]))
    expect(await card('alpha')).toBeInTheDocument()
    expect(urls().filter((url) => url === '/teams')).toHaveLength(2)
  })

  it('never loaded and offline: it says so, and a kept status is not drawn for another', async () => {
    const user = userEvent.setup()
    renderPage()
    await card('alpha')
    act(() => onlineManager.setOnline(false))
    expect(await screen.findByTestId('teams-offline')).toHaveTextContent(
      'Немає з’єднання. Показано збережені дані.',
    )
    expect(await card('alpha')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Архів' }))
    expect(await screen.findByTestId('teams-state-offline')).toHaveTextContent(
      'Список ще не завантажувався.',
    )
    expect(screen.queryByTestId('team-card-alpha')).toBeNull()
    expect(screen.queryByTestId('teams-offline')).toBeNull()
  })

  it('older rows stay under a word that the newest answer failed', async () => {
    const user = userEvent.setup()
    replies['/teams?archived=all'] = [OLD]
    renderPage()
    await card('alpha')
    await user.click(screen.getByRole('tab', { name: 'Усі' }))
    await card('old')
    replies['/teams'] = refused()
    await user.click(screen.getByRole('tab', { name: 'Активні' }))
    expect(await screen.findByText(/Не вдалося оновити/)).toBeInTheDocument()
    expect(await card('alpha')).toBeInTheDocument()
  })
})

describe('the only team', () => {
  it.each(['SENIOR', 'JUNIOR', 'DROP'])('%s lands on it, and Back does not return', async (as) => {
    // JUNIOR never comes here (route map); the page itself keeps the rule of main.
    replies['/teams'] = [ALPHA]
    renderPage({ as })
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/team/$teamId',
        params: { teamId: 'alpha' },
        replace: true,
      }),
    )
    // The list does not flash on the way.
    expect(screen.queryByTestId('team-card-alpha')).toBeNull()
  })

  it.each([
    ['HR', [ALPHA]],
    ['SENIOR', [ALPHA, BETA]],
  ])('%s with %# stays on the list', async (as, teams) => {
    replies['/teams'] = teams
    renderPage({ as })
    await card('alpha')
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe.each(['mobile', 'tablet', 'desktop'] as const)('create a senior on a %s', (on) => {
  it('one button, which has the focus back after the close', async () => {
    const user = userEvent.setup()
    renderPage({ as: 'HR', on })
    const button = screen.getByRole('button', { name: 'Створити сеньйора' })
    await user.click(button)
    await user.click(await screen.findByRole('button', { name: 'close-senior' }))
    await waitFor(() => expect(button).toHaveFocus())
    expect(screen.queryByText('close-senior')).toBeNull()
  })
})

describe('a team brought back beside the list of archived ones', () => {
  const NEXT = { ...OLD, id: 'next', name: 'Епсилон' }
  const again = (client: QueryClient) =>
    act(async () => {
      await client.invalidateQueries({ queryKey: ['teams'] })
      await new Promise((drawn) => setTimeout(drawn))
    })

  it.each(['desktop', 'tablet'] as const)('%s: its row stays and says so', async (on) => {
    replies['/teams?archived=true'] = [OLD, NEXT]
    const { client } = renderPage({ on, from: { status: 'archived' }, selectedId: 'old' })
    expect(await card('old')).toHaveTextContent('В архіві')

    replies['/teams?archived=true'] = [NEXT]
    await again(client)
    expect(names()).toEqual(['Дельта', 'Епсилон'])
    expect(await card('old')).toHaveTextContent('Відновлено')
    expect(await card('old')).not.toHaveTextContent('В архіві')
    expect(await card('next')).toHaveTextContent('В архіві')
    expect(screen.getByTestId('teams-count')).toHaveTextContent(/^1 команда$/)

    // Somebody archived the same team again.
    replies['/teams?archived=true'] = [{ ...OLD, archivedAt: new Date('2026-12-25') }, NEXT]
    await again(client)
    expect(await card('old')).toHaveTextContent('В архіві')
    expect(screen.getByTestId('teams-count')).toHaveTextContent(/^2 команди$/)
  })

  it('among all the teams its row is an ordinary active one', async () => {
    replies['/teams?archived=all'] = [OLD, NEXT]
    const { client } = renderPage({ from: { status: 'all' }, selectedId: 'old' })
    await card('old')
    replies['/teams?archived=all'] = [{ ...OLD, archivedAt: null }, NEXT]
    await again(client)
    expect(names()).toEqual(['Дельта', 'Епсилон'])
    expect(await card('old')).not.toHaveTextContent('Відновлено')
    expect(await card('old')).not.toHaveTextContent('В архіві')
  })

  it('a team that is not open beside the list leaves as before', async () => {
    replies['/teams?archived=true'] = [OLD, NEXT]
    const { client } = renderPage({ from: { status: 'archived' }, selectedId: 'next' })
    await card('old')
    replies['/teams?archived=true'] = [NEXT]
    await again(client)
    expect(names()).toEqual(['Епсилон'])
  })
})
