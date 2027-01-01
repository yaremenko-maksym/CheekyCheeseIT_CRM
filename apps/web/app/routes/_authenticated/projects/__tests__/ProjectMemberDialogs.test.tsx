/**
 * Mikado leaf 10 — characterization of the remove-member confirm + add-member picker
 * dialogs extracted from `$projectId.tsx` into `ProjectMemberDialogs.tsx`. Expected values
 * are hand-written literals (labels, URLs, payloads), not derived from the code.
 */
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { pressAt } from '@/test/press-at'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
  type MockInstance,
} from 'vitest'
import type { ProjectMemberDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { PRESS_GUARD } from '@/lib/press-guard'
import { keepClosing } from '@/test/slow-exit'
import { ProjectMemberDialogs, type UserForAdd } from '../ProjectMemberDialogs'
import { checkWrite, clearWrites, writeKey } from '../project-writes'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/ui/avatar', () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  AvatarImage: ({ src }: { src: string }) => <img data-testid="avatar-img" src={src} alt="" />,
  AvatarFallback: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'

const TARGET = { userId: 'u9', displayName: 'Олег Джуніор' } as unknown as ProjectMemberDto

function candidate(over: Partial<UserForAdd> & { id: string }): UserForAdd {
  return {
    displayName: 'Anon',
    email: 'a@example.com',
    role: 'JUNIOR',
    avatarUrl: null,
    avatarDocumentId: null,
    hasActiveProject: false,
    ...over,
  }
}

const CANDIDATES: UserForAdd[] = [
  candidate({ id: 'c1', displayName: 'Іван Петренко', email: 'ivan@example.com', role: 'HR' }),
  candidate({
    id: 'c2',
    displayName: 'Марія Шевченко',
    email: 'maria@example.com',
    avatarUrl: 'https://img.example/m.png',
  }),
]

beforeEach(async () => {
  await loadCatalog('uk')
  vi.mocked(api.post).mockReset()
  vi.mocked(api.delete).mockReset()
  vi.mocked(api.get).mockReset()
  clearWrites()
})

interface Handlers {
  onCloseRemoveMember: Mock<() => void>
  onCloseAddMember: Mock<() => void>
  onMemberAdded: Mock<(id: string) => void>
  invalidate: MockInstance<QueryClient['invalidateQueries']>
  close: () => void
  offer: (people: UserForAdd[]) => void
}

function setup(props: Partial<React.ComponentProps<typeof ProjectMemberDialogs>> = {}): Handlers {
  const handlers: Handlers = {
    onCloseRemoveMember: vi.fn<() => void>(),
    onCloseAddMember: vi.fn<() => void>(),
    onMemberAdded: vi.fn<(id: string) => void>(),
    invalidate: undefined as unknown as Handlers['invalidate'],
    close: () => rerender(page({ ...props, addMemberOpen: false })),
    offer: (availableToAdd) => rerender(page({ ...props, availableToAdd })),
  }
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  handlers.invalidate = vi.spyOn(qc, 'invalidateQueries')
  const page = (over: typeof props) => (
    <QueryClientProvider client={qc}>
      <ProjectMemberDialogs
        projectId="proj-1"
        removeMemberTarget={null}
        addMemberOpen={false}
        availableToAdd={CANDIDATES}
        addedMemberIds={new Set()}
        onCloseRemoveMember={handlers.onCloseRemoveMember}
        onCloseAddMember={handlers.onCloseAddMember}
        onMemberAdded={handlers.onMemberAdded}
        {...over}
      />
    </QueryClientProvider>
  )
  const { rerender } = render(page(props), { wrapper: I18nTestProvider })
  return handlers
}

it('a list that is closing takes no second choice', () => {
  keepClosing()
  const { close } = setup({ addMemberOpen: true })
  close()
  fireEvent.click(screen.getByRole('button', { name: 'Додати до складу: Іван Петренко' }))
  expect(api.post).not.toHaveBeenCalled()
})

it('a list that comes, or whose people change, takes no press at once', () => {
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
  PRESS_GUARD.ms = 500
  onTestFinished(() => {
    PRESS_GUARD.ms = 0
    vi.restoreAllMocks()
  })
  vi.mocked(api.post).mockReturnValue(new Promise(() => {}))
  const { offer } = setup({ addMemberOpen: true })
  const press = (ms: number) =>
    pressAt(screen.getByRole('button', { name: 'Додати до складу: Марія Шевченко' }), ms)
  press(1499)
  now = 5000
  // As many people as before, and not the same ones.
  offer([CANDIDATES[1]!, { ...CANDIDATES[0]!, id: 'c9' }])
  press(5499)
  expect(api.post).not.toHaveBeenCalled()
  press(5500)
  expect(api.post).toHaveBeenCalledExactlyOnceWith('/projects/proj-1/members', { userId: 'c2' })
})

describe('ProjectMemberDialogs — remove confirm', () => {
  it('renders nothing while both dialogs are closed', () => {
    setup()
    expect(screen.queryByText('Прибрати зі складу?')).toBeNull()
    expect(screen.queryByText('Додати до складу')).toBeNull()
  })

  it('opens for a target and shows its name', () => {
    setup({ removeMemberTarget: TARGET })
    expect(screen.getByText('Прибрати зі складу?')).toBeTruthy()
    expect(screen.getByText('Олег Джуніор')).toBeTruthy()
  })

  it('explains the consequence with the member name followed by a literal space', () => {
    setup({ removeMemberTarget: TARGET })
    const body = screen.getByText(
      (_, el) =>
        el?.tagName === 'P' && el.textContent === 'Олег Джуніор більше не буде у складі проєкту.',
    )
    expect(body).toBeTruthy()
  })

  it('confirm deletes the member by userId, refreshes project queries and closes on success', async () => {
    vi.mocked(toast.success).mockClear()
    vi.mocked(api.delete).mockResolvedValue({ data: {} })
    const { onCloseRemoveMember, invalidate } = setup({ removeMemberTarget: TARGET })
    await userEvent.click(screen.getByRole('button', { name: 'Прибрати' }))
    await waitFor(() => expect(onCloseRemoveMember).toHaveBeenCalledTimes(1))
    expect(api.delete).toHaveBeenCalledWith('/projects/proj-1/members/u9')
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Прибрано зі складу: Олег Джуніор')
    // The key of the list is the beginning of the key of this project, so it covers both.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects'] })
  })

  it('toasts the mapped catalog text when a remove is refused (403) and keeps the confirm open', async () => {
    vi.mocked(toast.success).mockClear()
    vi.mocked(toast.error).mockClear()
    vi.mocked(api.delete).mockRejectedValue(
      Object.assign(new Error('Request failed with status code 403'), {
        response: {
          status: 403,
          data: {
            statusCode: 403,
            code: 'MANAGER_PROJECT_OUT_OF_SCOPE',
            message: "This isn't your project",
          },
        },
      }),
    )
    const { onCloseRemoveMember } = setup({ removeMemberTarget: TARGET })
    await userEvent.click(screen.getByRole('button', { name: 'Прибрати' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Це не ваш проєкт'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(onCloseRemoveMember).not.toHaveBeenCalled()
  })

  it('toasts the fallback text when the remove error carries no message', async () => {
    vi.mocked(toast.error).mockClear()
    vi.mocked(api.delete).mockRejectedValue({ response: { status: 400, data: {} } })
    setup({ removeMemberTarget: TARGET })
    await userEvent.click(screen.getByRole('button', { name: 'Прибрати' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося прибрати зі складу. Спробуйте ще раз трохи пізніше.',
      ),
    )
  })

  it('dismissing the confirm dialog (Escape) calls onCloseRemoveMember once without deleting', async () => {
    const { onCloseRemoveMember, onCloseAddMember } = setup({ removeMemberTarget: TARGET })
    await userEvent.keyboard('{Escape}')
    expect(onCloseRemoveMember).toHaveBeenCalledTimes(1)
    expect(onCloseAddMember).not.toHaveBeenCalled()
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('cancel closes without calling the API', async () => {
    const { onCloseRemoveMember } = setup({ removeMemberTarget: TARGET })
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(onCloseRemoveMember).toHaveBeenCalledTimes(1)
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('holds the destructive button while the delete is pending and keeps the dialog open', async () => {
    vi.mocked(api.delete).mockReturnValue(new Promise(() => {}))
    const { onCloseRemoveMember } = setup({ removeMemberTarget: TARGET })
    const confirm = screen.getByRole('button', { name: 'Прибрати' })
    await userEvent.click(confirm)
    await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'))
    await userEvent.click(confirm)
    expect(api.delete).toHaveBeenCalledTimes(1)
    expect(onCloseRemoveMember).not.toHaveBeenCalled()
  })
})

describe('ProjectMemberDialogs — add picker', () => {
  it('shows the empty state when there is nobody to add', () => {
    setup({ addMemberOpen: true, availableToAdd: [] })
    expect(screen.getByText('Немає кого додати')).toBeTruthy()
  })

  it('lists every candidate with name, email and role label; avatar only when url is set', () => {
    setup({ addMemberOpen: true })
    expect(screen.queryByText('Немає кого додати')).toBeNull()
    expect(screen.getByText('Іван Петренко')).toBeTruthy()
    expect(screen.getByText('maria@example.com')).toBeTruthy()
    const imgs = screen.getAllByTestId('avatar-img')
    expect(imgs).toHaveLength(1)
    expect(imgs[0]?.getAttribute('src')).toBe('https://img.example/m.png')
    // the url itself is never rendered as text (guards `url || <img>`)
    expect(screen.queryByText('https://img.example/m.png')).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Додати до складу: / })).toHaveLength(2)
  })

  it('colours the role badge by role, falling back to the junior variant for a role without one', () => {
    setup({
      addMemberOpen: true,
      availableToAdd: [
        candidate({ id: 'r1', displayName: 'Рита', role: 'HR' }),
        candidate({ id: 'r2', displayName: 'Дмитро', role: 'DROP' }),
      ],
    })
    const hr = screen.getByText('HR')
    expect(hr.className).toContain('text-purple-400')
    expect(hr.className).not.toContain('text-green-400')
    const drop = screen.getByText('Дроп')
    expect(drop.className).toContain('text-green-400')
    expect(drop.className).not.toContain('text-cyan-400')
  })

  it('an added person has a quiet button that does nothing', async () => {
    setup({ addMemberOpen: true, addedMemberIds: new Set(['c1']) })
    const added = screen.getByRole('button', { name: /^Додано до складу: / })
    expect(added).toHaveAttribute('aria-disabled', 'true')
    expect(added).toHaveTextContent('Додано')
    expect(added).toHaveClass('border')
    expect(screen.getByRole('button', { name: /^Додати до складу: / })).not.toHaveClass('border')
    expect(added.className).not.toContain('bg-primary')
    await userEvent.click(added)
    expect(api.post).not.toHaveBeenCalled()
    const todo = screen.getByRole('button', { name: /^Додати до складу: / })
    expect(todo).not.toHaveAttribute('aria-disabled')
    expect(todo.className).toContain('bg-primary')
  })

  it('click posts the userId, shows pending, then reports the add to the page', async () => {
    let resolve: (v: unknown) => void = () => {}
    vi.mocked(toast.success).mockClear()
    vi.mocked(api.post).mockReturnValue(new Promise((r) => (resolve = r)))
    const { onMemberAdded, invalidate } = setup({ addMemberOpen: true })
    const [first] = screen.getAllByRole('button', { name: /^Додати до складу: / })
    await userEvent.click(first!)
    await waitFor(() => expect(first).toHaveAttribute('aria-busy', 'true'))
    expect(first).toHaveTextContent(/^Додати$/)
    // One write of a project at a time: the others wait, and only the pressed one says it is busy.
    const second = screen.getAllByRole('button', { name: /^Додати до складу: / })[1]!
    expect(second).toHaveAttribute('aria-disabled', 'true')
    expect(second).not.toHaveAttribute('aria-busy')
    await userEvent.click(second)
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/projects/proj-1/members', { userId: 'c1' })
    resolve({ data: {} })
    await waitFor(() => expect(onMemberAdded).toHaveBeenCalledWith('c1'))
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      `Додано до складу: ${CANDIDATES[0]!.displayName}`,
    )
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['users'] })
    await waitFor(() => expect(first).not.toHaveAttribute('aria-busy'))
  })

  it('a double click sends one request, and the other person can be added once it is answered', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(api.post).mockReturnValueOnce(new Promise((r) => (answer = r)))
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    const { onMemberAdded } = setup({ addMemberOpen: true })
    const [first, second] = screen.getAllByRole('button', { name: /^Додати до складу: / })
    const sent = () => vi.mocked(api.post).mock.calls.map(([, body]) => body)
    // one act: the clicks land before React renders the pending state
    await act(async () => {
      first!.click()
      first!.click()
      second!.click()
    })
    expect(first).toHaveAttribute('aria-busy', 'true')
    expect(sent()).toEqual([{ userId: 'c1' }])
    answer({ data: {} })
    await waitFor(() => expect(onMemberAdded).toHaveBeenCalledWith('c1'))
    await waitFor(() => expect(second).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(second!)
    expect(sent()).toEqual([{ userId: 'c1' }, { userId: 'c2' }])
  })

  it('after a refusal the same person can be added again', async () => {
    vi.mocked(api.post).mockRejectedValue({ response: { status: 400, data: {} } })
    setup({ addMemberOpen: true })
    const [first] = screen.getAllByRole('button', { name: /^Додати до складу: / })
    await userEvent.click(first!)
    await waitFor(() => expect(first).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(first!)
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
  })

  it('clears the pending state when the add fails and does not report an add', async () => {
    vi.mocked(api.post).mockRejectedValue({ response: { status: 400, data: {} } })
    const { onMemberAdded, onCloseAddMember } = setup({ addMemberOpen: true })
    const [first] = screen.getAllByRole('button', { name: /^Додати до складу: / })
    await userEvent.click(first!)
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    await waitFor(() => expect(first).not.toHaveAttribute('aria-disabled'))
    expect(onMemberAdded).not.toHaveBeenCalled()
    expect(onCloseAddMember).not.toHaveBeenCalled()
  })

  it('toasts the mapped catalog text when the server refuses the add (403 MANAGER_USER_NOT_EXCLUSIVE)', async () => {
    vi.mocked(toast.error).mockClear()
    vi.mocked(api.post).mockRejectedValue(
      Object.assign(new Error('Request failed with status code 403'), {
        response: {
          status: 403,
          data: {
            statusCode: 403,
            code: 'MANAGER_USER_NOT_EXCLUSIVE',
            message: 'This person also works on other projects or teams',
          },
        },
      }),
    )
    setup({ addMemberOpen: true })
    await userEvent.click(screen.getAllByRole('button', { name: /^Додати до складу: / })[0]!)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Ця людина працює також в інших проєктах або командах — зверніться до адміністратора',
      ),
    )
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /^Додати до складу: / })).toHaveLength(2),
    )
  })

  it('toasts the fallback text and clears the pending state when the error carries no message', async () => {
    vi.mocked(toast.error).mockClear()
    vi.mocked(api.post).mockRejectedValue({ response: { status: 400, data: {} } })
    setup({ addMemberOpen: true })
    await userEvent.click(screen.getAllByRole('button', { name: /^Додати до складу: / })[0]!)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося додати до складу. Спробуйте ще раз трохи пізніше.',
      ),
    )
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /^Додати до складу: / })).toHaveLength(2),
    )
  })

  it('closing the picker via Escape calls onCloseAddMember', async () => {
    const { onCloseAddMember } = setup({ addMemberOpen: true })
    await userEvent.keyboard('{Escape}')
    expect(onCloseAddMember).toHaveBeenCalledTimes(1)
  })

  it('uses stateful parent wiring: added id flips the button to «Додано»', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    function Harness(): React.ReactElement {
      const [added, setAdded] = useState<Set<string>>(new Set())
      return (
        <ProjectMemberDialogs
          projectId="proj-1"
          removeMemberTarget={null}
          onCloseRemoveMember={() => {}}
          addMemberOpen
          onCloseAddMember={() => {}}
          availableToAdd={CANDIDATES}
          addedMemberIds={added}
          onMemberAdded={(id) => setAdded((p) => new Set(p).add(id))}
        />
      )
    }
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <Harness />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    const [first] = screen.getAllByRole('button', { name: /^Додати до складу: / })
    await userEvent.click(first!)
    expect(await screen.findByRole('button', { name: /^Додано до складу: / })).toBeTruthy()
  })
})

