import { getManagerScope } from '../common/manager-scope'
import type { DatabaseService } from '../database/database.service'

/**
 * Manager-role plan PR 3b (part 2): a MANAGER runs sourcing only for the people he reads
 * (`getManagerScope.readableUserIds` — his live teams' active members, his live projects' senior,
 * drop and active members, and the untied users he created). True when at least one of `userIds`
 * is readable; an empty list is never in scope.
 */
export async function managerReadsAnyOf(
  db: DatabaseService,
  managerId: string,
  userIds: readonly string[],
): Promise<boolean> {
  const { readableUserIds } = await getManagerScope(db, managerId)
  return userIds.some((id) => readableUserIds.has(id))
}
