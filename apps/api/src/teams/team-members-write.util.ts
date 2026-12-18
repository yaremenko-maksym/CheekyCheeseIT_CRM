import { HttpStatus } from '@nestjs/common'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { isUniqueViolation } from '../database/pg-errors'
import { asc, eq, inArray } from 'drizzle-orm'
import { teamMembers, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * The one write that inserts `team_members` rows (backlog 408): one multi-row insert, a no-op on no
 * rows. Callers keep their own locks, checks, audit rows and notifications around it.
 *
 * Backlog 16: the partial unique index on (team_id, user_id) WHERE left_at IS NULL refuses a second
 * active row of one pair (two concurrent adds or rejoins). That 23505 becomes the API's
 * `TEAM_USER_ALREADY_MEMBER` 409; any other error is rethrown untouched. Only `team_members` is
 * written here, so a unique violation can only be that pair.
 *
 * A pair repeated inside `rows` (`hrIds: [H2, H2]`) is written once: it conflicts with nobody. The
 * key is lowercased because the API accepts an uppercase uuid and Postgres stores the same value.
 */
export async function addTeamMembers(
  handle: DatabaseService['db'] | DrizzleTx,
  rows: ReadonlyArray<{ teamId: string; userId: string }>,
): Promise<void> {
  if (rows.length === 0) return
  // Stryker disable next-line MethodExpression: equivalent, the key is only compared with itself, so upper case folds the same pairs
  const byPair = new Map(rows.map((r) => [`${r.teamId}:${r.userId}`.toLowerCase(), r]))
  try {
    await handle.insert(teamMembers).values([...byPair.values()])
  } catch (err) {
    throwMappedUniqueViolation(err)
  }
}

/**
 * The one write that reactivates a LEFT `team_members` row (`leftAt` back to null): `addTeamMember`
 * and `TeamReconcileService.upsertTeamMemberTx`. Same 23505 mapping as `addTeamMembers`: with the
 * partial unique index, reviving an old row while another row of the pair is active is the same
 * "already a member" conflict, a 409, not a raw 500.
 */
export async function reactivateTeamMember(
  handle: DatabaseService['db'] | DrizzleTx,
  memberId: string,
): Promise<void> {
  try {
    await handle.update(teamMembers).set({ leftAt: null }).where(eq(teamMembers.id, memberId))
  } catch (err) {
    throwMappedUniqueViolation(err)
  }
}

/**
 * Backlog 503(b), owner decision: an archived user (employment ended) joins no team, the team twin of
 * the projects `assertCanAddMember` refusal. Every team add path calls it on the user row it already
 * reads (the fast answer). The paths of `TeamsService` and the rejoin repeat it on the row read under
 * a lock inside the write (the binding answer): `lockJoiningUsers`, or their own `FOR UPDATE` read.
 */
export function assertCanJoinTeam(user: { archivedAt: Date | null }): void {
  if (user.archivedAt) throw apiError('ARCHIVED_USER_CANNOT_JOIN_TEAM', HttpStatus.BAD_REQUEST)
}

/**
 * Runs before the first write of a membership transaction (PR #1690, SR-L-1): locks the users who
 * join, re-reads their archived state under the lock and refuses an archived one. User archive holds
 * the user row `FOR UPDATE` from its first read to its commit, so either this waits and then reads the
 * committed `archivedAt`, or the archive waits and its cascade reads the committed membership.
 *
 * `FOR KEY SHARE` is the lock the `team_members.user_id` FK takes at the insert anyway, only earlier.
 * `FOR UPDATE` would be a new lock, and two adds that notify each other's user would deadlock on it.
 * The rows are locked in ascending id order. As with `lockUserRowFirst`: call it before any team row
 * lock (users, then teams), never for a user the same transaction later locks `FOR UPDATE`.
 */
export async function lockJoiningUsers(
  handle: DatabaseService['db'] | DrizzleTx,
  userIds: readonly string[],
): Promise<void> {
  const locked = await handle
    .select({ archivedAt: users.archivedAt })
    .from(users)
    .where(inArray(users.id, [...userIds]))
    .orderBy(asc(users.id))
    .for('key share')
  for (const user of locked) assertCanJoinTeam(user)
}

function throwMappedUniqueViolation(err: unknown): never {
  if (isUniqueViolation(err)) {
    throw apiError('TEAM_USER_ALREADY_MEMBER', HttpStatus.CONFLICT)
  }
  throw err
}
