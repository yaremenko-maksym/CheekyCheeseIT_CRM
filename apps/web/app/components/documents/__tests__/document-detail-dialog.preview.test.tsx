/**
 * What the details show while a PDF loads, after it came and after it failed, for an employee
 * contract and for an uploaded file. The preview pane is the real one; only the HTTP client and
 * `fetch` are mocked.
 */
import { useState } from 'react'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Document, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import type { PdfPreviewProps } from '../pdf-preview'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))
/** Every render of the pane, also the ones that are gone before anybody could look. */
const rendered = vi.hoisted(() => ({ files: [] as string[], revoked: [] as string[] }))
vi.mock('../pdf-preview', async (original) => {
  const { PdfPreview } = await original<typeof import('../pdf-preview')>()
  return {
    PdfPreview: (props: PdfPreviewProps) => {
      const state = props.blobUrl && rendered.revoked.includes(props.blobUrl) ? ' (gone)' : ''
      if (props.blobUrl) rendered.files.push(`${props.filename}: ${props.blobUrl}${state}`)
      return <PdfPreview {...props} />
    },
  }
})

import { api } from '@/lib/axios'
import { useDocumentBlob } from '@/hooks/use-document-blob'
import { DocumentDetailDialog } from '../document-detail-dialog'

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
const contract: Document = {
  id: '00000000-0000-0000-0000-000000000003',
  ownerId: '00000000-0000-0000-0000-000000000002',
  projectId: null,
  category: 'CONTRACT',
  name: 'contract.pdf',
  originalName: 'Contract.pdf',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: '00000000-0000-0000-0000-000000000002',
  uploadedByDisplayName: 'Owner',
  deletedAt: null,
  deletedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  source: 'employee_contract',
}
const another: Document = {
  ...contract,
  id: admin.id,
  ownerId: admin.id,
  originalName: 'Another.pdf',
}
const upload: Document = { ...contract, source: 'file', originalName: 'Upload.pdf' }
const otherUpload: Document = { ...upload, id: admin.id, originalName: 'Other upload.pdf' }

const LOADING = { spinner: true, error: false, file: undefined }
const FAILED = { spinner: false, error: true, file: undefined }

/** The requests in the order they were sent, each answered by the test. */
let requests: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = []
async function arrives(n: number, answer: unknown = { data: new Blob(['%PDF']) }) {
  await waitFor(() => expect(requests.length).toBeGreaterThan(n))
  await act(async () => requests[n]?.resolve(answer))
}
async function fails(n: number) {
  await waitFor(() => expect(requests.length).toBeGreaterThan(n))
  await act(async () => requests[n]?.reject(new Error('500')))
}
/** An uploaded file is two requests: its link, then the file behind it. */
const link = (url = 'https://files.test/a') => ({
  data: { url, expiresAt: '2999-01-01T00:00:00.000Z' },
})
const file = () => ({ ok: true, blob: async () => new Blob(['%PDF']) })

/** What a person sees in the preview pane. */
const pane = () => ({
  spinner: screen.queryByText('Завантаження PDF…') !== null,
  error: screen.queryByTestId('document-pdf-preview-error') !== null,
  file: screen.queryByTitle(/^Попередній перегляд: /)?.getAttribute('src'),
})

