import type { ReactNode } from 'react'
import type { StaticDataRouteOption } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from '@tanstack/react-router'
import type { SessionUser } from '@crm/shared'
import { I18nTestProvider } from '@/test/i18n'
import { TooltipProvider } from '@/components/ui/tooltip'

export const testUser: SessionUser = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'admin@cc.com',
  displayName: 'Віктор Кравець',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  locale: 'uk',
}

// Controllable window.matchMedia: understands `(min-width: Nrem)` only; everything else is false.
const listeners = new Set<() => void>()
let viewport = 375

export function installMatchMedia(width: number): void {
  viewport = width
  window.matchMedia = ((query: string) => {
    const m = /^\(min-width: (\d+)rem\)$/.exec(query)
    return {
      get matches() {
        return m !== null && viewport >= Number(m[1]) * 16
      },
      media: query,
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }
  }) as unknown as typeof window.matchMedia
}

export function setViewport(width: number): void {
  viewport = width
  for (const cb of [...listeners]) cb()
}

/**
 * Renders `ui` as the root layout around a route tree. `paths` become child routes rendering
 * `page(path)`; `/$id` style paths become routes with a param.
 */
export function renderInRouter(
  ui: (outlet: ReactNode) => ReactNode,
  opts: {
    paths: string[]
    page?: (path: string) => ReactNode
    entries: string[]
    index?: number
    /** Runs before a route loads; a slow one keeps the router navigation pending. */
    beforeLoad?: (path: string) => Promise<void> | void
    /** Route `staticData` per path (for example the shell's `fullWidth` opt-out). */
    staticData?: (path: string) => StaticDataRouteOption
  },
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: () => (
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <TooltipProvider>{ui(<Outlet />)}</TooltipProvider>
        </QueryClientProvider>
      </I18nTestProvider>
    ),
  })
  const children = opts.paths.map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      beforeLoad: () => opts.beforeLoad?.(path),
      staticData: opts.staticData?.(path) ?? {},
      component: () => <>{opts.page ? opts.page(path) : <p>{path}</p>}</>,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({
      initialEntries: opts.entries,
      initialIndex: opts.index ?? opts.entries.length - 1,
    }),
  })
  return { router, ...render(<RouterProvider router={router} />) }
}
