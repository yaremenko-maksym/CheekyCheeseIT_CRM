/**
 * Archived documents opened from the documents page. The invoice dialog marks an archived invoice, asks
 * for no preview (the API answers 404) and lets an administrator restore it. The preview offers the
 * permanent delete by what the list last said.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Document, InvoiceDto } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import { api, doc, renderPage, requests, screenState, server } from './page-harness'

vi.mock('@/lib/axios', async () => ({ api: (await import('./page-harness')).api }))
vi.mock('@/hooks/use-device-class', async () => {
  const { screenState: state } = await import('./page-harness')
  return { useDeviceClass: () => state.device, useMediaQuery: () => state.wide }
})
vi.mock('@tanstack/react-router', () => ({
  useBlocker: () => ({ status: 'idle' }),
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/x">{children}</a>,
}))

import { DocumentsPage } from '../DocumentsPage'

const DOC_ID = '00000000-0000-4000-8000-000000000003'
const TX_ID = '00000000-0000-4000-8000-000000000004'
const OTHER_TX_ID = '00000000-0000-4000-8000-000000000005'
const ARCHIVED_FILE = 'Документ в архіві. Файл можна переглянути після відновлення'

const archived = doc(DOC_ID, 'INVOICE', 'Invoice.pdf', {
  invoiceTransactionId: TX_ID,
  deletedAt: '2026-01-02T00:00:00.000Z',
})
const receipt = doc(DOC_ID, 'RECEIPT', 'Invoice.pdf', { deletedAt: archived.deletedAt })
const invoice: InvoiceDto = {
  transactionId: TX_ID,
  documentId: DOC_ID,
  pdfAvailable: true,
  status: 'PENDING',
  type: 'SALARY',
  amount: '1500.00',
  currency: 'USDT',
  counterpartyId: 'owner',
  counterpartyName: 'Owner',
  projectName: null,
  salaryMonth: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  signatures: [],
}

const previews = () => requests(`/documents/${DOC_ID}/preview`)
const refusal = (statusCode: number, code: string) =>
  Object.assign(new Error(String(statusCode)), {
    response: { status: statusCode, data: { statusCode, code, message: 'refused' } },
  })
let isRestored = false
let list: Document[] = []

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  screenState.device = 'desktop'
  isRestored = false
  list = [archived]
  api.post.mockImplementation(async () => {
    isRestored = true
    return { data: { ...archived, deletedAt: null } }
  })
  server.get = {
    '/users': () => [],
    '/documents': () => list,
    [`/invoices/${TX_ID}`]: () => invoice,
    [`/invoices/${OTHER_TX_ID}`]: () => ({
      ...invoice,
      transactionId: OTHER_TX_ID,
      documentId: null,
    }),
    [`/documents/${DOC_ID}/preview`]: () => {
      if (isRestored)
        return { url: 'about:blank', expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() }
      throw refusal(404, 'DOCUMENT_NOT_FOUND')
    },
  }
})

const openRow = async () =>
  fireEvent.click(await screen.findByRole('button', { name: 'Invoice.pdf' }))
async function openFromArchive() {
  const page = renderPage(DocumentsPage, 'ADMIN')
  fireEvent.click(await screen.findByRole('button', { name: 'Архів' }))
  await openRow()
  return page
}

const closeDialog = async () => {
  const [close] = within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Закрити' })
  fireEvent.click(close!)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}

async function expectRestoreShowsTheFile() {
  await act(async () => fireEvent.click(screen.getByTestId('invoice-detail-restore')))
  expect(await screen.findByTitle('PDF рахунку')).toBeInTheDocument()
  expect(api.post).toHaveBeenCalledWith(`/documents/${DOC_ID}/restore`)
  expect(screen.queryByTestId('invoice-detail-archived')).not.toBeInTheDocument()
  expect(screen.queryByTestId('invoice-detail-restore')).not.toBeInTheDocument()
}

it('from the list: marked as archived, no request for the preview, and restored', async () => {
  await openFromArchive()
  expect(await screen.findByTestId('invoice-pdf-archived')).toHaveTextContent(ARCHIVED_FILE)
  expect(screen.getByTestId('invoice-detail-archived')).toHaveTextContent('В архіві')
  expect(previews()).toHaveLength(0)
  await expectRestoreShowsTheFile()
})

it('an invoice that is not archived has no mark and asks for its preview', async () => {
  list = [{ ...archived, deletedAt: null }]
  isRestored = true
  renderPage(DocumentsPage, 'ADMIN')
  await openRow()
  expect(await screen.findByTitle('PDF рахунку')).toBeInTheDocument()
  expect(screen.queryByTestId('invoice-detail-archived')).not.toBeInTheDocument()
})

it('from a link: the refused preview tells the same, and it is restored', async () => {
  renderPage(DocumentsPage, 'ADMIN', { openTx: TX_ID })
  await waitFor(() => expect(screen.getByTestId('invoice-pdf-archived')).toBeVisible(), {
    timeout: 4000,
  })
  expect(screen.getByTestId('invoice-detail-archived')).toBeInTheDocument()
  await expectRestoreShowsTheFile()
})

it('only an administrator is offered the restore', async () => {
  renderPage(DocumentsPage, 'SENIOR', { openTx: TX_ID })
  await screen.findByTestId('invoice-pdf-archived', undefined, { timeout: 4000 })
  expect(screen.queryByTestId('invoice-detail-restore')).not.toBeInTheDocument()
})

it('the buttons of the invoice dialog are 44 px below 1024 px, the footer sets it', async () => {
  await openFromArchive()
  const footer = await screen.findByTestId('invoice-detail-footer')
  expect(footer).toHaveClass('max-lg:[&>button]:min-h-11')
  expect(footer).toContainElement(screen.getByTestId('invoice-detail-restore'))
})

it('closed, restored elsewhere and opened again by a link: the file is there', async () => {
  const { seen } = await openFromArchive()
  await screen.findByTestId('invoice-pdf-archived')
  await closeDialog()
  // The dialog that closes keeps its mark, so it asks for nothing on its way out.
  expect(previews()).toHaveLength(0)
  isRestored = true
  act(() => seen.go({ openTx: TX_ID }))
  expect(await screen.findByTitle('PDF рахунку')).toBeInTheDocument()
  expect(screen.queryByTestId('invoice-detail-archived')).not.toBeInTheDocument()
})

it('closed and opened again from the list: the mark is there, and still no request', async () => {
  await openFromArchive()
  await screen.findByTestId('invoice-pdf-archived')
  await closeDialog()
  await openRow()
  expect(await screen.findByTestId('invoice-detail-archived')).toBeInTheDocument()
  expect(previews()).toHaveLength(0)
})

it('left for another invoice, restored elsewhere and opened again by a link: the file is there', async () => {
  const { seen } = await openFromArchive()
  await screen.findByTestId('invoice-pdf-archived')
  act(() => seen.go({ openTx: OTHER_TX_ID }))
  await waitFor(() => expect(screen.queryByTestId('invoice-pdf-archived')).not.toBeInTheDocument())
  isRestored = true
  act(() => seen.go({ openTx: TX_ID }))
  expect(await screen.findByTitle('PDF рахунку')).toBeInTheDocument()
})

it('refused permanent delete: the preview follows the reloaded list, also when the document is free again', async () => {
  list = [receipt]
  api.delete.mockImplementation(async () => {
    list = [{ ...receipt, heldByTransaction: true }]
    throw refusal(409, 'DOCUMENT_OWNED_BY_TRANSACTION')
  })
  const { client } = await openFromArchive()
  fireEvent.click(await screen.findByTestId('document-detail-hard-delete'))
  const question = await screen.findByRole('alertdialog')
  fireEvent.click(within(question).getByRole('button', { name: 'Видалити назавжди' }))
  await waitFor(() => expect(requests('/documents')).toHaveLength(3))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  await openRow()
  expect(await screen.findByTestId('document-detail-restore')).toBeInTheDocument()
  expect(screen.queryByTestId('document-detail-hard-delete')).not.toBeInTheDocument()

  list = [receipt]
  await act(() => client.invalidateQueries({ queryKey: ['documents'] }))
  expect(await screen.findByTestId('document-detail-hard-delete')).toBeInTheDocument()
})

it('restore and permanent delete are 44 px below 1024 px, in the menu and in the preview', async () => {
  list = [receipt]
  renderPage(DocumentsPage, 'ADMIN')
  fireEvent.click(await screen.findByRole('button', { name: 'Архів' }))
  await userEvent
    .setup({ pointerEventsCheck: 0 })
    .click(await screen.findByRole('button', { name: 'Дії: Invoice.pdf' }))
  for (const id of ['document-row-restore', 'document-row-hard-delete'])
    expect(await screen.findByTestId(id)).toHaveClass('max-lg:min-h-11')
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  await openRow()
  for (const id of ['document-detail-restore', 'document-detail-hard-delete'])
    expect(await screen.findByTestId(id)).toHaveClass('h-11', 'lg:pointer-fine:h-9')
})
