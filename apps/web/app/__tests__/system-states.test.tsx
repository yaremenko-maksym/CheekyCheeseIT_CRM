/**
 * Page-level states on a real router with the app's own router options: what an unknown path and
 * a failed page show, inside the shell and outside it, and what is reported.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter as createTanStackRouter,
  Link,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('idb-keyval', () => ({ del: vi.fn(), get: vi.fn(), set: vi.fn() }))
vi.mock('@/lib/telemetry/errors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/telemetry/errors')>()
  return { ...actual, reportCaughtError: vi.fn(), reportClientError: vi.fn() }
})

import { StateFrameContext } from '@/components/state-block'
import { TelemetryErrorBoundary } from '@/lib/telemetry/ErrorBoundary'
import { queryClient } from '@/lib/query-client'
import { reportCaughtError, reportClientError } from '@/lib/telemetry/errors'
import { createRouter } from '../router'

const SECRET = 'unique-secret-4711'
let pageError: unknown
let beforeLoadError: unknown

function Page() {
  if (pageError) throw pageError
  return <h1>working page</h1>
}

async function open(path: string) {
  const { defaultErrorComponent, defaultOnCatch, defaultNotFoundComponent } = createRouter().options
  const root = createRootRoute({
    component: () => (
      <I18nTestProvider>
        <TelemetryErrorBoundary>
          <Outlet />
        </TelemetryErrorBoundary>
      </I18nTestProvider>
    ),
  })
  const shell = createRoute({
    getParentRoute: () => root,
    id: '_authenticated',
    beforeLoad: () => {
      if (beforeLoadError) throw beforeLoadError
    },
    component: () => (
      <div>
        <nav>
          <Link to={'/other' as string}>other</Link>
        </nav>
        <main tabIndex={-1}>
          <StateFrameContext.Provider value="shell">
            <Outlet />
          </StateFrameContext.Provider>
        </main>
      </div>
    ),
  })
  const child = (p: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => shell, path: p, component })
  const router = createTanStackRouter({
    routeTree: root.addChildren([
      shell.addChildren([
        child('/', () => <p>home</p>),
        child('/page', Page),
        child('/other', () => <p>other page</p>),
      ]),
      createRoute({ getParentRoute: () => root, path: '/public', component: Page }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    ...({ defaultErrorComponent, defaultOnCatch, defaultNotFoundComponent } as object),
  })
  render(<RouterProvider router={router as never} />)
  await waitFor(() => expect(router.state.status).toBe('idle'))
  return router
}

beforeEach(async () => {
  pageError = undefined
  beforeLoadError = undefined
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await loadCatalog('uk')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.mocked(reportCaughtError).mockClear()
  vi.mocked(reportClientError).mockClear()
})

const BRAND = 'CheekyCheeseIT CRM'
const title = () => screen.getByRole('heading', { level: 1 })
const failed = () =>
  screen.findByRole('heading', { level: 1, name: 'Не вдалося відкрити сторінку' })

describe('a failed page', () => {
  it('keeps the shell: the error is in the page, the way to another page works', async () => {
    pageError = new Error(SECRET)
    await open('/page')
    expect(await failed()).toHaveFocus()
    expect(screen.getByRole('alert')).toContainElement(title())
    expect(screen.queryByText(BRAND)).toBeNull()

    fireEvent.click(screen.getByRole('link', { name: 'other' }))
    expect(await screen.findByText('other page')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['a page', '/page', () => (pageError = new Error(SECRET))],
    ['a public page', '/public', () => (pageError = new Error(SECRET))],
    ['the session check', '/page', () => (beforeLoadError = new Error(SECRET))],
  ])('%s: nothing of the error on screen, one report', async (_name, path, fail) => {
    fail()
    await open(path)
    await failed()
    expect(document.body.innerHTML).not.toContain(SECRET)
    expect(reportCaughtError).toHaveBeenCalledOnce()
    expect(vi.mocked(reportCaughtError).mock.calls[0]?.[0]).toMatchObject({ message: SECRET })
    // The app itself did not crash.
    expect(reportClientError).not.toHaveBeenCalled()
  })

  it('outside the shell it has the brand of the login page', async () => {
    pageError = new Error(SECRET)
    await open('/public')
    await failed()
    expect(screen.getByText(BRAND)).toBeInTheDocument()
    cleanup()
    // Above the shell: the layout itself did not open.
    pageError = undefined
    beforeLoadError = new Error(SECRET)
    await open('/page')
    await failed()
    expect(screen.getByText(BRAND)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'other' })).toBeNull()
  })

  it('«Повторити» shows the page again', async () => {
    pageError = new Error(SECRET)
    await open('/page')
    await failed()
    pageError = undefined
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('working page')).toBeInTheDocument()
  })

  it('«Повторити» leaves the focus in the page, not on the removed button', async () => {
    pageError = new Error(SECRET)
    await open('/page')
    await failed()
    pageError = undefined
    const retry = screen.getByRole('button', { name: 'Повторити' })
    retry.focus()
    fireEvent.click(retry)
    expect(await screen.findByText('working page')).toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveFocus()
  })

  it('«Повторити» drops the answer that broke the page, not what the shell shows', async () => {
    const shellQuery = new QueryObserver(queryClient, { queryKey: ['shell'], staleTime: Infinity })
    queryClient.setQueryData(['shell'], 'kept')
    queryClient.setQueryData(['page'], 'broken answer')
    const leave = shellQuery.subscribe(() => {})
    pageError = new Error(SECRET)
    await open('/page')
    await failed()
    expect(queryClient.getQueryData(['page'])).toBe('broken answer')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(queryClient.getQueryData(['page'])).toBeUndefined()
    expect(queryClient.getQueryData(['shell'])).toBe('kept')
    leave()
    queryClient.clear()
  })

  it('«Повторити» asks the session check again', async () => {
    beforeLoadError = new Error(SECRET)
    await open('/page')
    await failed()
    beforeLoadError = undefined
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(await screen.findByText('working page')).toBeInTheDocument()
  })

  it('a second failure is shown and focused again, not swallowed', async () => {
    pageError = new Error(SECRET)
    await open('/page')
    await failed()
    const retry = screen.getByRole('button', { name: 'Повторити' })
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(title()).toHaveFocus())
    expect(title()).toHaveTextContent('Не вдалося відкрити сторінку')
  })

  it('a page file that did not load needs a new load of the page, only on the press', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    pageError = new TypeError('Failed to fetch dynamically imported module: /assets/page.js')
    await open('/page')
    await failed()
    expect(reload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(reload).toHaveBeenCalledOnce()
  })

  it('any other error does not reload the page', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    pageError = new Error(SECRET)
    await open('/page')
    await failed()
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(reload).not.toHaveBeenCalled()
  })

  it('«На головну» leaves the failed page', async () => {
    pageError = new Error(SECRET)
    await open('/page')
    await failed()
    fireEvent.click(screen.getByRole('link', { name: 'На головну' }))
    expect(await screen.findByText('home')).toBeInTheDocument()
  })
})

describe('the root route itself fails', () => {
  it('still has its texts: the app provider is below the failure', async () => {
    const { defaultErrorComponent } = createRouter().options
    const router = createTanStackRouter({
      routeTree: createRootRoute({
        component: () => {
          throw new Error(SECRET)
        },
      }),
      history: createMemoryHistory({ initialEntries: ['/'] }),
      ...({ defaultErrorComponent } as object),
    })
    render(<RouterProvider router={router as never} />)
    await failed()
    expect(document.body.innerHTML).not.toContain(SECRET)
  })
})

describe('an unknown path', () => {
  it.each([
    ['outside the shell', '/nope', true],
    ['inside the shell', '/page/nope', false],
  ])('%s', async (_name, path, branded) => {
    await open(path)
    expect(title()).toHaveTextContent('Сторінку не знайдено')
    expect(title()).toHaveFocus()
    expect(screen.getByText('Помилка 404')).toBeInTheDocument()
    expect(screen.queryByText(BRAND) !== null).toBe(branded)
    expect(screen.queryByRole('link', { name: 'other' }) === null).toBe(branded)
    // Not an error of the app: no alert, no report.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(reportCaughtError).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('not-found-home-link'))
    expect(await screen.findByText('home')).toBeInTheDocument()
  })
})

describe('the app crash page', () => {
  it('has the brand, the alert and the focus, nothing of the error, and reloads on the press', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    pageError = new Error(SECRET)
    render(
      <I18nTestProvider>
        <TelemetryErrorBoundary>
          <Page />
        </TelemetryErrorBoundary>
      </I18nTestProvider>,
    )
    expect(title()).toHaveTextContent('Щось пішло не так')
    expect(title()).toHaveFocus()
    expect(screen.getByRole('alert')).toContainElement(title())
    expect(screen.getByText(BRAND)).toBeInTheDocument()
    expect(document.body.innerHTML).not.toContain(SECRET)
    expect(reload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Оновити сторінку' }))
    expect(reload).toHaveBeenCalledOnce()
  })
})
