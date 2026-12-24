import { Trans, useLingui } from '@lingui/react/macro'
import type { Document, SessionUser } from '@crm/shared'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'
import { Skeleton } from '@/components/ui/skeleton'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { listDate, type DocumentSection } from '../documents-list'
import { SECTION_MESSAGES } from '../messages'
import { getDocumentRowActions } from '../row-actions'
import { DocumentPill } from './DocumentPill'
import { DocumentRowMenu, type DocumentHandlers } from './DocumentRowMenu'
import { FileTypeIcon } from './FileTypeIcon'

export const SKELETON_ROWS = 8

// Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
const TH = 'px-3 py-2 text-left text-xs font-medium text-muted-foreground'
// Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
const TD = 'px-3 py-2.5 align-top leading-5'
/** «Розмір» needs a wide table: it goes when the panel stands beside the list and at 1024 px. */
// Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
const SIZE_CELL = 'hidden @min-[900px]:table-cell'
// Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
const FIGURE = 'whitespace-nowrap tabular-nums text-muted-foreground'

function DeskRow({
  doc,
  viewer,
  owner,
  showOwner,
  selected,
  handlers,
}: {
  doc: Document
  viewer: SessionUser
  owner: string | undefined
  showOwner: boolean
  selected: boolean
  handlers: DocumentHandlers
}) {
  const { i18n } = useLingui()
  const locale = useLocale()
  return (
    <tr
      data-testid="document-row"
      data-doc-id={doc.id}
      // A press anywhere in the row opens it; the name button is the keyboard and screen reader way.
      // Menu items live in a portal but bubble through React, so only presses inside the row count.
      onClick={(e) => {
        const target = e.target as Element
        if (e.currentTarget.contains(target) && !target.closest('button')) handlers.onOpen(doc)
      }}
      className={cn(
        // Stryker disable next-line StringLiteral: a colour class, which no unit test can see
        'cursor-pointer border-t border-border/80 hover:bg-accent/50',
        // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator: a colour class, which no unit test can see; `aria-current` carries the open row
        selected && 'bg-accent shadow-[inset_2px_0_0_var(--primary)] hover:bg-accent',
      )}
    >
      <td className={TD}>
        <div className="flex items-start gap-2">
          <FileTypeIcon
            mimeType={doc.mimeType}
            className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
          />
          <button
            type="button"
            data-testid="document-row-title"
            aria-current={selected || undefined}
            onClick={() => handlers.onOpen(doc)}
            className={cn(
              // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
              'min-w-0 rounded-sm text-left leading-5 [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11',
              // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator,EqualityOperator: colour only; the badge carries the state
              doc.deletedAt !== null && 'text-muted-foreground',
            )}
          >
            {getDocumentDisplayName(i18n, doc)}
          </button>
        </div>
      </td>
      {showOwner ? (
        // Stryker disable next-line StringLiteral: colour and wrapping only
        <td className={cn(TD, 'text-muted-foreground [overflow-wrap:anywhere]')}>{owner}</td>
      ) : null}
      <td className={cn(TD, FIGURE)}>{listDate(doc.createdAt, locale)}</td>
      <td className={cn(TD, SIZE_CELL, FIGURE)}>
        {doc.sizeBytes > 0 ? formatBytes(doc.sizeBytes, locale) : null}
      </td>
      <td className={TD}>
        <span className="flex h-5 items-center">
          <DocumentPill doc={doc} />
        </span>
      </td>
      <td className="px-1.5 py-0.5 align-top">
        <DocumentRowMenu
          doc={doc}
          actions={getDocumentRowActions(doc, viewer)}
          handlers={handlers}
          className="h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11"
        />
      </td>
    </tr>
  )
}

/** The desktop table (spec §3.3): fixed tracks, one group of rows per category. */
export function DocumentsDeskTable({
  sections,
  loading,
  viewer,
  owners,
  showOwner,
  selectedId,
  handlers,
}: {
  /** The rows of the current page. */
  sections: DocumentSection[]
  /** Draws skeleton rows in the same tracks. */
  loading: boolean
  viewer: SessionUser
  owners: ReadonlyMap<string, string>
  showOwner: boolean
  selectedId: string | null
  handlers: DocumentHandlers
}) {
  const { i18n } = useLingui()
  return (
    <table data-testid="documents-list-view" className="w-full table-fixed border-collapse text-sm">
      <colgroup>
        <col />
        {showOwner ? <col className="w-[170px]" /> : null}
        <col className="w-[84px]" />
        <col className="hidden w-[92px] @min-[900px]:table-column" />
        <col className="w-[164px]" />
        <col className="w-[48px] pointer-coarse:w-[56px]" />
      </colgroup>
      <thead className="sticky top-0 z-[2] bg-card">
        <tr>
          <th scope="col" className={TH}>
            <Trans>Назва</Trans>
          </th>
          {showOwner ? (
            <th scope="col" className={TH}>
              <Trans>Власник</Trans>
            </th>
          ) : null}
          <th scope="col" className={TH}>
            <Trans>Дата</Trans>
          </th>
          <th scope="col" className={cn(TH, SIZE_CELL)}>
            <Trans>Розмір</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Статус</Trans>
          </th>
          <th scope="col" className={TH}>
            <span className="sr-only">
              <Trans>Дії</Trans>
            </span>
          </th>
        </tr>
      </thead>
      {loading ? (
        <tbody aria-hidden>
          {Array.from({ length: SKELETON_ROWS }, (_, i) => (
            <tr key={i} data-testid="document-skeleton" className="h-10 border-t border-border/80">
              <td className={TD}>
                <Skeleton className="h-3.5 w-3/5" />
              </td>
              {showOwner ? (
                <td className={TD}>
                  <Skeleton className="h-3.5 w-24" />
                </td>
              ) : null}
              <td className={TD}>
                <Skeleton className="h-3.5 w-10" />
              </td>
              <td className={cn(TD, SIZE_CELL)}>
                <Skeleton className="h-3.5 w-12" />
              </td>
              <td className={TD}>
                <Skeleton className="h-3.5 w-20" />
              </td>
              <td />
            </tr>
          ))}
        </tbody>
      ) : (
        sections.map((section) => (
          <tbody key={section.category}>
            <tr data-testid="documents-section" className="border-t border-border/80">
              <th
                scope="rowgroup"
                // «Розмір» has its own cell below: a span over a hidden column would add an empty one.
                colSpan={showOwner ? 5 : 4}
                className="px-3 pb-1.5 pt-2.5 text-left text-xs font-medium uppercase leading-4 tracking-wide text-muted-foreground"
              >
                {i18n._(SECTION_MESSAGES[section.category])}
                <span className="ml-2 tabular-nums">{section.total}</span>
              </th>
              <td className={SIZE_CELL} />
            </tr>
            {section.docs.map((doc) => (
              <DeskRow
                key={doc.id}
                doc={doc}
                viewer={viewer}
                owner={owners.get(doc.ownerId)}
                showOwner={showOwner}
                selected={doc.id === selectedId}
                handlers={handlers}
              />
            ))}
          </tbody>
        ))
      )}
    </table>
  )
}
