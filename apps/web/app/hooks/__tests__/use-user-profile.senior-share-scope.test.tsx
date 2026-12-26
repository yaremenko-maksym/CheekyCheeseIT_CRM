/**
 * task-667-mutation-web. `useApproveSeniorShareChange`/`useRejectSeniorShareChange`
 * were generalized by a `scope: 'user' | 'project'` parameter (task-pending-screen
 * addendum item 2, 2026-09-07) — `scope: 'user'` is exercised end-to-end by
 * `OverviewTab.pending-share.test.tsx` (the real base-share banner), but
 * `scope: 'project'` has exactly one caller in the whole app
 * (`SeniorShareApprovalActions`, the /pending screen's row action), and THAT
 * component's own test file mocks both hooks away entirely
 * (`vi.mock('@/hooks/use-user-profile', ...)`). Every `scope === 'user'`
 * branch inside these two hooks was therefore never actually exercised on
 * its `false` side — this file closes that gap directly against the real
 * hooks (no mocking of use-user-profile itself).
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
// task-i18n-stage3a (Task 2) — both hooks now call `useLingui()` for their
// toasts, which needs an `I18nProvider` in the tree or `useLingui()` throws
// before the mutation callbacks even run.
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { pendingAnswer, pendingShare } from '@/test/pending-share'

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn(), patch: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { api } from '@/lib/axios'
import { toast } from 'sonner'
import {
  useApproveSeniorShareChange,
  useIsAnsweringShare,
  useRejectSeniorShareChange,
} from '../use-user-profile'
// CR-M-2 (fix-round 3): assert against the REAL key, not a second copy of
// its literal — a rename of the constant must turn this test red, which is
// exactly what a hardcoded ['pending'] on both sides could never do.
import { PENDING_QUERY_KEY } from '../use-pending-items'

const mockPost = api.post as ReturnType<typeof vi.fn>

/** Same probe shape as use-user-profile.change-personal-email.test.tsx —
 * both hooks under test are pure side-effect (toast + cache invalidation)
 * machines once `.mutate()` fires, so a tiny button is enough. */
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
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
  render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <MutationProbe hook={hook} arg={arg} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return { qc, invalidateSpy }
}

const PROJECT_ID = 'a0000000-0000-4000-8000-00000000c001'
const USER_ID = 'a0000000-0000-4000-8000-00000000c002'
const APPROVAL_ID = 'a0000000-0000-4000-8000-00000000c003'
/** The proposal on the screen, and the one the server has. */
const SHOWN = { percent: 41 }

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  vi.mocked(api.get).mockResolvedValue(
    pendingAnswer(
      pendingShare('project', PROJECT_ID, SHOWN.percent, APPROVAL_ID),
      pendingShare('user', USER_ID, SHOWN.percent, APPROVAL_ID),
    ),
  )
})

describe('useApproveSeniorShareChange — scope: "project" (never exercised via a real call before)', () => {
  it('POSTs to the PROJECT endpoint, not the user one', async () => {
    mockPost.mockResolvedValue({ data: { effectiveSeniorSharePercent: 41 } })
    renderProbe(() => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(`/projects/${PROJECT_ID}/senior-share/approve`),
    )
  })

  it('reads the confirmed percent from `effectiveSeniorSharePercent` (ProjectDetailDto), not `user.seniorSharePercent`', async () => {
    mockPost.mockResolvedValue({ data: { effectiveSeniorSharePercent: 41 } })
    renderProbe(() => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Частка в проєкті тепер 41%'))
  })

  it('COPY-L-1: names the project when the response carries it — on /pending the row disappears as the toast appears', async () => {
    // COPY-M-10 (fix-round 4): by COMPANY, not by the internal label. The
    // response carries both here on purpose — this is the assertion that
    // says which of the two columns the sentence reads.
    mockPost.mockResolvedValue({
      data: { effectiveSeniorSharePercent: 41, name: 'AI Platform v2', companyName: 'TechFlow' },
    })
    renderProbe(() => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Частка в проєкті «TechFlow» тепер 41%'),
    )
  })

  it('COPY-M-10: the internal label alone never names the toast — the screen calls this project by its company', async () => {
    mockPost.mockResolvedValue({
      data: { effectiveSeniorSharePercent: 41, name: 'AI Platform v2' },
    })
    renderProbe(() => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Частка в проєкті тепер 41%'))
  })

  it('invalidates the PROJECT + pending queries, never the user-profile ones', async () => {
    mockPost.mockResolvedValue({ data: { effectiveSeniorSharePercent: 41 } })
    const { invalidateSpy } = renderProbe(
      () => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN),
      undefined,
    )
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(mockPost).toHaveBeenCalled())
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['projects', PROJECT_ID] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['projects'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: PENDING_QUERY_KEY })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['user-profile', PROJECT_ID] })
  })

  it('a response body of `undefined` (e.g. a 204) resolves the percent to null instead of throwing', async () => {
    // Distinct from the `{}` case above: `undefined?.effectiveSeniorSharePercent`
    // is the ONLY thing standing between this and `Cannot read properties of
    // undefined` — `{}` alone would not reach that branch (a missing key on a
    // real object is `undefined` already, without needing the `?.` at all).
    mockPost.mockResolvedValue({ data: undefined })
    renderProbe(() => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Пропозицію щодо частки підтверджено'),
    )
  })
})