/** The open details of the contract; the returned functions put another document in, or close them. */
async function openDetails(first = contract) {
  const client = new QueryClient()
  let setDoc: (doc: Document) => void = () => undefined
  let setOpen: (open: boolean) => void = () => undefined
  function Details() {
    const [doc, changeDoc] = useState(first)
    const [open, changeOpen] = useState(true)
    setDoc = changeDoc
    setOpen = changeOpen
    return <DocumentDetailDialog open={open} onOpenChange={changeOpen} doc={doc} viewer={admin} />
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
  await screen.findByTestId('document-pdf-preview')
  return {
    client,
    switchTo: (doc: Document) => act(async () => setDoc(doc)),
    toggle: (open: boolean) => act(async () => setOpen(open)),
  }
}

beforeEach(async () => {
  await loadCatalog('uk')
  requests = []
  rendered.files = []
  rendered.revoked = []
  const request = () =>
    new Promise<never>((resolve, reject) =>
      requests.push({ resolve: resolve as (value: unknown) => void, reject }),
    )
  vi.mocked(api.get).mockImplementation(request)
  vi.stubGlobal('fetch', vi.fn(request))
  let n = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++n}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void rendered.revoked.push(url))
})
afterEach(() => {
  onlineManager.setOnline(true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('a contract that does not load says so, and nothing turns any more', async () => {
  await openDetails()
  expect(pane()).toEqual(LOADING)
  await fails(0)
  expect(pane()).toEqual(FAILED)
})

it('a contract that loads is shown, without an error', async () => {
  await openDetails()
  await arrives(0)
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
})

it('the contract of another person starts without the error of the first', async () => {
  const { switchTo } = await openDetails()
  await fails(0)
  await switchTo(another)
  expect(pane()).toEqual(LOADING)
  await arrives(1)
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
})

it('a contract that fails after the switch does not take the next one off the screen', async () => {
  const { switchTo } = await openDetails()
  await switchTo(another)
  await arrives(1)
  await fails(0)
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
})

it('opened again after an error, the same contract starts clean', async () => {
  const { toggle } = await openDetails()
  await fails(0)
  await toggle(false)
  await toggle(true)
  expect(pane()).toEqual(LOADING)
  expect(requests).toHaveLength(2)
})

it('an uploaded file does not show the error of the contract before it', async () => {
  const { switchTo } = await openDetails()
  await fails(0)
  await switchTo(upload)
  expect(pane()).toMatchObject({ error: false, file: undefined })
})

it('no render shows the contract of one person under the name of another, or a file let go', async () => {
  const { switchTo, toggle } = await openDetails()
  await arrives(0)
  await switchTo(another)
  await arrives(1)
  await toggle(false)
  await toggle(true)
  await arrives(2)
  expect(new Set(rendered.files)).toEqual(
    new Set(['Contract.pdf: blob:1', 'Another.pdf: blob:2', 'Another.pdf: blob:3']),
  )
})

it('the error of an uploaded file is not shown on the next one while its link is on its way', async () => {
  const { switchTo } = await openDetails(upload)
  await arrives(0, link())
  await fails(1)
  expect(pane()).toEqual(FAILED)
  await switchTo(otherUpload)
  expect(pane()).toEqual(LOADING)
})

it('an uploaded file that fails after the switch leaves the next one alone', async () => {
  const { switchTo } = await openDetails(upload)
  await arrives(0, link())
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  await switchTo(otherUpload)
  await fails(1)
  expect(pane()).toEqual(LOADING)
})

it('a new link ends the error of an uploaded file', async () => {
  const { client } = await openDetails(upload)
  await arrives(0, link())
  await fails(1)
  await act(async () =>
    client.setQueryData(['document-url', upload.id], link('https://files.test/b').data),
  )
  await waitFor(() => expect(requests).toHaveLength(3))
  expect(pane()).toEqual(LOADING)
  await arrives(2, file())
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
})

it.each([
  ['the file let go', () => arrives(1, file())],
  ['the error', () => fails(1)],
])('closed and opened again, an uploaded file does not start with %s', async (_what, end) => {
  const { client, toggle } = await openDetails(upload)
  await arrives(0, link())
  await end()
  await toggle(false)
  // The link is not kept for ever: this time it has to be asked for again.
  client.removeQueries({ queryKey: ['document-url'] })
  await toggle(true)
  expect(pane()).toEqual(LOADING)
  expect(rendered.files.filter((shown) => shown.endsWith('(gone)'))).toEqual([])
})

it('an uploaded file opened without a network says so, and loads when the network is back', async () => {
  onlineManager.setOnline(false)
  await openDetails(upload)
  expect(pane()).toEqual(FAILED)
  expect(requests).toHaveLength(0)
  act(() => onlineManager.setOnline(true))
  await arrives(0, link())
  await arrives(1, file())
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
})

it('a contract opened without a network loads when the network is back', async () => {
  await openDetails()
  await fails(0)
  expect(pane()).toEqual(FAILED)
  act(() => void window.dispatchEvent(new Event('online')))
  expect(pane()).toEqual(LOADING)
  await arrives(1)
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
  // A loaded contract is left alone.
  act(() => void window.dispatchEvent(new Event('online')))
  expect(requests).toHaveLength(2)
})

it('a file whose link was known loads when the network is back', async () => {
  await openDetails(upload)
  await arrives(0, link())
  await fails(1)
  expect(pane()).toEqual(FAILED)
  act(() => void window.dispatchEvent(new Event('online')))
  await arrives(2, file())
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
  act(() => void window.dispatchEvent(new Event('online')))
  expect(requests).toHaveLength(3)
})

it('a network that comes back while the file loads does not start it again', async () => {
  await openDetails(upload)
  await arrives(0, link())
  await waitFor(() => expect(requests).toHaveLength(2))
  act(() => void window.dispatchEvent(new Event('online')))
  expect(requests).toHaveLength(2)
  await arrives(1, file())
  expect(pane()).toMatchObject({ error: false, file: 'blob:1' })
})

// The API answers 404 for the file of an archived document.
it.each(['application/pdf', 'image/png'])('an archived %s is not asked for', async (mimeType) => {
  const { switchTo } = await openDetails(upload)
  await fails(0)
  await switchTo({ ...otherUpload, mimeType, deletedAt: '2026-04-01T12:00:00.000Z' })
  expect(screen.getByText('Попередній перегляд недоступний')).toBeInTheDocument()
  expect(requests).toHaveLength(1)
})

it('without a document there is no error', () => {
  const { result } = renderHook(() => useDocumentBlob(null, true, ''), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    ),
  })
  expect(result.current).toMatchObject({ blobUrl: null, isLoading: false, hasError: false })
})
