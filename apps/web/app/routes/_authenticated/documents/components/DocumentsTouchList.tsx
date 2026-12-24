import { useEffect, useRef, useTransition, type RefObject } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Document, SessionUser } from '@crm/shared'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'
import { Button } from '@/components/ui/button'
import { SectionHeader } from '@/components/ui/section-header'
import { Skeleton } from '@/components/ui/skeleton'
import { formatBytes } from '@/lib/format-bytes'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { PAGE_SIZE, listDate, sliceSections, type DocumentSection } from '../documents-list'
import { SECTION_MESSAGES } from '../messages'
import { getDocumentRowActions } from '../row-actions'
import { DocumentPill } from './DocumentPill'
import { DocumentRowMenu, type DocumentHandlers } from './DocumentRowMenu'
import { FileTypeIcon } from './FileTypeIcon'

/** The row's grid, shared with its skeleton: tile, text, the 44 px menu. */
const ROW_CLASS =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
  'relative grid min-h-16 grid-cols-[36px_minmax(0,1fr)_44px] gap-x-3 py-3 pl-4 pr-1 min-[360px]:grid-cols-[40px_minmax(0,1fr)_44px] before:absolute before:bottom-0 before:left-16 before:right-0 before:h-px before:bg-border/60 min-[360px]:before:left-17'
const TILE_CLASS =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class; the E2E measures it
  'flex size-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground min-[360px]:size-10'

export function TouchSkeletonRow() {
  return (
    <div data-testid="document-skeleton" aria-hidden className={ROW_CLASS}>
      <Skeleton className="size-9 rounded-lg min-[360px]:size-10" />
      <div className="flex flex-col gap-2 pt-1">
        <Skeleton className="h-3.5 w-3/5" />
        <Skeleton className="h-3 w-2/5" />
      </div>
    </div>
  )
}

function TouchRow({
  doc,
  viewer,
  owner,
  handlers,
}: {
  doc: Document
  viewer: SessionUser
  owner: string | undefined
  handlers: DocumentHandlers
}) {
  const { i18n } = useLingui()
  const locale = useLocale()
  return (
    <li data-testid="document-row" data-doc-id={doc.id} className={ROW_CLASS}>
      <span className={TILE_CLASS}>
        <FileTypeIcon mimeType={doc.mimeType} className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <div className="flex items-start gap-3">
          <button
            type="button"
            data-testid="document-row-title"
            onClick={() => handlers.onOpen(doc)}
            // The whole row is this button's target; the menu stands above it.
            className={cn(
              // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
              'min-w-0 flex-1 text-left text-base leading-[22px] [overflow-wrap:anywhere] after:absolute after:inset-0 active:after:bg-accent/50 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring',
              // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator,EqualityOperator: colour only; the badge carries the state
              doc.deletedAt !== null && 'text-muted-foreground',
            )}
          >
            {getDocumentDisplayName(i18n, doc)}
          </button>
          <span className="shrink-0 text-sm leading-[22px] tabular-nums text-muted-foreground">
            {listDate(doc.createdAt, locale)}
          </span>
        </div>
        <div className="flex min-h-[18px] items-start justify-between gap-3">
          <span className="flex min-w-0 flex-wrap gap-x-3 text-[13px] leading-[18px] text-muted-foreground">
            {owner ? <span className="[overflow-wrap:anywhere]">{owner}</span> : null}
            {doc.sizeBytes > 0 ? (
              <span className="whitespace-nowrap">{formatBytes(doc.sizeBytes, locale)}</span>
            ) : null}
          </span>
          <DocumentPill doc={doc} />
        </div>
      </div>
      <DocumentRowMenu
        doc={doc}
        actions={getDocumentRowActions(doc, viewer)}
        handlers={handlers}
        className="h-11 w-11 self-center"
      />
    </li>
  )
}

/** The rows of a phone or a tablet, 50 at a time (spec §3.1, §4). */
export function DocumentsTouchList({
  sections,
  total,
  shown,
  onShowMore,
  scroller,
  viewer,
  owners,
  handlers,
}: {
  sections: DocumentSection[]
  total: number
  shown: number
  onShowMore: () => void
  scroller: RefObject<HTMLElement | null>
  viewer: SessionUser
  /** Empty for a role that sees only its own documents. */
  owners: ReadonlyMap<string, string>
  handlers: DocumentHandlers
}) {
  const { t, i18n } = useLingui()
  const [mounting, startTransition] = useTransition()
  const root = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  /** The row that takes the focus with the next batch; -1 is none. */
  const focusRow = useRef(-1)
  const rest = total - shown
  const next = Math.min(PAGE_SIZE, rest)

  const showMore = useRef(onShowMore)
  useEffect(() => {
    showMore.current = onShowMore
  })
  useEffect(() => {
    if (!end.current) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry!.isIntersecting) startTransition(() => showMore.current())
      },
      // One more screen under the visible one.
      { root: scroller.current, rootMargin: '0px 0px 100% 0px' },
    )
    observer.observe(end.current)
    return () => observer.disconnect()
    // A new observer per batch: an end that is still in view reports itself again.
  }, [shown, total, scroller])

  // The button moves down or goes away with its batch, so the first new row takes the focus.
  useEffect(() => {
    root
      .current!.querySelectorAll<HTMLElement>('[data-testid="document-row-title"]')
      [focusRow.current]?.focus()
    focusRow.current = -1
  }, [shown])

  return (
    <div ref={root} data-testid="documents-list-view">
      {sliceSections(sections, 0, shown).map((section) => (
        <section key={section.category} aria-label={i18n._(SECTION_MESSAGES[section.category])}>
          <div data-testid="documents-section" className="sticky top-0 z-[2]">
            <SectionHeader trailing={section.total}>
              {i18n._(SECTION_MESSAGES[section.category])}
            </SectionHeader>
          </div>
          <ul>
            {section.docs.map((doc) => (
              <TouchRow
                key={doc.id}
                doc={doc}
                viewer={viewer}
                owner={owners.get(doc.ownerId)}
                handlers={handlers}
              />
            ))}
          </ul>
        </section>
      ))}
      {rest > 0 ? (
        <>
          <div ref={end} aria-hidden />
          {mounting ? (
            // Stryker disable next-line StringLiteral: drawn only while a transition is pending, which `act` never leaves on the screen
            <div role="status" aria-label={t`Завантаження ще документів`}>
              <TouchSkeletonRow />
              <TouchSkeletonRow />
              <TouchSkeletonRow />
            </div>
          ) : null}
          <div className="flex flex-col items-center gap-2 px-4 py-4">
            <p
              role="status"
              data-testid="documents-shown"
              className="text-[13px] tabular-nums text-muted-foreground"
            >
              <Trans>
                Показано {shown} з {total}
              </Trans>
            </p>
            <Button
              type="button"
              variant="secondary"
              className="h-11 px-5 tabular-nums"
              onClick={() => {
                focusRow.current = shown
                onShowMore()
              }}
            >
              <Trans>Показати ще {next}</Trans>
            </Button>
          </div>
        </>
      ) : null}
    </div>
  )
}
