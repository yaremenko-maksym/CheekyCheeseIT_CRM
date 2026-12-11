import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { DocumentCategory } from '@crm/shared'
import type { CategoryFilter, DocumentView, Role, StatusTab } from './types'

// Deep-link params:
//   - `openDocId` — open DocumentDetailDialog for the matching document
//     id once the list query resolves (used by audit/restore links).
//   - `openTx` — INVOICE-only: open InvoiceDetailDialog for that
//     transaction id (used by notifications «инвойс подписан» / «ожидает
//     подписи»). Also auto-narrows the category filter to INVOICE so the
//     surrounding list reflects the deep-link target.
export const VIEW_STORAGE_KEY = 'crm.documents.view'

export function getStoredView(): DocumentView {
  try {
    const v = typeof window !== 'undefined' ? localStorage.getItem(VIEW_STORAGE_KEY) : null
    return v === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

export function setStoredView(v: DocumentView): void {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, v)
  } catch {
    // ignore — storage may be blocked
  }
}

// task-i18n-stage3e-pr1: the page's OWN local category map is gone —
// category text now comes from the shared hub (`CATEGORY_LABEL_MESSAGES`,
// `components/documents/document-labels.ts`), the single canon
// `upload-document-dialog.tsx`/`document-detail-dialog.tsx` migrate onto in
// their own PRs (COPY-H-docs-3).

/**
 * Status-tab labels (ADMIN-only tri-state toggle above the toolbar). Kept
 * local to this route — unlike the category/status canon in `document-
 * labels.ts`, nothing else in the wave (e) perimeter renders these three
 * words.
 */
export const STATUS_TAB_LABEL_MESSAGES = {
  ALL: msg`Усі`,
  ACTIVE: msg`Активні`,
  ARCHIVED: msg`Архів`,
} satisfies Record<StatusTab, MessageDescriptor>

/**
 * RBAC visibility per spec table «Видимость табов по ролям».
 * Maps Role → set of categories that role may see in the dropdown.
 * INVOICE is exposed to all roles except HR — the backend scopes the list
 * to "own invoices" for non-ADMIN (where ownerId == viewer.id),
 * and HR is never an invoice owner, so the tab would always be empty for HR.
 */
export const TAB_VISIBILITY: Record<Role, DocumentCategory[]> = {
  ADMIN: ['RESUME', 'SCAN', 'CONTRACT', 'RECEIPT', 'INVOICE'],
  SENIOR: ['RESUME', 'SCAN', 'CONTRACT', 'RECEIPT', 'INVOICE'],
  JUNIOR: ['RESUME', 'SCAN', 'CONTRACT', 'INVOICE'],
  HR: ['RESUME', 'SCAN', 'CONTRACT'],
  // Drop role - phase 1 (backend): documents UX for DROP ships in a later
  // phase. Mirror the SENIOR set so the page renders without runtime crash.
  DROP: ['RESUME', 'SCAN', 'CONTRACT', 'RECEIPT', 'INVOICE'],
  // Manager-role plan PR 3b (#1581): the API reads a MANAGER the RESUME / SCAN of his readable
  // people and the CONTRACT of his projects; his own RECEIPT stays off this page. Issue #1615
  // group 5 (owner D3): his INVOICE tab lists `GET /api/invoices` (his own + his money scope).
  MANAGER: ['RESUME', 'SCAN', 'CONTRACT', 'INVOICE'],
}

/**
 * Which categories does this role actually upload through /documents?
 * (RECEIPT is uploaded from the Finance dialogs.)
 */
export const UPLOADABLE_PER_ROLE: Record<Role, DocumentCategory[]> = {
  ADMIN: ['RESUME', 'SCAN', 'CONTRACT'],
  SENIOR: ['RESUME', 'SCAN', 'CONTRACT'],
  JUNIOR: ['RESUME', 'SCAN'],
  HR: ['RESUME', 'SCAN'],
  // Drop role - phase 1 (backend): drop document UX ships in a later phase.
  DROP: ['RESUME', 'SCAN', 'CONTRACT'],
  // Owner 2026-12-05: RESUME / SCAN for a person exclusively his — the header picks the owner from
  // the API `?writable=true` list. The API refuses his own RESUME / SCAN (shared matrix).
  MANAGER: ['RESUME', 'SCAN'],
}

export function canSeeOwnerFilter(role: Role): boolean {
  // MANAGER: GET /users answers his read scope only, and the API list never widens on an owner filter.
  return role === 'ADMIN' || role === 'HR' || role === 'MANAGER'
}

/**
 * Issue #1615 group 5 (owner D3): a MANAGER's INVOICE tab is fed by `GET /api/invoices` (his own
 * plus his money scope), not by the documents API, which keeps INVOICE PDFs owner-only for him.
 */
export function isManagerInvoiceFeed(role: Role, category: CategoryFilter): boolean {
  return role === 'MANAGER' && category === 'INVOICE'
}

/** The owner filter narrows documents only; the MANAGER invoice feed is already scoped by the API. */
export function showsOwnerFilter(role: Role, category: CategoryFilter): boolean {
  return canSeeOwnerFilter(role) && !isManagerInvoiceFeed(role, category)
}

/**
 * Returns the initial category filter for the documents page.
 *
 * Priority:
 *   1. Explicit deep-link `?category=<X>` — always wins.
 *   2. Otherwise 'ALL' for every role.
 *
 * Exported for unit testing; no React dependencies.
 */
export function initialCategoryForRole(
  role: Role,
  deepLinkCategory: DocumentCategory | undefined,
): CategoryFilter {
  if (deepLinkCategory !== undefined) return deepLinkCategory
  // AC3: default = 'ALL' for every role; each starts on "Все категории"
  // and narrows down via the dropdown.
  void role // role kept in signature for possible future per-role defaults
  return 'ALL'
}