describe('useApproveSeniorShareChange — scope: "user" (a response with no `user` field at all must not crash)', () => {
  it('a success payload missing `user` resolves the percent to null instead of throwing', async () => {
    mockPost.mockResolvedValue({ data: {} })
    renderProbe(() => useApproveSeniorShareChange('user', USER_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Пропозицію щодо частки підтверджено'),
    )
  })

  it('a response body of `undefined` ALSO resolves to null instead of throwing (distinct from a merely-missing `user` key)', async () => {
    // `({}).user?.x` never touches the outer `?.` at all (a real object's
    // missing key is `undefined` already) — only `data` itself being
    // `undefined`/`null` exercises THAT optional-chaining link.
    mockPost.mockResolvedValue({ data: undefined })
    renderProbe(() => useApproveSeniorShareChange('user', USER_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Пропозицію щодо частки підтверджено'),
    )
  })

  it('invalidates the user-profile + pending queries, never the project ones', async () => {
    mockPost.mockResolvedValue({ data: { user: { seniorSharePercent: 30 } } })
    const { invalidateSpy } = renderProbe(
      () => useApproveSeniorShareChange('user', USER_ID, SHOWN),
      undefined,
    )
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(mockPost).toHaveBeenCalled())
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['user-profile', USER_ID] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['user-profile', 'me'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: PENDING_QUERY_KEY })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['projects', USER_ID] })
  })
})

describe('useRejectSeniorShareChange — scope: "project" (never exercised via a real call before)', () => {
  it('POSTs the reason to the PROJECT endpoint, not the user one', async () => {
    mockPost.mockResolvedValue({ data: {} })
    renderProbe(() => useRejectSeniorShareChange('project', PROJECT_ID), 'слишком поздно')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(`/projects/${PROJECT_ID}/senior-share/reject`, {
        reason: 'слишком поздно',
      }),
    )
  })

  it('invalidates the PROJECT + pending queries, never the user-profile ones', async () => {
    mockPost.mockResolvedValue({ data: {} })
    const { invalidateSpy } = renderProbe(
      () => useRejectSeniorShareChange('project', PROJECT_ID),
      'слишком поздно',
    )
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(mockPost).toHaveBeenCalled())
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['projects', PROJECT_ID] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['projects'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: PENDING_QUERY_KEY })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['user-profile', PROJECT_ID] })
  })
})

describe('useRejectSeniorShareChange — scope: "user"', () => {
  it('POSTs the reason to the USER endpoint and invalidates the user-profile + pending queries', async () => {
    mockPost.mockResolvedValue({ data: {} })
    const { invalidateSpy } = renderProbe(
      () => useRejectSeniorShareChange('user', USER_ID),
      'ошиблись',
    )
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(`/users/${USER_ID}/senior-share/reject`, {
        reason: 'ошиблись',
      }),
    )
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['user-profile', USER_ID] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['user-profile', 'me'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: PENDING_QUERY_KEY })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['projects', USER_ID] })
  })
})

