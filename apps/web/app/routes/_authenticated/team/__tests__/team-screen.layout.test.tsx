/** The list and the team on every width: which stands where, what is asked, where the focus goes. */
/* Node access: what only holds a place on the page has no role or label. */
/* eslint-disable testing-library/no-node-access */
import { onlineManager } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { firstSkeletonBlock } from '@/test/route-pending'

const { viewer, readers } = vi.hoisted(() => ({
  viewer: { id: 'admin', role: 'ADMIN' },
  readers: new Set<() => void>(),
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => {
    useSyncExternalStore(
      (read) => {
        readers.add(read)
        return () => readers.delete(read)
      },
      () => viewer.id,
    )
    return { user: viewer.id ? { ...viewer } : null, isLoading: false }
  },
  isStillSignedInAs: vi.fn(async () => true),
}))
vi.mock('@/lib/axios', async () => ({
  api: (await import('@/__tests__/support/team-server')).http,
}))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))

import {
  ALPHA,
  calls,
  httpError,
  reads,
  renderTeams,
  resetServer,
  server,
  setWidth,
} from '@/__tests__/support/team-screen'

const as = (role: string, id: string) => Object.assign(viewer, { role, id })
const team = () => screen.findByTestId('team-detail-page')
const list = () => screen.queryByTestId('teams-pane')
const row = (id: string) => screen.findByTestId(`team-card-${id}`)

beforeEach(async () => {
  resetServer()
  as('ADMIN', 'admin')
  await loadCatalog('uk')
  await setWidth(1440)
})
afterEach(() => onlineManager.setOnline(true))

describe('which container holds the team', () => {
  it.each([
    [320, 'page', false],
    [768, 'page', false],
    [899, 'page', false],
    [900, 'pane', true],
    [1023, 'pane', true],
    [1024, 'modal', true],
    [1439, 'modal', true],
    [1440, 'panel', true],
  ])('%i px: %s, the list beside it: %s', async (width, kind, beside) => {
    await setWidth(width)
    renderTeams('/team/alpha')
    await waitFor(async () => expect((await team()).dataset.frame).toBe(kind))
    expect(list() !== null).toBe(beside)
    expect(await screen.findByText('Про команду')).toBeTruthy()
    // Beside the list the modal one leaves no room behind, the others are drawn in theirs.
    expect(list()?.nextElementSibling!.matches('.hidden') ?? false).toBe(kind === 'modal')
    // It takes the focus when it is given, and is no stop on the way of Tab.
    expect(await team()).toHaveAttribute('tabindex', '-1')
  })

  it('the modal one is a dialog with the name of the team, the panel a region', async () => {
    await setWidth(1280)
    renderTeams('/team/alpha')
    expect(await screen.findByRole('dialog', { name: 'Альфа' })).toBe(await team())
    await setWidth(1440)
    expect(await screen.findByRole('region', { name: 'Альфа' })).toBe(await team())
  })

  it.each(['SENIOR', 'DROP'])(
    '%s has one team: a page on a desktop, a pane on a tablet',
    async (role) => {
      as(role, role === 'DROP' ? 'denys' : 'oleksii')
      renderTeams('/team/beta')
      expect((await team()).dataset.frame).toBe('page')
      expect(list()).toBeNull()
      await setWidth(960)
      expect((await team()).dataset.frame).toBe('pane')
      expect(list()).not.toBeNull()
    },
  )

  it('a role with one team is not sent away from the team that is open', async () => {
    as('SENIOR', 'oleksii')
    server.teams = [ALPHA]
    await setWidth(960)
    const { address } = renderTeams('/team/alpha')
    expect(await row('alpha')).toBeTruthy()
    expect(address()).toBe('/team/alpha')
  })

  it('no team picked: the pane asks for one, the phone and the desktop show the list alone', async () => {
    await setWidth(960)
    renderTeams('/team')
    expect((await screen.findByTestId('team-pane-empty')).textContent).toBe(
      'Оберіть команду зі списку',
    )
    await setWidth(1440)
    expect(screen.queryByTestId('team-pane-empty')).toBeNull()
    await setWidth(375)
    expect(screen.queryByTestId('team-pane-empty')).toBeNull()
    expect(list()).not.toBeNull()
  })
})

