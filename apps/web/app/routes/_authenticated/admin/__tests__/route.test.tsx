/**
 * The admin layout: a link strip from 640 px, a list of sections on the phone. Who may open it is
 * pinned in `route.access.test.tsx`.
 */
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  isRedirect,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { installMatchMedia, setViewport } from '@/components/shell/__tests__/shell-test-utils'

const auth = vi.hoisted(() => ({
  value: { user: { id: 'admin-1', role: 'ADMIN' }, isLoading: false } as Record<string, unknown>,
  changed: () => {},
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => {
    const [, render] = useState(0)
    auth.changed = () => render((n) => n + 1)
    return auth.value
  },
}))

import { Route } from '../route'
import { Route as IndexRoute } from '../index'

const scrollIntoView = vi.fn()
const mounts = vi.fn()
/** There is no layout here: a test reports the new width of the strip itself. */
const resized = { observed: [] as Element[], stopped: 0, report: () => {} }

const LABELS = [
  ['contracts', 'Контракти'],
  ['company', 'Реквізити компанії'],
  ['tos', 'Умови використання'],
  ['login-as', 'Увійти як'],
  ['integrations', 'Інтеграції'],
  ['sources', 'Джерела'],
] as const

/** Sections that draw their own h2; the layout must not add a second one. */
const NAMES_ITSELF = ['contracts', 'company', 'tos']

function Body({ path }: { path: string }) {
  mounts(path)
  const section = path.split('/')[1]!
  return (
    <div>
      {NAMES_ITSELF.includes(section) || path.split('/').length > 2 ? <h2>own heading</h2> : null}
      <p>{path}</p>
    </div>
  )
}

