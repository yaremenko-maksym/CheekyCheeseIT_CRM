import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus, WifiOff } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import type { Document, DocumentCategory, SessionUser, UserProfileDto } from '@crm/shared'
import { InvoiceDetailDialog } from '@/components/invoices/invoice-detail-dialog'
import { Button } from '@/components/ui/button'
import { useDeviceClass } from '@/hooks/use-device-class'
import {
  useDeleteDocument,
  useDocuments,
  useHardDeleteDocument,
  useRestoreDocument,
} from '@/hooks/use-documents'
import { useInvoiceList } from '@/hooks/use-invoices'
import { useOnline } from '@/hooks/use-online'
import { useRoutePending } from '@/hooks/use-route-pending'
import { api } from '@/lib/axios'
import {
  DEFAULT_SORT,
  filterAndSortInvoices,
  filterDocuments,
  sortDocuments,
  type SortKey,
} from '@/lib/documents-filter-sort'
import { useLocale } from '@/lib/i18n'
import { undoToast } from '@/lib/undo-toast'
import { cn } from '@/lib/utils'
import { DocumentPreview } from './components/DocumentPreview'
import type { DocumentHandlers } from './components/DocumentRowMenu'
import { DocumentsDeskTable, SKELETON_ROWS } from './components/DocumentsDeskTable'
import { DocumentsPager } from './components/DocumentsPager'
import { DocumentsEmpty, DocumentsLoadFailure } from './components/DocumentsState'
import { DocumentsToolbar } from './components/DocumentsToolbar'
import { DocumentsTouchList, TouchSkeletonRow } from './components/DocumentsTouchList'
import { HardDeleteConfirm, MoveToArchiveConfirm } from './components/DocumentConfirms'
import { InvoiceFeed } from './components/InvoiceFeed'
import { UploadForm } from './components/UploadForm'
import {
  TAB_VISIBILITY,
  canSeeOwnerFilter,
  isManagerInvoiceFeed,
  showsOwnerFilter,
} from './constants'
import {
  PAGE_SIZE,
  groupByCategory,
  narrowDocuments,
  ownerNames,
  sliceSections,
  type DocumentFilters,
} from './documents-list'
import { useDebounce } from './hooks/useDebounce'
import { useDocumentDownload } from './hooks/useDocumentDownload'
import { useUploadTarget } from './hooks/useUploadTarget'
import type { DocumentsSearch } from './types'

const NO_OWNERS: ReadonlyMap<string, string> = new Map()
// Stryker disable next-line ArrayDeclaration: stands in only while nothing has loaded, when no row is drawn
const NO_DOCUMENTS: Document[] = []
const DELETED = msg`Документ видалено`

/** Roles that see documents of other people read whose each one is. */
function seesOtherOwners(role: SessionUser['role']): boolean {
  return role !== 'JUNIOR' && role !== 'DROP'
}

/** Virtual contracts have an id that is not a UUID, and the search schema refuses it. */
const isLinkable = (doc: Document) => doc.source !== 'employee_contract'

