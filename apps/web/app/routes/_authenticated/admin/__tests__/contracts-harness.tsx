/** The contract template pages with the real router and query client, and a server in memory. */
import { render, screen } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouteComponent,
  RouterProvider,
} from '@tanstack/react-router'
import { vi } from 'vitest'
import type { ContractTemplateRow } from '@crm/shared'
import { installMatchMedia } from '@/components/shell/__tests__/shell-test-utils'
import { I18nTestProvider } from '@/test/i18n'

export const row = (patch: Partial<ContractTemplateRow> = {}): ContractTemplateRow => ({
  id: 'template-3',
  targetRole: 'SENIOR',
  version: 3,
  bodyMarkdown: 'line one\nline two {{employeeName}}\n',
  isActive: true,
  createdAt: '2026-11-12T10:00:00.000Z',
  customVariables: [{ key: 'city', label: 'Місто', defaultValue: 'Київ' }],
  ...patch,
})

/** What the server holds and has been asked; a test replaces `answer` to make a publish fail. */
export const server = {
  current: null as ContractTemplateRow | null,
  posts: [] as Record<string, unknown>[],
  answer: (sent: Record<string, unknown>) => Promise.resolve(accept(sent)),
}

export function accept(sent: Record<string, unknown>): ContractTemplateRow {
  const version = (server.current?.version ?? 0) + 1
  server.current = row({
    id: `template-${version}`,
    version,
    bodyMarkdown: sent.bodyMarkdown as string,
    customVariables: sent.customVariables as ContractTemplateRow['customVariables'],
  })
  return server.current
}

export const refused = (status: number, data?: unknown) =>
  Object.assign(new Error('refused'), { isAxiosError: true, response: { status, data } })
export const noAnswer = () =>
  Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' })

/** The browser's flag and TanStack Query's own one. */
export function setOnline(online: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
  onlineManager.setOnline(online)
}

export const api = {
  get: vi.fn(),
  post: vi.fn(),
}

export function resetServer(): void {
  server.current = row()
  server.posts = []
  server.answer = (sent) => Promise.resolve(accept(sent))
  api.get.mockReset().mockImplementation((url: string) => {
    if (url === '/contracts/templates/current/SENIOR')
      return Promise.resolve({ data: server.current })
    return Promise.reject(new Error(`unexpected GET ${url}`))
  })
  api.post.mockReset().mockImplementation(async (url: string, body: Record<string, unknown>) => {
    if (url === '/contracts/templates/preview-pdf') return { data: new Blob(['%PDF-1.4']) }
    if (url !== '/contracts/templates') throw new Error(`unexpected POST ${url}`)
    server.posts.push(body)
    return { data: await server.answer(body) }
  })
}

/** Admin routes by path, opened one after another; the last one is on the screen. */
export async function renderRoutes(
  entries: string[],
  width: number,
  routes: Record<string, RouteComponent>,
  layout: RouteComponent = Outlet,
) {
  installMatchMedia(width)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  const root = createRootRoute({ component: layout })
  const router = createRouter({
    routeTree: root.addChildren(
      Object.entries(routes).map(([path, component]) =>
        createRoute({ getParentRoute: () => root, path, component }),
      ),
    ),
    history: createMemoryHistory({ initialEntries: entries }),
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { client, router }
}

export const renderAt = (
  path: string,
  width: number,
  pages: { list: RouteComponent; editor: RouteComponent; layout?: RouteComponent },
) =>
  renderRoutes(
    ['/admin/contracts', path],
    width,
    {
      '/admin/contracts': pages.list,
      '/admin/contracts/$role': pages.editor,
      '/admin/company': () => <p>company page</p>,
    },
    pages.layout,
  )

export const publishButton = () => screen.getByTestId('confirm-publish-button')
