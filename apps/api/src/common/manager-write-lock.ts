import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'

import { apiError } from './api-error'
import { isExclusivelyMine } from './manager-scope'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * The MANAGER write lock (PR 3 `lockProjectStaff`, PR 3b-1 Concurrency design): inside the write
 * transaction, lock the user's `users` row `FOR UPDATE` (it conflicts with the `FOR KEY SHARE` a
 * membership insert takes on it, so no tie can be added mid-write), then re-check on the same
 * transaction that he is still exclusively the MANAGER's. No-op (no query) for any other role.
 * Returns the locked row for a caller that re-validates it; `undefined` for a non-MANAGER.
 */
export async function lockExclusiveForManager(
  tx: DrizzleTx,
  actor: { id: string; role: string },
  userId: string,
): Promise<{ role: string; archivedAt: Date | null } | undefined> {
  if (actor.role !== 'MANAGER') return undefined
  const [locked] = await tx
    .select({ role: users.role, archivedAt: users.archivedAt })
    .from(users)
    .where(eq(users.id, userId))
    .for('update')
  if (!(await isExclusivelyMine({ db: tx }, actor.id, userId))) {
    throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
  }
  return locked
}
