import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { msg } from '@lingui/core/macro'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import type { Document, DocumentCategory, SessionUser, UserProfileDto } from '@crm/shared'
import { InvoiceDetailDialog } from '@/components/invoices/invoice-detail-dialog'
import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'
import { Button } from '@/components/ui/button'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useFocusHeir } from '@/hooks/use-focus-heir'
import {
  documentsQueryKey,
  isDocumentWriting,
  useDeleteDocument,
  useDocumentWrites,
  useDocuments,
  useHardDeleteDocument,
  useRestoreDocument,
} from '@/hooks/use-documents'
import { useInvoiceList } from '@/hooks/use-invoices'
import { useLeaveGuard } from '@/hooks/use-leave-guard'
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
import { UnsavedQuestion } from '../admin/components/publish/Question'
import { DocumentPreview } from './components/DocumentPreview'
import type { DocumentHandlers } from './components/DocumentRowMenu'
import { DocumentsDeskTable, SKELETON_ROWS } from './components/DocumentsDeskTable'
import { DocumentsPager } from './components/DocumentsPager'
import { DocumentsEmpty, DocumentsLoadFailure } from './components/DocumentsState'
import { DocumentsToolbar } from './components/DocumentsToolbar'
import {
  DocumentsTouchList,
  TouchSkeletonHeader,
  TouchSkeletonRow,
} from './components/DocumentsTouchList'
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
import { useUploadTarget, type UploadTarget } from './hooks/useUploadTarget'
import type { DocumentsSearch } from './types'

const NO_OWNERS: ReadonlyMap<string, string> = new Map()
// Stryker disable next-line ArrayDeclaration: stands in only while nothing has loaded, when no row is drawn
const NO_DOCUMENTS: Document[] = []
const DELETED = msg`Документ видалено`

/** Roles that see documents of other people read whose each one is. */
function seesOtherOwners(role: SessionUser['role']): boolean {
  return role !== 'JUNIOR' && role !== 'DROP'
}

const searchField = () => document.querySelector<HTMLElement>('[data-testid="documents-search"]')!

/**
 * A row that goes away takes the focus with it: it falls to the page, or a closing dialog hands it
 * to the shell's content. Neither says where the person is, so the search field gets it.
 */
