import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { useState } from 'react'
import { vi } from 'vitest'
import type { Document, DocumentCategory, SessionUser } from '@crm/shared'
import type { DeviceClass } from '@/hooks/use-device-class'
import { I18nTestProvider } from '@/test/i18n'
import type { DocumentsSearch } from '../types'

/**
 * Shared by the page specs. Each spec mocks `@/lib/axios`, `@/hooks/use-device-class` and the
 * router with the objects below, and renders the real page over them.
 */
export const screenState: { device: DeviceClass; wide: boolean } = {
  device: 'desktop',
  wide: false,
}

type Handler = (config?: { params?: Record<string, string> }) => unknown
export const server: { get: Record<string, Handler> } = { get: {} }

export const api = {
  get: vi.fn(async (url: string, config?: { params?: Record<string, string> }) => {
    const handler = server.get[url]
    if (!handler) throw new Error(`Unexpected GET ${url}`)
    return { data: await handler(config) }
  }),
  post: vi.fn<(url: string, body?: unknown, config?: unknown) => Promise<{ data: unknown }>>(),
  delete: vi.fn<(url: string) => Promise<{ data: unknown }>>(),
}

/** GET requests of one path, as their params. */
export function requests(path: string): Array<Record<string, string>> {
  return api.get.mock.calls
    .filter(([url]) => url === path)
    .map(([, config]) => config?.params ?? {})
}

export function viewer(role: SessionUser['role']): SessionUser {
  return {
    id: 'viewer',
    email: 'viewer@example.com',
    displayName: 'Олексій Коваленко',
    role,
    avatarUrl: null,
    seniorSharePercent: 0,
    locale: 'uk',
  }
}

export function doc(
  id: string,
  category: DocumentCategory,
  name: string,
  extra: Partial<Document> = {},
): Document {
  return {
    id,
    ownerId: 'viewer',
    projectId: null,
    category,
    name,
    originalName: name,
    thumbnailS3Key: null,
    sizeBytes: 2048,
    mimeType: 'application/pdf',
    uploadedBy: 'viewer',
    uploadedByDisplayName: 'Олексій Коваленко',
    deletedAt: null,
    deletedBy: null,
    createdAt: `${new Date().getFullYear()}-01-17T10:00:00.000Z`,
    invoiceTransactionId: null,
    ...extra,
  }
}

type PageComponent = (props: {
  viewer: SessionUser
  search: DocumentsSearch
  onSearchChange: (patch: Partial<DocumentsSearch>) => void
}) => React.ReactNode

export function renderPage(
  Page: PageComponent,
  role: SessionUser['role'],
  search: DocumentsSearch = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const seen = {
    search,
    changes: 0,
    /** A link that somebody follows while the page is open. */
    go: (_patch: Partial<DocumentsSearch>) => {},
  }
  // The search params of the route, held here the way the router holds them.
  function Host() {
    const [current, setCurrent] = useState(search)
    seen.search = current
    seen.go = (patch) => setCurrent((prev) => ({ ...prev, ...patch }))
    return (
      <Page
        viewer={viewer(role)}
        search={current}
        onSearchChange={(patch) => {
          seen.changes += 1
          setCurrent((prev) => ({ ...prev, ...patch }))
        }}
      />
    )
  }
  const tree = () => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <Host />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(tree())
  return { ...view, client, seen, refresh: () => view.rerender(tree()) }
}
