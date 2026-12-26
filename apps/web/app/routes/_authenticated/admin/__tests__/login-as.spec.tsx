import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { expectRoutePendingPhases } from '@/test/route-pending'

/**
 * Unit tests for LoginAsPage (admin impersonation list).
 *
 * task-i18n-stage3a (Task 1), fix-round 2 (MUT-1/MUT-2). REWRITTEN — the
 * previous version of this file could not render the real page ("We can't
 * import the page directly because createFileRoute is mocked", per its own
 * comment) and instead exercised a hand-duplicated `filterUsers()` helper
 * and a hand-duplicated `ConfirmDialogStub` component with stale,
 * pre-migration Russian literals ('Войти как', 'Отмена', 'Входим...') that
 * had already drifted from the real file's catalog strings. Neither
 * touched a single line of `../login-as.tsx` — the mutation gate reported
 * 0% coverage on it (8 no-coverage mutants) despite 11 "passing" tests.
 *
 * That comment was also simply wrong: `createFileRoute(path)(opts)` — real,
 * unmocked — exposes the component at `Route.options.component`, the exact
 * pattern already used by `routes/_authenticated/__tests__/index.test.tsx`
 * and `route.header.test.tsx` in this same round. This file now renders
 * the REAL `LoginAsPage` end to end (real `useQuery`/`useMutation`, only
 * `@/lib/axios` and `@/context/auth` mocked at the boundary).
 *
 * Covers:
 *   L1. ADMIN users are excluded from the list (real fetchNonAdminUsers)
 *   L2. Archived users are excluded from the list
 *   L3. Search filter narrows by displayName
 *   L4. Search filter narrows by email
 *   L5. Search filter narrows by telegram
 *   L6. "N із M" count — LogicalOperator (`??`) on `users?.length ?? 0`
 *   L7. a list that cannot be loaded shows the failure, not an empty list
 *   L8. "Увійти як" button opens confirm dialog, dialog title interpolates
 *       the target user's name — OptionalChaining on `confirm?.user...`
 *   L9. Cancel button closes dialog without mutation
 *   L10. Confirm OK calls POST /auth/impersonate with the correct userId
 *   L11. Confirm OK shows the pending catalog label while in-flight
 *   L12. Impersonate failure shows the catalog error toast with the
 *        server's own message interpolated
 *
 * Integration tests in auth.impersonation.integration.spec.ts cover the
 * backend security invariants (403/400/200 flows). These unit tests verify
 * frontend filtering & dialog UX logic.
 */

const { idbDel } = vi.hoisted(() => ({ idbDel: vi.fn() }))
vi.mock('idb-keyval', () => ({ del: idbDel }))

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
}))

vi.mock('@/context/auth', () => ({
  useAuth: vi.fn(),
}))

// Components that use document queries (UserAvatar → DocumentImage) — stub
vi.mock('@/components/users/UserAvatar', () => ({
  UserAvatar: ({ displayName }: { displayName: string }) => (
    <div data-testid={`avatar-${displayName}`}>{displayName[0]}</div>
  ),
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}))

import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { toast } from 'sonner'
import type { UserProfileDto } from '@crm/shared'
import { Route } from '../login-as'

// Real people answer later; a case about the first half second turns the rule on.
const quiet = vi.hoisted(() => ({ on: false }))
vi.mock('@/hooks/use-quiet-start', async (load) => {
  const real = await load<typeof import('@/hooks/use-quiet-start')>()
  return { ...real, useQuietStart: (isQuiet: boolean) => real.useQuietStart(isQuiet && quiet.on) }
})

// `createFileRoute(path)(opts)` — real, unmocked — the component itself
// isn't exported by name, only reachable via `Route.options.component`.
const LoginAsPage = Route.options.component!

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const BASE_USER_FIELDS = {
  avatarUrl: null,
  avatarDocumentId: null,
  legalFullName: null,
  telegram: null,
  phone: null,
  techStack: [],
  technicalRoles: [],
  paymentMethod: null,
  walletUsdtErc20: null,
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
  seniorSharePercent: 26,
  dropSharePercent: null,
  monthlySalary: null,
  salaryCurrency: 'USD' as const,
  archivedAt: null,
  adminNote: null,
  createdAt: new Date('2024-01-01'),
}

