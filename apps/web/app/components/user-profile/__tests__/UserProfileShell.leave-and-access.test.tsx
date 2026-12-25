/**
 * With the real router and the real queries: a profile whose access is lost goes away with its open
 * forms (P-H-1), and a section with something typed asks before any way out of it (P-H-4).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const http = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: http }))
const viewer = vi.hoisted(() => ({ role: 'ADMIN' as string | null }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: viewer.role && { id: 'admin-1', role: viewer.role } }),
  isStillSignedInAs: () => Promise.resolve(true),
}))
vi.mock('@/context/onboarding', () => ({
  useOnboardingGate: () => ({ isComplete: true, isError: false }),
}))
vi.mock('../contract/ContractTab', () => ({
  ContractTab: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) => (
    <>
      <p>contract form</p>
      <button onClick={() => onDirtyChange(true)}>type</button>
      <button onClick={() => onDirtyChange(false)}>save</button>
    </>
  ),
}))
vi.mock('../resume/ResumeTab', () => ({
  ResumeTab: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) => (
    <button onClick={() => onDirtyChange(true)}>type resume</button>
  ),
}))

import { UserProfileShell } from '../UserProfileShell'

const PROFILE = {
  user: {
    id: 'u1',
    role: 'SENIOR',
    displayName: 'Олег Ткач',
    email: 'oleh@example.com',
    telegram: null,
    phone: null,
    techStack: [],
    technicalRoles: [],
    avatarUrl: null,
    avatarDocumentId: null,
    archivedAt: null,
    adminNote: null,
    seniorSharePercent: 26,
    createdAt: '2026-01-10T10:00:00.000Z',
  },
  permissions: {
    tabs: ['overview', 'contract', 'resume'],
    actions: ['set-note'],
    fields: { adminNote: true },
  },
  data: {},
}
const refusal = (status: number) => ({ isAxiosError: true, response: { status, data: {} } })

/** What `/users/u1` answers now. */
let profile: () => Promise<unknown>
let client: QueryClient

async function show(tab = 'overview') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = createRootRoute({ component: Outlet })
  const page = createRoute({
    getParentRoute: () => root,
    path: '/profile',
    component: function Page() {
      const search = page.useSearch() as { tab?: string }
      const navigate = page.useNavigate()
      return (
        <UserProfileShell
          mode="view"
          userId="u1"
          tab={search.tab ?? 'overview'}
          onTabChange={(next) => void navigate({ search: { tab: next } as never })}
        />
      )
    },
  })
  const home = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => <h1>home</h1>,
  })
  const router = createRouter({
    routeTree: root.addChildren([home, page]),
    history: createMemoryHistory({ initialEntries: [`/profile?tab=${tab}`] }),
  })
  render(
    <QueryClientProvider client={client}>
      <I18nTestProvider>
        <RouterProvider router={router as never} />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  return router
}
const refetch = () =>
  act(async () => {
    await client.refetchQueries({ queryKey: ['user-profile', 'u1'] })
  })
const question = () => screen.queryByTestId('contract-dirty-guard-dialog')
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(async () => {
  window.scrollTo = vi.fn() as never
  Element.prototype.scrollTo = vi.fn() as never
  ;(
    window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
  ).happyDOM.setViewport({ width: 1280 })
  profile = () => Promise.resolve({ data: PROFILE })
  http.get
    .mockReset()
    .mockImplementation((url: string) =>
      url === '/users/u1' ? profile() : Promise.resolve({ data: [] }),
    )
  viewer.role = 'ADMIN'
  await loadCatalog('uk')
})