describe('COPY-L-1 — the toast names the object of the decision, not just the number', () => {
  it('user scope, approve: «Доля по умолчанию теперь X%» — the same object the /pending row is titled with', async () => {
    mockPost.mockResolvedValue({ data: { user: { seniorSharePercent: 30 } } })
    renderProbe(() => useApproveSeniorShareChange('user', USER_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Частка за замовчуванням тепер 30%'),
    )
  })

  it('COPY-M-9: project scope, reject — the object comes first, and the object is the SHARE, not the project', async () => {
    mockPost.mockResolvedValue({ data: { name: 'AI Platform v2', companyName: 'TechFlow' } })
    renderProbe(() => useRejectSeniorShareChange('project', PROJECT_ID), 'слишком поздно')
    await userEvent.click(screen.getByTestId('fire'))
    // «Предложение по проекту «X» отклонено» said that a PROJECT had been
    // rejected — which is a different decision living one section above on
    // the same screen, with its own toast. What was rejected here is the
    // share proposal, and the confirming half of this very pair («Доля по
    // проекту «X» теперь 30%») already names it that way.
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Частка в проєкті «TechFlow»: пропозицію відхилено. Лишається попередня, адміністратор побачить причину.',
      ),
    )
  })

  it('project scope, reject with no name in the response: falls back to the unnamed sentence rather than ««undefined»»', async () => {
    mockPost.mockResolvedValue({ data: {} })
    renderProbe(() => useRejectSeniorShareChange('project', PROJECT_ID), 'слишком поздно')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Пропозицію відхилено. Лишається попередня частка, адміністратор побачить причину.',
      ),
    )
  })

  it('a project name that is not a string is ignored — «Доля по проекту «123»» would be a defect, not a degradation', async () => {
    mockPost.mockResolvedValue({ data: { effectiveSeniorSharePercent: 41, companyName: 123 } })
    renderProbe(() => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Частка в проєкті тепер 41%'))
  })

  it('an EMPTY project name is ignored as well — «Доля по проекту «» теперь 41%» is worse than saying nothing', async () => {
    mockPost.mockResolvedValue({ data: { effectiveSeniorSharePercent: 41, companyName: '' } })
    renderProbe(() => useApproveSeniorShareChange('project', PROJECT_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Частка в проєкті тепер 41%'))
  })

  it('a user-scope response carrying a stray `companyName` never leaks it into the base-share sentence', async () => {
    mockPost.mockResolvedValue({
      data: { user: { seniorSharePercent: 30 }, companyName: 'TechFlow' },
    })
    renderProbe(() => useApproveSeniorShareChange('user', USER_ID, SHOWN), undefined)
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Частка за замовчуванням тепер 30%'),
    )
  })

  it('COPY-M-9: user scope, reject — «Доля по умолчанию: …», not «по доле по умолчанию» with two «по» in a row', async () => {
    mockPost.mockResolvedValue({ data: {} })
    renderProbe(() => useRejectSeniorShareChange('user', USER_ID), 'ошиблись')
    await userEvent.click(screen.getByTestId('fire'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Частка за замовчуванням: пропозицію відхилено. Лишається попередня, адміністратор побачить причину.',
      ),
    )
  })
})

describe('useIsAnsweringShare', () => {
  it('is about one proposal: another one, or the same id in the other scope, is free (P-M-6)', async () => {
    mockPost.mockReturnValue(new Promise(() => {}))
    const qc = new QueryClient()
    const { result } = renderHook(
      () => ({
        reject: useRejectSeniorShareChange('project', 'p1'),
        answering: [
          useIsAnsweringShare('project', 'p1'),
          useIsAnsweringShare('project', 'p2'),
          useIsAnsweringShare('user', 'p1'),
        ],
      }),
      {
        wrapper: ({ children }) => (
          <I18nTestProvider>
            <QueryClientProvider client={qc}>{children}</QueryClientProvider>
          </I18nTestProvider>
        ),
      },
    )
    expect(result.current.answering).toEqual([false, false, false])
    act(() => result.current.reject.mutate('Ні'))
    await waitFor(() => expect(result.current.answering).toEqual([true, false, false]))
  })
})
