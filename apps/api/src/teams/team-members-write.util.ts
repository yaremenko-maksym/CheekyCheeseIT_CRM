import { HttpStatus } from '@nestjs/common'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { isUniqueViolation } from '../database/pg-errors'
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
    if (isUniqueViolation(err)) {
      throw apiError('TEAM_USER_ALREADY_MEMBER', HttpStatus.CONFLICT)
    }
    throw err
  }
}