const ADMIN_USER: UserProfileDto = {
  ...BASE_USER_FIELDS,
  id: 'admin-uuid-1',
  email: 'admin@crm.dev',
  displayName: 'Admin User',
  role: 'ADMIN',
}

const SENIOR_USER: UserProfileDto = {
  ...BASE_USER_FIELDS,
  id: 'senior-uuid-1',
  email: 'senior@crm.dev',
  displayName: 'Иван Синьор',
  role: 'SENIOR',
  telegram: '@ivan',
}

const JUNIOR_USER: UserProfileDto = {
  ...BASE_USER_FIELDS,
  id: 'junior-uuid-1',
  email: 'junior@crm.dev',
  displayName: 'Петя Джун',
  role: 'JUNIOR',
}

const ARCHIVED_SENIOR: UserProfileDto = {
  ...SENIOR_USER,
  id: 'senior-archived',
  displayName: 'Archived User',
  archivedAt: new Date('2024-06-01'),
}

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

const newClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })

function renderPage(qc = newClient()) {
  return render(<LoginAsPage />, {
    wrapper: ({ children }) => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </I18nTestProvider>
    ),
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
  vi.mocked(useAuth).mockReturnValue({
    user: { id: 'admin-uuid-1', role: 'ADMIN' },
  } as ReturnType<typeof useAuth>)
})

