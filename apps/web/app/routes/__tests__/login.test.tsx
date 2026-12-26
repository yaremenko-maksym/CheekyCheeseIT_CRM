import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { i18n } from '@/lib/i18n'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { ERROR_MESSAGES, Route } from '../login'

const auth = vi.hoisted(() => ({
  state: { user: null as { id: string } | null, isLoading: false },
  providerProps: [] as Record<string, unknown>[],
}))

vi.mock('@/context/auth', () => ({
  AuthProvider: ({ children, ...props }: { children: ReactNode }) => {
    auth.providerProps.push(props)
    return children
  },
  useAuth: () => auth.state,
}))

async function openLogin(search = '') {
  const root = createRootRoute()
  const page = (path: string) =>
    createRoute({ getParentRoute: () => root, path, component: () => <p>{`page ${path}`}</p> })
  const login = Route.update({ id: '/login', path: '/login', getParentRoute: () => root } as never)
  const router = createRouter({
    routeTree: root.addChildren([page('/'), page('/before'), login as never]),
    history: createMemoryHistory({ initialEntries: ['/before', `/login${search}`] }),
  })
  render(
    <I18nTestProvider>
      <RouterProvider router={router as never} />
    </I18nTestProvider>,
  )
  await waitFor(() => expect(router.state.status).toBe('idle'))
  return router
}

const googleLink = () => screen.getByTestId('login-google-button')

