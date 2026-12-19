import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useRoutePending } from '@/hooks/use-route-pending'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { FileSignature, FileText, Receipt as ReceiptIcon } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Document, InvoiceListItem, SessionUser } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import { useDocuments } from '@/hooks/use-documents'
import { useInvoiceList } from '@/hooks/use-invoices'
import { InvoiceCard } from '@/components/invoices/invoice-card'
import { DocumentList } from '@/components/documents/document-list'
import { DocumentRow } from '@/components/documents/document-row'
import {
  filterAndSortInvoices,
  filterDocuments,
  sortDocuments,
  type SortKey,
} from '@/lib/documents-filter-sort'
import { isManagerInvoiceFeed } from '../constants'
import type { CategoryFilter, DocumentView, StatusTab } from '../types'
import { DocumentsCounterText } from './DocumentsCounterText'
import { DocumentsGenericEmpty } from './DocumentsEmptyStates'

interface ListSectionProps {
  viewer: SessionUser
  categoryFilter: CategoryFilter
  ownerId?: string | undefined
  includeDeleted: boolean
  /** Tri-state filter — feeds the empty-state copy + counter chip. */
  statusTab: StatusTab
  onOpen: (doc: Document) => void
  /** The MANAGER INVOICE feed opens an invoice by its transaction id. */
  onOpenInvoice: (transactionId: string) => void
  openDocId?: string | undefined
  view: DocumentView
  /** AC1 — debounced search query (client-side, over already loaded list) */
  searchQuery: string
  /** AC2 — sort key (client-side) */
  sortKey: SortKey
}

