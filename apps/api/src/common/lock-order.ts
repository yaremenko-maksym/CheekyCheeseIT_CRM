import { asc, eq, inArray } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * Global lock order (PR #1623 fix round 3, SR-M-3 / SR-M-4): a transaction takes the `users` row
 * its later FK writes reference (an audit `actor_id`, `project_finance_settings.updated_by`) before
 * any project or team row. `FOR KEY SHARE` is the lock those writes take anyway, so the only thing
 * it adds is the order: it waits on a `FOR UPDATE` holder of that user (project unarchive and user
 * archive lock the senior first, then his project) before it holds the project, not after.
 * Never call it for a user the same transaction later locks `FOR UPDATE`: two such transactions
 * would deadlock on the upgrade.
 */
export async function lockUserRowFirst(tx: DrizzleTx, userId: string): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('key share')
}

/**
 * `lockUserRowFirst` for several users, in ascending id order. Returns the rows as read under the
 * lock: user archive holds its row `FOR UPDATE` until it commits, so `archivedAt` is settled here.
 */
export async function lockUserRowsFirst(
  tx: DatabaseService['db'] | DrizzleTx,
  userIds: readonly string[],
): Promise<Array<{ archivedAt: Date | null }>> {
  return tx
    .select({ archivedAt: users.archivedAt })
    .from(users)
    .where(inArray(users.id, [...userIds]))
    .orderBy(asc(users.id))
    .for('key share')
}
