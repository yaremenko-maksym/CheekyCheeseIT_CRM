import { HttpStatus } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'

import { apiError } from '../common/api-error'
import { getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import { lockExclusiveForManager } from '../common/manager-write-lock'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { canAccessResume, canConfirmResume, type ManagerResumeScope } from './resume-access'

/**
 * Manager-role plan PR 3b: the DB half of the MANAGER resume rule (`resume-access.ts`). Resolved
 * once per request for the target senior (PR #1580 round 1, CR-M-1); every other viewer gets
 * `undefined` and no query runs.
 */
export async function resolveManagerResumeScope(
  db: DatabaseService,
  viewer: Pick<SessionUser, 'id' | 'role'>,
  targetUserId: string,
): Promise<ManagerResumeScope | undefined> {
  if (viewer.role !== 'MANAGER') return undefined
  const { readableUserIds } = await getManagerScope(db, viewer.id)
  if (!readableUserIds.has(targetUserId)) return { readable: false, exclusive: false }
  return { readable: true, exclusive: await isExclusivelyMine(db, viewer.id, targetUserId) }
}

/** `canEdit` / `canConfirm` of a resume response: server-computed, never echoed from the client. */
export function resumeRights(
  viewer: Pick<SessionUser, 'id' | 'role'>,
  targetUserId: string,
  scope: ManagerResumeScope | undefined,
): { canEdit: boolean; canConfirm: boolean } {
  return {
    // Stryker disable next-line StringLiteral: equivalent — canAccessResume reads every mode but 'read' as a write, so '' and 'write' answer alike for every role
    canEdit: canAccessResume(viewer, targetUserId, 'write', scope),
    canConfirm: canConfirmResume(viewer, scope),
  }
}

/** The controller's upload pre-check (SR-L-4): the same write rule, before the body is read. */
export async function canWriteResume(
  db: DatabaseService,
  viewer: Pick<SessionUser, 'id' | 'role'>,
  targetUserId: string,
): Promise<boolean> {
  const scope = await resolveManagerResumeScope(db, viewer, targetUserId)
  return resumeRights(viewer, targetUserId, scope).canEdit
}

/** The first step of a write transaction (PR #1580 round 1, CR-H-2 / Concurrency design). */
export type ResumeWriteGate = (tx: DrizzleTx) => Promise<unknown>

/**
 * A MANAGER's resume write locks the senior's `users` row and re-checks that the senior is still
 * exclusively his, inside the write's own transaction. Every other role: no gate.
 * PR #1580 round 2 (S18-2): the locked row must still be a SENIOR, as `assertAccess` admitted it;
 * otherwise the same 404 `RESUME_SENIOR_ONLY`.
 */
export function resumeWriteGate(
  viewer: Pick<SessionUser, 'id' | 'role'>,
  targetUserId: string,
): ResumeWriteGate | undefined {
  if (viewer.role !== 'MANAGER') return undefined
  return async (tx) => {
    const senior = await lockExclusiveForManager(tx, viewer, targetUserId)
    if (senior?.role !== 'SENIOR') throw apiError('RESUME_SENIOR_ONLY', HttpStatus.NOT_FOUND)
  }
}

/**
 * Runs a single-statement write. With a gate it opens a transaction, runs the gate first, then the
 * write on the same handle; without one the write runs on the pool as before.
 */
export function gatedWrite<T>(
  db: DatabaseService,
  gate: ResumeWriteGate | undefined,
  write: (conn: DatabaseService['db'] | DrizzleTx) => Promise<T>,
): Promise<T> {
  if (!gate) return write(db.db)
  return db.db.transaction(async (tx) => {
    await gate(tx)
    return write(tx)
  })
}
