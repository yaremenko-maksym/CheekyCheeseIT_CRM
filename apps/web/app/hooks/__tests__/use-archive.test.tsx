/**
 * use-archive.ts — mutation-gate gap-fill (task-i18n-stage3a, Task 2).
 * Neither `useArchiveEntity` nor `useUnarchiveEntity`'s toast text/error
 * branching was exercised by any test before this file — component tests
 * (ArchiveUserDialog, team-archive E2E) mock the hook module or only ever
 * exercise ONE entity type through the real hook. Pins the per-entity-type
 * success text and the error-message-present/absent branches.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({
  api: { delete: vi.fn(), get: vi.fn(), post: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { said } from '@/test/feedback'
import { api } from '@/lib/axios'
import { clearSnackbars } from '@/lib/undo-toast'
import { toast } from 'sonner'
import {
  useArchiveEntity,
  useArchiveImpact,
  useUnarchiveEntity,
  type EntityType,
} from '../use-archive'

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
  clearSnackbars()
})

afterEach(() => onlineManager.setOnline(true))

describe('useArchiveEntity — success toast per entity type', () => {
  it('team: the snackbar, as the other writes of a team', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useArchiveEntity('team', 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(said()).toEqual(['Команду та сеньйора архівовано']))
    expect(toast.success).not.toHaveBeenCalled()
  })

  it.each<[EntityType, string]>([
    ['user', 'Користувача заархівовано'],
    ['project', 'Проєкт заархівовано'],
  ])('%s → %s', async (entityType, expected) => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useArchiveEntity(entityType, 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expected))
  })
})

describe('useArchiveEntity — error toast', () => {
  it('shows the translated text of a coded backend error', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: {
        data: { statusCode: 400, code: 'PROJECT_ALREADY_ARCHIVED', message: 'English fallback' },
      },
    })
    renderProbe(() => useArchiveEntity('project', 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Проєкт уже заархівовано'))
  })

  it('never shows the raw text of a codeless backend error', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { data: { message: 'Raw server text' } },
    })
    renderProbe(() => useArchiveEntity('project', 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося заархівувати. Спробуйте ще раз'),
    )
  })

  it('falls back to the generic message when the backend sends none', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('network down'))
    renderProbe(() => useArchiveEntity('project', 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося заархівувати. Спробуйте ще раз'),
    )
  })

  // Mutation-gate gap-fill: the optional-chaining CHAIN itself
  // (`err?.response?.data?.message`) needs a case per link where the
  // PREVIOUS link is present but THIS one is absent — a rejection with a
  // full `response.data.message` (above) or none at all (above) cannot
  // distinguish `err?.response` from `err.response`, or `data?.message`
  // from `data.message`: both forms evaluate identically when every link
  // up to the missing one is populated.
  it('a response WITH data but no message key does not throw — falls back cleanly', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { data: {} } })
    renderProbe(() => useArchiveEntity('project', 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося заархівувати. Спробуйте ще раз'),
    )
  })

  it('a response with NO data at all does not throw reading .message off it — falls back cleanly', async () => {
    // Distinct from the `data: {}` case above: `{}.message` never touches
    // the `data?.` link at all (a defined object's missing key is
    // `undefined` already) — only `data` itself being absent exercises
    // THAT specific optional-chaining link.
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({ response: {} })
    renderProbe(() => useArchiveEntity('project', 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося заархівувати. Спробуйте ще раз'),
    )
  })

  it('a rejection value that is not an object at all does not throw — falls back cleanly', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue(null)
    renderProbe(() => useArchiveEntity('project', 'e-1'), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося заархівувати. Спробуйте ще раз'),
    )
  })
})

describe('a write of a team', () => {
  const noAnswer = { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout' }
  const fire = () => userEvent.click(screen.getByTestId('fire'))

  it('refused without a reason: names the team', async () => {
    ;(api.delete as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status: 400 } })
    renderProbe(() => useArchiveEntity('team', 'e-refused'), undefined)
    await fire()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося архівувати команду. Спробуйте ще раз трохи пізніше.',
      ),
    )
  })

  it('without an answer holds the next one of the same team, not of another', async () => {
    const send = api.delete as ReturnType<typeof vi.fn>
    send.mockRejectedValueOnce(noAnswer).mockResolvedValue({ data: null })
    const { unmount } = renderProbe(() => useArchiveEntity('team', 'e-lost'), undefined)
    await fire()
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await fire()
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    unmount()
    renderProbe(() => useArchiveEntity('team', 'e-other'), undefined)
    await fire()
    await waitFor(() => expect(said()).toEqual(['Команду та сеньйора архівовано']))
    expect(send.mock.calls).toEqual([['/teams/e-lost'], ['/teams/e-other']])
  })
})

describe('useUnarchiveEntity — success toast per entity type', () => {
  it('user', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useUnarchiveEntity('user', 'e-1'), {})
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Користувача відновлено'))
  })

  it('team of a drop', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useUnarchiveEntity('team', 'e-1', true), {})
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(said()).toContain('Команду та дропа відновлено'))
  })

  it('team', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useUnarchiveEntity('team', 'e-1'), {})
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(said()).toContain('Команду та сеньйора відновлено'),
    )
  })

  it.each([{}, undefined])('project, no cascade (%j)', async (asked) => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe<never>(() => useUnarchiveEntity('project', 'e-1'), asked as never)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Проєкт відновлено'))
  })

  it('project, WITH cascade — names the whole restored set', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null })
    renderProbe(() => useUnarchiveEntity('project', 'e-1'), { cascade: true })
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Відновлено: проєкт, сеньйор, команда'),
    )
  })
})

describe('useUnarchiveEntity — error toast', () => {
  it('a 409 (cascade required) shows NO toast — the caller handles the modal', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { requiresCascade: true, entities: [] } },
    })
    renderProbe(() => useUnarchiveEntity('project', 'e-1'), {})
    await userEvent.click(screen.getByTestId('fire'))
    // No waitFor target to await success on — give the microtask queue a
    // turn, then assert neither toast fired.
    await new Promise((r) => setTimeout(r, 0))
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the text of its code',
      { statusCode: 409, code: 'TEAM_RESTORES_ANOTHER_TEAM', message: 'another team' },
      'Цю команду відновити не можна: її дроп або сеньйор повертається з архіву з іншою командою. Натомість відновіть ту його команду, яку архівували останньою',
    ],
    ['the fallback without a body', undefined, 'Не вдалося відновити. Спробуйте ще раз'],
  ])('a 409 that opens no modal shows %s', async (_name, data, expected) => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status: 409, data } })
    renderProbe(() => useUnarchiveEntity('team', 'e-1'), {})
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(toast.error).toHaveBeenCalledWith(expected)
  })

  it('shows the translated text of a coded backend error (non-409)', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: {
        status: 400,
        data: { statusCode: 400, code: 'PROJECT_NOT_ARCHIVED', message: 'English fallback' },
      },
    })
    renderProbe(() => useUnarchiveEntity('project', 'e-1'), {})
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Проєкт не заархівовано'))
  })

  it('falls back to the generic message when the backend sends none', async () => {
    ;(api.post as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status: 400 } })
    renderProbe(() => useUnarchiveEntity('project', 'e-1'), {})
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося відновити. Спробуйте ще раз'),
    )
  })
})

it('useUnarchiveEntity: two presses before the next render send one request', async () => {
  ;(api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: {} })
  renderProbe(() => useUnarchiveEntity('team', 'e-1'), {})
  const button = screen.getByTestId('fire')
  act(() => {
    button.click()
    button.click()
  })
  await waitFor(() => expect(said()).toEqual(['Команду та сеньйора відновлено']))
  expect(api.post).toHaveBeenCalledTimes(1)
})

describe('another account signed in before the answer', () => {
  const REFUSED = { response: { status: 400, data: { message: 'no' } } }
  it.each([
    ['archive, done', useArchiveEntity, 'user', null],
    ['archive, refused', useArchiveEntity, 'user', REFUSED],
    ['archive of a team, no answer', useArchiveEntity, 'team', {}],
    ['restore, done', useUnarchiveEntity, 'team', null],
    ['restore, refused', useUnarchiveEntity, 'user', REFUSED],
  ] as const)('%s: nothing is said to them', async (name, hook, type, error) => {
    let end!: () => void
    const answer = new Promise((resolve, reject) => {
      end = () => (error ? reject(error as Error) : resolve({ data: {} }))
    })
    vi.mocked(api.delete).mockReturnValue(answer as never)
    vi.mocked(api.post).mockReturnValue(answer as never)
    renderProbe<never>(() => hook(type, name) as never, undefined as never)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(vi.mocked(api.delete).mock.calls.length + vi.mocked(api.post).mock.calls.length).toBe(
        1,
      ),
    )
    act(() => clearSnackbars())
    await act(async () => end())
    expect(said()).toEqual([])
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('offline', () => {
  it('useArchiveImpact: the failure shows at once, the reconnect loads the consequences', async () => {
    onlineManager.setOnline(false)
    const get = api.get as ReturnType<typeof vi.fn>
    get.mockRejectedValue({})
    // One retry: see below.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } })
    const { result } = renderHook(() => useArchiveImpact('project', 'e-1'), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    })
    await waitFor(() => expect(result.current.isError).toBe(true))

    const impact = { type: 'project', activeMembersCount: 4 }
    get.mockResolvedValue({ data: impact })
    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(result.current.data).toEqual(impact))
  })

  // One retry, so that a mode which waits for the network between the tries fails here too.
  it.each([
    [
      'useArchiveEntity',
      'delete',
      () => useArchiveEntity('project', 'e-1'),
      'Не вдалося заархівувати. Спробуйте ще раз',
    ],
    [
      'useUnarchiveEntity',
      'post',
      () => useUnarchiveEntity('project', 'e-1'),
      'Не вдалося відновити. Спробуйте ще раз',
    ],
  ] as const)(
    '%s: the error shows at once and nothing is sent after the reconnect',
    async (_name, method, hook, expected) => {
      onlineManager.setOnline(false)
      const send = api[method] as ReturnType<typeof vi.fn>
      send.mockRejectedValue({})
      renderProbe<never>(hook, undefined as never, { retry: 1, retryDelay: 0 })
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
