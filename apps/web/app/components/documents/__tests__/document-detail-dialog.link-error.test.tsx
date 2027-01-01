/**
 * The PDF preview of the details when the request for the LINK of the file fails, with the real
 * preview pane and a mocked HTTP client.
 */
import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/axios'
import { documentUrlQueryKey } from '@/hooks/use-documents'
import { DocumentDetailDialog } from '../document-detail-dialog'

const FAILED = 'Не вдалося завантажити PDF — перевірте з’єднання або спробуйте пізніше'
const LINK = { data: { url: 'https://files.test/act', expiresAt: '' } }

const admin: SessionUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'admin@example.com',
  displayName: 'Admin',
  role: 'ADMIN',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const first: Document = {
  id: '00000000-0000-0000-0000-000000000003',
  ownerId: admin.id,
  projectId: null,
  category: 'SCAN',
  name: 'act.pdf',
  originalName: 'Act.pdf',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: admin.id,
  uploadedByDisplayName: 'Admin',
  deletedAt: null,
  deletedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}
const second: Document = { ...first, id: '00000000-0000-0000-0000-000000000004' }

const get = vi.mocked(api.get)

beforeEach(async () => {
  await loadCatalog('uk')
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:act')
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('file')))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function openDetails() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })
  let showDoc: (doc: Document) => void = () => undefined
  function Details() {
    const [doc, setDoc] = useState(first)
    showDoc = setDoc
    return <DocumentDetailDialog open onOpenChange={() => undefined} doc={doc} viewer={admin} />
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Details }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  await screen.findByTestId('document-detail-download')
  return { client, switchTo: (doc: Document) => act(async () => showDoc(doc)) }
}

it('says that the PDF did not load, and no longer for another document', async () => {
  get.mockImplementation((url: string) =>
    url.includes(first.id) ? Promise.reject(new Error('500')) : new Promise(() => undefined),
  )
  const { switchTo } = await openDetails()
  expect(await screen.findByText(FAILED)).toBeInTheDocument()

  await switchTo(second)
  expect(screen.queryByText(FAILED)).not.toBeInTheDocument()
})

it('a PDF that is on the screen stays there when its link is asked for again and fails', async () => {
  get.mockResolvedValue(LINK)
  const { client } = await openDetails()
  const frame = await screen.findByTitle('Попередній перегляд: Act.pdf')

  get.mockRejectedValue(new Error('500'))
  const queryKey = documentUrlQueryKey(first.id)
  await act(() => client.invalidateQueries({ queryKey }))
  await waitFor(() => expect(client.getQueryState(queryKey)?.status).toBe('error'))
  expect(frame).toBeInTheDocument()
  expect(screen.queryByText(FAILED)).not.toBeInTheDocument()
})