describe('what is asked', () => {
  it.each([375, 960, 1440])(
    '%i px: one load asks for each thing once, not for people',
    async (width) => {
      await setWidth(width)
      renderTeams('/team/alpha')
      expect(await screen.findByText('Портал для клієнтів')).toBeTruthy()
      const urls = calls.map(({ url }) => url)
      expect([...new Set(urls)]).toHaveLength(urls.length)
      expect(urls.sort()).toEqual(
        (width === 375 ? [] : ['/teams']).concat('/projects', '/teams/alpha').sort(),
      )
    },
  )

  it('a turned tablet asks for nothing it has, and keeps the open team', async () => {
    await setWidth(960)
    renderTeams('/team/alpha')
    expect(await screen.findByText('Портал для клієнтів')).toBeTruthy()
    const before = calls.length
    // A form of the open team keeps what is typed in it.
    const user = userEvent.setup()
    await user.click(screen.getByTestId('team-edit-button'))
    const typed = async () => ((await screen.findByLabelText(/^Назва/)) as HTMLInputElement).value
    await user.type(await screen.findByLabelText(/^Назва/), ' нова')
    for (const width of [768, 960]) {
      await setWidth(width)
      expect(await screen.findByText('Про команду')).toBeTruthy()
      expect(await typed()).toBe('Альфа нова')
    }
    await setWidth(1440)
    expect((await team()).dataset.frame).toBe('panel')
    expect(await typed()).toBe('Альфа нова')
    expect(calls).toHaveLength(before)
  })

  it('a search in the list beside a team keeps the team and asks for nothing', async () => {
    const { address } = renderTeams('/team/alpha')
    expect(await screen.findByText('Портал для клієнтів')).toBeTruthy()
    await row('beta')
    const before = calls.length
    await userEvent.setup().type(screen.getByRole('searchbox'), 'аль')
    await waitFor(() => expect(screen.queryByTestId('team-card-beta')).toBeNull())
    expect(address()).toContain('/team/alpha?q=')
    expect((await team()).dataset.frame).toBe('panel')
    expect(calls).toHaveLength(before)
  })

  it('typing leaves no step for Back, a tab leaves one', async () => {
    const { router, address } = renderTeams('/team/alpha')
    await row('beta')
    const user = userEvent.setup()
    await user.type(screen.getByRole('searchbox'), 'а')
    await waitFor(() => expect(address()).toContain('q='))
    expect(router.history.length).toBe(1)
    await user.click(screen.getByRole('tab', { name: 'Архів' }))
    await waitFor(() => expect(address()).toContain('status=archived'))
    expect(address()).toContain('/team/alpha')
    expect(router.history.length).toBe(2)
  })

  it('an old address of the archive follows, and Back does not come to it', async () => {
    window.history.replaceState(null, '', '/team/alpha?archived=true&q=%D0%B0')
    try {
      const { router, address } = renderTeams('/team/alpha?archived=true&q=%D0%B0')
      await waitFor(() => expect(address()).not.toContain('archived=true'))
      expect(address()).toContain('/team/alpha?')
      expect(address()).toContain('status=archived')
      expect(address()).toContain('q=%D0%B0')
      expect(router.history.length).toBe(1)
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })
})

describe('the create form of the list', () => {
  const email = async () => (await screen.findByLabelText(/^Email/)) as HTMLInputElement

  it('stays with what was typed when a narrower window takes the list away', async () => {
    as('HR', 'oksana')
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Створити сеньйора' }))
    await user.type(await email(), 'new@example.com')
    for (const width of [768, 1440]) {
      await setWidth(width)
      expect((await email()).value).toBe('new@example.com')
    }
    // Closed where there is no list: the team takes the focus.
    await setWidth(768)
    expect(list()).toBeNull()
    await user.keyboard('{Escape}')
    await user.click(await screen.findByTestId('user-dialog-leave-act'))
    await waitFor(async () => expect(await team()).toHaveFocus())
  })

  it('another account starts with a form of its own', async () => {
    as('HR', 'oksana')
    const { client } = renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Створити сеньйора' }))
    await user.type(await email(), 'new@example.com')
    as('HR', 'taras')
    await act(() => client.invalidateQueries({ queryKey: ['teams'] }))
    await setWidth(960)
    expect((await email()).value).toBe('')
  })
})

describe('picking and closing', () => {
  it.each([960, 1440])('%i px: a team opened from the list takes the focus', async (width) => {
    await setWidth(width)
    renderTeams('/team')
    const user = userEvent.setup()
    await user.click(within(await row('alpha')).getByRole('link'))
    await waitFor(async () => expect(await team()).toHaveFocus())
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await user.click(within(await row('beta')).getByRole('link'))
    await screen.findByRole('heading', { name: 'Бета' })
    await waitFor(async () => expect(await team()).toHaveFocus())
    // The list keeps its place under the pointer.
    const beta = await team()
    const given = focus.mock.calls.filter((_, at) => focus.mock.contexts[at] === beta)
    focus.mockRestore()
    expect(given).toEqual([[{ preventScroll: true }]])
  })

  it('over the table a team takes the focus itself, not its close button', async () => {
    await setWidth(1280)
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    expect(await team()).toHaveFocus()
  })

  it('a page that is gone before the focus moves takes no focus', async () => {
    const { router } = renderTeams('/team')
    await row('alpha')
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
    await act(() => router.navigate({ to: '/team/$teamId', params: { teamId: 'alpha' } }))
    await act(() => router.navigate({ to: '/team' }))
    const late = frame.mock.calls.map(([run]) => run)
    frame.mockRestore()
    expect(late.length).toBeGreaterThanOrEqual(2)
    cleanup()
    expect(() => late.forEach((run) => run(0))).not.toThrow()
    expect(document.body).toHaveFocus()
  })

  it('a team opened by its address leaves the focus alone', async () => {
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    await act(() => new Promise((done) => requestAnimationFrame(done)))
    expect(document.body).toHaveFocus()
  })

  it.each([960, 1440])(
    '%i px: the picked row carries the one cue, and the next pick moves it',
    async (width) => {
      await setWidth(width)
      renderTeams('/team?q=%D0%B0')
      const user = userEvent.setup()
      const link = async (id: string) => within(await row(id)).getByRole('link')
      expect((await link('alpha')).getAttribute('aria-current')).toBeNull()
      await user.click(await link('alpha'))
      await waitFor(async () =>
        expect((await link('alpha')).getAttribute('aria-current')).toBe('page'),
      )
      expect((await row('alpha')).dataset.selected).toBe('true')
      await user.click(await link('beta'))
      await waitFor(async () =>
        expect((await link('beta')).getAttribute('aria-current')).toBe('page'),
      )
      expect((await link('alpha')).getAttribute('aria-current')).toBeNull()
      expect((await row('alpha')).dataset.selected).toBe('false')
      // The list is the same one: neither its rows nor the search came again.
      expect(reads('/teams')).toBe(1)
    },
  )

  it.each([
    ['the button', 1440],
    ['the button', 1280],
    ['Escape', 1440],
    ['Escape', 1280],
  ])(
    '%s closes the panel at %i px: the list keeps its search, the focus goes to the row',
    async (way, width) => {
      await setWidth(width)
      const { address, router } = renderTeams('/team/alpha?q=%D0%B0')
      await screen.findByText('Про команду')
      await row('alpha')
      expect(screen.getByRole('button', { name: 'Закрити' })).toBe(screen.getByTestId('team-close'))
      const user = userEvent.setup()
      if (way === 'Escape') {
        act(() => screen.getByTestId('team-close').focus())
        await user.keyboard('{Escape}')
      } else await user.click(screen.getByTestId('team-close'))
      await waitFor(() => expect(screen.queryByTestId('team-detail-page')).toBeNull())
      expect(address()).toBe('/team?q=%D0%B0')
      // Back opens it again.
      expect(router.history.length).toBe(2)
      const link = within(await row('alpha')).getByRole('link')
      await waitFor(() => expect(link).toHaveFocus())
    },
  )

  it('a team left while the focus is in the list does not take the focus away', async () => {
    const { router } = renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    const search = screen.getByRole('searchbox')
    act(() => search.focus())
    await act(() => router.navigate({ to: '/team' }))
    await waitFor(() => expect(screen.queryByTestId('team-detail-page')).toBeNull())
    // The focus would go to the row in the next frame.
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(search).toHaveFocus()
  })

  it('an open form belongs to its team: another address closes it', async () => {
    const { router } = renderTeams('/team/alpha')
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('team-add-member-button'))
    await screen.findByTestId('team-add-member-dialog')
    await act(() => router.navigate({ to: '/team/$teamId', params: { teamId: 'beta' } }))
    expect(
      await screen.findByText('Денис Мороз', { selector: '[data-testid="member-name"]' }),
    ).toBeTruthy()
    expect(screen.queryByTestId('team-add-member-dialog')).toBeNull()
  })

  it('an open form belongs to its account: another one in this tab closes it', async () => {
    const { client } = renderTeams('/team/alpha')
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('team-add-member-button'))
    await screen.findByTestId('team-add-member-dialog')
    as('ADMIN', 'admin-2')
    await act(() => {
      readers.forEach((read) => read())
      return client.resetQueries()
    })
    expect(await screen.findByText('Про команду')).toBeTruthy()
    expect(screen.queryByTestId('team-add-member-dialog')).toBeNull()
  })

  it('Escape in a menu of the panel closes the menu alone', async () => {
    renderTeams('/team/alpha')
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('team-actions'))
    await screen.findByRole('menu')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect((await team()).dataset.frame).toBe('panel')
  })

  it('Escape in the list beside the panel does not close it', async () => {
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    await userEvent.setup().type(screen.getByRole('searchbox'), '{Escape}')
    expect(await team()).toBeTruthy()
  })

  it('the pane has no close button: the list beside it is the way out', async () => {
    await setWidth(960)
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    expect(screen.queryByTestId('team-close')).toBeNull()
    act(() => screen.getByTestId('team-edit-button').focus())
    await userEvent.setup().keyboard('{Escape}')
    expect((await team()).dataset.frame).toBe('pane')
  })
})