describe('LoginAsPage — user list (real fetchNonAdminUsers filtering)', () => {
  it('shows no skeleton before the pending delay, then the skeleton while users load', async () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    renderPage()
    await expectRoutePendingPhases()
    expect(screen.getByTestId('login-as-list')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveAccessibleName('Завантаження')
    // eslint-disable-next-line testing-library/no-node-access -- a placeholder row is hidden and has no role
    expect(screen.getByRole('status').querySelectorAll('.grid')).toHaveLength(5)
    // The name of the section does not wait for its list.
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^Увійти як$/)
  })

  it('a list opened offline is asked for at once and fails, it is not parked', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('Network Error'))
    onlineManager.setOnline(false)
    try {
      renderPage()
      expect(await screen.findByRole('button', { name: 'Повторити' })).toBeInTheDocument()
      // Asked for real: a parked read would leave «Повторити» without any effect.
      expect(api.get).toHaveBeenCalledTimes(1)
      vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER] })
      act(() => onlineManager.setOnline(true))
      expect(await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)).toBeInTheDocument()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('L1/L2. excludes ADMIN and archived users, L6. shows the "N із M" count for the rest', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: [ADMIN_USER, SENIOR_USER, JUNIOR_USER, ARCHIVED_SENIOR],
    })
    renderPage()

    expect(await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)).toBeInTheDocument()
    expect(screen.getByTestId(`login-as-row-${JUNIOR_USER.id}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`login-as-row-${ADMIN_USER.id}`)).not.toBeInTheDocument()
    expect(screen.queryByTestId(`login-as-row-${ARCHIVED_SENIOR.id}`)).not.toBeInTheDocument()

    // MUT-1: `{filtered.length} із {users?.length ?? 0}` — LogicalOperator.
    // A `?? 0` flipped to `&& 0` would turn this into "2 із 0" (users.length
    // is truthy, so `&& 0` always wins over the real count).
    expect(screen.getByText('2 із 2')).toBeInTheDocument()
    expect(screen.getByTestId('login-as-list')).not.toHaveAttribute('aria-busy')
  })

  it('L7. a list that cannot be loaded says so, and only it is asked again', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('network down'))
    renderPage()

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent(
      'Не вдалося завантажити даніСпробуйте ще раз трохи пізніше.Повторити',
    )
    expect(screen.queryByText('Користувачів не знайдено')).toBeNull()
    expect(screen.queryByText(/ із /)).toBeNull()

    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER] })
    fireEvent.click(within(failure).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('1 із 1')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(vi.mocked(api.get).mock.calls).toEqual([['/users'], ['/users']])
  })

  it('another try keeps the failure on the screen, its button busy and focused', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('network down'))
    renderPage()
    const failure = await screen.findByRole('alert')
    const retry = within(failure).getByRole('button', { name: 'Повторити' })
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}))
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toHaveFocus()
    expect(failure).toBeInTheDocument()
  })

  it('a refresh that fails leaves the list that was read before, and says that it is old', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER] })
    const qc = newClient()
    renderPage(qc)
    await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)
    vi.mocked(api.get).mockRejectedValue(new Error('network down'))
    await act(() => qc.refetchQueries({ queryKey: ['login-as-users'] }))
    expect(qc.getQueryState(['login-as-users'])?.status).toBe('error')
    expect(screen.getByTestId(`login-as-row-${SENIOR_USER.id}`)).toBeInTheDocument()
    expect(screen.getByText('1 із 1')).toBeInTheDocument()
    const notice = await screen.findByTestId('stale-notice')
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER, JUNIOR_USER] })
    fireEvent.click(within(notice).getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByTestId(`login-as-row-${JUNIOR_USER.id}`)).toBeInTheDocument()
    expect(screen.queryByTestId('stale-notice')).toBeNull()
  })

  it('L3. search filter narrows by displayName (case-insensitive)', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER, JUNIOR_USER] })
    const user = userEvent.setup()
    renderPage()
    await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)

    await user.type(screen.getByTestId('login-as-search'), 'синьор')

    expect(screen.getByTestId(`login-as-row-${SENIOR_USER.id}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`login-as-row-${JUNIOR_USER.id}`)).not.toBeInTheDocument()
  })

  it('L4. search filter narrows by email', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER, JUNIOR_USER] })
    const user = userEvent.setup()
    renderPage()
    await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)

    await user.type(screen.getByTestId('login-as-search'), 'junior@crm')

    expect(screen.getByTestId(`login-as-row-${JUNIOR_USER.id}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`login-as-row-${SENIOR_USER.id}`)).not.toBeInTheDocument()
  })

  it('L5. search filter narrows by telegram', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER, JUNIOR_USER] })
    const user = userEvent.setup()
    renderPage()
    await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)

    await user.type(screen.getByTestId('login-as-search'), '@ivan')

    expect(screen.getByTestId(`login-as-row-${SENIOR_USER.id}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`login-as-row-${JUNIOR_USER.id}`)).not.toBeInTheDocument()
  })

  it('search placeholder carries the catalog string (MUT-1)', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER] })
    renderPage()
    await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)

    expect(screen.getByPlaceholderText('Ім’я, email або telegram')).toBeInTheDocument()
  })
})

