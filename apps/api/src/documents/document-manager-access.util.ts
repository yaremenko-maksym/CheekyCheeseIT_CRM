import { HttpStatus } from '@nestjs/common'
import { and, eq, inArray, lte, type SQL } from 'drizzle-orm'
import type { DocumentCategory } from '@crm/shared'
import { apiError } from '../common/api-error'
import { getManagerProjectIds, getManagerScope } from '../common/manager-scope'
import type { DatabaseService } from '../database/database.service'
import { documents, nonDeletedTransactions, users } from '../database/schema'
import {
  assertManagerReceiptUpload,
  managerOutOfScopeError,
} from '../finance/manager-cash-write.policy'
import { isFormerPartner } from '../finance/manager-money-scope.util'
import { LEGACY_LAST_PERIOD_MONTH } from '../finance/period-month.util'
import { assertManagersLiveProject } from '../projects/project-access.service'
import { assertManagerMayWriteUser } from '../users/manager-user-writes'
import { MANAGER_READABLE_TARGET_ROLES } from '../users/users-access.service'
import { assertCanUpload } from './document-upload-rbac.util'

/**
 * Manager-role plan PR 3b, part 3 (owner answer Q-E, plan AC 1): the documents a MANAGER reaches
 * beyond his own rows.
 *
 * - RESUME / SCAN: of a user in his read scope with a role he may read (SENIOR | JUNIOR | HR | DROP),
 *   the same people his profile view reads.
 * - CONTRACT (an uploaded project contract): of a project he manages, archived included (#1615 g3).
 * - LOGO: read, as SENIOR and HR read it.
 * - RECEIPT, AVATAR, INVOICE: his own rows only (the clauses every role has). The signed employee
 *   contracts (virtual entries) stay his own: a stored snapshot carries payout requisites (PR body,
 *   decision brief). One read-only exception: a former partner opens by id the RECEIPT of a
 *   pre-cutoff transaction (`formerPartnerReadsReceipt`).
 *
 * Uploads: RESUME / SCAN for a user exclusively his (`isExclusivelyMine`, AC 4) whose role he reads
 * (#1595 SO-1: never a document he could not see afterwards); a RECEIPT of his own for a cash row he
 * may bind it to (owner D-RECEIPT, PR 7b: `isManagerReceiptBindable`); a LOGO of the manager's own,
 * for a live project they manage or for one not created yet (owner 2026-12-27); every other upload
 * follows the shared matrix, where a MANAGER uploads an own avatar only.
 */
export type ManagerDocumentScope = { userIds: string[]; projectIds: string[] }

export async function getManagerDocumentScope(
  db: DatabaseService,
  managerId: string,
): Promise<ManagerDocumentScope> {
  const [{ readableUserIds }, projectIds] = await Promise.all([
    getManagerScope(db, managerId),
    getManagerProjectIds(db, managerId),
  ])
  if (readableUserIds.size === 0) return { userIds: [], projectIds }
  const rows = await db.db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(inArray(users.id, [...readableUserIds]))
  const userIds = rows.filter((r) => MANAGER_READABLE_TARGET_ROLES.has(r.role)).map((r) => r.id)
  return { userIds, projectIds }
}

/** The list clauses `buildVisibilityClause` adds for a MANAGER; an empty id list adds none. */
export function managerVisibilityClauses(
  scope: ManagerDocumentScope,
  category?: DocumentCategory,
): SQL[] {
  const clauses: SQL[] = []
  for (const personal of ['RESUME', 'SCAN'] as const) {
    if ((!category || category === personal) && scope.userIds.length > 0) {
      clauses.push(
        and(eq(documents.category, personal), inArray(documents.ownerId, scope.userIds))!,
      )
    }
  }
  if ((!category || category === 'CONTRACT') && scope.projectIds.length > 0) {
    clauses.push(
      and(eq(documents.category, 'CONTRACT'), inArray(documents.projectId, scope.projectIds))!,
    )
  }
  if (!category || category === 'LOGO') clauses.push(eq(documents.category, 'LOGO'))
  return clauses
}

