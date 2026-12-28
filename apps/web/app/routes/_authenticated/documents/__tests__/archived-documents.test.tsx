/**
 * Archived documents opened from the documents page. The invoice dialog marks an archived invoice, asks
 * for no preview (the API answers 404) and lets an administrator restore it. The details offer the
 * permanent delete by what the list last said.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ComponentType, ReactNode } from 'react'
import type { Document, InvoiceDto, SessionUser } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const url = vi.hoisted(() => ({ search: {} as Record<string, unknown> }))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useSearch: () => url.search,
    useNavigate: () => vi.fn(),
  }),
}))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: vi.fn() }))
vi.mock('@/hooks/use-role-guard', () => ({ useRoleGuard: vi.fn() }))
vi.mock('../components/DocumentsHeader', () => ({ DocumentsHeader: () => null }))
vi.mock('../components/DocumentsToolbar', () => ({ DocumentsToolbar: () => null }))
vi.mock('../components/DocumentsListSection', () => ({
  DocumentsListSection: function List({ onOpen }: { onOpen: (doc: Document) => void }) {
    const { data = [] } = useDocuments({ includeDeleted: true })
    return data.map((doc) => (
      <button key={doc.id} onClick={() => onOpen(doc)}>
        {doc.heldByTransaction ? 'open held' : 'open'}
      </button>
    ))
  },
}))

import { api } from '@/lib/axios'
import { useAuth } from '@/context/auth'
import { useDocuments } from '@/hooks/use-documents'
import { Route } from '../../documents'

const OWNER_ID = '00000000-0000-4000-8000-000000000002'
const TX_ID = '00000000-0000-4000-8000-000000000004'
const OTHER_TX_ID = '00000000-0000-4000-8000-000000000005'
const ARCHIVED_FILE = 'Документ в архіві. Файл можна переглянути після відновлення'

const archived: Document = {
  id: '00000000-0000-4000-8000-000000000003',
  ownerId: OWNER_ID,
  projectId: null,
  category: 'INVOICE',
  name: 'invoice.pdf',
  originalName: 'Invoice.pdf',
  thumbnailS3Key: null,
  sizeBytes: 1024,
  mimeType: 'application/pdf',
  uploadedBy: OWNER_ID,
  uploadedByDisplayName: 'Owner',
  invoiceTransactionId: TX_ID,
  deletedAt: '2026-01-02T00:00:00.000Z',
  deletedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}
const invoice: InvoiceDto = {
  transactionId: TX_ID,
  documentId: archived.id,
  pdfAvailable: true,
  status: 'PENDING',
  type: 'SALARY',
  amount: '1500.00',
  currency: 'USDT',
  counterpartyId: OWNER_ID,
  counterpartyName: 'Owner',
  projectName: null,
  salaryMonth: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  signatures: [],
}
const viewer = (role: SessionUser['role']) => ({ id: 'viewer', displayName: 'Viewer', role })

const get = vi.mocked(api.get)
const previews = () => get.mock.calls.filter(([path]) => path.endsWith('/preview'))
let isRestored = false
let list: Document[] = []

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  url.search = {}
  isRestored = false
  list = [archived]
  vi.mocked(useAuth).mockReturnValue({ user: viewer('ADMIN') } as never)
  vi.mocked(api.post).mockImplementation(async () => {
    isRestored = true
    return { data: { ...archived, deletedAt: null } }
  })
  get.mockImplementation(async (path) => {
    if (path === `/invoices/${TX_ID}`) return { data: invoice }
    if (path === `/invoices/${OTHER_TX_ID}`)
      return { data: { ...invoice, transactionId: OTHER_TX_ID, documentId: null } }
    if (path === '/documents') return { data: list }
    if (!path.endsWith('/preview')) return { data: [] }
    if (isRestored)
      return {
        data: { url: 'about:blank', expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() },
      }
    throw Object.assign(new Error('404'), {
      response: {
        data: { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' },
      },
    })
  })
})

function openPage() {
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  const client = new QueryClient()
  const page = () => (
    <I18nTestProvider>
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>
    </I18nTestProvider>
  )
  const view = render(page())
  const followLink = (openTx = TX_ID) => {
    url.search = { openTx }
    // The mocked router does not tell the page: a new viewer object makes it read the URL again.
    vi.mocked(useAuth).mockReturnValue({ user: viewer('ADMIN') } as never)
    view.rerender(page())
  }
  return { client, followLink }
}

const closeDialog = async () => {
  fireEvent.click(screen.getByText('Закрити'))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}

async function restoreAndSeeTheFile() {
  await act(async () => fireEvent.click(screen.getByTestId('invoice-detail-restore')))
  expect(await screen.findByTitle('PDF рахунку')).toBeInTheDocument()
  expect(api.post).toHaveBeenCalledWith(`/documents/${archived.id}/restore`)
  expect(screen.queryByTestId('invoice-detail-archived')).not.toBeInTheDocument()
  expect(screen.queryByTestId('invoice-detail-restore')).not.toBeInTheDocument()
}

it('from the list: marked as archived, no request for the preview, and restored', async () => {
  openPage()
  fireEvent.click(await screen.findByText('open'))
  expect(await screen.findByTestId('invoice-pdf-archived')).toHaveTextContent(ARCHIVED_FILE)
  expect(screen.getByTestId('invoice-detail-archived')).toHaveTextContent('В архіві')
  expect(previews()).toHaveLength(0)
  await restoreAndSeeTheFile()
})

it('from a link: the refused preview tells the same, and it is restored', async () => {
  url.search = { openTx: TX_ID }
  openPage()
  await waitFor(() => expect(screen.getByTestId('invoice-pdf-archived')).toBeVisible(), {
    timeout: 4000,
  })
  expect(screen.getByTestId('invoice-detail-archived')).toBeInTheDocument()
  await restoreAndSeeTheFile()
})

it('only an administrator is offered the restore', async () => {
  vi.mocked(useAuth).mockReturnValue({ user: viewer('SENIOR') } as never)
  openPage()
  fireEvent.click(await screen.findByText('open'))
  await screen.findByTestId('invoice-pdf-archived')
  expect(screen.queryByTestId('invoice-detail-restore')).not.toBeInTheDocument()
})

it('the buttons of the invoice dialog are 44 px below 1024 px, the footer sets it', async () => {
  openPage()
  fireEvent.click(await screen.findByText('open'))
  const footer = await screen.findByTestId('invoice-detail-footer')
  expect(footer).toHaveClass('max-lg:[&>button]:min-h-11')
  expect(footer).toContainElement(screen.getByTestId('invoice-detail-restore'))
})

it('closed, restored elsewhere and opened again by a link: the file is there', async () => {
  const { followLink } = openPage()
  fireEvent.click(await screen.findByText('open'))
  await screen.findByTestId('invoice-pdf-archived')
  await closeDialog()
  isRestored = true
  followLink()
  expect(await screen.findByTitle('PDF рахунку')).toBeInTheDocument()
  expect(screen.queryByTestId('invoice-detail-archived')).not.toBeInTheDocument()
})

it('left for another invoice, restored elsewhere and opened again by a link: the file is there', async () => {
  const { followLink } = openPage()
  fireEvent.click(await screen.findByText('open'))
  await screen.findByTestId('invoice-pdf-archived')
  followLink(OTHER_TX_ID)
  await waitFor(() => expect(screen.queryByTestId('invoice-pdf-archived')).not.toBeInTheDocument())
  isRestored = true
  followLink()
  expect(await screen.findByTitle('PDF рахунку')).toBeInTheDocument()
})

it('the link that the list writes itself keeps the archived mark', async () => {
  const { followLink } = openPage()
  fireEvent.click(await screen.findByText('open'))
  await screen.findByTestId('invoice-pdf-archived')
  followLink()
  await act(async () => undefined)
  expect(screen.getByTestId('invoice-detail-archived')).toBeInTheDocument()
  expect(previews()).toHaveLength(0)
})

it('refused permanent delete: the details follow the reloaded list, also when the document is free again', async () => {
  const receipt: Document = { ...archived, category: 'RECEIPT', invoiceTransactionId: null }
  list = [receipt]
  const { client } = openPage()
  fireEvent.click(await screen.findByText('open'))
  vi.mocked(api.delete).mockImplementation(async () => {
    list = [{ ...receipt, heldByTransaction: true }]
    throw Object.assign(new Error('409'), {
      response: {
        data: { statusCode: 409, code: 'DOCUMENT_OWNED_BY_TRANSACTION', message: 'refused' },
      },
    })
  })
  fireEvent.click(await screen.findByTestId('document-detail-hard-delete'))
  fireEvent.click(within(screen.getByRole('alertdialog')).getByText('Видалити назавжди'))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  fireEvent.click(await screen.findByText('open held'))
  expect(await screen.findByTestId('document-detail-restore')).toBeInTheDocument()
  expect(screen.queryByTestId('document-detail-hard-delete')).not.toBeInTheDocument()
  await closeDialog()

  list = [receipt]
  await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
  fireEvent.click(await screen.findByText('open'))
  expect(await screen.findByTestId('document-detail-hard-delete')).toBeInTheDocument()
})
