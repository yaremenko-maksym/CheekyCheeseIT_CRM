import { eq } from 'drizzle-orm'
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

/** Weakest first. */
const STRENGTHS = ['key share', 'share', 'no key update', 'update'] as const

/**
 * Every user row a transaction locks for a team write, in ONE ascending id order whatever the
 * strength of each: a transaction that locked the senior first and then his HRs would deadlock with
 * one that locks them by id while a role change waits between the two.
 *
 * An id given twice is locked once, in the strongest of its strengths: a weaker first lock would be
 * upgraded later, and two such transactions deadlock.
 *
 * From `'share'` up, a role change waits for the lock and the lock for a role change: the UPDATE of a
 * `users` row takes `FOR NO KEY UPDATE`, which conflicts with all three. User archive holds its row
 * `FOR UPDATE` until it commits. So `role` and `archivedAt`, returned as read under the lock, hold
 * until the caller's COMMIT. Only `'update'` conflicts with the `FOR KEY SHARE` of a foreign key: an
 * audit or notification insert that names the user waits for it, and never for the others.
 *
 * `'key share'` is that foreign key's own lock, taken early for the order alone (as
 * `lockUserRowFirst`): it waits for an archive, not for a role change, so nothing read under it holds.
 */
export async function lockUserRowsFirst(
  tx: DatabaseService['db'] | DrizzleTx,
  locks: Iterable<readonly [userId: string, strength: (typeof STRENGTHS)[number]]>,
): Promise<Array<Pick<User, 'id' | 'role' | 'archivedAt'>>> {
  // Lower case: a caller's uuid may not be, and the order must be the same for everyone.
  // Sorted weakest first: the last entry of an id, its strongest, is the one the Map keeps.
  const strengths = new Map(
    [...locks]
      .sort(([, a], [, b]) => STRENGTHS.indexOf(a) - STRENGTHS.indexOf(b))
      .map(([id, strength]) => [id.toLowerCase(), strength]),
  )
  const rows: Array<Pick<User, 'id' | 'role' | 'archivedAt'>> = []
  for (const id of [...strengths.keys()].sort()) {
    const [row] = await tx
      .select({ role: users.role, archivedAt: users.archivedAt })
      .from(users)
      .where(eq(users.id, id))
      .for(strengths.get(id)!)
    if (row) rows.push({ id, ...row })
  }
  return rows
}