async function open(path: string, width: number, ready = 'admin-content', load = true) {
  installMatchMedia(width)
  const root = createRootRoute({ component: Outlet })
  const admin = createRoute({
    getParentRoute: () => root,
    path: '/admin',
    component: Route.options.component!,
  })
  const child = (sub: string) =>
    createRoute({
      getParentRoute: () => admin,
      path: sub,
      component: () => <Body path={sub} />,
    })
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: () => <p data-testid="home" />,
      }),
      admin.addChildren([
        createRoute({
          getParentRoute: () => admin,
          path: '/',
          beforeLoad: IndexRoute.options.beforeLoad as never,
          component: IndexRoute.options.component!,
        }) as never,
        ...LABELS.map(([value]) => child(`/${value}`)),
        child('/contracts/$role'),
        child('/tos/new'),
        child('/sources/$sourceId'),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  if (load) await router.load()
  render(<RouterProvider router={router as never} />, { wrapper: I18nTestProvider })
  await screen.findByTestId(ready)
  return { router, user: userEvent.setup() }
}

/** Long enough for a late focus. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)))
const strip = () => screen.getByRole('navigation', { name: 'Розділи адміністратора' })
const active = () =>
  within(strip())
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent)

beforeEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  auth.value = { user: { id: 'admin-1', role: 'ADMIN' }, isLoading: false }
  Element.prototype.scrollIntoView = scrollIntoView
  resized.observed = []
  resized.stopped = 0
  resized.report = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(report: () => void) {
        resized.report = report
      }
      observe = (element: Element) => void resized.observed.push(element)
      disconnect = () => void (resized.stopped += 1)
    },
  )
  await loadCatalog('uk')
})

afterEach(() => vi.unstubAllGlobals())

describe('the strip, from 640 px', () => {
  it.each([640, 1024])('at %i px: six real links in the order of the sections', async (width) => {
    await open('/admin/contracts', width)

    expect(strip()).toHaveAttribute('data-testid', 'admin-tabs-nav')
    const links = within(strip()).getAllByRole('link')
    expect(links.map((link) => [link.getAttribute('href'), link.textContent])).toEqual(
      LABELS.map(([value, label]) => [`/admin/${value}`, label]),
    )
    for (const [value, label] of LABELS)
      expect(screen.getByTestId(`admin-templates-tab-${value}`)).toHaveTextContent(label)
    // The hidden second copy of the links is gone.
    expect(screen.getAllByRole('link')).toHaveLength(LABELS.length)
  })

  it('names the sources link in full for a screen reader, starting with what it shows', async () => {
    await open('/admin/contracts', 1024)

    expect(screen.getByRole('link', { name: 'Джерела вакансій' })).toHaveTextContent('Джерела')
  })

  it.each([
    ['/admin/contracts', 'Контракти'],
    ['/admin/contracts/senior', 'Контракти'],
    ['/admin/company', 'Реквізити компанії'],
    ['/admin/tos', 'Умови використання'],
    ['/admin/tos/new', 'Умови використання'],
    ['/admin/login-as', 'Увійти як'],
    ['/admin/integrations', 'Інтеграції'],
    ['/admin/sources', 'Джерела'],
    ['/admin/sources/source-1', 'Джерела'],
  ])('%s marks only «%s» and brings it into view', async (path, label) => {
    await open(path, 1024)

    expect(active()).toEqual([label])
    expect(scrollIntoView.mock.contexts).toEqual([
      within(strip()).getByText(label, { exact: true }),
    ])
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  })

  it('a narrower strip brings the open section into view again; the section stays mounted', async () => {
    const { user } = await open('/admin/contracts', 1440)
    await user.click(screen.getByTestId('admin-templates-tab-sources'))
    await screen.findByText('/sources')
    mounts.mockClear()
    scrollIntoView.mockClear()

    act(() => resized.report())
    expect(scrollIntoView.mock.contexts).toEqual([
      screen.getByTestId('admin-templates-tab-sources'),
    ])
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(resized.observed.at(-1)).toBe(strip())
    expect(mounts).not.toHaveBeenCalled()

    act(() => setViewport(375))
    expect(resized.stopped).toBe(resized.observed.length)
  })

  it('a link opens its section and moves the focus to its heading', async () => {
    const { router, user } = await open('/admin/contracts', 1024)
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    screen.getByTestId('admin-content').scrollTop = 300

    await user.click(screen.getByTestId('admin-templates-tab-login-as'))
    expect(await screen.findByText('/login-as')).toBeInTheDocument()

    expect(router.state.location.pathname).toBe('/admin/login-as')
    expect(active()).toEqual(['Увійти як'])
    const heading = await screen.findByRole('heading', { level: 2, name: 'Увійти як' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(heading).toHaveAttribute('tabindex', '-1')
    // One box scrolls every section; the next one starts at its top.
    expect(screen.getByTestId('admin-content').scrollTop).toBe(0)
    // The page must not jump to the heading.
    expect(focus.mock.contexts.at(-1)).toBe(heading)
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(
      screen.getByTestId('admin-templates-tab-login-as'),
    )
  })

  it('a section that names itself gets the focus on its own heading', async () => {
    const { user } = await open('/admin/contracts', 1024)

    await user.click(screen.getByTestId('admin-templates-tab-company'))
    await waitFor(() => expect(screen.getByText('own heading')).toHaveFocus())
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
  })

  it('leaves the focus alone on the first load', async () => {
    await open('/admin/company', 1024)

    expect(document.body).toHaveFocus()
  })

  it('draws the layout before the router has finished its first load', async () => {
    await open('/admin/company', 1024, 'admin-content', false)
    expect(await screen.findByText('own heading')).toBeInTheDocument()
    await settle()
    expect(document.body).toHaveFocus()
  })

  it('leaves the strip where it was scrolled while the section stays the same', async () => {
    const { router } = await open('/admin/tos', 1024)
    scrollIntoView.mockClear()
    await act(() => router.navigate({ to: '/admin/tos', search: { v: 2 } } as never))
    await settle()
    expect(router.state.location.href).toBe('/admin/tos?v=2')
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('leaves the focus alone when the session is known only after the page has loaded', async () => {
    const { user, ...session } = auth.value
    auth.value = { user: null, isLoading: true }
    await open('/admin/company', 1024, 'admin-loading')
    await settle()
    auth.value = { ...session, user }
    act(() => auth.changed())
    await screen.findByText('own heading')
    await settle()
    expect(document.body).toHaveFocus()
  })

  it('leaves the focus alone when the person comes from another page', async () => {
    const { router } = await open('/', 1024, 'home')

    await act(() => router.navigate({ to: '/admin/company' }))
    await screen.findByText('own heading')
    await settle()
    expect(document.body).toHaveFocus()
  })

  it.each([
    ['login-as', 'Увійти як'],
    ['integrations', 'Інтеграції'],
    ['sources', 'Джерела вакансій'],
  ])('names /admin/%s, which has no heading of its own', async (value, name) => {
    await open(`/admin/${value}`, 1024)

    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([name])
    expect(screen.getByRole('heading', { level: 1, name: 'Адмін' })).toHaveClass('sr-only')
  })

  it.each([
    '/admin/contracts',
    '/admin/company',
    '/admin/tos',
    '/admin/tos/new',
    '/admin/contracts/hr',
  ])('%s keeps its own heading only', async (path) => {
    await open(path, 1024)

    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'own heading',
    ])
  })

  it('/admin opens the contracts, and has no list of sections', async () => {
    const { router } = await open('/admin', 640)

    expect(router.state.location.pathname).toBe('/admin/contracts')
    expect(screen.queryByTestId('admin-hub')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-back')).not.toBeInTheDocument()
    expect(screen.getByTestId('admin-content')).toHaveClass('overflow-y-auto', 'px-4')
  })

  it('/admin is redirected before anything is drawn, and never on the phone', () => {
    const beforeLoad = IndexRoute.options.beforeLoad as () => void
    installMatchMedia(640)
    let thrown: unknown
    try {
      beforeLoad()
    } catch (error) {
      thrown = error
    }
    expect(isRedirect(thrown)).toBe(true)
    installMatchMedia(375)
    expect(beforeLoad).not.toThrow()
  })
})

describe('the list of sections, on the phone', () => {
  it('/admin stays and lists every section in two groups', async () => {
    const { router } = await open('/admin', 375)

    expect(router.state.location.pathname).toBe('/admin')
    expect(screen.getByRole('heading', { level: 1, name: 'Адмін' })).not.toHaveClass('sr-only')
    const group = (name: string) =>
      within(screen.getByRole('region', { name }))
        .getAllByRole('link')
        .map((link) => [link.getAttribute('href'), link.textContent])
    expect(group('Документи')).toEqual([
      ['/admin/contracts', 'КонтрактиШаблони договорів за ролями'],
      ['/admin/tos', 'Умови використанняВерсії та публікація'],
    ])
    expect(group('Налаштування')).toEqual([
      ['/admin/company', 'Реквізити компаніїНазва, адреса й дані для контрактів'],
      ['/admin/login-as', 'Увійти якПерегляд CRM очима користувача'],
      ['/admin/integrations', 'ІнтеграціїПідключені сервіси'],
      ['/admin/sources', 'ДжерелаДжерела вакансій'],
    ])
    expect(strip()).toHaveAttribute('data-testid', 'admin-hub')
    expect(screen.queryByTestId('admin-tabs-nav')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-back')).not.toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    // The rows go from edge to edge.
    expect(screen.getByTestId('admin-content')).not.toHaveClass('px-4')
  })

  it('a row opens its section, the way back returns to the list; the focus follows', async () => {
    const { router, user } = await open('/admin', 375)

    await user.click(screen.getByRole('link', { name: /Інтеграції/ }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Інтеграції' })).toHaveFocus(),
    )
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: 'Усі розділи' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Адмін' })).toHaveFocus(),
    )
    expect(router.state.location.pathname).toBe('/admin')
  })

  it.each(LABELS.map(([value]) => value))('/admin/%s has a way back to the list', async (value) => {
    await open(`/admin/${value}`, 375)

    expect(screen.getByTestId('admin-back')).toHaveAttribute('href', '/admin')
    expect(screen.getByTestId('admin-content')).toHaveClass('px-4')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  // The shell bar (a record) or the page itself (a new version) already has one there.
  it.each(['/admin/contracts/hr', '/admin/tos/new', '/admin/sources/source-1'])(
    '%s has no second way back',
    async (path) => {
      await open(path, 375)

      expect(screen.getByText('own heading')).toBeInTheDocument()
      expect(screen.queryByTestId('admin-back')).not.toBeInTheDocument()
    },
  )
})

describe('crossing 640 px', () => {
  it('swaps the navigation and keeps the open section mounted', async () => {
    await open('/admin/sources', 375)
    const body = screen.getByText('/sources')
    mounts.mockClear()

    act(() => setViewport(768))
    expect(strip()).toHaveAttribute('data-testid', 'admin-tabs-nav')
    expect(screen.queryByTestId('admin-back')).not.toBeInTheDocument()

    act(() => setViewport(375))
    expect(screen.getByTestId('admin-back')).toBeInTheDocument()
    expect(screen.getByText('/sources')).toBe(body)
  })

  it('the list has no place on a wide screen: the contracts open instead', async () => {
    const { router } = await open('/admin', 375)
    const error = vi.spyOn(console, 'error')

    act(() => setViewport(1024))
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/contracts'))
    // Replaced, so «back» does not land on the list and bounce forward again.
    expect(router.history.length).toBe(1)
    // The strip is there for a moment with no open section.
    expect(error).not.toHaveBeenCalled()
  })
})

describe('loading', () => {
  it('shows a skeleton only', async () => {
    auth.value = { user: null, isLoading: true }
    await open('/admin/contracts', 1024, 'admin-loading')

    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByText('/contracts')).not.toBeInTheDocument()
  })
})
