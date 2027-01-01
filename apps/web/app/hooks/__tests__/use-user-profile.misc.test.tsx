/**
 * use-user-profile.ts — mutation-gate gap-fill (task-i18n-stage3a, Task 2).
 * `seniorShareErrorMessage`'s own default fallback and four mutation hooks
 * (`useUpdateMe`, `useUpdateMeRequisites`, `useAdminSetNote`,
 * `useUnarchiveUser`) had zero coverage on their real callbacks — component
 * tests either mock the hook module or never assert on the toast text.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import {
  seniorShareErrorMessage,
  useMe,
  useUpdateMe,
  useUpdateMeRequisites,
  useAdminSetNote,
  useArchiveUser,
  useUnarchiveUser,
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
})

afterEach(() => onlineManager.setOnline(true))

describe('seniorShareErrorMessage — own default fallback (no `fallback` argument passed)', () => {
  it('a non-404/409 error with no message at all falls through to the OWN generic fallback', () => {
    // Kills the StringLiteral mutant on the module-level `msg` this function
    // falls back to when NEITHER a 404/409 mapping NOR a caller-supplied
    // fallback applies — every caller in this codebase always passes its
    // own fallback, so this is the only place that specific string is read.
    expect(seniorShareErrorMessage({})).toBe('Не вдалося виконати дію. Спробуйте ще раз')
  })

  it('a 409 about the proposal says it is decided; one about the caller himself has its own text', () => {
    const conflict = (code: string) => ({
      isAxiosError: true,
      response: { status: 409, data: { statusCode: 409, code, message: 'x' } },
    })
    expect(seniorShareErrorMessage(conflict('APPROVAL_ALREADY_DECIDED'))).toBe(
      'Рішення щодо цієї пропозиції вже ухвалено. Оновіть сторінку.',
    )
    expect(
      seniorShareErrorMessage(conflict('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')),
    ).toBe('Запис змінився, поки ви з ним працювали — оновіть сторінку та спробуйте ще раз')
  })
})

describe('useUpdateMe', () => {
  it('success toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    renderProbe(() => useUpdateMe(), { displayName: 'New Name' })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Збережено'))
  })

  it('error toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useUpdateMe(), { displayName: 'New Name' })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося зберегти профіль. Спробуйте ще раз'),
    )
  })
})

describe('the address asked for, and the answer given back', () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    </I18nTestProvider>
  )

  it('useMe', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { id: 'me' } })
    const { result } = renderHook(() => useMe(), { wrapper })
    await waitFor(() => expect(result.current.data).toEqual({ id: 'me' }))
    expect(api.get).toHaveBeenCalledExactlyOnceWith('/users/me')
  })

  it.each([
    ['useUpdateMe', () => useUpdateMe(), { displayName: 'New Name' }, '/users/me'],
    ['useAdminSetNote', () => useAdminSetNote('user-1'), { note: 'n' }, '/users/user-1/note'],
  ] as const)('%s', async (_name, hook, body, address) => {
    vi.mocked(api.patch).mockResolvedValue({ data: { id: 'saved' } })
    const { result } = renderHook(
      hook as () => { mutateAsync: (body: unknown) => Promise<unknown> },
      { wrapper },
    )
    const answer = await act(() => result.current.mutateAsync(body))
    expect(answer).toEqual({ id: 'saved' })
    expect(api.patch).toHaveBeenCalledExactlyOnceWith(address, body)
  })
})

describe('useUpdateMeRequisites', () => {
  it('success toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    renderProbe(() => useUpdateMeRequisites(), {
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: '0x0000000000000000000000000000000000dEaD',
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Реквізити оновлено'))
  })

  it('error toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockRejectedValue({})
    renderProbe(() => useUpdateMeRequisites(), {
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: '0x0000000000000000000000000000000000dEaD',
    })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося оновити реквізити. Спробуйте ще раз'),
    )
  })
})

describe('useAdminSetNote', () => {
  it('success toast', async () => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    renderProbe(() => useAdminSetNote('user-1'), { note: 'left the company' })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Нотатку збережено'))
  })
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

describe('useArchiveUser', () => {
  it.each([
    ['SENIOR', 'Сеньйора й команду заархівовано'],
    ['DROP', 'Дропа й команду заархівовано'],
    ['HR', 'Користувача заархівовано'],
  ] as const)('%s: the toast is "%s", every read it changes refreshes', async (role, expected) => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderProbe(() => useArchiveUser('user-1', role), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expected))
    const keys = refresh.mock.calls.map(([filters]) => filters?.queryKey)
    refresh.mockRestore()
    expect(keys).toEqual(ARCHIVE_KEYS)
  })

  it('a refusal without a code shows the archive fallback text', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('network down'))
    renderProbe(() => useArchiveUser('user-1', 'HR'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося заархівувати. Спробуйте ще раз'),
    )
  })
})

describe('useUnarchiveUser', () => {
  it.each([
    ['SENIOR', 'Сеньйора та команду відновлено'],
    ['DROP', 'Дропа та команду відновлено'],
    ['HR', 'Користувача відновлено'],
  ] as const)('%s: the toast is "%s", every read it changes refreshes', async (role, expected) => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderProbe(() => useUnarchiveUser('user-1', role), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expected))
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
  const REQUISITES = {
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: '0x0000000000000000000000000000000000dEaD',
  } as const

  it.each([
    [
      'useUpdateMe',
      'patch',
      () => useUpdateMe(),
      { displayName: 'New Name' },
      [
        ['user-profile', 'me'],
        ['auth', 'me'],
      ],
    ],
    [
      'useUpdateMeRequisites',
      'patch',
      () => useUpdateMeRequisites(),
      REQUISITES,
      [['user-profile', 'me']],
    ],
    [
      'useAdminSetNote',
      'patch',
      () => useAdminSetNote('user-1'),
      { note: 'n' },
      [['user-profile', 'user-1']],
    ],
    ['useArchiveUser', 'delete', () => useArchiveUser('user-1', 'HR'), undefined, ARCHIVE_KEYS],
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
      expect(toast.success).not.toHaveBeenCalled()
    },
  )
})

// TanStack Query waits for a promise that `onSettled` returns, so a returned refetch keeps the form busy.
describe('a refetch that is still running does not hold the mutation', () => {
  it.each([
    ['useUpdateMe', () => useUpdateMe()],
    ['useUpdateMeRequisites', () => useUpdateMeRequisites()],
    ['useAdminSetNote', () => useAdminSetNote('user-1')],
  ] as const)('%s', async (_name, hook) => {
    ;(api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
    const refresh = vi
      .spyOn(QueryClient.prototype, 'invalidateQueries')
      .mockReturnValue(new Promise(() => undefined))
    const settled = vi.fn()
    const useProbe = () => {
      const { mutateAsync } = (hook as () => { mutateAsync: (v: unknown) => Promise<unknown> })()
      return { mutate: (v: unknown) => void mutateAsync(v).then(settled) }
    }
    renderProbe(useProbe, {})
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(settled).toHaveBeenCalledOnce())
    expect(refresh).toHaveBeenCalled()
    refresh.mockRestore()
  })
})

it('useUnarchiveUser: two presses before the next render send one request', async () => {
  ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
  renderProbe(() => useUnarchiveUser('user-1', 'HR'), undefined)
  const button = screen.getByTestId('fire')
  act(() => {
    button.click()
    button.click()
  })
  await waitFor(() => expect(toast.success).toHaveBeenCalled())
  expect(api.post).toHaveBeenCalledTimes(1)
  expect(toast.success).toHaveBeenCalledTimes(1)
})

describe('offline', () => {
  // One retry, so that a mode which waits for the network between the tries fails here too.
  it.each([
    [
      'useArchiveUser',
      'delete',
      () => useArchiveUser('user-1', 'HR'),
      'Не вдалося заархівувати. Спробуйте ще раз',
    ],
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
