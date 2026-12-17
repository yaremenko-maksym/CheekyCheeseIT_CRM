import { HttpStatus } from '@nestjs/common'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { isUniqueViolation } from '../database/pg-errors'
import { eq } from 'drizzle-orm'
import { teamMembers } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * The one write that inserts `team_members` rows (backlog 408): one multi-row insert, a no-op on no
 * rows. Callers keep their own locks, checks, audit rows and notifications around it.
 *
 * Backlog 16: the partial unique index on (team_id, user_id) WHERE left_at IS NULL refuses a second
 * active row of one pair (two concurrent adds or rejoins). That 23505 becomes the API's
 * `TEAM_USER_ALREADY_MEMBER` 409; any other error is rethrown untouched. Only `team_members` is
 * written here, so a unique violation can only be that pair.
 */
export async function addTeamMembers(
  handle: DatabaseService['db'] | DrizzleTx,
  rows: ReadonlyArray<{ teamId: string; userId: string }>,
): Promise<void> {
  if (rows.length === 0) return
  try {
    await handle.insert(teamMembers).values([...rows])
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
 * reads, and again on a user row it already locks, never on an extra read of its own.
 */
export function assertCanJoinTeam(user: { archivedAt: Date | null }): void {
  if (user.archivedAt) throw apiError('ARCHIVED_USER_CANNOT_JOIN_TEAM', HttpStatus.BAD_REQUEST)
}

function throwMappedUniqueViolation(err: unknown): never {
  if (isUniqueViolation(err)) {
    throw apiError('TEAM_USER_ALREADY_MEMBER', HttpStatus.CONFLICT)
  }
  throw err
}
