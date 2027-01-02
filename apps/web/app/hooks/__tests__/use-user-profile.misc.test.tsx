/**
 * use-user-profile.ts — mutation-gate gap-fill (task-i18n-stage3a, Task 2).
 * `seniorShareErrorMessage`'s own default fallback and `useUnarchiveUser` had zero coverage on
 * their real callbacks — component tests either mock the hook module or never assert on the toast
 * text.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { said } from '@/test/feedback'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import { clearSnackbars } from '@/lib/undo-toast'
import {
  seniorShareErrorMessage,
  useApproveSeniorShareChange,
  useChangePersonalEmail,
  useMe,
  useRejectSeniorShareChange,
  useResendPersonalEmailInvite,
  useUnarchiveUser,
  useUser,
} from '../use-user-profile'

function MutationProbe<TVariables>({
  hook,
  arg,
}: {
  hook: () => { mutate: (variables: TVariables) => void }
  arg: TVariables
}) {
  const mutation = hook()
  return (
    <button data-testid="fire" onClick={() => mutation.mutate(arg)}>
      fire
    </button>
  )
}

function renderProbe<TVariables>(
  hook: () => { mutate: (variables: TVariables) => void },
  arg: TVariables,
  mutations: { retry: number; retryDelay?: number } = { retry: 0 },
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <MutationProbe hook={hook} arg={arg} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  act(() => clearSnackbars())
})

afterEach(() => onlineManager.setOnline(true))

// What `auth.tsx` does on a changed account is `clearSnackbars`.
describe.each<[string, () => { mutate: (arg: never) => void }, unknown]>([
  ['the invitation again', () => useResendPersonalEmailInvite('u-1'), undefined],
  ['a changed personal email', () => useChangePersonalEmail('u-1'), 'own@example.com'],
  ['a confirmed share', () => useApproveSeniorShareChange('project', 'p-1'), undefined],
  ['a refused share', () => useRejectSeniorShareChange('project', 'p-1'), 'Замало'],
  ['a restore from the profile menu', () => useUnarchiveUser('u-1', 'HR'), undefined],
])('a late message belongs to the person who asked: %s', (_name, hook, arg) => {
  it.each(['resolve', 'reject'] as const)('%s', async (how) => {
    let end!: () => void
    const answer = () =>
      new Promise((resolve, reject) => {
        end = () => (how === 'resolve' ? resolve({ data: { delivered: true } }) : reject(new Error()))
      })
    vi.mocked(api.post).mockImplementation(answer)
    vi.mocked(api.patch).mockImplementation(answer)
    renderProbe(hook, arg as never)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(end).toBeDefined())
    act(() => clearSnackbars())
    await act(async () => end())
    await act(() => new Promise((done) => setTimeout(done)))
    expect(said()).toEqual([])
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('seniorShareErrorMessage — own default fallback (no `fallback` argument passed)', () => {
  it('a non-404/409 error with no message at all falls through to the OWN generic fallback', () => {
    // Kills the StringLiteral mutant on the module-level `msg` this function
    // falls back to when NEITHER a 404/409 mapping NOR a caller-supplied
    // fallback applies — every caller in this codebase always passes its
    // own fallback, so this is the only place that specific string is read.
    expect(seniorShareErrorMessage({})).toBe('Не вдалося виконати дію. Спробуйте ще раз')
  })
})

it('useMe: the address asked for, and the answer given back', async () => {
  vi.mocked(api.get).mockResolvedValue({ data: { id: 'me' } })
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(() => useMe(), { wrapper })
  await waitFor(() => expect(result.current.data).toEqual({ id: 'me' }))
  expect(api.get).toHaveBeenCalledExactlyOnceWith('/users/me')
})

const ARCHIVE_KEYS = [
  ['user-profile'],
  ['user-team'],
  ['user-projects'],
  ['users'],
  ['users-admin'],
  ['users-all'],
  ['login-as-users'],
  ['finance-salary-recipients'],
  ['teams'],
  ['team'],
  ['projects'],
  ['interviews', 'seniors'],
]

describe('useUser', () => {
  it('asks by itself, and again on a mount once the answer is stale', async () => {
    const answer = { user: { id: 'u1' }, permissions: {}, data: {} }
    vi.mocked(api.get).mockResolvedValue({ data: answer })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['user-profile', 'u1'], answer, { updatedAt: Date.now() - 31_000 })
    const Probe = () => <p>{useUser('u1').data?.user.id}</p>
    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    )
    expect(screen.getByText('u1')).toBeInTheDocument()
    await waitFor(() => expect(api.get).toHaveBeenCalledExactlyOnceWith('/users/u1'))
  })
})

describe('useUnarchiveUser', () => {
  it.each([
    ['SENIOR', 'Сеньйора та команду відновлено'],
    ['DROP', 'Дропа та команду відновлено'],
    ['HR', 'Користувача відновлено'],
  ] as const)('%s: the corner says "%s", every read it changes refreshes', async (role, expected) => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderProbe(() => useUnarchiveUser('user-1', role), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(said()).toEqual([expected]))
    expect(toast.success).not.toHaveBeenCalled()
    const keys = refresh.mock.calls.map(([filters]) => filters?.queryKey)
    refresh.mockRestore()
    expect(keys).toEqual(ARCHIVE_KEYS)
  })

  it('error toast', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useUnarchiveUser('user-1', 'HR'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося відновити користувача. Спробуйте ще раз',
      ),
    )
  })
})

describe('saved, but the answer is unavailable (#1880)', () => {
  it.each([
    [
      'useUnarchiveUser HR',
      'post',
      () => useUnarchiveUser('user-1', 'HR'),
      undefined,
      ARCHIVE_KEYS,
    ],
    [
      'useUnarchiveUser DROP',
      'post',
      () => useUnarchiveUser('user-1', 'DROP'),
      undefined,
      ARCHIVE_KEYS,
    ],
  ] as const)(
    '%s: shows the catalog text and refetches',
    async (_name, method, hook, arg, keys) => {
      ;(api[method] as ReturnType<typeof vi.fn>).mockRejectedValue(SAVED_VIEW_ERROR)
      const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
      renderProbe(hook as () => { mutate: (variables: unknown) => void }, arg)
      await userEvent.click(screen.getByTestId('fire'))
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(keys.length))
      const refreshed = refresh.mock.calls.map(([filters]) => filters?.queryKey)
      refresh.mockRestore()
      expect(refreshed).toEqual(keys)
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT)
      expect(said()).toEqual([])
    },
  )
})

it('useUnarchiveUser: two presses before the next render send one request', async () => {
  ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
  renderProbe(() => useUnarchiveUser('user-1', 'HR'), undefined)
  const button = screen.getByTestId('fire')
  act(() => {
    button.click()
    button.click()
  })
  await waitFor(() => expect(said()).toHaveLength(1))
  expect(api.post).toHaveBeenCalledTimes(1)
})

describe('offline', () => {
  // One retry, so that a mode which waits for the network between the tries fails here too.
  it.each([
    [
      'useUnarchiveUser',
      'post',
      () => useUnarchiveUser('user-1', 'DROP'),
      'Не вдалося відновити користувача. Спробуйте ще раз',
    ],
  ] as const)(
    '%s: the error shows at once and nothing is sent after the reconnect',
    async (_name, method, hook, expected) => {
      onlineManager.setOnline(false)
      const send = api[method] as ReturnType<typeof vi.fn>
      send.mockRejectedValue({})
      renderProbe(hook, undefined, { retry: 1, retryDelay: 0 })
      await userEvent.click(screen.getByTestId('fire'))
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expected))
      expect(send).toHaveBeenCalledTimes(2)
      await act(async () => {
        onlineManager.setOnline(true)
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(send).toHaveBeenCalledTimes(2)
    },
  )
})
