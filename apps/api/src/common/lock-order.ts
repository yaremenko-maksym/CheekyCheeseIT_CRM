import { asc, eq, inArray } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { users, type User } from '../database/schema'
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
 * Several user rows, in ascending id order, under a lock that a role change waits for and that waits
 * for one: the UPDATE of a `users` row takes `FOR NO KEY UPDATE`, which conflicts with both strengths.
 * User archive holds its row `FOR UPDATE` until it commits. So `role` and `archivedAt`, returned as
 * read under the lock, hold until the caller's COMMIT. Neither strength conflicts with the
 * `FOR KEY SHARE` of a foreign key, so an audit or notification insert never waits for it.
 */
export async function lockUserRowsFirst(
  tx: DatabaseService['db'] | DrizzleTx,
  userIds: readonly string[],
  strength: 'share' | 'no key update',
): Promise<Array<Pick<User, 'role' | 'archivedAt'>>> {
  return tx
    .select({ role: users.role, archivedAt: users.archivedAt })
    .from(users)
    .where(inArray(users.id, [...userIds]))
    .orderBy(asc(users.id))
    .for(strength)
}
