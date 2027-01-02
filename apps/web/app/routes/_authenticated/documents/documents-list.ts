import { formatDate, type Document, type DocumentCategory, type Locale } from '@crm/shared'
import type { CategoryFilter } from './types'

/** Rows per batch (touch) and per page (desktop), spec §4. */
export const PAGE_SIZE = 50

const SECTION_ORDER: readonly DocumentCategory[] = [
  'CONTRACT',
  'RESUME',
  'SCAN',
  'RECEIPT',
  'INVOICE',
  'AVATAR',
  'LOGO',
]

export interface DocumentSection {
  category: DocumentCategory
  /** Every row of the section, also the ones outside the drawn window. */
  total: number
  docs: Document[]
}

export interface DocumentFilters {
  archive: boolean
  category: CategoryFilter
  /** `ALL` or a user id. */
  ownerId: string
}

/** The archive query answers active and deleted rows together, so the state is always checked here. */
export function narrowDocuments(docs: Document[], filters: DocumentFilters): Document[] {
  return docs.filter(
    (d) =>
      (d.deletedAt !== null) === filters.archive &&
      (filters.category === 'ALL' || d.category === filters.category) &&
      (filters.ownerId === 'ALL' || d.ownerId === filters.ownerId),
  )
}

/** Sections in the screen's order; the order of the rows inside a section is the caller's sort. */
export function groupByCategory(docs: Document[]): DocumentSection[] {
  return SECTION_ORDER.flatMap((category) => {
    const own = docs.filter((d) => d.category === category)
    return own.length > 0 ? [{ category, total: own.length, docs: own }] : []
  })
}

/** Rows `from` (inclusive) to `to` (exclusive), counted through the sections; totals stay whole. */
export function sliceSections(
  sections: DocumentSection[],
  from: number,
  to: number,
): DocumentSection[] {
  let before = 0
  return sections.flatMap((section) => {
    const docs = section.docs.slice(Math.max(0, from - before), Math.max(0, to - before))
    before += section.total
    return docs.length > 0 ? [{ ...section, docs }] : []
  })
}

export type PageSlot = number | 'gap-start' | 'gap-end'

/** Seven slots at most, and always seven when there are more pages, so the arrows never move. */
export function pageSlots(page: number, pages: number): PageSlot[] {
  const run = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i)
  if (pages <= 7) return run(1, pages)
  if (page <= 4) return [...run(1, 5), 'gap-end', pages]
  if (page >= pages - 3) return [1, 'gap-start', ...run(pages - 4, pages)]
  return [1, 'gap-start', ...run(page - 1, page + 1), 'gap-end', pages]
}

interface Named {
  id: string
  displayName: string
}

/**
 * Owner names by user id. A document carries only its owner's id, so the name comes from the
 * viewer, the users list (roles that may read it) or a row the owner uploaded; nobody is guessed.
 */
export function ownerNames(
  docs: Document[],
  users: readonly Named[] | undefined,
  viewer: Named,
): Map<string, string> {
  const names = new Map<string, string>()
  for (const d of docs) {
    if (d.uploadedBy === d.ownerId && d.uploadedByDisplayName) {
      names.set(d.ownerId, d.uploadedByDisplayName)
    }
  }
  users?.forEach((u) => names.set(u.id, u.displayName))
  names.set(viewer.id, viewer.displayName)
  return names
}

/** «17.11», and «17.11.25» for a date of another year. */
export function listDate(iso: string, locale: Locale, now: Date = new Date()): string {
  const date = formatDate(iso, locale, 'shortYY')
  return new Date(iso).getFullYear() === now.getFullYear() ? date.slice(0, 5) : date
}