export function DocumentsListSection({
  viewer,
  categoryFilter,
  ownerId,
  includeDeleted,
  statusTab,
  onOpen,
  onOpenInvoice,
  openDocId,
  view,
  searchQuery,
  sortKey,
}: ListSectionProps) {
  const { i18n } = useLingui()
  const locale = useLocale()
  const invoiceFeed = isManagerInvoiceFeed(viewer.role, categoryFilter)
  // Only forward `category` to the API when a specific one is picked.
  // 'ALL' ⇒ backend returns everything the role can see.
  const documentsQuery = useDocuments(
    {
      ...(categoryFilter !== 'ALL' ? { category: categoryFilter } : {}),
      ownerId,
      includeDeleted,
    },
    { enabled: !invoiceFeed },
  )
  const invoicesQuery = useInvoiceList({}, { enabled: invoiceFeed })
  const { data } = documentsQuery
  const { pending, showSkeleton } = useRoutePending(
    invoiceFeed ? invoicesQuery.isLoading : documentsQuery.isLoading,
  )

  const invoices = useMemo<InvoiceListItem[]>(
    () => filterAndSortInvoices(invoicesQuery.data ?? [], searchQuery, sortKey, locale),
    [invoicesQuery.data, searchQuery, sortKey, locale],
  )

  // Tri-state local filter: includeDeleted=true returns BOTH deleted + active
  // (the backend treats includeDeleted as "no soft-delete filter"). For
  // 'ARCHIVED' we want only archived rows; for 'ACTIVE' the backend already
  // excludes them; for 'ALL' we leave everything in.
  // AC1+AC2: then apply search filter and sort client-side.
  const filtered = useMemo<Document[]>(() => {
    if (!data) return []
    let result = statusTab === 'ARCHIVED' ? data.filter((d) => d.deletedAt !== null) : data
    result = filterDocuments(result, searchQuery, i18n)
    result = sortDocuments(result, sortKey, locale, i18n)
    return result
    // `i18n.locale`: the singleton keeps its identity across a locale switch, but
    // a virtual contract's visible name (searched/sorted here) depends on it.
  }, [data, statusTab, searchQuery, sortKey, locale, i18n, i18n.locale])

  // Deep-link: pop the dialog open once the matching doc appears. We only
  // run this when the URL param or the resolved list changes — `onOpen` is
  // an inline callback from the parent and would otherwise re-trigger on
  // every render. The callback is intentionally read via a ref-stable
  // reference inside the effect to avoid stale closures.
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  useEffect(() => {
    if (!openDocId || !data) return
    const target = data.find((d) => d.id === openDocId)
    if (target) onOpenRef.current(target)
  }, [openDocId, data])

  // For the Receipts-only filter on an empty state, show a deep link into
  // Finance rather than the generic "no documents" placeholder.
  const receiptEmpty = (
    <div
      data-testid="documents-empty-receipts"
      className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center"
    >
      <ReceiptIcon className="h-10 w-10 text-muted-foreground/30" />
      <p className="mt-4 text-sm font-medium">
        <Trans>Ще немає чеків</Trans>
      </p>
      <p className="mt-1 max-w-md text-xs text-muted-foreground">
        <Trans>
          Чеки додаються в розділі «Фінанси» під час створення транзакції або пізніше, у самій
          транзакції.
        </Trans>
      </p>
      <Link
        to="/finance"
        className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
      >
        <Trans>Перейти до Фінансів</Trans>
      </Link>
    </div>
  )

  // Invoices empty state: system-generated, no upload from this page. They
  // surface here once the underlying transaction transitions to PAID.
  const invoiceEmpty = (
    <div
      data-testid="documents-empty-invoices"
      className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center"
    >
      <FileSignature className="h-10 w-10 text-muted-foreground/30" />
      {/* COPY-H-docs-5: «Рахунок», not «Інвойс» — glossary term for `invoices`. */}
      <p className="mt-4 text-sm font-medium">
        <Trans>Ще немає рахунків</Trans>
      </p>
      <p className="mt-1 max-w-md text-xs text-muted-foreground">
        <Trans>
          Рахунки створюються автоматично після оплати транзакцій. Натисніть на картку рахунку, щоб
          відкрити PDF, побачити підписи і підписати документ.
        </Trans>
      </p>
      <Link
        to="/finance"
        className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
      >
        <Trans>Перейти до Фінансів</Trans>
      </Link>
    </div>
  )

  // For AVATAR / LOGO filters (ADMIN audit view) — neutral empty state.
  // K-docs template: two FULL, independent `<Trans>` branches per category —
  // NOT a shared sentence with a case-inflected noun spliced in
  // («Немає аватарів»/«Немає логотипів» need genitive plural, which does not
  // come for free from `CATEGORY_LABEL_MESSAGES`'s nominative singular).
  const internalEmpty = (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center">
      <FileText className="h-10 w-10 text-muted-foreground/30" />
      <p className="mt-4 text-sm font-medium">
        {categoryFilter === 'AVATAR' ? (
          <Trans>Немає аватарів</Trans>
        ) : (
          <Trans>Немає логотипів</Trans>
        )}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {categoryFilter === 'AVATAR' ? (
          <Trans>Керування — з профілів користувачів.</Trans>
        ) : (
          <Trans>Керування — з налаштувань проєктів.</Trans>
        )}
      </p>
    </div>
  )

  // Active search / owner filter with zero matches → "nothing found" for ANY
  // category (the per-category empties above say "none exist yet", which is
  // false while a query is narrowing the list). The MANAGER invoice feed ignores
  // `ownerId`, so a value left over from another tab is not a query there.
  const hasActiveQuery = searchQuery.trim() !== '' || (!invoiceFeed && ownerId !== undefined)

  const emptyState = hasActiveQuery ? (
    <DocumentsGenericEmpty searching />
  ) : categoryFilter === 'RECEIPT' ? (
    receiptEmpty
  ) : categoryFilter === 'INVOICE' ? (
    invoiceEmpty
  ) : categoryFilter === 'AVATAR' || categoryFilter === 'LOGO' ? (
    internalEmpty
  ) : (
    <DocumentsGenericEmpty searching={false} />
  )

  return (
    <div className="space-y-3" aria-busy={pending}>
      <div
        className="min-h-4 text-xs text-muted-foreground"
        data-testid={`documents-counter-${categoryFilter}`}
      >
        {pending ? (
          showSkeleton && <Skeleton className="h-4 w-24" aria-hidden="true" />
        ) : (
          <DocumentsCounterText
            count={invoiceFeed ? invoices.length : filtered.length}
            statusTab={statusTab}
            categoryFilter={categoryFilter}
          />
        )}
      </div>

      {pending ? (
        showSkeleton && <DocumentList documents={[]} loading viewer={viewer} view={view} />
      ) : (invoiceFeed ? invoices.length : filtered.length) === 0 ? (
        emptyState
      ) : invoiceFeed ? (
        <InvoicesResults
          key={JSON.stringify([searchQuery, sortKey, view])}
          invoices={invoices}
          onOpen={onOpenInvoice}
          view={view}
        />
      ) : (
        <DocumentsResults
          key={JSON.stringify([
            categoryFilter,
            ownerId,
            statusTab,
            includeDeleted,
            searchQuery,
            sortKey,
            view,
          ])}
          documents={filtered}
          viewer={viewer}
          onOpen={onOpen}
          view={view}
        />
      )}
    </div>
  )
}

