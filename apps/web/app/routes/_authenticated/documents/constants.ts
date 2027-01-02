import type { DocumentCategory } from '@crm/shared'
import type { CategoryFilter, Role } from './types'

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
  // Owner 2026-12-05: RESUME / SCAN for a person exclusively his; the upload form picks the owner from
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