describe('LoginAsPage — confirm dialog (real render, real useMutation)', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER, JUNIOR_USER] })
  })

  async function openDialogFor(user: ReturnType<typeof userEvent.setup>, targetUserId: string) {
    renderPage()
    await screen.findByTestId(`login-as-row-${targetUserId}`)
    await user.click(screen.getByTestId(`login-as-btn-${targetUserId}`))
    await waitFor(() => {
      expect(screen.getByTestId('login-as-confirm-dialog')).toBeInTheDocument()
    })
  }

  it('L8. "Увійти як" button opens confirm dialog, title interpolates the target displayName', async () => {
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)

    // MUT-1: `<Trans>Увійти як «{confirm?.user.displayName}»?</Trans>` —
    // OptionalChaining. Exact text catches a mutant that would still crash
    // (confirm is never null while the dialog is open, so `?.` vs `.`
    // wouldn't itself crash here — but a `null`/broken interpolation would
    // change this exact string).
    expect(
      screen.getByRole('heading', { name: `Увійти як «${SENIOR_USER.displayName}»?` }),
    ).toBeInTheDocument()

    expect(screen.getByTestId('login-as-confirm-ok')).toHaveTextContent(/^Увійти$/)
    expect(screen.queryByRole('button', { name: 'Закрити' })).toBeNull()
  })

  it('the target user\'s "Увійти як" button carries the catalog aria-label with their name (MUT-1)', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER] })
    renderPage()
    await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)

    expect(
      screen.getByRole('button', { name: `Увійти як ${SENIOR_USER.displayName}` }),
    ).toBeInTheDocument()
  })

  it('L9. cancel button closes dialog without mutation', async () => {
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)

    await user.click(screen.getByTestId('login-as-confirm-cancel'))

    await waitFor(() => {
      expect(screen.queryByTestId('login-as-confirm-dialog')).not.toBeInTheDocument()
    })
    expect(api.post).not.toHaveBeenCalled()
  })

  it('the question keeps the name while it closes', async () => {
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)
    const title = screen.getByRole('heading', { name: `Увійти як «${SENIOR_USER.displayName}»?` })
    const said: (string | null)[] = []
    new MutationObserver(() => said.push(title.textContent)).observe(title, {
      childList: true,
      characterData: true,
      subtree: true,
    })
    await user.click(screen.getByTestId('login-as-confirm-cancel'))
    await waitFor(() => expect(title).not.toBeInTheDocument())
    expect(said).toEqual([])
    expect(title).toHaveTextContent(`Увійти як «${SENIOR_USER.displayName}»?`)
  })

  it('L10. confirm OK calls POST /auth/impersonate with the correct userId', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)

    await user.click(screen.getByTestId('login-as-confirm-ok'))

    expect(api.post).toHaveBeenCalledWith('/auth/impersonate', { userId: SENIOR_USER.id })
  })

  it("L10b. on success deletes the admin's persisted cache before reloading as the target (SR-M-1)", async () => {
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { href: '/admin/login-as' },
    })
    let deleted: () => void = () => {}
    idbDel.mockReturnValue(new Promise<void>((resolve) => (deleted = resolve)))
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)

    await user.click(screen.getByTestId('login-as-confirm-ok'))

    await waitFor(() => expect(idbDel).toHaveBeenCalledWith('crm-query-cache'))
    expect(window.location.href).toBe('/admin/login-as')
    deleted()
    await waitFor(() => expect(window.location.href).toBe('/'))
  })

  it('L10c. still reloads as the target when deleting the persisted cache fails', async () => {
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { href: '/admin/login-as' },
    })
    idbDel.mockRejectedValue(new Error('idb unavailable'))
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)

    await user.click(screen.getByTestId('login-as-confirm-ok'))

    await waitFor(() => expect(window.location.href).toBe('/'))
  })

  it('L11. confirm OK keeps its label and the focus while in-flight, and the status says so', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)

    const ok = screen.getByTestId('login-as-confirm-ok')
    const status = screen.getByRole('status')
    expect(status).toBeEmptyDOMElement()
    expect(ok).not.toHaveAttribute('aria-busy')
    expect(ok).not.toHaveAttribute('aria-disabled')
    await user.click(ok)

    await waitFor(() => expect(ok).toHaveAttribute('aria-disabled', 'true'))
    expect(ok).toHaveAttribute('aria-busy', 'true')
    expect(ok).toHaveTextContent(/^Увійти$/)
    expect(ok).toHaveFocus()
    expect(status).toHaveTextContent(/^Входимо$/)
  })

  it('L12. impersonate failure shows the catalog error toast with the server message interpolated (MUT-1)', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('user is archived'))
    const user = userEvent.setup()
    await openDialogFor(user, SENIOR_USER.id)

    await user.click(screen.getByTestId('login-as-confirm-ok'))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Не вдалося увійти: user is archived')
    })
  })
})

