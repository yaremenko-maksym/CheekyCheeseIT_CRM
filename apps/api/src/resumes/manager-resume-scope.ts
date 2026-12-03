import type { SessionUser } from '@crm/shared'

import { getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import type { DatabaseService } from '../database/database.service'
import type { ManagerResumeScope } from './resume-access'

/**
 * Manager-role plan PR 3b: the DB half of the MANAGER resume rule (`resume-access.ts`). Resolved
 * per target senior; every other viewer gets `undefined` and no query runs.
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