describe('a refresh of a profile that did load', () => {
  it.each([
    [403, 'profile-no-access'],
    [404, 'profile-not-found'],
  ])('%i takes the profile and its open form away', async (status, notice) => {
    await show()
    await userEvent.click(await screen.findByRole('button', { name: 'Інші дії' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Нотатка адміністратора' }))
    expect(await screen.findByTestId('section-edit-save')).toBeInTheDocument()

    profile = () => Promise.reject(refusal(status))
    await refetch()
    expect(await screen.findByTestId(notice)).toBeInTheDocument()
    expect(screen.queryByText('Олег Ткач')).toBeNull()
    expect(screen.queryByTestId('section-edit-save')).toBeNull()
  })

  // CP-M-3: only an ADMIN has the list of users to look in.
  it.each([
    ['ADMIN', 'Можливо, користувача архівовано. Перевірте фільтр «Архів» у списку'],
    ['HR', 'Можливо, посилання застаріло або профіль недоступний.'],
    [null, 'Можливо, посилання застаріло або профіль недоступний.'],
  ] as const)('a dead link tells the %s what he can do about it', async (role, text) => {
    viewer.role = role
    profile = () => Promise.reject(refusal(404))
    await show()
    expect(await screen.findByTestId('profile-not-found')).toHaveTextContent(text)
  })

  it('a failure keeps it, says that it is older, and asks again on request', async () => {
    await show()
    await screen.findByText('Олег Ткач')
    expect(screen.queryByTestId('profile-stale')).toBeNull()

    profile = () => Promise.reject(refusal(500))
    await refetch()
    expect(await screen.findByTestId('profile-stale')).toHaveTextContent(
      'Не вдалося оновити. Показано дані, завантажені раніше.',
    )
    expect(screen.getByText('Олег Ткач')).toBeInTheDocument()

    profile = () => Promise.resolve({ data: PROFILE })
    const focus = vi.spyOn(screen.getByTestId('profile-page'), 'focus')
    await userEvent.click(
      within(screen.getByTestId('profile-stale')).getByRole('button', {
        name: 'Повторити',
      }),
    )
    await waitFor(() => expect(screen.queryByTestId('profile-stale')).toBeNull())
    expect(screen.getByText('Олег Ткач')).toBeInTheDocument()
    // DS-M-4: the button went away with the notice.
    await waitFor(() => expect(screen.getByTestId('profile-page')).toHaveFocus())
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
  })

  it('a retry that helped leaves the focus where the person moved it meanwhile', async () => {
    await show()
    await screen.findByText('Олег Ткач')
    profile = () => Promise.reject(refusal(500))
    await refetch()
    let answer = (_: { data: typeof PROFILE }) => {}
    profile = () => new Promise((resolve) => (answer = resolve))
    const notice = within(await screen.findByTestId('profile-stale'))
    await userEvent.click(notice.getByRole('button', { name: 'Повторити' }))
    const elsewhere = screen.getAllByRole('link')[0]!
    elsewhere.focus()
    const page = vi.spyOn(screen.getByTestId('profile-page'), 'focus')
    await act(async () => answer({ data: PROFILE }))
    await waitFor(() => expect(screen.queryByTestId('profile-stale')).toBeNull())
    expect(elsewhere).toHaveFocus()
    // React would give the focus back, but a field that loses it for a moment closes the keyboard.
    expect(page).not.toHaveBeenCalled()
  })

  it('a first load the server failed does not blame the connection', async () => {
    profile = () => Promise.reject(refusal(500))
    await show()
    const notice = await screen.findByTestId('profile-load-failed')
    expect(notice).toHaveTextContent('Спробуйте ще раз трохи пізніше.')
    expect(notice).not.toHaveTextContent('з’єднання')
  })
})

describe('leaving a section with something typed', () => {
  it.each([
    ['contract', 'contract form'],
    ['resume', 'type resume'],
  ])('nothing typed in %s: no question', async (tab, text) => {
    const router = await show(tab)
    await screen.findByText(text)
    act(() => void router.navigate({ to: '/profile', search: { tab: 'overview' } } as never))
    await waitFor(() => expect(screen.queryByText(text)).toBeNull())
    expect(question()).toBeNull()
  })

  it.each([
    ['another ?tab=', { to: '/profile', search: { tab: 'overview' } }],
    ['another page', { to: '/' }],
  ])('%s waits for the answer: stay, then leave', async (_, target) => {
    const router = await show('contract')
    await screen.findByText('contract form')
    press('type')
    act(() => void router.navigate(target as never))
    await waitFor(() =>
      expect(question()).toHaveTextContent('Вийти без збереження?Незбережені зміни буде втрачено.'),
    )
    press('Залишитися')
    await waitFor(() => expect(question()).toBeNull())
    expect(screen.getByText('contract form')).toBeInTheDocument()

    act(() => void router.navigate(target as never))
    fireEvent.click(await screen.findByTestId('contract-dirty-guard-confirm'))
    await waitFor(() => expect(screen.queryByText('contract form')).toBeNull())
    // Asked once: nothing asks again on the other side.
    expect(question()).toBeNull()
  })

  it('the list of sections asks the same way, once', async () => {
    await show('resume')
    fireEvent.click(await screen.findByText('type resume'))
    press('Огляд')
    await waitFor(() => expect(question()).toHaveTextContent('Вийти без збереження?'))
    fireEvent.click(screen.getByTestId('contract-dirty-guard-confirm'))
    await waitFor(() => expect(screen.queryByText('type resume')).toBeNull())
    expect(question()).toBeNull()
  })

  it.each([
    ['contract', 'type'],
    ['resume', 'type resume'],
  ])('an edit in %s and a press on another section before the next render', async (tab, text) => {
    await show(tab)
    const type = await screen.findByText(text)
    const other = screen.getByRole('button', { name: 'Огляд' })
    act(() => {
      type.click()
      other.click()
    })
    await waitFor(() => expect(question()).toHaveTextContent('Вийти без збереження?'))
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it.each([
    ['contract', 'type'],
    ['resume', 'type resume'],
  ])('what was typed in %s, closed by now, asks nothing', async (tab, text) => {
    const router = await show(tab)
    fireEvent.click(await screen.findByText(text))
    press('Огляд')
    fireEvent.click(await screen.findByTestId('contract-dirty-guard-confirm'))
    await waitFor(() => expect(screen.queryByText(text)).toBeNull())
    act(() => void router.navigate({ to: '/' } as never))
    expect(await screen.findByText('home')).toBeInTheDocument()
  })

  it('the tab is held only while something typed is on the page', async () => {
    const held = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    await show('contract')
    await screen.findByText('contract form')
    expect(held()).toBe(false)
    press('type')
    expect(held()).toBe(true)
    press('save')
    expect(held()).toBe(false)
    press('type')
    press('Огляд')
    fireEvent.click(await screen.findByTestId('contract-dirty-guard-confirm'))
    await waitFor(() => expect(screen.queryByText('contract form')).toBeNull())
    expect(held()).toBe(false)
  })

  it('with nothing typed the question does not even flash', async () => {
    const router = await show('contract')
    await screen.findByText('contract form')
    let flashed = false
    const watch = new MutationObserver(() => {
      flashed ||= question() !== null
    })
    watch.observe(document.body, { childList: true, subtree: true })
    act(() => void router.navigate({ to: '/profile', search: { tab: 'overview' } } as never))
    await waitFor(() => expect(screen.queryByText('contract form')).toBeNull())
    watch.disconnect()
    expect(flashed).toBe(false)
  })

  it('an open form of a section asks before another ?tab= takes it away', async () => {
    const router = await show()
    await userEvent.click(await screen.findByRole('button', { name: 'Інші дії' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Нотатка адміністратора' }))
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Дзвонити зранку' } })
    act(() => void router.navigate({ to: '/profile', search: { tab: 'contract' } } as never))
    await waitFor(() => expect(screen.getByTestId('user-dialog-leave')).toBeInTheDocument())
    expect(router.state.location.search).toEqual({ tab: 'overview' })
  })
})

describe('the width of a section', () => {
  it.each([
    ['overview', false],
    ['contract', true],
    ['resume', true],
  ])('%s takes all the room beside the list: %s', async (tab, all) => {
    await show(tab)
    const section = await screen.findByRole('region', { name: /Огляд|Контракт|Резюме/ })
    // eslint-disable-next-line testing-library/no-node-access -- the grid has no role or text of its own
    expect(section.parentElement!.classList.contains('lg:grid-cols-[200px_minmax(0,1fr)]')).toBe(
      all,
    )
  })
})