/**
 * The by-id twin of `managerVisibilityClauses` (download, preview, thumbnail). The by-id gate also
 * asks `formerPartnerReadsReceipt`, which has no list twin.
 */
export function managerSeesDocument(
  scope: ManagerDocumentScope,
  doc: { category: DocumentCategory; ownerId: string; projectId: string | null },
): boolean {
  switch (doc.category) {
    case 'RESUME':
    case 'SCAN':
      return scope.userIds.includes(doc.ownerId)
    case 'CONTRACT':
      return scope.projectIds.some((id) => id === doc.projectId)
    case 'LOGO':
      return true
    default:
      return false
  }
}

/**
 * Upload RBAC for a MANAGER; 403 when refused, except a RECEIPT for his payable salary that carries
 * a receipt he did not bind (409 `FINANCE_MANAGER_RECEIPT_CHANGED`). `transactionId`: the cash row
 * a RECEIPT is for; `projectId`: the project the upload names (a RECEIPT's must be that row's own, a
 * LOGO's a live project of the manager).
 */
export async function assertManagerMayUpload(
  db: DatabaseService,
  managerId: string,
  category: DocumentCategory,
  ownerId: string,
  transactionId?: string,
  projectId?: string | null,
): Promise<void> {
  if (category === 'RECEIPT') {
    if (ownerId !== managerId) {
      throw apiError('DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY', HttpStatus.FORBIDDEN)
    }
    // D-RECEIPT (fix round 4, SR-M-5 + SO-3): only a row a bind path accepts for him and its own
    // project; every refusal is before any storage write, the scope 403 except his payable salary
    // carrying a receipt he did not bind (the 409 `FINANCE_MANAGER_RECEIPT_CHANGED`, fix round 10).
    // No row named is the scope 403.
    if (!transactionId) throw managerOutOfScopeError()
    await assertManagerReceiptUpload(db.db, managerId, transactionId, projectId)
    return
  }
  if ((category === 'RESUME' || category === 'SCAN') && ownerId !== managerId) {
    await assertManagerMayWriteUser(db, managerId, ownerId)
    // #1595 SO-1: default-deny for a placeable role he cannot read (none in the role enum today, a
    // future role); the same 403 as a stranger, so a refusal here is no existence oracle.
    const [owner] = await db.db
      .select({ role: users.role })
      .from(users)
      .where(eq(users.id, ownerId))
    if (!owner || !MANAGER_READABLE_TARGET_ROLES.has(owner.role)) {
      throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
    }
    return
  }
  if (category === 'LOGO' && ownerId === managerId) {
    // The create and hire forms upload before the project exists, so they name none.
    if (!projectId) return
    await assertManagersLiveProject(db, managerId, projectId)
    return
  }
  assertCanUpload('MANAGER', managerId, category, ownerId)
}

/**
 * Former partner history (design 2026-12-12 §5.1, fix round 1 F2): a former partner (server-side
 * `isFormerPartner`) READS the RECEIPT of a live transaction up to `LEGACY_LAST_PERIOD_MONTH` (the
 * rows his history read admits), whoever uploaded it. By-id only (download, preview, thumbnail):
 * upload (`assertManagerMayUpload`) and delete keep their own checks, the list keeps his own rows.
 */
export async function formerPartnerReadsReceipt(
  db: DatabaseService,
  managerId: string,
  doc: { id: string; category: DocumentCategory },
): Promise<boolean> {
  if (doc.category !== 'RECEIPT') return false
  if (!(await isFormerPartner(db.db, managerId))) return false
  // The VIEW keeps a deleted row out: his history read never shows one either.
  const rows = await db.db
    .select({ id: nonDeletedTransactions.id })
    .from(nonDeletedTransactions)
    .where(
      and(
        eq(nonDeletedTransactions.receiptDocumentId, doc.id),
        lte(nonDeletedTransactions.periodMonth, LEGACY_LAST_PERIOD_MONTH),
      ),
    )
    .limit(1)
  return rows.length > 0
}
