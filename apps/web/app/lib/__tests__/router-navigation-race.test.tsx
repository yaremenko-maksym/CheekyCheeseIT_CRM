import { render, screen, waitFor } from '@testing-library/react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { afterEach, expect, it, vi } from 'vitest'

// Two crashes of react-router 1.170.15 that the pinned pair must not bring back
// (TanStack/router #7759 and #7753). The preload options are the ones of `app/router.tsx`.

function setup() {
  const root = createRootRoute()
  let openGate = () => {}
  const gate = new Promise<void>((resolve) => (openGate = resolve))
  const loadSlow = vi.fn(() => gate)
  const page = <P extends string>(path: P, loader = () => Promise.resolve()) =>
    createRoute({ getParentRoute: () => root, path, loader, component: () => <p>page {path}</p> })
  const broken = createRoute({
    getParentRoute: () => root,
    path: '/documents',
    component: () => {
      throw undefined
    },
  })
  const router = createRouter({
    routeTree: root.addChildren([page('/'), page('/projects', loadSlow), page('/finance'), broken]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    defaultErrorComponent: () => <p>error screen</p>,
  })
  render(<RouterProvider router={router as never} />)
  return { router, loadSlow, openGate }
}

afterEach(() => vi.restoreAllMocks())

it('hover a page, open it, open another one before the first has loaded: no error', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { router, loadSlow, openGate } = setup()
  await screen.findByText('page /')

  const hover = router.preloadRoute({ to: '/projects' })
  await waitFor(() => expect(loadSlow).toHaveBeenCalled())
  const first = router.navigate({ to: '/projects' })
  await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  const second = router.navigate({ to: '/finance' })
  await screen.findByText('page /finance')
  openGate()
  await Promise.all([hover, first, second])

  expect(screen.getByText('page /finance')).toBeInTheDocument()
  // React's act() warnings are strings; the crash is logged as an Error.
  expect(consoleError.mock.calls.flat().filter((arg) => arg instanceof Error)).toEqual([])
})

it('a page that throws undefined shows the error screen, not an empty app', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { router } = setup()
  await screen.findByText('page /')

  await router.navigate({ to: '/documents' })

  expect(await screen.findByText('error screen')).toBeInTheDocument()
})