// What the redesign (Task 7.2) must not change: written and green on the page before it.
describe('LoginAsPage: the way into another account', () => {
  const press = (id: string) => fireEvent.click(screen.getByTestId(id))
  const place = () => {
    const location = { href: '/admin/login-as' }
    Object.defineProperty(window, 'location', { writable: true, value: location })
    return location
  }
  const opened = async (qc?: QueryClient) => {
    renderPage(qc)
    await screen.findByTestId(`login-as-row-${SENIOR_USER.id}`)
    press(`login-as-btn-${SENIOR_USER.id}`)
    return screen.findByTestId('login-as-confirm-dialog')
  }

  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER, JUNIOR_USER] })
    vi.mocked(api.post).mockReset()
    idbDel.mockReset()
  })

  it.each([null, { id: 'x', role: 'SENIOR' }, { id: 'x', role: 'MANAGER' }])(
    'shows nothing and asks nothing for anyone but an ADMIN: %o',
    (user) => {
      vi.mocked(useAuth).mockReturnValue({ user } as ReturnType<typeof useAuth>)
      renderPage()
      expect(screen.queryByTestId('login-as-page')).toBeNull()
      expect(api.get).not.toHaveBeenCalled()
    },
  )

  it("the viewer's own row cannot be pressed", async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [{ ...SENIOR_USER, id: ADMIN_USER.id }] })
    renderPage()
    const own = await screen.findByTestId(`login-as-btn-${ADMIN_USER.id}`)
    expect(own).toBeDisabled()
    fireEvent.click(own)
    expect(screen.queryByTestId('login-as-confirm-dialog')).toBeNull()
  })

  it('nothing is sent before the question is answered, and Escape answers no', async () => {
    const user = userEvent.setup()
    await opened()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('login-as-confirm-dialog')).toBeNull())
    expect(api.post).not.toHaveBeenCalled()
  })

  it('a press beside the question does not close it', async () => {
    const question = await opened()
    await act(() => new Promise((done) => setTimeout(done, 5)))
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    expect(question).toHaveAttribute('data-state', 'open')
  })

  it('a press just after the question appeared answers nothing', async () => {
    quiet.on = true
    const question = await opened()
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    await user.click(screen.getByTestId('login-as-confirm-ok'))
    await user.click(screen.getByTestId('login-as-confirm-cancel'))
    quiet.on = false
    await act(() => new Promise((done) => setTimeout(done)))
    expect(question).toHaveAttribute('data-state', 'open')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('while the request runs the question can be neither closed nor sent again', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const question = await opened()
    press('login-as-confirm-ok')
    await waitFor(() => expect(screen.getByTestId('login-as-confirm-cancel')).toBeDisabled())
    await user.keyboard('{Escape}')
    await user.click(document.body)
    press('login-as-confirm-cancel')
    press('login-as-confirm-ok')
    // A second request would leave in the next task.
    await act(() => new Promise((done) => setTimeout(done)))
    expect(question).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('on success: the queries go, then the stored copy, and only then the app is loaded again', async () => {
    const location = place()
    const steps: string[] = []
    const qc = newClient()
    const clear = qc.clear.bind(qc)
    vi.spyOn(qc, 'clear').mockImplementation(() => {
      steps.push('clear')
      clear()
    })
    idbDel.mockImplementation(async () => {
      steps.push(`delete at ${location.href}`)
    })
    vi.mocked(api.post).mockResolvedValue({ data: {} })
    await opened(qc)
    press('login-as-confirm-ok')
    await waitFor(() => expect(location.href).toBe('/'))
    expect(steps[0]).toBe('clear')
    expect(steps[1]).toBe('delete at /admin/login-as')
  })

  it('a refusal closes the question, keeps the data and the page, and the next try is free', async () => {
    const location = place()
    const qc = newClient()
    const clear = vi.spyOn(qc, 'clear')
    vi.mocked(api.post).mockRejectedValueOnce(new Error('ні'))
    await opened(qc)
    press('login-as-confirm-ok')
    await waitFor(() => expect(screen.queryByTestId('login-as-confirm-dialog')).toBeNull())
    expect(toast.error).toHaveBeenCalledWith('Не вдалося увійти: ні')
    expect(clear).not.toHaveBeenCalled()
    expect(idbDel).not.toHaveBeenCalled()
    expect(location.href).toBe('/admin/login-as')

    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    press(`login-as-btn-${JUNIOR_USER.id}`)
    await screen.findByTestId('login-as-confirm-dialog')
    press('login-as-confirm-ok')
    await waitFor(() =>
      expect(api.post).toHaveBeenLastCalledWith('/auth/impersonate', { userId: JUNIOR_USER.id }),
    )
  })
})

it.each([undefined, 503])('a lost answer (%s) is told as unknown', async (status) => {
  vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER] })
  vi.mocked(api.post).mockRejectedValue(
    Object.assign(new Error('lost'), {
      isAxiosError: true,
      ...(status ? { response: { status } } : {}),
    }),
  )
  renderPage()
  fireEvent.click(await screen.findByTestId(`login-as-btn-${SENIOR_USER.id}`))
  fireEvent.click(await screen.findByTestId('login-as-confirm-ok'))
  await waitFor(() =>
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'Невідомо, чи вхід виконано. Оновіть сторінку, щоб побачити, під ким ви працюєте',
    ),
  )
  expect(toast.error).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByTestId('login-as-confirm-dialog')).toBeNull())
})

