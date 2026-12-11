/**
 * documents-filter-sort.ts — pure, side-effect-free helpers for the
 * /documents search and sort toolbar (AC6, task-documents-search-sort).
 *
 * Both functions return a NEW array and never mutate their input.
 * They operate on the already RBAC-filtered list returned by useDocuments()
 * so no backend calls are made — this is purely client-side presentation logic.
 */
import { msg } from '@lingui/core/macro'
import type { I18n, MessageDescriptor } from '@lingui/core'
import { compareNames, type Document, type InvoiceListItem, type Locale } from '@crm/shared'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'

// ---------------------------------------------------------------------------
// Sort key union
// ---------------------------------------------------------------------------

export type SortKey = 'date_desc' | 'date_asc' | 'name_asc' | 'name_desc' | 'size_desc' | 'size_asc'

/**
 * task-i18n-stage3a (Task 2), Step 3 — new canon (Шаблон A). `msg` (module
 * level, `@lingui/core/macro`) fixes each option's SOURCE (`uk`) text as a
 * `MessageDescriptor`; resolve with `i18n._(label)` via `useLingui()` at
 * the point of render — never call `t`/`plural` at module level (Global
 * Constraints).
 *
 * fix-round 1 (COPY-M-6): one syntax per pair — date/size options both read
 * "<order> first", name options both read "<field>: <direction>". The
 * earlier draft mixed three different schemes across six items and, in uk,
 * "За ім’ям: за зростанням" stacked two "за"s and "Розмір: більше" left
 * "more/less THAN WHAT" unanswered where en's "largest first" already
 * settled it.
 *
 * task-i18n-stage3e-pr1: the legacy plain `Array<{ value, label: string }>`
 * export (still Russian) that used to sit above this one is gone —
 * `documents.tsx`, its only consumer, now reads `SORT_OPTION_MESSAGES`
 * directly (`i18n._(opt.label)` at render time).
 */
export const SORT_OPTION_MESSAGES: Array<{ value: SortKey; label: MessageDescriptor }> = [
  { value: 'date_desc', label: msg`Спочатку нові` },
  { value: 'date_asc', label: msg`Спочатку старі` },
  { value: 'name_asc', label: msg`Ім’я: А–Я` },
  { value: 'name_desc', label: msg`Ім’я: Я–А` },
  { value: 'size_desc', label: msg`Спочатку більші` },
  { value: 'size_asc', label: msg`Спочатку менші` },
]

export const DEFAULT_SORT: SortKey = 'date_desc'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Search/sort run on what the user SEES: the filename (unicode-preserved
 *  original, or the sanitised ASCII name for rows that pre-date migration
 *  0011), or — for a virtual employee contract (i18n server-text PR2) — the
 *  catalog name rendered in the viewer's locale. */
function resolveDisplayName(doc: Document, i18n: I18n): string {
  return getDocumentDisplayName(i18n, doc)
}

// ---------------------------------------------------------------------------
// filterDocuments
// ---------------------------------------------------------------------------

/**
 * Case-insensitive substring filter against the displayed name (`originalName ?? name`, or the rendered contract name).
 * Empty / whitespace-only query returns the full list unchanged (new array
 * reference via slice so callers can use the result safely in useMemo).
 */
export function filterDocuments(docs: Document[], query: string, i18n: I18n): Document[] {
  const trimmed = query.trim()
  if (!trimmed) return docs.slice()
  const lower = trimmed.toLowerCase()
  return docs.filter((doc) => resolveDisplayName(doc, i18n).toLowerCase().includes(lower))
}

// ---------------------------------------------------------------------------
// sortDocuments
// ---------------------------------------------------------------------------

/**
 * Sort `docs` by `key`. Returns a NEW array (no mutation).
 *
 * Stability guarantee: JavaScript Array.prototype.sort is stable in V8 (Node ≥ 11)
 * and in every modern browser, so equal keys preserve the original order.
 *
 * Name sort uses `compareNames(locale)` (`@crm/shared`) instead of a
 * hardcoded `localeCompare(…, 'ru')` — task-i18n-stage2-task8 (audit §2,
 * COPY-M-core-15): for `uk`, letters `і`/`ї`/`є`/`ґ` don't collate correctly
 * under the `ru` collation, and a hardcoded locale here would silently mis-
 * order names on the `en`/`uk` interface once it ships.
 */
export function sortDocuments(
  docs: Document[],
  key: SortKey,
  locale: Locale,
  i18n: I18n,
): Document[] {
  const copy = docs.slice()
  const compare = compareNames(locale)

  switch (key) {
    case 'date_desc':
      copy.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      break
    case 'date_asc':
      copy.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      break
    case 'name_asc':
      copy.sort((a, b) => compare(resolveDisplayName(a, i18n), resolveDisplayName(b, i18n)))
      break
    case 'name_desc':
      copy.sort((a, b) => compare(resolveDisplayName(b, i18n), resolveDisplayName(a, i18n)))
      break
    case 'size_desc':
      copy.sort((a, b) => b.sizeBytes - a.sizeBytes)
      break
    case 'size_asc':
      copy.sort((a, b) => a.sizeBytes - b.sizeBytes)
      break
  }

  return copy
}

/**
 * The MANAGER invoice feed reuses the page's search and sort: search matches the counterparty
 * name, name sort orders by it, size sort orders by amount (an invoice has no file size here).
 */
export function filterAndSortInvoices(
  items: InvoiceListItem[],
  query: string,
  key: SortKey,
  locale: Locale,
): InvoiceListItem[] {
  const q = query.trim().toLowerCase()
  const result = q
    ? items.filter((i) => i.counterpartyName.toLowerCase().includes(q))
    : items.slice()
  const compare = compareNames(locale)
  const time = (i: InvoiceListItem) => new Date(i.createdAt).getTime()
  const byKey: Record<SortKey, (a: InvoiceListItem, b: InvoiceListItem) => number> = {
    date_desc: (a, b) => time(b) - time(a),
    date_asc: (a, b) => time(a) - time(b),
    name_asc: (a, b) => compare(a.counterpartyName, b.counterpartyName),
    name_desc: (a, b) => compare(b.counterpartyName, a.counterpartyName),
    size_desc: (a, b) => Number(b.amount) - Number(a.amount),
    size_asc: (a, b) => Number(a.amount) - Number(b.amount),
  }
  return result.sort(byKey[key])
}