describe('ProjectMemberDialogs, a write without an answer', () => {
  const KEY = writeKey('viewer-1', 'proj-1')
  const members = (...list: { userId: string; leftAt: string | null }[]) =>
    vi.mocked(api.get).mockResolvedValue({ data: { members: list } })

  it.each([
    ['nobody', [], 'saved'],
    [
      'the person as a former member',
      [{ userId: 'u9', leftAt: '2026-01-01T00:00:00.000Z' }],
      'saved',
    ],
    ['somebody else', [{ userId: 'u1', leftAt: null }], 'saved'],
    ['the person still in the team', [{ userId: 'u9', leftAt: null }], 'running'],
  ] as const)('remove: closes, and a check that finds %s says so', async (_what, list, verdict) => {
    vi.mocked(api.delete).mockRejectedValue(new Error('Network Error'))
    const { onCloseRemoveMember } = setup({ removeMemberTarget: TARGET })
    await userEvent.click(screen.getByRole('button', { name: 'Прибрати' }))
    await waitFor(() => expect(onCloseRemoveMember).toHaveBeenCalledTimes(1))
    members(...list)
    expect(await checkWrite(KEY)).toBe(verdict)
    expect(api.get).toHaveBeenCalledWith('/projects/proj-1')
  })

  it.each([
    ['the new member', [{ userId: 'c1', leftAt: null }], 'saved'],
    ['nobody', [], 'running'],
  ] as const)('add: closes, and a check that finds %s says so', async (_what, list, verdict) => {
    vi.mocked(api.post).mockRejectedValue(new Error('Network Error'))
    const { onCloseAddMember, onMemberAdded } = setup({ addMemberOpen: true })
    await userEvent.click(screen.getAllByRole('button', { name: /^Додати до складу: / })[0]!)
    await waitFor(() => expect(onCloseAddMember).toHaveBeenCalledTimes(1))
    expect(onMemberAdded).not.toHaveBeenCalled()
    members(...list)
    expect(await checkWrite(KEY)).toBe(verdict)
  })
})
