/**
 * `/projects/$projectId`: each button of the page opens its own dialog, each dialog closes again,
 * and what is chosen in it is what leaves. The page, its dialogs and react-query are real; mocked
 * are auth, the router, axios and the width of the window.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProjectDetailDto } from '@crm/shared'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PRESS_GUARD } from '@/lib/press-guard'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { pressAt } from '@/test/press-at'

const { viewer, answers, http } = vi.hoisted(() => ({
  viewer: { user: null as null | { id: string; role: string; displayName: string } },
  answers: { project: null as unknown, users: () => Promise.resolve({ data: [] as unknown[] }) },
  http: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer.user, isLoading: false }) }))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  useBlocker: () => ({ status: 'idle' }),
  Link: ({ children, to }: Record<string, never>) => <a href={to}>{children}</a>,
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ projectId: 'p-1' }),
  }),
}))
vi.mock('@/lib/axios', () => ({ api: http }))

import { Route } from '../$projectId'
import { detail, member } from './project-fixture'

const person = (id: string, role: string, over = {}) => ({
  id,
  role,
  displayName: `Person ${id}`,
  email: `${id}@x.io`,
  avatarUrl: null,
  hasActiveProject: false,
  ...over,
})
const PEOPLE = [
  person('hr', 'HR'),
  person('free', 'JUNIOR'),
  person('busy', 'JUNIOR', { hasActiveProject: true }),
  person('drop', 'DROP'),
  person('senior', 'SENIOR'),
]

let width = 1440
function openPage(over: Partial<ProjectDetailDto> = {}) {
  answers.project = detail(over)
  const { component: Page } = (Route as unknown as { options: { component: React.ComponentType } })
    .options
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Page />
      </TooltipProvider>
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { client, container: view.container }
}

beforeEach(async () => {
  await loadCatalog('uk')
  width = 1440
  viewer.user = { id: 'viewer-1', role: 'ADMIN', displayName: 'Viewer' }
  answers.users = () => Promise.resolve({ data: PEOPLE })
  for (const call of Object.values(http)) call.mockReset().mockResolvedValue({ data: {} })
  http.get.mockImplementation((url: string) => {
    if (url === '/users') return answers.users()
    if (url === '/projects/p-1') return Promise.resolve({ data: answers.project })
    return Promise.resolve({ data: url.endsWith('/legend') ? null : [] })
  })
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        get matches() {
          const [, size, unit] = /min-width: (\d+)(px|rem)/.exec(query) ?? []
          return size !== undefined && width >= Number(size) * (unit === 'rem' ? 16 : 1)
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  )
})
afterEach(() => vi.restoreAllMocks())

const press = async (testId: string) => userEvent.click(await screen.findByTestId(testId))
const gone = (testId: string) =>
  waitFor(() => expect(screen.queryByTestId(testId)).not.toBeInTheDocument())

describe('adding a member', () => {
  it('offers who can join, sends the one chosen, says so, and starts afresh next time', async () => {
    openPage()
    await waitFor(() => expect(screen.getByTestId('add-member-btn')).toBeEnabled())
    await press('add-member-btn')
    const dialog = within(await screen.findByTestId('add-member-dialog'))
    expect(dialog.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringContaining('Person hr'),
      expect.stringContaining('Person free'),
    ])

    await userEvent.click(dialog.getByRole('button', { name: 'Додати до складу: Person hr' }))
    expect(
      await dialog.findByRole('button', { name: 'Додано до складу: Person hr' }),
    ).toBeInTheDocument()
    expect(dialog.getAllByRole('button', { name: /^Додати до складу: / })).toHaveLength(1)
    expect(http.post).toHaveBeenCalledExactlyOnceWith('/projects/p-1/members', { userId: 'hr' })

    await userEvent.keyboard('{Escape}')
    await gone('add-member-dialog')
    await press('add-member-btn')
    const again = within(await screen.findByTestId('add-member-dialog'))
    expect(again.getAllByRole('button', { name: /^Додати до складу: / })).toHaveLength(2)
  })

  it('says nothing about how many there are until the list is here', async () => {
    answers.users = () => new Promise(() => {})
    openPage()
    expect(await screen.findByTestId('add-member-btn')).toBeDisabled()
    expect(screen.getByTestId('attach-drop-btn')).toBeDisabled()
    expect(screen.queryByText('Немає кого додати')).not.toBeInTheDocument()
    expect(screen.queryByTestId('project-people-error')).not.toBeInTheDocument()
  })

  it('says that nobody is left once the list is here', async () => {
    answers.users = () => Promise.resolve({ data: [person('senior', 'SENIOR')] })
    openPage()
    expect(await screen.findByText('Немає кого додати')).toBeInTheDocument()
    expect(screen.getByText('Немає доступних дропів')).toBeInTheDocument()
    expect(screen.queryByTestId('project-people-error')).not.toBeInTheDocument()
  })

  it('a list that failed says so and is asked for again', async () => {
    answers.users = () => Promise.reject(new Error('down'))
    openPage()
    const failure = within(await screen.findByTestId('project-people-error'))
    answers.users = () => Promise.resolve({ data: PEOPLE })
    await userEvent.click(failure.getByRole('button'))
    await gone('project-people-error')
    expect(screen.getByTestId('add-member-btn')).toBeEnabled()
  })

  it('a list that is here and failed to refresh stays in use', async () => {
    const { client } = openPage()
    await waitFor(() => expect(screen.getByTestId('add-member-btn')).toBeEnabled())
    answers.users = () => Promise.reject(new Error('down'))
    await act(() => client.refetchQueries({ queryKey: ['users'] }))
    expect(client.getQueryState(['users'])?.status).toBe('error')
    expect(screen.getByTestId('add-member-btn')).toBeEnabled()
    expect(screen.queryByTestId('project-people-error')).not.toBeInTheDocument()
  })
})

it.each([
  ['add-member-btn', 'add-member-dialog'],
  ['attach-drop-btn', 'attach-drop-dialog'],
])(
  'the team under the list of «%s» takes no press right after it has closed',
  async (opener, list) => {
    openPage({ dropId: null, members: [member('June')] })
    await waitFor(() => expect(screen.getByTestId(opener)).toBeEnabled())
    await press(opener)
    await screen.findByTestId(list)
    PRESS_GUARD.ms = 60_000
    onTestFinished(() => {
      PRESS_GUARD.ms = 0
    })
    await userEvent.keyboard('{Escape}')
    await gone(list)
    expect(pressAt(screen.getByTestId('remove-member-btn'), performance.now())).toBe(false)
    expect(screen.queryByTestId('remove-member-dialog')).not.toBeInTheDocument()
  },
)

it('asks before a member leaves, and the way back sends nothing', async () => {
  openPage({ members: [member('June')] })
  await press('remove-member-btn')
  const question = within(await screen.findByTestId('remove-member-dialog'))
  expect(question.getByText('June')).toBeInTheDocument()
  await userEvent.keyboard('{Escape}')
  await gone('remove-member-dialog')
  expect(http.delete).not.toHaveBeenCalled()
})

it('a member who is off the team leaves the focus on the heading of the team', async () => {
  openPage({ members: [member('June')] })
  http.delete.mockImplementationOnce(async () => {
    answers.project = detail({ members: [] })
    return { data: {} }
  })
  await press('remove-member-btn')
  const question = within(await screen.findByTestId('remove-member-dialog'))
  await userEvent.click(question.getByRole('button', { name: 'Прибрати' }))
  await gone('remove-member-dialog')
  await gone('remove-member-btn')
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Поточний склад' })).toHaveFocus())
})

it('the way back from the question keeps the focus on the button of the member', async () => {
  openPage({ members: [member('June')] })
  await press('remove-member-btn')
  await screen.findByTestId('remove-member-dialog')
  await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
  await gone('remove-member-dialog')
  expect(screen.getByTestId('remove-member-btn')).toHaveFocus()
})

describe('the drop of the project', () => {
  it('offers drops only, and binds the one chosen', async () => {
    openPage()
    await waitFor(() => expect(screen.getByTestId('attach-drop-btn')).toBeEnabled())
    await press('attach-drop-btn')
    const dialog = within(await screen.findByTestId('attach-drop-dialog'))
    expect(dialog.getAllByRole('listitem')).toHaveLength(1)
    expect(dialog.getByRole('listitem')).toHaveTextContent('Дроп')
    await userEvent.click(dialog.getByRole('button', { name: 'Призначити Person drop дропом' }))
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/projects/p-1', { dropId: 'drop' }),
    )
    await gone('attach-drop-dialog')
  })

  it('asks before it is unbound', async () => {
    openPage({ dropId: 'drop-1', dropName: 'Denys Drop' })
    await press('detach-drop-btn')
    await userEvent.click(await screen.findByTestId('detach-drop-confirm-btn'))
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/projects/p-1', { dropId: null }),
    )
    await gone('detach-drop-dialog')
  })

  it('unbound, it leaves the focus on the heading of the team', async () => {
    openPage({ dropId: 'drop-1', dropName: 'Denys Drop' })
    http.patch.mockImplementationOnce(async () => {
      answers.project = detail({ dropId: null })
      return { data: {} }
    })
    await press('detach-drop-btn')
    await userEvent.click(await screen.findByTestId('detach-drop-confirm-btn'))
    await gone('detach-drop-dialog')
    await gone('detach-drop-btn')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Поточний склад' })).toHaveFocus(),
    )
  })
})

it('the edit form opens and closes', async () => {
  openPage()
  await press('project-edit-button')
  await press('project-form-cancel')
  await waitFor(() => expect(screen.queryByTestId('project-form')).not.toBeInTheDocument())
})

it('the question about the archive opens and closes', async () => {
  openPage()
  await press('project-archive-button')
  await screen.findByTestId('project-archive-dialog')
  await userEvent.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByTestId('project-archive-dialog')).not.toBeInTheDocument(),
  )
})

describe('a proposed share', () => {
  const share = {
    percent: 30,
    effectivePercentAfterApproval: 30,
    approverId: 'senior-anna',
    approverName: 'Anna Kit',
  }

  it('asks the one it waits on', async () => {
    viewer.user = { id: 'senior-anna', role: 'SENIOR', displayName: 'Anna Kit' }
    openPage({ pendingSeniorShare: share as never })
    expect(await screen.findByTestId('pending-share-becomes')).toHaveTextContent('30%')
  })

  it('does not ask anybody else', async () => {
    openPage({ pendingSeniorShare: share as never })
    await screen.findByTestId('project-details')
    expect(screen.queryByTestId('pending-share-becomes')).not.toBeInTheDocument()
  })
})

describe('the width of the window', () => {
  it.each([
    [375, 'max-w-[680px]', 'flex'],
    [768, 'max-w-[680px]', 'flex'],
    [1024, 'max-w-[760px]', 'inline-flex'],
    [1440, null, 'inline-flex'],
  ])('%i: the column is capped by %s, the sections stand as %s', async (size, cap, row) => {
    width = size
    openPage()
    const nav = await screen.findByRole('navigation', { name: 'Розділи проєкту' })
    expect(nav).toHaveClass(row)
    const column = screen.getByTestId('project-column')
    expect([...column.classList].filter((name) => name.startsWith('max-w-'))).toEqual(
      cap ? [cap] : [],
    )
    // Side by side from 1440, one under the other below it.
    expect(screen.getByTestId('project-overview-columns')).toHaveClass(
      size === 1440 ? 'grid-cols-2' : 'grid-cols-1',
    )
  })
})

it('a senior archived with the project: asks about both, and «Скасувати» sends nothing', async () => {
  http.post.mockRejectedValue(
    Object.assign(new Error('conflict'), {
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          requiresCascade: true,
          entities: [{ type: 'user', id: 'senior', name: 'Person senior' }],
        },
      },
    }),
  )
  openPage({ archivedAt: '2026-10-01T00:00:00.000Z' })
  await press('project-unarchive-button')
  const dialog = within(await screen.findByTestId('cascade-unarchive-dialog'))
  expect(dialog.getByText('Person senior')).toBeInTheDocument()
  await userEvent.click(dialog.getByRole('button', { name: /Скасувати|Назад/ }))
  await gone('cascade-unarchive-dialog')
  expect(http.post).toHaveBeenCalledExactlyOnceWith('/projects/p-1/unarchive')
})

describe('who sees the page', () => {
  it('nobody signed in: nothing, and nothing is asked for', () => {
    viewer.user = null
    const { container } = openPage()
    expect(container).toBeEmptyDOMElement()
    expect(http.get).not.toHaveBeenCalledWith('/projects/p-1')
  })
})

it('the focus does not fall off the page when the answered proposal leaves it', async () => {
  viewer.user = { id: 'senior', role: 'SENIOR', displayName: 'Senior' }
  const pendingSeniorShare = {
    percent: 40,
    effectivePercentAfterApproval: 40,
    approverId: 'senior',
    approverName: 'Senior',
  }
  openPage({ seniorId: 'senior', pendingSeniorShare })
  http.post.mockImplementation(() => {
    answers.project = detail({ seniorId: 'senior', pendingSeniorShare: null })
    return Promise.resolve({ data: { effectiveSeniorSharePercent: 40 } })
  })
  await press('pending-share-approve-button')
  await gone('pending-share-approval-banner')
  expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
})
