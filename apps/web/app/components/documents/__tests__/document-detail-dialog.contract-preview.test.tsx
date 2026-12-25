/**
 * What the details show while the PDF of an employee contract loads, after it came and after it
 * failed. The preview pane is the real one; only the HTTP client is mocked.
 */
import { useState } from 'react'
import { act, render, screen } from '@testing-library/react'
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
const another: Document = { ...contract, id: admin.id, ownerId: admin.id }
const upload: Document = { ...contract, id: admin.id, source: 'file' }

const LOADING = { spinner: true, error: false, file: undefined }
const FAILED = { spinner: false, error: true, file: undefined }

/** The requests in the order they were sent, each answered by the test. */
let requests: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = []
const arrives = (n: number) => act(async () => requests[n]?.resolve({ data: new Blob(['%PDF']) }))
const fails = (n: number) => act(async () => requests[n]?.reject(new Error('500')))

/** What a person sees in the preview pane. */
const pane = () => ({
  spinner: screen.queryByText('Завантаження PDF…') !== null,
  error: screen.queryByTestId('document-pdf-preview-error') !== null,
  file: screen.queryByTitle(/^Попередній перегляд: /)?.getAttribute('src'),
})

/** The open details of the contract; the returned functions put another document in, or close them. */
async function openDetails() {
  let setDoc: (doc: Document) => void = () => undefined
  let setOpen: (open: boolean) => void = () => undefined
  function Details() {
    const [doc, changeDoc] = useState(contract)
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
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  await screen.findByTestId('document-pdf-preview')
  return {
    switchTo: (doc: Document) => act(async () => setDoc(doc)),
    toggle: (open: boolean) => act(async () => setOpen(open)),
  }
}

beforeEach(async () => {
  await loadCatalog('uk')
  requests = []
  vi.mocked(api.get).mockImplementation(
    () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
  )
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:contract')
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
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
  expect(pane()).toMatchObject({ error: false, file: 'blob:contract' })
})

it('the contract of another person starts without the error of the first', async () => {
  const { switchTo } = await openDetails()
  await fails(0)
  await switchTo(another)
  expect(pane()).toEqual(LOADING)
  await arrives(1)
  expect(pane()).toMatchObject({ error: false, file: 'blob:contract' })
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