describe('who may do what', () => {
  it('an HR who is not in the team changes nothing in it', async () => {
    as('HR', 'marta')
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    expect(screen.queryByTestId('team-edit-button')).toBeNull()
    expect(screen.queryByTestId('team-add-member-button')).toBeNull()
    expect(screen.queryAllByTestId('member-actions')).toEqual([])
  })

  it('the actions of a group say which group, for those who hear them alone', async () => {
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    expect(screen.getByRole('button', { name: 'Редагувати команду' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Додати учасника' })).toBeVisible()
  })

  it('a team without its viewer, who has just signed out, stands and offers nothing', async () => {
    renderTeams('/team/alpha')
    await screen.findByTestId('team-edit-button')
    as('', '')
    await setWidth(960)
    await waitFor(async () => expect((await team()).dataset.frame).toBe('pane'))
    expect(screen.getByText('Про команду')).toBeTruthy()
    for (const id of ['team-edit-button', 'team-add-member-button', 'team-actions'])
      expect(screen.queryByTestId(id)).toBeNull()
  })
})

describe('the name and the kind of the team', () => {
  it('on a page the name is the heading of the page, with the mark and the kind', async () => {
    await setWidth(375)
    renderTeams('/team/beta')
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Бета')
    expect(screen.getByTestId('team-drop-badge').textContent).toBe('Команда дропа')
    expect(within(await team()).getByText('БЕ')).toBeTruthy()
  })

  it('the mark of an archived team is muted on a page', async () => {
    server.teams = [{ ...ALPHA, archivedAt: '2026-02-01T00:00:00.000Z' }]
    await setWidth(375)
    renderTeams('/team/alpha')
    expect(await within(await team()).findByText('АЛ')).toHaveClass('text-muted-foreground')
  })

  it.each([960, 1280, 1440])('%i px: beside the list it is the second heading', async (width) => {
    await setWidth(width)
    renderTeams('/team/alpha')
    expect(await screen.findByRole('heading', { level: 2, name: 'Альфа' })).toBeTruthy()
    expect(within(await team()).getByText('Команда сеньйора')).toBeTruthy()
  })

  it.each([
    ['SENIOR', 'oleksii', true],
    ['DROP', 'denys', true],
    ['HR', 'oksana', false],
    ['ADMIN', 'admin', false],
    ['MANAGER', 'manager', false],
  ])('%s: «Лише перегляд» is said: %s', async (role, id, said) => {
    as(role, id)
    await setWidth(960)
    renderTeams('/team/beta')
    await screen.findByText('Про команду')
    expect(screen.queryByText('Лише перегляд') !== null).toBe(said)
  })

  it('nothing is said of what may be done before the team is there', async () => {
    as('SENIOR', 'oleksii')
    await setWidth(960)
    server.answers['GET /teams/beta'] = () => new Promise(() => {})
    renderTeams('/team/beta')
    await team()
    expect(screen.queryByText('Лише перегляд')).toBeNull()
  })

  it('an HR of an archived team may only read it', async () => {
    as('HR', 'oksana')
    server.teams = [{ ...ALPHA, archivedAt: '2026-02-01T00:00:00.000Z' }]
    renderTeams('/team/alpha')
    expect(await screen.findByText('Лише перегляд')).toBeTruthy()
    expect(screen.queryByTestId('team-edit-button')).toBeNull()
    expect(screen.queryByTestId('team-add-member-button')).toBeNull()
  })
})

describe('before the team is there, and when it does not come', () => {
  it.each([375, 960, 1280, 1440])(
    '%i px: the skeleton has the real titles and keys',
    async (width) => {
      await setWidth(width)
      server.answers['GET /teams/alpha'] = () => new Promise(() => {})
      server.answers['GET /teams'] = () => []
      renderTeams('/team/alpha')
      // A fast answer flashes no grey head.
      const frame = await team()
      expect(frame.querySelector('.animate-pulse')).toBeNull()
      const loading = await screen.findByTestId('team-loading', {}, { timeout: 3000 })
      // The head is grey with the rest.
      expect(loading.contains(firstSkeletonBlock())).toBe(false)
      // Every key has its grey value.
      for (const value of loading.querySelectorAll('dd'))
        expect(value.querySelector('.animate-pulse')).not.toBeNull()
      expect(within(loading).getByRole('status').textContent).toBe('Завантажуємо команду')
      for (const text of ['Про команду', 'Сеньйор', 'HR', 'Статус', 'Створено', 'Учасники'])
        expect(within(loading).getByText(text)).toBeTruthy()
    },
  )

  it.each([960, 1280, 1440])('%i px: until then its name is heard, not drawn', async (width) => {
    await setWidth(width)
    server.answers['GET /teams/alpha'] = () => new Promise(() => {})
    renderTeams('/team/alpha')
    const name = 'Завантажуємо команду'
    expect(await team()).toHaveAccessibleName(name)
    expect(within(await team()).getByRole('heading', { name })).toHaveClass('sr-only')
  })

  it('the skeleton of a team from the list has its lines: every HR, the notes, every member', async () => {
    const hr = ALPHA.members.find(({ role }) => role === 'HR')!
    server.teams = [
      { ...ALPHA, notes: 'Є', members: [...ALPHA.members, { ...hr, id: 'm-2', userId: 'hr-2' }] },
    ]
    server.answers['GET /teams/alpha'] = () => new Promise(() => {})
    renderTeams('/team')
    await userEvent.setup().click(within(await row('alpha')).getByRole('link'))
    const loading = await screen.findByTestId('team-loading', {}, { timeout: 3000 })
    expect(within(loading).getByText('Нотатки')).toBeTruthy()
    expect(within(loading).getAllByTestId('skeleton-hr')).toHaveLength(
      server.teams[0]!.members.filter(({ role }) => role === 'HR').length,
    )
    expect(within(loading).getAllByTestId('team-skeleton-row')).toHaveLength(
      server.teams[0]!.members.length,
    )
  })

  it('a team that the list has without notes gets no line for them', async () => {
    server.answers['GET /teams/beta'] = () => new Promise(() => {})
    renderTeams('/team')
    await userEvent.setup().click(within(await row('beta')).getByRole('link'))
    const loading = await screen.findByTestId('team-loading', {}, { timeout: 3000 })
    expect(within(loading).getByText('Дроп')).toBeTruthy()
    expect(within(loading).queryByText('Нотатки')).toBeNull()
  })

  it.each([
    ['ADMIN', 'admin', true],
    ['HR', 'oksana', true],
    ['SENIOR', 'oleksii', false],
    ['DROP', 'denys', false],
  ])('%s, by the address: a line for the notes in the skeleton: %s', async (role, id, there) => {
    as(role, id)
    server.answers['GET /teams/alpha'] = () => new Promise(() => {})
    server.answers['GET /teams'] = () => new Promise(() => {})
    renderTeams('/team/alpha')
    const loading = await screen.findByTestId('team-loading', {}, { timeout: 3000 })
    expect(within(loading).queryByText('Нотатки') !== null).toBe(there)
  })

  it.each([400, 403, 404])(
    '%i: not found, with the way to the list that keeps its search',
    async (status) => {
      server.answers['GET /teams/alpha'] = () => {
        throw httpError(status)
      }
      renderTeams('/team/alpha?q=a')
      const message = await screen.findByTestId('team-not-found')
      // Beside the list: the heading of the page is the one of the list.
      expect(within(message).getByRole('heading', { level: 2 })).toBeTruthy()
      expect(await team()).toHaveAccessibleName('Команда')
      expect(screen.getAllByText('Команду не знайдено')).toHaveLength(1)
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
      expect(screen.getByRole('link', { name: 'До списку команд' }).getAttribute('href')).toBe(
        '/team?q=a',
      )
    },
  )

  it.each([
    ['DROP', 'denys', true],
    ['ADMIN', 'admin', false],
  ])('%s: the grey rows have the lines of the real ones', async (role, id, facts) => {
    as(role, id)
    server.answers['GET /teams/beta'] = () => new Promise(() => {})
    renderTeams('/team/beta')
    await screen.findByTestId('team-loading')
    const rows = screen.queryAllByTestId('skeleton-facts')
    // An email, a Telegram and a phone under each of them.
    expect(rows.map((row) => row.children.length)).toEqual(facts ? [3, 3, 3] : [])
  })

  it('projects that are on their way have one grey row without the facts of a person', async () => {
    server.answers['GET /projects'] = () => new Promise(() => {})
    renderTeams('/team/alpha')
    const section = await screen.findByRole('region', { name: 'Активні проєкти' })
    expect(within(section).getAllByTestId('team-skeleton-row')).toHaveLength(1)
    expect(within(section).queryByTestId('skeleton-facts')).toBeNull()
  })

  it.each([
    ['DROP', 'denys', 1440, '/team/beta', true],
    ['ADMIN', 'admin', 1440, '/team/beta', true],
    ['ADMIN', 'admin', 1440, '/team/alpha', false],
    // No list beside it: the kind of the team is not known yet.
    ['ADMIN', 'admin', 375, '/team/beta', false],
  ])('%s %s at %i px, %s: the grey lines have the drop: %s', async (role, id, width, at, drop) => {
    as(role, id)
    await setWidth(width)
    server.answers['GET /teams/alpha'] = () => new Promise(() => {})
    server.answers['GET /teams/beta'] = () => new Promise(() => {})
    // From the list, as it is opened: then the list is there to know the kind.
    const { router } = renderTeams(width < 900 ? at : '/team')
    if (width >= 900) {
      if (role === 'ADMIN') await row('alpha')
      await act(() => router.navigate({ to: at }))
    }
    const loading = await screen.findByTestId('team-loading')
    expect(within(loading).queryAllByText('Дроп')).toHaveLength(drop ? 1 : 0)
  })

  it('on a page the message is its heading', async () => {
    await setWidth(375)
    renderTeams('/team/nothing')
    const message = await screen.findByTestId('team-not-found')
    expect(within(message).getByRole('heading', { level: 1 }).textContent).toBe(
      'Команду не знайдено',
    )
    // And the first thing on it: no room is kept for a name.
    expect((await team()).firstElementChild!.firstElementChild).toBe(message)
  })

  it('a DROP has no list to go to', async () => {
    as('DROP', 'denys')
    renderTeams('/team/nothing')
    expect(await screen.findByTestId('team-not-found')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'До списку команд' })).toBeNull()
  })

  it.each([
    [375, 1],
    [1440, 2],
  ])('%i px: a failed load is not «not found»: «Повторити» asks again', async (width, level) => {
    await setWidth(width)
    let come = () => {}
    server.answers['GET /teams/alpha'] = () => {
      throw httpError(500)
    }
    renderTeams('/team/alpha')
    const failed = await screen.findByTestId('team-load-failed')
    expect(
      within(failed).getByRole('heading', { level, name: 'Не вдалося завантажити команду' }),
    ).toBeTruthy()
    expect(within(failed).getByText('Спробуйте ще раз трохи пізніше.')).toBeTruthy()
    expect(screen.queryByTestId('team-not-found')).toBeNull()
    server.answers['GET /teams/alpha'] = () => new Promise((done) => (come = () => done(ALPHA)))
    const retry = screen.getByRole('button', { name: 'Повторити' })
    await userEvent.setup().click(retry)
    // The message stays in its place until the answer.
    await waitFor(() => expect(reads('/teams/alpha')).toBe(2))
    expect(screen.getByTestId('team-load-failed')).toBe(failed)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    await act(async () => come())
    expect(await screen.findByText('Про команду')).toBeTruthy()
    expect(reads('/teams/alpha')).toBe(2)
  })

  it('without a connection it says so and comes by itself after it', async () => {
    onlineManager.setOnline(false)
    renderTeams('/team/alpha')
    const failed = await screen.findByTestId('team-load-failed')
    expect(within(failed).getByText('Немає з’єднання')).toBeTruthy()
    act(() => onlineManager.setOnline(true))
    expect(await screen.findByText('Про команду')).toBeTruthy()
  })

  it('a team that was read stays while the connection is away, and says so', async () => {
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    act(() => onlineManager.setOnline(false))
    expect(await screen.findByTestId('profile-offline')).toBeTruthy()
    expect(screen.getByText('Про команду')).toBeTruthy()
  })

  it('a failed reload leaves the team and says that it is old; a lost access takes it away', async () => {
    const { client } = renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    server.answers['GET /teams/alpha'] = () => {
      throw httpError(500)
    }
    await act(() => client.invalidateQueries({ queryKey: ['team', 'alpha'] }))
    expect(await screen.findByTestId('profile-stale')).toBeTruthy()
    expect(screen.getByText('Про команду')).toBeTruthy()
    server.answers['GET /teams/alpha'] = () => {
      throw httpError(403)
    }
    await act(() => client.invalidateQueries({ queryKey: ['team', 'alpha'] }))
    expect(await screen.findByTestId('team-not-found')).toBeTruthy()
    expect(screen.queryByText('Про команду')).toBeNull()
  })

  it('projects that did not come are not «no projects»', async () => {
    server.answers['GET /projects'] = () => {
      throw httpError(500)
    }
    renderTeams('/team/alpha')
    expect(await screen.findByText('Не вдалося завантажити дані')).toBeTruthy()
    expect(screen.queryByText('Немає активних проєктів')).toBeNull()
  })

  it('HR sees the projects of the team and the internal notes', async () => {
    as('HR', 'oksana')
    renderTeams('/team/alpha')
    expect(await screen.findByText('Портал для клієнтів')).toBeTruthy()
    expect(screen.getByText('Щопонеділка о 10:00')).toBeTruthy()
    expect(reads('/projects')).toBe(1)
  })

  it.each([
    ['SENIOR', 'oleksii'],
    ['JUNIOR', 'ihor'],
  ])('%s sees neither', async (role, id) => {
    as(role, id)
    renderTeams('/team/alpha')
    await screen.findByText('Про команду')
    await waitFor(() => expect(reads('/projects')).toBe(1))
    expect(screen.queryByText('Активні проєкти')).toBeNull()
    expect(screen.queryByText('Щопонеділка о 10:00')).toBeNull()
  })
})
