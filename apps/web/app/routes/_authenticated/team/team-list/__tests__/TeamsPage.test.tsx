/** The team list on every device class: rows, states, address, focus. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { firstSkeletonBlock, skeletonOnScreen } from '@/test/route-pending'

const { viewer, device, get, navigate, track } = vi.hoisted(() => ({
  viewer: { role: 'ADMIN' as string },
  device: { current: 'desktop' as string, turned: () => {} },
  get: vi.fn(),
  navigate: vi.fn(),
  track: vi.fn(),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({
    user: viewer.role ? { id: 'viewer-1', role: viewer.role } : null,
    isLoading: false,
  }),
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
vi.mock('@/components/users/UserDialog', () => ({
  UserDialog: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>close-user</button>
  ),
}))
vi.mock('../components/HrCreateSeniorDialog', () => ({
  HrCreateSeniorDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>close-senior</button> : <i data-testid="senior-kept" />,
}))

import { teamInitials } from '../components/TeamRows'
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
  let select = (_id?: string) => {}
  function Host() {
    const [search, setSearch] = useState(from)
    const [openId, setOpenId] = useState(selectedId)
    select = (id) => act(() => setOpenId(id))
    const { button, ask, forms } = useTeamsCreate()
    return (
      <>
        <TeamsPage
          createButton={button}
          onCreate={ask}
          search={search}
          selectedId={openId}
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
  const view = render(page, { wrapper: I18nTestProvider })
  return { ...view, client, select: (id?: string) => select(id) }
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

/** A request that is answered when the test says so. */
const held = (url: string) => {
  let land = (_: unknown[]) => {}
  replies[url] = new Promise<unknown[]>((resolve) => (land = resolve)) as Promise<never>
  return (rows: unknown[]) => act(async () => land(rows))
}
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

  it('a badge stands in the element at the end of the row; without one there is no such element', async () => {
    renderPage({ on })
    expect(within(await card('beta')).getByTestId('team-badge')).toHaveTextContent(/^Дроп$/)
    expect(within(await card('alpha')).queryByTestId('team-badge')).toBeNull()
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

it('a team is drawn by the first two letters of its name, not by the spaces before them', () => {
  expect(teamInitials('  бета дев')).toBe('БЕ')
})

describe.each(['mobile', 'tablet', 'desktop'] as const)('the list on a %s', (on) => {
  it('before the teams come: six rows, hidden from a reader', async () => {
    const land = held('/teams')
    renderPage({ on })
    await waitFor(() => expect(skeletonOnScreen()).toBe(true))
    // eslint-disable-next-line testing-library/no-node-access -- a hidden row has no role
    expect(firstSkeletonBlock().closest('[aria-hidden="true"]')?.children).toHaveLength(6)
    await land([ALPHA])
    expect(within(await card('alpha')).getByRole('link', { name: /Альфа/ })).toBeInTheDocument()
    expect(skeletonOnScreen()).toBe(false)
  })

  it('the open team is the current page, and no other one', async () => {
    renderPage({ on, selectedId: 'beta' })
    const link = async (id: string) => within(await card(id)).getByRole('link')
    expect(await link('beta')).toHaveAttribute('aria-current', 'page')
    expect(await link('alpha')).not.toHaveAttribute('aria-current')
  })

  it('is busy only while it is read again', async () => {
    const { client } = renderPage({ on })
    await card('alpha')
    const list = screen.getByTestId(on === 'desktop' ? 'teams-table' : 'teams-list')
    await waitFor(() => expect(list).not.toHaveAttribute('aria-busy'))
    const land = held('/teams')
    act(() => void client.invalidateQueries({ queryKey: ['teams'] }))
    await waitFor(() => expect(list).toHaveAttribute('aria-busy', 'true'))
    expect(names()).toEqual(['Альфа', 'Бета'])
    await land([ALPHA])
    await waitFor(() => expect(list).not.toHaveAttribute('aria-busy'))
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

  it('only the name grows: every other column has a width of its own', async () => {
    renderPage()
    await card('alpha')
    // eslint-disable-next-line testing-library/no-node-access -- a column has no role
    const widths = Array.from(document.querySelectorAll('col'), (col) => col.style.width)
    expect(widths).toEqual(['', '216px', '216px', '128px', '112px', '128px'])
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
    expect(screen.getByRole('tablist', { name: 'Фільтр команд' })).toBeInTheDocument()
    const tab = (name: string) => screen.getByRole('tab', { name })
    const stops = () => screen.getAllByRole('tab').map((one) => one.tabIndex)
    expect(screen.getAllByRole('tab', { selected: true })).toEqual([tab('Активні')])
    expect(stops()).toEqual([0, -1, -1])
    tab('Активні').focus()
    await user.keyboard('{ArrowLeft}')
    expect(tab('Архів')).toHaveFocus()
    expect(tab('Архів')).toHaveAttribute('aria-selected', 'true')
    expect(stops()).toEqual([-1, -1, 0])
    await user.keyboard('{ArrowRight}')
    expect(tab('Активні')).toHaveFocus()
    // Another key is not taken: the browser and the shortcuts have it.
    expect(fireEvent.keyDown(tab('Активні'), { key: 'a' })).toBe(true)
    expect(tab('Активні')).toHaveAttribute('aria-selected', 'true')
  })

  it.each([
    ['mobile', 'listbox', 'option', 'Сортування'],
    // A menu has the name of its button.
    ['tablet', 'menu', 'menuitemradio', 'Сортування: Назва, А → Я'],
    ['desktop', 'menu', 'menuitemradio', 'Сортування: Назва, А → Я'],
  ] as const)('the sort on a %s is a named %s of three', async (on, list, item, name) => {
    const user = userEvent.setup()
    renderPage({ on })
    await card('alpha')
    await user.click(screen.getByRole('button', { name: 'Сортування: Назва, А → Я' }))
    const options = within(await screen.findByRole(list, { name }))
    expect(options.getAllByRole(item).map((one) => one.getAttribute('aria-label'))).toEqual([
      'Назва А → Я',
      'Учасники Спочатку найбільше',
      'Проєкти Спочатку найбільше',
    ])
    // A phone has a sheet with a title; only the desktop marks the choice with a check.
    expect(screen.queryByRole('dialog', { name: 'Сортування' }) !== null).toBe(on === 'mobile')
    expect(screen.queryByTestId('option-check') !== null).toBe(on === 'desktop')
  })

  it.each([
    ['аль', '1 з 2'],
    // Spaces alone search for nothing.
    [' ', '2 команди'],
  ])('the search «%s» of the address stands in the field and is counted', async (q, count) => {
    renderPage({ from: { q } })
    await card('alpha')
    expect(screen.getByRole('searchbox')).toHaveValue(q)
    expect(screen.getByTestId('teams-count')).toHaveTextContent(count)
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
    expect(track).not.toHaveBeenCalled()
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

  it('signed out: nothing was asked, so nothing is said to have failed', async () => {
    renderPage({ as: '' })
    await act(() => new Promise((drawn) => setTimeout(drawn)))
    expect(screen.queryByTestId('teams-state-error')).toBeNull()
    expect(urls()).toEqual([])
  })

  it('a failed load keeps its message in place while it is tried again', async () => {
    const user = userEvent.setup()
    replies['/teams'] = refused()
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити команди')
    const land = held('/teams')
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).not.toHaveAttribute('aria-busy')
    expect(retry).not.toHaveAttribute('aria-disabled')
    await user.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    await user.click(retry)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(skeletonOnScreen()).toBe(false)
    await land([ALPHA])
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
    expect(screen.getByRole('button', { name: 'Повторити' })).toBeInTheDocument()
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
    // The form is loaded by the press, not with the page.
    await act(async () => void (await import('../components/HrCreateSeniorDialog')))
    expect(screen.queryByTestId('senior-kept')).toBeNull()
    await user.click(button)
    await user.click(await screen.findByRole('button', { name: 'close-senior' }))
    await waitFor(() => expect(button).toHaveFocus())
    expect(screen.queryByText('close-senior')).toBeNull()
  })
})

describe('the create form of a MANAGER', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    renderPage({ as: 'MANAGER' })
    await card('alpha')
    // Gives a form that is there too early the time to show up.
    await act(async () => void (await import('@/components/users/UserDialog')))
    expect(screen.queryByText('close-user')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Додати користувача' }))
    return screen.findByRole('button', { name: 'close-user' })
  }

  it('comes with the press, and is not kept for the account that signs in after', async () => {
    const user = userEvent.setup()
    expect(await open(user)).toBeInTheDocument()
    viewer.role = 'ADMIN'
    await user.click(screen.getByRole('tab', { name: 'Архів' }))
    await waitFor(() => expect(screen.queryByText('close-user')).toBeNull())
  })

  it('closes also when nothing is left to take the focus', async () => {
    const user = userEvent.setup()
    const close = await open(user)
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
    await user.click(close)
    const back = frame.mock.calls.map(([run]) => run)
    frame.mockRestore()
    expect(back).not.toEqual([])
    cleanup()
    expect(() => back.forEach((run) => run(0))).not.toThrow()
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

  it('leaves with the next search', async () => {
    replies['/teams?archived=true'] = [OLD, NEXT]
    const { client } = renderPage({ from: { status: 'archived' }, selectedId: 'old' })
    await card('old')
    replies['/teams?archived=true'] = [NEXT]
    await again(client)
    expect(names()).toEqual(['Дельта', 'Епсилон'])
    await userEvent.setup().type(screen.getByRole('searchbox'), 'е')
    expect(names()).toEqual(['Епсилон'])
  })

  it('among all the teams one that is gone leaves, though it is open', async () => {
    replies['/teams?archived=all'] = [OLD, NEXT]
    const { client } = renderPage({ from: { status: 'all' }, selectedId: 'old' })
    await card('old')
    replies['/teams?archived=all'] = [NEXT]
    await again(client)
    expect(names()).toEqual(['Епсилон'])
  })

  it('a team closed before it was brought back leaves too', async () => {
    replies['/teams?archived=true'] = [OLD, NEXT]
    const { client, select } = renderPage({ from: { status: 'archived' }, selectedId: 'old' })
    await card('old')
    select()
    replies['/teams?archived=true'] = [NEXT]
    await again(client)
    expect(names()).toEqual(['Епсилон'])
  })
})