beforeEach(async () => {
  auth.state = { user: null, isLoading: false }
  auth.providerProps = []
  await loadCatalog('uk')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('login page: the sign-in contract', () => {
  it('links to the Google endpoint of the API', async () => {
    await openLogin()
    expect(googleLink().tagName).toBe('A')
    expect(googleLink().getAttribute('href')).toMatch(/\/auth\/google$/)
    expect(screen.queryByTestId('login-error-message')).toBeNull()
    expect(screen.queryByTestId('login-invite-accepted-message')).toBeNull()
  })

  it.each(Object.keys(ERROR_MESSAGES) as (keyof typeof ERROR_MESSAGES)[])(
    '?error=%s shows its note',
    async (code) => {
      await openLogin(`?error=${code}`)
      const note = screen.getByTestId('login-error-message')
      expect(note).toHaveAttribute('data-error-code', code)
      expect(note).toHaveTextContent(i18n._(ERROR_MESSAGES[code]))
      expect(googleLink()).toBeInTheDocument()
    },
  )

  it('an unknown code is not accepted: no sign-in page, no note', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await openLogin('?error=no_such_code')
    expect(screen.queryByTestId('login-google-button')).toBeNull()
    expect(screen.queryByTestId('login-error-message')).toBeNull()
  })

  it('?invited=1 shows the accepted note', async () => {
    await openLogin('?invited=1')
    expect(screen.getByTestId('login-invite-accepted-message')).toBeInTheDocument()
    expect(screen.queryByTestId('login-error-message')).toBeNull()
  })

  it('an error wins over invited', async () => {
    await openLogin('?error=invite_used&invited=1')
    expect(screen.getByTestId('login-error-message')).toBeInTheDocument()
    expect(screen.queryByTestId('login-invite-accepted-message')).toBeNull()
  })

  it('a signed-in user goes to / and Back does not return to the login page', async () => {
    auth.state = { user: { id: 'u1' }, isLoading: false }
    const router = await openLogin()
    expect(await screen.findByText('page /')).toBeInTheDocument()
    router.history.back()
    expect(await screen.findByText('page /before')).toBeInTheDocument()
  })

  it('waits for the session answer before it redirects', async () => {
    auth.state = { user: { id: 'u1' }, isLoading: true }
    const router = await openLogin()
    expect(router.state.location.pathname).toBe('/login')
  })

  it('asks for the session: AuthProvider gets no skip', async () => {
    await openLogin()
    expect(auth.providerProps.length).toBeGreaterThan(0)
    expect(auth.providerProps.every((p) => !('skip' in p))).toBe(true)
  })

  it('the dev login is on the page outside production builds', async () => {
    await openLogin()
    expect(screen.getByTestId('dev-login-section')).toBeInTheDocument()
  })
})

describe('login page: notes', () => {
  it('the closed and the unknown account read the same', async () => {
    expect(i18n._(ERROR_MESSAGES.unauthorized)).toBe(i18n._(ERROR_MESSAGES.account_disabled))
  })

  it('an error is an alert, the accepted invitation a status', async () => {
    await openLogin('?error=google_error')
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('login-error-message'))
    cleanup()
    await openLogin('?invited=1')
    expect(screen.getByRole('status')).toBe(screen.getByTestId('login-invite-accepted-message'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('has one h1, and the brand and the title stay above the note', async () => {
    await openLogin('?error=google_error')
    const title = screen.getByRole('heading', { level: 1, name: 'Вхід' })
    const note = screen.getByTestId('login-error-message')
    const brand = screen.getByText('CheekyCheeseIT CRM')
    expect(brand.compareDocumentPosition(title)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(title.compareDocumentPosition(note)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('reduced motion turns the entrance off', async () => {
    await openLogin()
    // eslint-disable-next-line testing-library/no-node-access -- the animated wrapper has no role or text
    const column = screen.getByRole('heading', { level: 1 }).parentElement
    expect(column).toHaveClass('animate-in', 'motion-reduce:animate-none')
  })
})

describe('login page: the busy Google link', () => {
  /** Clicks and tells whether the browser would still follow the link. */
  function click(init: MouseEventInit = {}): boolean {
    const event = createEvent.click(googleLink(), { button: 0, ...init })
    let prevented = false
    // happy-dom must not navigate; read the verdict of the page first.
    const stop = (e: Event) => {
      prevented = e.defaultPrevented
      e.preventDefault()
    }
    window.addEventListener('click', stop, { once: true })
    fireEvent(googleLink(), event)
    return !prevented
  }
  const isBusy = () => googleLink().getAttribute('aria-disabled') === 'true'

  it('a plain click follows the link and turns it busy; a second one is ignored', async () => {
    await openLogin()
    expect(googleLink()).toHaveTextContent('Увійти через Google')
    expect(isBusy()).toBe(false)
    expect(googleLink()).not.toHaveAttribute('aria-busy')
    googleLink().focus()
    expect(click()).toBe(true)
    expect(isBusy()).toBe(true)
    // Only the icon changes: the label and the focus stay.
    expect(googleLink()).toHaveTextContent('Увійти через Google')
    expect(googleLink()).toHaveAttribute('aria-busy', 'true')
    expect(googleLink()).toHaveFocus()
    expect(googleLink().getAttribute('href')).toMatch(/\/auth\/google$/)
    expect(click()).toBe(false)
    expect(isBusy()).toBe(true)
  })

  it.each([
    ['meta', { metaKey: true }],
    ['ctrl', { ctrlKey: true }],
    ['shift', { shiftKey: true }],
    ['alt', { altKey: true }],
    ['the middle button', { button: 1 }],
  ])('a click with %s opens a tab and leaves the link as it is', async (_name, init) => {
    await openLogin()
    expect(click(init)).toBe(true)
    expect(isBusy()).toBe(false)
    click()
    expect(click(init)).toBe(true)
    expect(isBusy()).toBe(true)
  })

  it('Back from the browser cache releases it', async () => {
    await openLogin()
    click()
    act(() => void window.dispatchEvent(new Event('pageshow')))
    expect(isBusy()).toBe(false)
    expect(click()).toBe(true)
  })

  it('listens for the return only while it is busy', async () => {
    const calls = (
      target: Window | Document,
      method: 'addEventListener' | 'removeEventListener',
    ) => {
      const spy = vi.spyOn(target, method)
      return (type: string) =>
        spy.mock.calls.filter(([name]) => name === type).map(([, listener]) => listener)
    }
    const added = calls(window, 'addEventListener')
    const removed = calls(window, 'removeEventListener')
    const addedToDocument = calls(document, 'addEventListener')
    const removedFromDocument = calls(document, 'removeEventListener')
    await openLogin()
    expect(added('pageshow')).toEqual([])
    expect(addedToDocument('visibilitychange')).toEqual([])

    click()
    expect(added('pageshow')).toHaveLength(1)
    expect(addedToDocument('visibilitychange')).toHaveLength(1)
    act(() => void window.dispatchEvent(new Event('pageshow')))
    expect(removed('pageshow')).toEqual(added('pageshow'))
    expect(removedFromDocument('visibilitychange')).toEqual(addedToDocument('visibilitychange'))
  })

  it('releases when the page is visible again, not when it hides', async () => {
    await openLogin()
    click()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(isBusy()).toBe(true)
    visibility.mockReturnValue('visible')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(isBusy()).toBe(false)
  })

  it('releases after 10 s if the page is still here, each time anew', async () => {
    await openLogin()
    vi.useFakeTimers()
    for (let round = 0; round < 2; round += 1) {
      click()
      act(() => void vi.advanceTimersByTime(9_999))
      expect(isBusy()).toBe(true)
      act(() => void vi.advanceTimersByTime(1))
      expect(isBusy()).toBe(false)
    }
  })

  it('an early release cancels the timer: it cannot cut the next try short', async () => {
    await openLogin()
    vi.useFakeTimers()
    click()
    act(() => void vi.advanceTimersByTime(6_000))
    act(() => void window.dispatchEvent(new Event('pageshow')))
    click()
    act(() => void vi.advanceTimersByTime(6_000))
    expect(isBusy()).toBe(true)
  })
})