export function DocumentsPage({
  viewer,
  search,
  onSearchChange,
}: {
  viewer: SessionUser
  search: DocumentsSearch
  onSearchChange: (patch: Partial<DocumentsSearch>) => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const device = useDeviceClass()
  const online = useOnline()
  const desk = device === 'desktop'
  const isAdmin = viewer.role === 'ADMIN'
  const scroller = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const [filters, setFilters] = useState<DocumentFilters>({
    archive: false,
    // Stryker disable next-line StringLiteral: an unknown category is read as `ALL` below
    category: search.category ?? 'ALL',
    ownerId: 'ALL',
  })
  const [searchInput, setSearchInput] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(DEFAULT_SORT)
  const query = useDebounce(searchInput, 250).trim()

  const availableCategories: DocumentCategory[] = isAdmin
    ? [...TAB_VISIBILITY.ADMIN, 'AVATAR', 'LOGO']
    : TAB_VISIBILITY[viewer.role]
  // A deep link may name a category this role does not have.
  const active: DocumentFilters = availableCategories.includes(filters.category as DocumentCategory)
    ? filters
    : { ...filters, category: 'ALL' }
  const invoiceFeed = isManagerInvoiceFeed(viewer.role, active.category)

  const { data: users } = useQuery<UserProfileDto[]>({
    queryKey: ['users', { archived: false }],
    queryFn: async () => (await api.get<UserProfileDto[]>('/users')).data,
    enabled: canSeeOwnerFilter(viewer.role),
    staleTime: 5 * 60 * 1000,
  })
  // One request holds every category of the screen; only avatars and logos are asked for by name,
  // because the plain list leaves them out. Every other filter works on the rows in memory.
  const documents = useDocuments(
    {
      ...(active.category === 'AVATAR' || active.category === 'LOGO'
        ? { category: active.category }
        : {}),
      includeDeleted: active.archive,
    },
    { enabled: !invoiceFeed },
  )
  const invoicesQuery = useInvoiceList({}, { enabled: invoiceFeed })
  const list = invoiceFeed ? invoicesQuery : documents
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(list.isLoading && list.errorUpdateCount === 0)

  const sections = useMemo(
    () =>
      groupByCategory(
        sortDocuments(
          filterDocuments(narrowDocuments(documents.data ?? NO_DOCUMENTS, active), query, i18n),
          sortKey,
          locale,
          i18n,
        ),
      ),
    // `i18n.locale`: the instance keeps its identity across a locale switch, but the names of
    // virtual contracts (searched and sorted here) follow the locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `active` is listed by its fields, it is rebuilt on every render
    [
      documents.data,
      active.archive,
      active.category,
      active.ownerId,
      query,
      sortKey,
      locale,
      i18n.locale,
    ],
  )
  const invoices = useMemo(
    () => filterAndSortInvoices(invoicesQuery.data ?? [], query, sortKey, locale),
    [invoicesQuery.data, query, sortKey, locale],
  )
  const total = invoiceFeed ? invoices.length : sections.reduce((sum, s) => sum + s.total, 0)
  const showOwner = seesOtherOwners(viewer.role)
  const owners = useMemo(
    () => (showOwner ? ownerNames(documents.data ?? NO_DOCUMENTS, users, viewer) : NO_OWNERS),
    [showOwner, documents.data, users, viewer],
  )

  // How far the list is drawn. It belongs to one result, so a new filter starts from the top.
  const resultKey = JSON.stringify([active, query, sortKey])
  const [drawn, setDrawn] = useState<{ key: string; shown: number; page: number } | null>(null)
  const { shown, page: wantedPage } =
    drawn?.key === resultKey ? drawn : { shown: PAGE_SIZE, page: 1 }
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.min(wantedPage, pages)
  const showMore = () => setDrawn({ key: resultKey, shown: shown + PAGE_SIZE, page })

  // ── the preview, the invoice dialog and the upload form: one at a time ─────────────────────
  const [preview, setPreview] = useState<Document | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  // The last invoice stays drawn while its dialog closes.
  const [invoiceTx, setInvoiceTx] = useState(search.openTx)
  if (search.openTx && search.openTx !== invoiceTx) setInvoiceTx(search.openTx)
  const [file, setFile] = useState<File | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  // A new number per upload gives the form empty fields.
  const [uploadSession, setUploadSession] = useState(0)
  const [archiving, setArchiving] = useState<Document | null>(null)
  const [erasing, setErasing] = useState<Document | null>(null)

  const openInvoice = (transactionId: string) => {
    // A document link would open the same dialog again on the next read of the list.
    onSearchChange({ openTx: transactionId, openDocId: undefined })
  }
  const open = (doc: Document) => {
    // Only an invoice carries it.
    if (doc.invoiceTransactionId) {
      openInvoice(doc.invoiceTransactionId)
      return
    }
    setUploadOpen(false)
    setPreview(doc)
    setPreviewOpen(true)
    onSearchChange({ openDocId: isLinkable(doc) ? doc.id : undefined })
  }
  const closePreview = () => {
    if (!previewOpen) return
    setPreviewOpen(false)
    onSearchChange({ openDocId: undefined })
  }
  // `?openDocId=`: opens once the list has the document.
  const openLinked = useEffectEvent(open)
  useEffect(() => {
    const linked = documents.data?.find((d) => d.id === search.openDocId)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address names a document that is known only after the list is read
    if (linked) openLinked(linked)
  }, [search.openDocId, documents.data])

  // ── actions ────────────────────────────────────────────────────────────────────────────────
  const download = useDocumentDownload()
  const restore = useRestoreDocument()
  const erase = useHardDeleteDocument()
  const remove = useDeleteDocument(
    // Only an ADMIN may restore, so only an ADMIN gets the undo.
    isAdmin
      ? (id) =>
          undoToast({
            message: DELETED,
            undo: async () => {
              await restore.mutateAsync(id)
            },
          })
      : undefined,
  )
  // A row that goes away takes the focus with it: the search field gets it then.
  const leaving = useRef(false)
  useEffect(() => {
    if (!leaving.current) return
    leaving.current = false
    if (document.activeElement !== document.body) return
    document.querySelector<HTMLElement>('[data-testid="documents-search"]')!.focus()
  }, [documents.data])

  const act = (run: (id: string) => void, doc: Document) => {
    leaving.current = true
    closePreview()
    run(doc.id)
  }
  const handlers: DocumentHandlers = {
    onOpen: open,
    onDownload: (doc) => void download(doc),
    onDelete: (doc) => (isAdmin ? act(remove.mutate, doc) : setArchiving(doc)),
    onRestore: (doc) => act(restore.mutate, doc),
    onHardDelete: setErasing,
  }

  // ── upload ─────────────────────────────────────────────────────────────────────────────────
  const target = useUploadTarget(viewer, users, active.category)
  const pickFile = () => fileInput.current!.click()
  const takeFile = (next: File) => {
    closePreview()
    // Stryker disable next-line ArithmeticOperator: any number that was not used before will do
    if (!uploadOpen) setUploadSession(uploadSession + 1)
    setFile(next)
    setUploadOpen(true)
  }

  const changeFilters = (patch: Partial<DocumentFilters>) => setFilters({ ...active, ...patch })
  const reset = () => {
    setSearchInput('')
    changeFilters({
      // Stryker disable next-line StringLiteral: an unknown category is read as `ALL` above
      category: 'ALL',
      ownerId: 'ALL',
    })
  }

  // ── what stands under the toolbar ──────────────────────────────────────────────────────────
  const failed = !list.data && !pending
  const empty = !pending && total === 0
  const body = failed ? (
    <DocumentsLoadFailure
      online={online}
      busy={list.isFetching}
      onRetry={() => void list.refetch()}
    />
  ) : empty ? (
    <DocumentsEmpty
      role={viewer.role}
      query={query}
      // The invoice feed has no owner filter: a value left from another tab narrows nothing there.
      filters={invoiceFeed ? { ...active, ownerId: 'ALL' } : active}
      owner={users?.find((u) => u.id === active.ownerId)?.displayName}
      onReset={reset}
    />
  ) : invoiceFeed && !pending ? (
    <InvoiceFeed invoices={invoices} shown={shown} onShowMore={showMore} onOpen={openInvoice} />
  ) : desk ? (
    pending && !showSkeleton ? null : (
      <DocumentsDeskTable
        sections={sliceSections(sections, (page - 1) * PAGE_SIZE, page * PAGE_SIZE)}
        loading={pending}
        viewer={viewer}
        owners={owners}
        showOwner={showOwner}
        selectedId={previewOpen && preview ? preview.id : null}
        handlers={handlers}
      />
    )
  ) : pending ? (
    showSkeleton ? (
      Array.from({ length: SKELETON_ROWS }, (_, i) => <TouchSkeletonRow key={i} />)
    ) : null
  ) : (
    <DocumentsTouchList
      sections={sections}
      total={total}
      shown={shown}
      onShowMore={showMore}
      scroller={scroller}
      viewer={viewer}
      owners={owners}
      handlers={handlers}
    />
  )

  const notice =
    list.data && !online ? (
      <Notice testId="documents-offline">
        <WifiOff aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <Trans>
          Немає з’єднання. Показано останні завантажені документи. Додати чи видалити файл зараз не
          вдасться.
        </Trans>
      </Notice>
    ) : list.data && list.isError ? (
      <Notice alert testId="documents-stale">
        <span className="flex-1">
          <Trans>Не вдалося оновити. Показано документи, завантажені раніше.</Trans>
        </span>
        <button
          type="button"
          onClick={() => void list.refetch()}
          className="min-h-11 shrink-0 rounded-sm px-2 font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-6"
        >
          <Trans>Повторити</Trans>
        </button>
      </Notice>
    ) : null

  const toolbar = (
    <DocumentsToolbar
      device={device}
      searchInput={searchInput}
      onSearchInputChange={setSearchInput}
      filters={active}
      onFiltersChange={changeFilters}
      sortKey={sortKey}
      onSortKeyChange={setSortKey}
      availableCategories={availableCategories}
      showOwnerFilter={showsOwnerFilter(viewer.role, active.category)}
      showArchive={isAdmin}
      users={users}
      invoiceFeed={invoiceFeed}
      action={
        device !== 'mobile' && target ? (
          <Button
            type="button"
            data-testid="documents-upload-button"
            onClick={pickFile}
            className="h-11 shrink-0 lg:pointer-fine:h-8"
          >
            <Plus aria-hidden className="h-4 w-4" />
            <Trans>Додати файл</Trans>
          </Button>
        ) : null
      }
    />
  )

  const live = (
    <p
      role="status"
      data-testid={`documents-counter-${active.category}`}
      aria-label={pending ? t`Завантаження документів` : undefined}
      className="sr-only"
    >
      {pending || failed ? null : (
        <Plural
          value={total}
          one="# документ"
          few="# документи"
          many="# документів"
          other="# документа"
        />
      )}
    </p>
  )

  return (
    <div
      data-testid="documents-page"
      aria-busy={pending || undefined}
      className="flex h-full flex-col"
    >
      {live}
      {desk ? (
        <div
          className={cn(
            // Stryker disable StringLiteral,ConditionalExpression,LogicalOperator: happy-dom computes no layout; the E2E measures it
            'flex min-h-0 flex-1 flex-col gap-3 px-[clamp(4px,calc((1152px-100%)*24),24px)] pb-6 pt-4',
            // Room for the panel beside the list: its 480 px and the 4 px gutter of this width.
            (previewOpen || uploadOpen) && 'min-[90rem]:pr-[484px]',
            // Stryker restore StringLiteral,ConditionalExpression,LogicalOperator
          )}
        >
          <h1 className="sr-only">
            <Trans>Документи</Trans>
          </h1>
          {notice}
          {toolbar}
          <div
            ref={scroller}
            data-testid="documents-scroller"
            className="@container min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card"
          >
            {body}
          </div>
          {!invoiceFeed && pages > 1 ? (
            <DocumentsPager
              page={page}
              pages={pages}
              totalItems={total}
              onPage={(next) => {
                setDrawn({ key: resultKey, shown, page: next })
                scroller.current!.scrollTop = 0
              }}
            />
          ) : null}
        </div>
      ) : (
        <div
          ref={scroller}
          data-testid="documents-scroller"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div className="max-w-[640px] pb-22 sm:pb-4">
            <h1
              className={cn(
                // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator: happy-dom computes no layout; the E2E measures it
                device === 'mobile' ? 'px-4 pt-1 text-[28px] font-bold leading-9' : 'sr-only',
              )}
            >
              <Trans>Документи</Trans>
            </h1>
            {notice ? <div className="px-4 pt-2">{notice}</div> : null}
            {toolbar}
            {body}
          </div>
        </div>
      )}

      {device === 'mobile' && target ? (
        <button
          type="button"
          data-testid="documents-upload-button"
          aria-label={t`Додати файл`}
          onClick={pickFile}
          className="fixed bottom-[calc(var(--modal-bottom)+16px)] right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95"
        >
          <Plus aria-hidden className="h-6 w-6" />
        </button>
      ) : null}

      <DocumentPreview
        doc={preview}
        open={previewOpen}
        onClose={closePreview}
        viewer={viewer}
        owner={preview ? owners.get(preview.ownerId) : undefined}
        handlers={handlers}
      />
      <UploadForm
        key={uploadSession}
        inputRef={fileInput}
        file={file}
        open={uploadOpen}
        target={target}
        onFile={takeFile}
        onClose={() => setUploadOpen(false)}
      />
      <MoveToArchiveConfirm
        doc={archiving}
        onClose={() => setArchiving(null)}
        onConfirm={(doc) => act(remove.mutate, doc)}
      />
      <HardDeleteConfirm
        doc={erasing}
        owner={erasing ? owners.get(erasing.ownerId) : undefined}
        onClose={() => setErasing(null)}
        onConfirm={(doc) => act(erase.mutate, doc)}
      />
      <InvoiceDetailDialog
        open={search.openTx !== undefined}
        onOpenChange={(next) => {
          if (!next) onSearchChange({ openTx: undefined })
        }}
        transactionId={invoiceTx}
        viewer={viewer}
      />
    </div>
  )
}

function Notice({
  alert,
  testId,
  children,
}: {
  alert?: boolean
  testId: string
  children: React.ReactNode
}) {
  return (
    <div
      role={alert ? 'alert' : 'status'}
      data-testid={testId}
      className="flex items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-[13px] leading-5"
    >
      {children}
    </div>
  )
}
