/**
 * The teams screen on its real routes. The test file mocks `@/lib/axios` with `http` of
 * `team-server`, never of this file, and `@/context/auth` with `viewer`.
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
import { act, render } from '@testing-library/react'
import { I18nTestProvider } from '@/test/i18n'
import { Route as TeamsRoute } from '@/routes/_authenticated/team/route'
import { Route as IndexRoute } from '@/routes/_authenticated/team/index'
import { Route as TeamRoute } from '@/routes/_authenticated/team/$teamId'

export * from './team-server'

export const setWidth = (width: number) =>
  act(async () => {
    ;(
      window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
    ).happyDOM.setViewport({ width })
  })

/** The screen at an address. */
export function renderTeams(at: string) {
  const root = createRootRoute({ component: Outlet })
  const shell = createRoute({ getParentRoute: () => root, id: '_authenticated', component: Outlet })
  const teams = (TeamsRoute as never as { update: (o: unknown) => typeof shell }).update({
    id: '/team',
    path: '/team',
    getParentRoute: () => shell,
  })
  const child = (route: unknown, path: string) =>
    (route as { update: (o: unknown) => typeof shell }).update({
      id: path,
      path,
      getParentRoute: () => teams,
    })
  const elsewhere = createRoute({ getParentRoute: () => shell, path: '/$', component: () => null })
  const router = createRouter({
    routeTree: root.addChildren([
      shell.addChildren([
        teams.addChildren([child(IndexRoute, '/'), child(TeamRoute, '/$teamId')]),
        elsewhere,
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  })
  const client = new QueryClient({
    // As in the app: what is fresh is not asked again.
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  const address = () => router.state.location.href
  return { ...view, client, router, address }
}