const DOCUMENT_BATCH_SIZE = 40

// Windowed like `DocumentsResults` below: DOCUMENT_BATCH_SIZE cards at a time behind «Показати ще».
function InvoicesResults({
  invoices,
  onOpen,
  view,
}: {
  invoices: InvoiceListItem[]
  onOpen: (transactionId: string) => void
  view: DocumentView
}) {
  const [limit, setLimit] = useState(DOCUMENT_BATCH_SIZE)
  const results = useRef<HTMLDivElement>(null)
  // Stryker disable next-line StringLiteral: any value matching no invoice-card testid (the initial '' or a mutated string) yields the same no-op query
  const nextFocus = useRef('')
  const visible = invoices.slice(0, limit)

  useEffect(() => {
    // Stryker disable next-line OptionalChaining: the effect runs after commit, when the results ref is always attached
    const target = results.current?.querySelector<HTMLElement>(
      `[data-testid="invoice-card-${CSS.escape(nextFocus.current)}"]`,
    )
    target?.focus()
    // Stryker disable next-line StringLiteral: a reset to any value that matches no invoice card is a no-op for the next effect run
    nextFocus.current = ''
  }, [limit])

  return (
    <div ref={results} className="space-y-3">
      <div
        data-testid="documents-invoice-feed"
        className={
          view === 'grid'
            ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
            : 'flex flex-col gap-2'
        }
      >
        {visible.map((invoice) => (
          <InvoiceCard key={invoice.transactionId} invoice={invoice} onOpen={onOpen} />
        ))}
      </div>
      {limit < invoices.length && (
        <Button
          type="button"
          variant="outline"
          className="mx-auto flex min-h-11"
          onClick={(event) => {
            if (event.detail === 0 || limit + DOCUMENT_BATCH_SIZE >= invoices.length) {
              // Stryker disable next-line OptionalChaining,StringLiteral: the button renders only while limit < invoices.length, so invoices[limit] always exists and the '' fallback is unreachable
              nextFocus.current = invoices[limit]?.transactionId ?? ''
            }
            setLimit(limit + DOCUMENT_BATCH_SIZE)
          }}
        >
          <Trans>Показати ще</Trans>
        </Button>
      )}
    </div>
  )
}

function DocumentsResults({
  documents,
  viewer,
  onOpen,
  view,
}: {
  documents: Document[]
  viewer: SessionUser
  onOpen: (document: Document) => void
  view: DocumentView
}) {
  const [limit, setLimit] = useState(DOCUMENT_BATCH_SIZE)
  const results = useRef<HTMLDivElement>(null)
  // '' matches no document id, so an empty target is a no-op query and needs no early return.
  // Stryker disable next-line StringLiteral: any value matching no data-doc-id (the initial '' or a mutated string) yields the same no-op query
  const nextFocus = useRef('')
  const visible = documents.slice(0, limit)

  useEffect(() => {
    // Stryker disable next-line OptionalChaining: the effect runs after commit, when the results ref is always attached
    const target = results.current?.querySelector<HTMLButtonElement>(
      `[data-doc-id="${CSS.escape(nextFocus.current)}"] button`,
    )
    target?.focus()
    // Stryker disable next-line StringLiteral: a reset to any value that matches no data-doc-id is a no-op for the next effect run
    nextFocus.current = ''
  }, [limit])

  return (
    <div ref={results} className="space-y-3">
      {view === 'grid' ? (
        <DocumentList documents={visible} loading={false} viewer={viewer} onOpen={onOpen} />
      ) : (
        <div className="flex flex-col gap-1" data-testid="documents-list-view">
          {visible.map((doc) => (
            <DocumentRow key={doc.id} doc={doc} viewer={viewer} onOpen={onOpen} />
          ))}
        </div>
      )}
      {limit < documents.length && (
        <Button
          type="button"
          variant="outline"
          className="mx-auto flex min-h-11"
          onClick={(event) => {
            if (event.detail === 0 || limit + DOCUMENT_BATCH_SIZE >= documents.length) {
              // Stryker disable next-line OptionalChaining,StringLiteral: the button renders only while limit < documents.length, so documents[limit] always exists and the '' fallback is unreachable
              nextFocus.current = documents[limit]?.id ?? ''
            }
            setLimit(limit + DOCUMENT_BATCH_SIZE)
          }}
        >
          <Trans>Показати ще</Trans>
        </Button>
      )}
    </div>
  )
}