function rescueFocus(): void {
  const at = document.activeElement!
  if (at !== document.body && at.id !== SHELL_CONTENT_ID) return
  searchField().focus()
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
  const asked = {
    ...(active.category === 'AVATAR' || active.category === 'LOGO'
      ? { category: active.category }
      : {}),
    includeDeleted: active.archive,
  }
  const documents = useDocuments(asked, { enabled: !invoiceFeed })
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
  // What the list knew about the invoice it opened. It holds for that one opening: a later link to
  // the same invoice asks again.
  const [archivedInvoice, setArchivedInvoice] = useState<string>()
  // Set by a press in the list, taken when the address follows it.
  const [fromArchive, setFromArchive] = useState<string>()
  const [openTx, setOpenTx] = useState(search.openTx)
  if (search.openTx !== openTx) {
    setOpenTx(search.openTx)
    if (search.openTx) {
      setInvoiceTx(search.openTx)
      setArchivedInvoice(fromArchive)
      setFromArchive(undefined)
    }
  }
  // What is being added. The target is the one of the moment the file was picked: a filter changed
  // beside the open form must not change what the file is and whose. A new `session` per upload
  // gives the form empty fields.
  const [draft, setDraft] = useState<{
    session: number
    file: File | null
    target: UploadTarget
  } | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  // Stryker disable next-line BooleanLiteral: the form reports its state when it is mounted, before it can open
  const [uploadChanged, setUploadChanged] = useState(false)
  const asksFirst = uploadOpen && uploadChanged
  // What the person wanted instead of the changed form; it waits for the answer.
  const [instead, setInstead] = useState<{ run: () => void } | null>(null)
  const away = useLeaveGuard(asksFirst)
  const leaveUpload = (then?: () => void) => {
    const run = () => {
      setUploadOpen(false)
      then?.()
    }
    if (asksFirst) setInstead({ run })
    else run()
  }
  const panelOpen = previewOpen || uploadOpen
  const [archiving, setArchiving] = useState<Document | null>(null)
  const [erasing, setErasing] = useState<Document | null>(null)

  const openInvoice = (transactionId: string) => {
    // A document link would open the same dialog again on the next read of the list.
    onSearchChange({ openTx: transactionId, openDocId: undefined })
  }
  const open = (doc: Document) => {
    // Only an invoice carries it.
    if (doc.invoiceTransactionId) {
      setFromArchive(doc.deletedAt ? doc.id : undefined)
      openInvoice(doc.invoiceTransactionId)
      return
    }
    leaveUpload(() => {
      setPreview(doc)
      setPreviewOpen(true)
      onSearchChange({ openDocId: isLinkable(doc) ? doc.id : undefined })
    })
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

  // The row as the list has it now, so the actions never belong to an earlier state of it.
  const listed = preview ? documents.data?.find((d) => d.id === preview.id) : undefined
  const shownDoc = listed ?? preview
  // The answer in which the open document was last seen. Only a later answer to the same question
  // can say that it is gone: another filter asks another one, which may never have had it.
  // Stryker disable next-line StringLiteral: any text that is not the JSON of a question does
  const lastSeen = useRef('')
  const removed = useRef(false)
  const closeRemoved = useEffectEvent(() => {
    const seen = JSON.stringify([preview?.id, documentsQueryKey(asked)])
    if (listed) lastSeen.current = seen
    else if (previewOpen && lastSeen.current === seen) {
      removed.current = true
      closePreview()
      toast.info(t`Цей документ уже недоступний. Перегляд закрито`)
    }
  })
  useEffect(() => closeRemoved(), [documents.data, preview?.id])
  // The row that opened it is gone too, so nothing else takes the focus back.
  const afterPreview = () => {
    if (!removed.current) return
    removed.current = false
    // One tick later: the dialog gives the focus back first, if it can.
    setTimeout(rescueFocus)
  }

  // ── actions ────────────────────────────────────────────────────────────────────────────────
  const client = useQueryClient()
  const writes = useDocumentWrites()
  const isBusy = (doc: Document | null) => doc !== null && writes.includes(doc.id)
  const restore = useRestoreDocument()
  const erase = useHardDeleteDocument()
  // Deleted or restored, but the list still shows the row: a second press on it is the same write.
  const gone = useRef<string | null>(null)
  const remove = useDeleteDocument(
    // Only an ADMIN may restore, so only an ADMIN gets the undo.
    isAdmin
      ? (id) => {
          gone.current = id
          undoToast({
            message: DELETED,
            undo: async () => {
              gone.current = null
              // All tabs share the session: by now it may be another account, or none.
              const now = client.getQueryData<SessionUser | null>(['auth', 'me'])
              if (now !== undefined && now?.id !== viewer.id) return
              if (!isDocumentWriting(client, id)) await restore.mutateAsync(id)
            },
          })
        }
      : undefined,
  )
  const leaving = useRef(false)
  useEffect(() => {
    gone.current = null
    if (!leaving.current) return
    leaving.current = false
    rescueFocus()
  }, [documents.data])

  const act = (run: (id: string) => void, doc: Document) => {
    if (isDocumentWriting(client, doc.id) || gone.current === doc.id) return
    leaving.current = true
    closePreview()
    run(doc.id)
  }
  const handlers: DocumentHandlers = {
    onOpen: open,
    onDelete: (doc) => (isAdmin ? act(remove.mutate, doc) : setArchiving(doc)),
    onRestore: (doc) =>
      act((id) => restore.mutate(id, { onSuccess: () => void (gone.current = id) }), doc),
    onHardDelete: setErasing,
    isBusy,
  }

  // ── upload ─────────────────────────────────────────────────────────────────────────────────
  const target = useUploadTarget(viewer, users, active.category)
  const pickFile = () => fileInput.current!.click()
  const takeFile = (next: File | null) => {
    if (uploadOpen && draft) {
      setDraft({ ...draft, file: next })
      return
    }
    if (!target) return
    closePreview()
    // Stryker disable next-line ArithmeticOperator: any number that was not used before will do
    setDraft({ session: (draft?.session ?? 0) + 1, file: next, target })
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
      <>
        <TouchSkeletonHeader />
        {Array.from({ length: SKELETON_ROWS }, (_, i) => (
          <TouchSkeletonRow key={i} />
        ))}
      </>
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
      <Notice key="offline" testId="documents-offline">
        <WifiOff aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <Trans>
          Немає з’єднання. Показано останні завантажені документи. Додати чи видалити файл зараз не
          вдасться.
        </Trans>
      </Notice>
    ) : list.data && list.isError ? (
      <Notice key="stale" alert testId="documents-stale">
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
      className={cn(
        'mx-auto flex h-full w-full max-w-6xl flex-col',
        panelOpen && 'min-[90rem]:max-w-none',
      )}
    >
      {live}
      {/* Both layouts have the same two boxes around the toolbar: its search field stays mounted, */}
      {/* and keeps the focus, when the width changes under somebody who types. */}
      {desk ? (
        <div className="contents">
          <div
            className={cn(
              // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'flex min-h-0 flex-1 flex-col gap-3 px-[clamp(4px,calc((1152px-100%)*24),24px)] pb-6 pt-4',
              // The panel takes 480 px on the right and the list ends 24 px before it, or less where a
              // scroll bar takes room. Its left edge stays where the 1152 px of the page put it.
              panelOpen &&
                'min-[90rem]:pl-[calc(50%-572px)] min-[90rem]:pr-[clamp(50%-572px,504px,50%-92px)]',
            )}
          >
            <h1 className="sr-only">
              <Trans>Документи</Trans>
            </h1>
            {toolbar}
            {notice}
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
                device === 'mobile'
                  ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                    'px-4 pt-1 text-[28px] font-bold leading-9'
                  : 'sr-only',
              )}
            >
              <Trans>Документи</Trans>
            </h1>
            {toolbar}
            {notice ? <div className="px-4 pb-2">{notice}</div> : null}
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
        doc={shownDoc}
        open={previewOpen}
        onClose={closePreview}
        onGone={afterPreview}
        viewer={viewer}
        owner={shownDoc ? owners.get(shownDoc.ownerId) : undefined}
        handlers={handlers}
      />
      <UploadForm
        key={draft?.session}
        inputRef={fileInput}
        file={draft?.file ?? null}
        open={uploadOpen}
        // People who load after the file was picked can still be chosen.
        target={draft && { ...draft.target, owners: draft.target.owners ?? users }}
        onFile={takeFile}
        onChanged={setUploadChanged}
        onLeave={() => leaveUpload()}
        onClose={() => setUploadOpen(false)}
      />
      <UnsavedQuestion
        open={instead !== null || away.status === 'blocked'}
        onKeep={() => {
          setInstead(null)
          // A link that was not followed would ask again with the next read of the list.
          if (search.openDocId) onSearchChange({ openDocId: undefined })
          away.reset?.()
        }}
        onDrop={() => {
          setInstead(null)
          instead?.run()
          away.proceed?.()
        }}
      />
      <MoveToArchiveConfirm
        doc={archiving}
        busy={isBusy(archiving)}
        onClose={() => setArchiving(null)}
        onConfirm={(doc) => act(remove.mutate, doc)}
      />
      <HardDeleteConfirm
        doc={erasing}
        busy={isBusy(erasing)}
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
        archivedDocumentId={archivedInvoice}
        onRestored={() => setArchivedInvoice(undefined)}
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
  const box = useFocusHeir(searchField)
  return (
    <div
      ref={box}
      role={alert ? 'alert' : 'status'}
      data-testid={testId}
      className="flex items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-[13px] leading-5"
    >
      {children}
    </div>
  )
}