it('a refusal of the server is told with its words', async () => {
  vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER] })
  vi.mocked(api.post).mockRejectedValue(
    Object.assign(new Error('ні'), { isAxiosError: true, response: { status: 403 } }),
  )
  renderPage()
  fireEvent.click(await screen.findByTestId(`login-as-btn-${SENIOR_USER.id}`))
  fireEvent.click(await screen.findByTestId('login-as-confirm-ok'))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося увійти: ні'))
  expect(toast.warning).not.toHaveBeenCalled()
})

describe('LoginAsPage: the new layout (Task 7.2)', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({ data: [SENIOR_USER, JUNIOR_USER] })
    vi.mocked(api.post).mockReset()
  })
  afterEach(() => vi.restoreAllMocks())

  it('every row says who it is: name, whole email and role', async () => {
    renderPage()
    const list = await screen.findByRole('list')
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Иван Синьорsenior@crm.devСеньйор'),
      expect.stringContaining('Петя Джунjunior@crm.devДжуніор'),
    ])
    // On a phone the breaks are off: with them the line cannot be cut.
    expect(list.innerHTML).toContain(
      'senior@<wbr class="max-sm:hidden">crm.<wbr class="max-sm:hidden">dev<',
    )
    expect(screen.getByRole('searchbox', { name: 'Пошук користувача' })).toBeInTheDocument()
  })

  it('a search without a match says so, and the counter keeps the whole number', async () => {
    renderPage()
    await screen.findByRole('list')
    fireEvent.change(screen.getByTestId('login-as-search'), { target: { value: 'ткачено' } })
    expect(screen.getByText('Користувачів не знайдено')).toBeInTheDocument()
    expect(screen.getByText('0 із 2')).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('two presses before the next render send one request', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    renderPage()
    fireEvent.click(await screen.findByTestId(`login-as-btn-${SENIOR_USER.id}`))
    const ok = await screen.findByTestId('login-as-confirm-ok')
    act(() => {
      ok.click()
      ok.click()
    })
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('without a connection nothing is sent, now or after the reconnect', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => onlineManager.setOnline(false))
    try {
      // The list came before the connection went.
      const qc = newClient()
      qc.setQueryData(['login-as-users'], [SENIOR_USER])
      renderPage(qc)
      fireEvent.click(await screen.findByTestId(`login-as-btn-${SENIOR_USER.id}`))
      fireEvent.click(await screen.findByTestId('login-as-confirm-ok'))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'Не вдалося увійти: Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться',
        ),
      )
      online.mockReturnValue(true)
      await act(async () => onlineManager.setOnline(true))
      expect(api.post).not.toHaveBeenCalled()
    } finally {
      act(() => onlineManager.setOnline(true))
    }
  })
})
