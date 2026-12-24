/**
 * The onboarding wizard with its real layout and its real steps: which step a status opens, and
 * where the user goes when the status cannot be read again after a step (PR #1730 QA-M-1, QA-L-1,
 * QA-L-2, QA-L-6).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { installMatchMedia, setViewport } from '@/components/shell/__tests__/shell-test-utils'
import {
  byId,
  click,
  FORBIDDEN,
  readContract,
} from '@/components/onboarding/__tests__/onboarding-harness'
import {
  api,
  asked,
  later,
  NO_ANSWER,
  online,
  person,
  resetServer,
  server,
  status as statusOf,
} from '@/components/onboarding/__tests__/onboarding-server'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', async () => ({
  api: (await import('@/components/onboarding/__tests__/onboarding-server')).api,
}))
const session = vi.hoisted(() => ({ loading: false }))
vi.mock('@/context/auth', async (original) => {
  const { useQuery } = await import('@tanstack/react-query')
  return {
    ...(await original<object>()),
    useAuth: () => ({
      user: useQuery({ queryKey: ['auth', 'me'], enabled: false }).data ?? null,
      isLoading: session.loading,
    }),
  }
})
const logout = vi.hoisted(() => vi.fn())
vi.mock('@/lib/use-logout', () => ({ useLogout: () => logout }))

import { TooltipProvider } from '@/components/ui/tooltip'
import { queryClient } from '@/lib/query-client'
import { Route as LayoutRoute } from '../route'
import { Route as WizardRoute } from '../index'

const both = statusOf()
const contractOnly = statusOf({ requiresTos: false })
const tosOnly = statusOf({ requiresContract: false, contractReady: false })
const complete = { ...tosOnly, requiresTos: false }
const waiting = { ...both, contractReady: false }

const fails = () => Promise.reject(NO_ANSWER)
// a failed read is retried once, a second later
const SLOW = { timeout: 4000 }
const statusCalls = () => asked('/onboarding/status')

beforeEach(async () => {
  await loadCatalog('uk')
  resetServer()
  logout.mockReset()
  session.loading = false
  queryClient.clear()
  queryClient.setQueryData(['auth', 'me'], person())
})
afterEach(() => {
  queryClient.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function openWizard(read: () => unknown, { url = '/onboarding', width = 1280 } = {}) {
  installMatchMedia(width)
  server.status = read
  const root = createRootRoute({ component: Outlet })
  const Layout = LayoutRoute.options.component!
  const Wizard = WizardRoute.options.component!
  const layout = createRoute({
    getParentRoute: () => root,
    path: '/onboarding',
    component: () => <Layout />,
  })
  const wizard = createRoute({
    getParentRoute: () => layout,
    path: '/',
    validateSearch: WizardRoute.options.validateSearch!,
    component: () => <Wizard />,
  })
  vi.spyOn(WizardRoute, 'useSearch').mockImplementation((() => wizard.useSearch()) as never)
  const page = (path: string, text: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      // the real pages take time to load too: without it the "done" screen is never seen
      loader: () => new Promise<void>((resolve) => setTimeout(resolve, 20)),
      component: () => <div>{text}</div>,
    })
  const router = createRouter({
    routeTree: root.addChildren([
      layout.addChildren([wizard]),
      page('/', 'home'),
      page('/login', 'login page'),
    ]),
    history: createMemoryHistory({ initialEntries: [url] }),
  })
  // every state the page went through, so a frame that is gone again counts too
  const seen: string[] = []
  const observer = new MutationObserver(() => seen.push(document.body.textContent ?? ''))
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  const view = render(
    <I18nTestProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  return { ...view, path: () => router.state.location.pathname, seen }
}

const press = async (checkbox: string, button: string) => {
  fireEvent.click(byId(checkbox))
  await waitFor(() => expect(byId(button)).toHaveAttribute('aria-disabled', 'false'))
  click(button)
}
const signContract = async () => {
  await screen.findByTestId('sign-contract-form', {}, SLOW)
  await readContract()
  await press('confirm-checkbox', 'sign-button')
}
const acceptTos = async () => {
  await screen.findByTestId('accept-tos-button', {}, SLOW)
  await press('accept-tos-checkbox', 'accept-tos-button')
}
const CONTRACT = 'Підписання контракту'
const DONE = 'Онбординг завершено'
const indicator = () => byId('onboarding-step-indicator')

describe('onboarding wizard', () => {
  it('opens on the ToS without a frame of the contract step (QA-L-2)', async () => {
    const { seen } = await openWizard(() => tosOnly)
    expect(await screen.findByTestId('accept-tos-button')).toBeInTheDocument()
    expect(indicator()).toHaveTextContent(/^Крок 2 з 2$/)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.filter((text) => text.includes(CONTRACT))).toEqual([])
  })

  it('opens on the contract first when both are open', async () => {
    await openWizard(() => both)
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
    expect(indicator()).toHaveTextContent(/^Крок 1 з 2$/)
  })

  it('?step=tos opens the ToS first, then the contract that is still open', async () => {
    const { path } = await openWizard(() => both, { url: '/onboarding?step=tos' })
    await screen.findByTestId('accept-tos-button')
    expect(screen.queryByTestId('onboarding-step-contract')).not.toBeInTheDocument()
    server.status = () => contractOnly
    await acceptTos()
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
    expect(path()).toBe('/onboarding')
  })

  it('?step=tos does not bring back terms that are accepted', async () => {
    await openWizard(() => contractOnly, { url: '/onboarding?step=tos' })
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
  })

  describe.each([
    ['the status answers', (data: object) => () => data],
    ['the status cannot be read again', () => fails],
  ])('%s', (_name, next) => {
    it('contract, then ToS, then in', async () => {
      const { path } = await openWizard(() => both)
      await screen.findByTestId('sign-contract-form')
      server.status = next(tosOnly)
      await signContract()
      await screen.findByTestId('accept-tos-button', {}, SLOW)
      server.status = next(complete)
      await acceptTos()
      expect(await screen.findByText('home', {}, SLOW)).toBeInTheDocument()
      expect(path()).toBe('/')
    })

    it('the contract as the last step lets the user in and never shows the ToS', async () => {
      const { seen } = await openWizard(() => contractOnly)
      await screen.findByTestId('sign-contract-form')
      server.status = next(complete)
      await signContract()
      expect(await screen.findByText('home', {}, SLOW)).toBeInTheDocument()
      expect(seen.filter((text) => text.includes('Прийняти Умови'))).toEqual([])
    })

    it('the done screen does not name a step "0" (QA-L-6)', async () => {
      const { seen } = await openWizard(() => tosOnly)
      await screen.findByTestId('accept-tos-button')
      server.status = next(complete)
      await acceptTos()
      await screen.findByText('home', {}, SLOW)
      const done = seen.filter((text) => text.includes(DONE))
      expect(done.length).toBeGreaterThan(0)
      expect(done.filter((text) => !text.includes('Крок 2 з 2'))).toEqual([])
    })
  })

  it('asks for the status again after a step, and for nothing else', async () => {
    await openWizard(() => both)
    await screen.findByTestId('sign-contract-form')
    queryClient.setQueryData(['other'], 1)
    const before = statusCalls()
    server.status = () => tosOnly
    await signContract()
    await waitFor(() => expect(statusCalls()).toBeGreaterThan(before))
    expect(queryClient.getQueryState(['other'])?.isInvalidated).toBe(false)
  })

  it('leaves for the login when nobody is signed in', async () => {
    queryClient.setQueryData(['auth', 'me'], null)
    const { path } = await openWizard(() => both)
    expect(await screen.findByText('login page')).toBeInTheDocument()
    expect(path()).toBe('/login')
    expect(statusCalls()).toBe(0)
  })

  it('waits for the session before it leaves', async () => {
    queryClient.setQueryData(['auth', 'me'], null)
    session.loading = true
    const { path } = await openWizard(() => both)
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(path()).toBe('/onboarding')
  })
})

describe('before the status is known', () => {
  it('holds the place and names no step', async () => {
    const { seen } = await openWizard(() => later().promise)
    expect(await screen.findByRole('status', { name: 'Завантаження' })).toBe(
      byId('onboarding-loading'),
    )
    expect(byId('onboarding-title')).toHaveTextContent('Ласкаво просимо до CRM')
    expect(indicator()).toBeEmptyDOMElement()
    expect(within(byId('onboarding-progress')).queryByText('виконано')).not.toBeInTheDocument()
    for (const step of within(byId('onboarding-progress')).getAllByRole('listitem'))
      expect(step).not.toHaveAttribute('aria-current')
    expect(byId('onboarding-logout')).toBeInTheDocument()
    expect(seen.filter((text) => text.includes(CONTRACT))).toEqual([])
  })

  it('a failed read ends the loading, and the retry opens the step', async () => {
    await openWizard(fails)
    expect(await screen.findByTestId('onboarding-status-failed', {}, SLOW)).toHaveTextContent(
      'Не вдалося перевірити, що лишилося зробитиПеревірте з’єднання і спробуйте ще раз.',
    )
    expect(screen.queryByTestId('onboarding-loading')).not.toBeInTheDocument()
    const answer = later<unknown>()
    server.status = () => answer.promise
    const retry = screen.getByRole('button', { name: 'Спробувати ще' })
    retry.focus()
    fireEvent.click(retry)
    // The failure stays while it waits, so the focus has where to be.
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toHaveFocus()
    await act(async () => answer.resolve(both))
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
  })

  it('without a connection it says so instead of loading forever', async () => {
    online(false)
    await openWizard(fails)
    expect(await screen.findByTestId('onboarding-status-failed', {}, SLOW)).toBeInTheDocument()
  })
})

describe('while the contract is prepared', () => {
  it('a contract taken back to draft while the page is open leads to the wait screen', async () => {
    server.pdf = () => {
      server.status = () => waiting
      return Promise.reject({
        response: {
          status: 409,
          data: { statusCode: 409, code: 'CONTRACT_NOT_READY', message: 'x' },
        },
      })
    }
    await openWizard(() => both)
    expect(await screen.findByTestId('contract-wait-screen')).toBeInTheDocument()
  })

  it('says so, asks every 15 seconds and opens the contract by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { container } = await openWizard(() => waiting)
    expect(await screen.findByTestId('contract-wait-screen')).toHaveTextContent(
      'Контракт готуєтьсяСторінка оновиться сама, щойно контракт буде готовий',
    )
    expect(container.textContent).not.toMatch(FORBIDDEN)
    const before = statusCalls()
    server.status = () => both
    await act(() => vi.advanceTimersByTimeAsync(15_000))
    expect(await screen.findByTestId('sign-contract-form')).toBeInTheDocument()
    const after = statusCalls()
    expect(after).toBeGreaterThan(before)
    await act(() => vi.advanceTimersByTimeAsync(40_000))
    expect(statusCalls()).toBe(after)
  })

  it('a contract that is behind is not waited for', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openWizard(() => tosOnly)
    await screen.findByTestId('accept-tos-form')
    const before = statusCalls()
    await act(() => vi.advanceTimersByTimeAsync(40_000))
    expect(statusCalls()).toBe(before)
  })
})

describe('the frame', () => {
  it.each([
    ['a phone', 390],
    ['a tablet', 800],
    ['a desktop', 1280],
  ])('%s: the progress, one way out and the account', async (_name, width) => {
    await openWizard(() => tosOnly, { width })
    await screen.findByTestId('accept-tos-form')
    const steps = within(byId('onboarding-progress')).getAllByRole('listitem')
    expect(steps.map((step) => step.textContent?.replace(/^\d/, ''))).toEqual([
      'Контрактвиконано',
      'Умови використання',
    ])
    expect(steps.map((step) => step.getAttribute('aria-current'))).toEqual([null, 'step'])
    // on a phone too: whose contract this is
    expect(screen.getByTestId('onboarding-user-email')).toHaveTextContent('u1@test.com')
    expect(indicator().classList.contains('sr-only')).toBe(width > 390)
    expect(screen.getAllByRole('main')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Вийти' }))
    expect(logout).toHaveBeenCalledTimes(1)
  })

  it('marks what is done by the status, not by the place in the list', async () => {
    await openWizard(() => both, { url: '/onboarding?step=tos' })
    await screen.findByTestId('accept-tos-form')
    expect(within(byId('onboarding-progress')).queryByText('виконано')).not.toBeInTheDocument()
  })

  it('marks the terms as done when only the contract is left', async () => {
    await openWizard(() => contractOnly)
    expect(await screen.findByTestId('onboarding-step-contract')).toBeInTheDocument()
    const steps = within(byId('onboarding-progress')).getAllByRole('listitem')
    expect(steps.map((step) => within(step).queryByText('виконано') !== null)).toEqual([
      false,
      true,
    ])
  })

  it('names the product and the year on a desktop only', async () => {
    const { unmount } = await openWizard(() => both, { width: 800 })
    await screen.findByTestId('sign-contract-form')
    expect(screen.queryByText('Cheeky Cheese')).not.toBeInTheDocument()
    unmount()
    await openWizard(() => both)
    expect(await screen.findByText('Cheeky Cheese')).toBeInTheDocument()
    expect(screen.getByText('Щоб почати роботу, виконайте кілька кроків')).toBeInTheDocument()
    expect(
      screen.getByText(`© ${new Date().getFullYear()} Cheeky Cheese IT. Усі права захищено.`),
    ).toBeInTheDocument()
  })

  it('keeps the tick when the window crosses a width', async () => {
    await openWizard(() => tosOnly, { width: 390 })
    fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
    act(() => setViewport(1280))
    expect(screen.getByText('Cheeky Cheese')).toBeInTheDocument()
    expect(byId('accept-tos-checkbox')).toBeChecked()
  })

  it('another account starts with an empty box', async () => {
    await openWizard(() => tosOnly)
    fireEvent.click(await screen.findByTestId('accept-tos-checkbox'))
    act(() => {
      queryClient.setQueryData(['auth', 'me'], person({ id: 'u2', email: 'u2@test.com' }))
    })
    await waitFor(() => expect(byId('accept-tos-checkbox')).not.toBeChecked())
    expect(api.post).not.toHaveBeenCalled()
  })
})
