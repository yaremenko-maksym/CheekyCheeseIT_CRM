/**
 * DocumentRow — statusBadge + list skeleton tests (PR-2, Task 4).
 *
 * Covers:
 *   1. RESUME row: no statusBadge rendered
 *   2. Invoice row with statusBadge {kind:'invoice', state:'signed'}: renders DocumentStatusBadge
 *   3. Receipt row with statusBadge {kind:'receipt', state:'pending'}: renders DocumentStatusBadge
 *   4. Contract virtual entry with statusBadge {kind:'contract', state:'draft'}: renders badge
 *   5. Back-compat: invoicePendingSignature=true, no statusBadge → amber badge still renders
 *   6. DocumentList view='list' loading → row-shaped skeleton (data-testid documents-list-skeleton)
 *   7. DocumentList view='grid' loading → grid-shaped skeleton (no documents-list-skeleton)
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Document, SessionUser } from '@crm/shared'
// task-i18n-stage3a (Task 2) — `DocumentRow` now calls `useLocale()`
// (`formatBytes(bytes, locale)`), which needs an `I18nProvider` in the tree
// or `useLingui()` throws before render even reaches this test's assertions.
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeEach(async () => {
  await loadCatalog('uk')
})

vi.mock('@/hooks/use-documents', () => ({
  useDocumentDownloadUrl: () => ({
    data: null,
    isFetching: false,
    refetch: vi.fn().mockResolvedValue({ data: null }),
  }),
  useDeleteDocument: () => ({ mutate: vi.fn(), isPending: false }),
  useRestoreDocument: () => ({ mutate: vi.fn(), isPending: false }),
  useHardDeleteDocument: () => ({ mutate: vi.fn(), isPending: false }),
}))

import { DocumentRow } from '../document-row'
import { DocumentList } from '../document-list'

const VIEWER_ID = '00000000-0000-0000-0000-000000000001'
const OWNER_ID = '00000000-0000-0000-0000-000000000002'
const DOC_ID = '00000000-0000-0000-0000-000000000003'

const viewer: SessionUser = {
  id: VIEWER_ID,
  email: 'viewer@example.com',
  displayName: 'Viewer',
  role: 'SENIOR',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

function baseDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: DOC_ID,
    ownerId: OWNER_ID,
    projectId: null,
    category: 'RESUME',
    name: 'cv.pdf',
    originalName: 'CV.pdf',
    // s3Key removed from public DTO (s3/documents hygiene)
    thumbnailS3Key: null,
    sizeBytes: 1024,
    mimeType: 'application/pdf',
    uploadedBy: OWNER_ID,
    uploadedByDisplayName: 'Owner',
    deletedAt: null,
    deletedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function renderRow(doc: Document, rowViewer: SessionUser = viewer) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: () => <DocumentRow doc={doc} viewer={rowViewer} />,
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

// ---------------------------------------------------------------------------
// Row badge tests
// ---------------------------------------------------------------------------

describe('DocumentRow — phone layout', () => {
  // jsdom has no layout, so the classes are the contract here.
  it('gives the title the first line and wraps badges and actions below it, under sm only', async () => {
    renderRow(baseDoc({ name: 'a-long-file-name.pdf' }))
    const row = await screen.findByTestId('document-row')
    const title = screen.getByTestId('document-row-title')
    expect(row).toHaveClass('flex', 'max-sm:flex-wrap')
    // eslint-disable-next-line testing-library/no-node-access -- the text column has no role or testid
    expect(title.parentElement).toHaveClass('min-w-0', 'flex-1', 'max-sm:basis-[calc(100%-3rem)]')
    // eslint-disable-next-line testing-library/no-node-access -- nor does the actions group
    expect(screen.getByTestId('document-row-download').parentElement).toHaveClass(
      'shrink-0',
      'max-sm:ml-auto',
    )
    expect(title).toHaveAttribute('title', title.textContent)
  })
})

describe('DocumentRow — statusBadge (PR-2)', () => {
  it('1. RESUME row: no status badge rendered', async () => {
    renderRow(baseDoc())
    await screen.findByTestId('document-row')
    expect(screen.queryByTestId('document-status-badge')).toBeNull()
    expect(screen.queryByTestId('document-row-pending-signature')).toBeNull()
  })

  it('2. INVOICE row with statusBadge invoice/signed → renders DocumentStatusBadge', async () => {
    renderRow(
      baseDoc({
        category: 'INVOICE',
        name: 'invoice-12345678.pdf',
        statusBadge: { kind: 'invoice', state: 'signed' },
      }),
    )
    const badge = await screen.findByTestId('document-status-badge')
    expect(badge).toBeInTheDocument()
    expect(badge).toHaveTextContent('Підписано')
    expect(badge).toHaveAttribute('data-badge-kind', 'invoice')
    expect(badge).toHaveAttribute('data-badge-state', 'signed')
  })

  it('3. RECEIPT row with statusBadge receipt/pending → renders DocumentStatusBadge', async () => {
    renderRow(
      baseDoc({
        category: 'RECEIPT',
        statusBadge: { kind: 'receipt', state: 'pending' },
      }),
    )
    const badge = await screen.findByTestId('document-status-badge')
    expect(badge).toHaveTextContent('Очікує валідації')
    expect(badge).toHaveAttribute('data-badge-kind', 'receipt')
  })

  it('4. Contract virtual entry with contract/draft badge → renders DocumentStatusBadge', async () => {
    renderRow(
      baseDoc({
        category: 'CONTRACT',
        source: 'employee_contract',
        statusBadge: { kind: 'contract', state: 'draft' },
      }),
    )
    const badge = await screen.findByTestId('document-status-badge')
    expect(badge).toHaveTextContent('Чернетка')
    expect(badge).toHaveAttribute('data-badge-kind', 'contract')
  })

  it('5. Back-compat: invoicePendingSignature=true, no statusBadge → amber badge rendered', async () => {
    renderRow(
      baseDoc({
        category: 'INVOICE',
        name: 'invoice-12345678.pdf',
        invoicePendingSignature: true,
        // statusBadge intentionally omitted (pre-PR-2 API)
      }),
    )
    const badge = await screen.findByTestId('document-row-pending-signature')
    expect(badge).toBeInTheDocument()
    expect(badge).toHaveTextContent('Очікує підпису')
    // DocumentStatusBadge should NOT render (only the fallback badge)
    expect(screen.queryByTestId('document-status-badge')).toBeNull()
  })
})

// task-i18n-stage3a (Task 2) — mutation-gate gap-fill: `sizeBytes > 0 ?
// formatBytes(...) : '—'` had no test on either branch.
describe('DocumentRow — size cell', () => {
  it('sizeBytes > 0 renders the locale-formatted size', async () => {
    renderRow(baseDoc({ sizeBytes: 1024 }))
    const row = await screen.findByTestId('document-row')
    expect(row).toHaveTextContent('1,0 КБ')
  })

  it('sizeBytes === 0 renders the placeholder dash, not "0 Б"', async () => {
    renderRow(baseDoc({ sizeBytes: 0 }))
    const row = await screen.findByTestId('document-row')
    expect(row).toHaveTextContent('—')
    expect(row).not.toHaveTextContent('Б')
  })
})

// ---------------------------------------------------------------------------
// Uploader link — DROP viewer gating (task-drop-profile-lockdown)
// ---------------------------------------------------------------------------

describe('DocumentRow — uploader link gated by viewer role (DROP lockdown)', () => {
  const dropViewer: SessionUser = { ...viewer, role: 'DROP' }
  const adminViewer: SessionUser = { ...viewer, role: 'ADMIN' }

  it('SENIOR viewer → uploader name is PLAIN TEXT (span), NOT a link (task-senior-ui-followups §3a)', async () => {
    // SENIOR cannot navigate to other users' profiles (backend 403 for SENIOR→non-self).
    renderRow(baseDoc())
    const el = await screen.findByTestId('document-row-uploader-link')
    expect(el.tagName).toBe('SPAN')
    expect(el).not.toHaveAttribute('href')
    expect(el).toHaveTextContent('Owner')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('ADMIN viewer → uploader name is a profile <Link> to /profile/$uploadedBy', async () => {
    renderRow(baseDoc(), adminViewer)
    const link = await screen.findByTestId('document-row-uploader-link')
    expect(link.tagName).toBe('A')
    expect(link).toHaveAttribute('href', `/profile/${OWNER_ID}`)
    expect(link).toHaveTextContent('Owner')
  })

  it('DROP viewer → uploader name is PLAIN TEXT (span), NOT a link', async () => {
    renderRow(baseDoc(), dropViewer)
    const el = await screen.findByTestId('document-row-uploader-link')
    expect(el.tagName).toBe('SPAN')
    expect(el).not.toHaveAttribute('href')
    expect(el).toHaveTextContent('Owner')
    // No navigable profile anchor anywhere for DROP.
    expect(screen.queryByRole('link')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// DocumentList skeleton tests (PR-1 MED fix)
// ---------------------------------------------------------------------------

describe('DocumentList — view-aware loading skeleton (PR-1 MED fix)', () => {
  it('6. view=list + loading → row-shaped skeleton (data-testid=documents-list-skeleton)', () => {
    render(<DocumentList documents={[]} loading viewer={viewer} view="list" />)
    expect(screen.getByTestId('documents-list-skeleton')).toBeInTheDocument()
    // Grid skeleton (aspect-[4/3] cards) should NOT be present
    expect(screen.queryByTestId('documents-empty')).toBeNull()
  })

  it('7. view=grid + loading → grid-shaped skeleton (no documents-list-skeleton)', () => {
    render(<DocumentList documents={[]} loading viewer={viewer} view="grid" />)
    // Row skeleton testid should NOT be present for grid mode
    expect(screen.queryByTestId('documents-list-skeleton')).toBeNull()
  })

  it('8. default view (no prop) + loading → grid skeleton (backward compat)', () => {
    render(<DocumentList documents={[]} loading viewer={viewer} />)
    expect(screen.queryByTestId('documents-list-skeleton')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// task-i18n-stage3e-pr2 — copy through the catalog (uk + en)
// ---------------------------------------------------------------------------

const adminRowViewer: SessionUser = { ...viewer, role: 'ADMIN' }
const MID_MONTH = '2026-03-15T12:00:00.000Z'

describe('DocumentRow — i18n copy (wave e PR2)', () => {
  it('archived row wears «В архіві» (uk) / «Archived» (en)', async () => {
    const { unmount } = renderRow(baseDoc({ deletedAt: MID_MONTH }))
    expect(await screen.findByTestId('document-row')).toHaveTextContent('В архіві')
    unmount()
    await loadCatalog('en')
    renderRow(baseDoc({ deletedAt: MID_MONTH }))
    expect(await screen.findByTestId('document-row')).toHaveTextContent('Archived')
  })

  it('disabled trash names its reason per category — SAME sentence as the card (COPY-L-docs-20)', async () => {
    const { unmount } = renderRow(baseDoc({ category: 'RECEIPT' }))
    expect(
      await screen.findByRole('button', {
        name: 'Видалити не можна: чек видаляється разом із транзакцією',
      }),
    ).toBeDisabled()
    unmount()
    renderRow(baseDoc({ category: 'INVOICE', name: 'invoice-12345678.pdf' }))
    expect(
      await screen.findByRole('button', {
        name: 'Видалити не можна: рахунок видаляється разом із транзакцією',
      }),
    ).toBeDisabled()
  })

  it('icon buttons carry catalog aria-labels (download / restore / permanent delete)', async () => {
    const active = renderRow(baseDoc())
    expect(await screen.findByTestId('document-row-download')).toHaveAttribute(
      'aria-label',
      'Завантажити',
    )
    active.unmount()
    renderRow(baseDoc({ deletedAt: MID_MONTH }), adminRowViewer)
    expect(await screen.findByTestId('document-row-restore')).toHaveAttribute(
      'aria-label',
      'Відновити',
    )
    expect(screen.getByTestId('document-row-hard-delete')).toHaveAttribute(
      'aria-label',
      'Видалити назавжди',
    )
  })

  it('uploader deleted (no display name): neutral «Видалений користувач», never an id', async () => {
    renderRow(baseDoc({ uploadedByDisplayName: null }))
    const link = await screen.findByTestId('document-row-uploader-link')
    expect(link).toHaveTextContent('Видалений користувач')
  })

  it('owner delete button aria-label + archive confirm text', async () => {
    renderRow(baseDoc({ ownerId: VIEWER_ID }))
    const del = await screen.findByTestId('document-row-delete')
    expect(del).toHaveAttribute('aria-label', 'Видалити')
    fireEvent.click(del)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Перенести в архів?')
    expect(screen.getByRole('button', { name: 'Перенести в архів' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Документ піде в архів. Повернути його може адмін')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    })
  })

  it('permanent-delete confirm (ADMIN) has no storage-backend name', async () => {
    renderRow(baseDoc({ deletedAt: MID_MONTH }), adminRowViewer)
    fireEvent.click(await screen.findByTestId('document-row-hard-delete'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Файл буде видалено без можливості відновлення')
    expect(dialog.textContent).not.toMatch(/S3|баз[иі]/)
  })

  it('relative date + absolute-date tooltip in the active locale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-15T14:00:00.000Z'))
    try {
      renderRow(baseDoc({ createdAt: MID_MONTH }))
      const row = await screen.findByTestId('document-row')
      expect(row).toHaveTextContent(/2 години тому|2 годин/)
      expect(screen.getByTitle(/2026.*\d{1,2}:\d{2}/)).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

// i18n server-text PR2 — see the DocumentCard twin of this block.
describe('DocumentRow — virtual contract name (PR2)', () => {
  const contractDoc = (over: Partial<Document> = {}) =>
    baseDoc({
      category: 'CONTRACT',
      name: 'employee-contract',
      originalName: null,
      source: 'employee_contract',
      nameKind: 'CONTRACT_SIGNED',
      contractNumber: 'CHK-11-2025',
      ...over,
    })

  it('uk: renders the catalog name by nameKind, not the server marker', async () => {
    renderRow(contractDoc())
    const row = await screen.findByTestId('document-row')
    expect(row).toHaveTextContent('Трудовий договір CHK-11-2025')
    expect(row.textContent).not.toContain('employee-contract')
  })

  it('en: same entry renders the English catalog name', async () => {
    await loadCatalog('en')
    renderRow(contractDoc({ nameKind: 'CONTRACT_DRAFT', contractNumber: null }))
    expect(await screen.findByTestId('document-row')).toHaveTextContent(
      'Employment contract (draft)',
    )
  })

  it('a real upload still shows its filename', async () => {
    renderRow(baseDoc({ originalName: 'Резюме.pdf', nameKind: null }))
    expect(await screen.findByTestId('document-row')).toHaveTextContent('Резюме.pdf')
  })
})

// QA-LOW-6 of PR 1790: the entry carries the contract's id, so DELETE /documents/:id answers 404.
describe('DocumentRow: an employee contract cannot be archived', () => {
  const admin: SessionUser = { ...viewer, role: 'ADMIN' }
  const contract = (over: Partial<Document> = {}) =>
    baseDoc({ category: 'CONTRACT', source: 'employee_contract', ownerId: admin.id, ...over })

  it('offers no archive to its owner or to an admin', async () => {
    renderRow(contract(), admin)
    await screen.findByTestId('document-row')
    expect(screen.queryByTestId('document-row-delete')).not.toBeInTheDocument()
  })

  it('offers no restore and no permanent delete', async () => {
    renderRow(contract({ deletedAt: '2026-06-01T10:00:00.000Z' }), admin)
    await screen.findByTestId('document-row')
    expect(screen.queryByTestId('document-row-restore')).not.toBeInTheDocument()
    expect(screen.queryByTestId('document-row-hard-delete')).not.toBeInTheDocument()
  })

  it('an uploaded contract keeps all three', async () => {
    const live = renderRow(contract({ source: 'file' }), admin)
    expect(await screen.findByTestId('document-row-delete')).toBeInTheDocument()
    live.unmount()
    renderRow(contract({ source: 'file', deletedAt: '2026-06-01T10:00:00.000Z' }), admin)
    expect(await screen.findByTestId('document-row-restore')).toBeInTheDocument()
    expect(screen.getByTestId('document-row-hard-delete')).toBeInTheDocument()
  })
})
