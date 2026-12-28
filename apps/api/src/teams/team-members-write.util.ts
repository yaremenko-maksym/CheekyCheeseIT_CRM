import { HttpStatus } from '@nestjs/common'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { isUniqueViolation } from '../database/pg-errors'
import { and, asc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm'
import { lockUserRowsFirst } from '../common/lock-order'
import { projectMembers, projects, teamMembers, teams, type User } from '../database/schema'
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
 *
 * Returns whether this call brought the member back. The caller read the row before, so another
 * reactivation may have committed since: then nothing changes and the answer is `false`. Two at once
 * serialise on the row, and the second checks `left_at` again on what the first committed.
 */
export async function reactivateTeamMember(
  handle: DatabaseService['db'] | DrizzleTx,
  memberId: string,
): Promise<boolean> {
  try {
    const changed = await handle
      .update(teamMembers)
      .set({ leftAt: null })
      .where(and(eq(teamMembers.id, memberId), isNotNull(teamMembers.leftAt)))
      .returning({ id: teamMembers.id })
    return changed.length > 0
  } catch (err) {
    throwMappedUniqueViolation(err)
  }
}

/**
 * Backlog 503(b), owner decision: an archived user (employment ended) joins no team, the team twin of
 * the projects `assertCanAddMember` refusal. Every team add path calls it on the user row it already
 * reads (the fast answer). The paths of `TeamsService`, the rejoin and user create repeat it on the
 * row read under a lock inside the write (the binding answer): `lockJoiningUsers`, or their own
 * `FOR UPDATE` read.
 */
export function assertCanJoinTeam(user: { archivedAt: Date | null }): void {
  if (user.archivedAt) throw apiError('ARCHIVED_USER_CANNOT_JOIN_TEAM', HttpStatus.BAD_REQUEST)
}

/**
 * Runs before the team writes of a membership transaction (PR #1690, SR-L-1): locks the users who
 * join, given by the role each joins in, and repeats on the locked rows what the caller checked on
 * unlocked ones. Archived since: 400. Not in that role any more: 409, the caller retries. User
 * archive holds the user row `FOR UPDATE` from its first read to its commit, so either this waits and
 * then reads the committed `archivedAt`, or the archive waits and its cascade reads the committed
 * membership.
 *
 * A SENIOR joins under `no key update` (SR-H-2): it conflicts with itself, so two joins of one senior
 * to two teams serialise, and the check "on no other team" that the caller repeats after this call is
 * binding. Anyone else joins under `share`: two teams may take one HR at once, but a change of the
 * user's role waits (`assertMayBecomeSenior` then counts this membership) or has committed (409 here).
 * `FOR UPDATE` would make two adds that notify each other's user deadlock.
 *
 * Order: everyone who joins in ONE call (`lockUserRowsFirst` sorts them), before any team row lock.
 * Never for a user the same transaction later locks `FOR UPDATE`.
 */
export async function lockJoiningUsers(
  handle: DatabaseService['db'] | DrizzleTx,
  joining: Partial<Record<User['role'], readonly string[]>>,
): Promise<void> {
  const roles = new Map(
    Object.entries(joining).flatMap(([role, ids]) => ids.map((id) => [id.toLowerCase(), role])),
  )
  const locks = [...roles].map(
    ([id, role]) => [id, role === 'SENIOR' ? 'no key update' : 'share'] as const,
  )
  for (const user of await lockUserRowsFirst(handle, locks)) {
    assertCanJoinTeam(user)
    if (user.role !== roles.get(user.id)) {
      throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
    }
  }
}

/**
 * The team twin of `lockJoiningUsers` (PR #1690, SR-H-1 / SR-L-5): locks the team a member joins,
 * re-reads it under the lock and refuses an archived one. Every write to an EXISTING team that does
 * not already repeat the check on its own locked team row calls it, after the user row locks (users,
 * then teams) and before the membership write. The one exception is `reconcileSeniorTeamTx`: the
 * edit of a senior's HR list writes HR rows to his archived team by design.
 *
 * `FOR KEY SHARE` is enough for a DROP team: `TeamsService.archiveDropTeam`, its only archive, holds
 * the row `FOR UPDATE` from before its check to its commit, and the two conflict. So either this
 * waits and reads the committed `archivedAt`, or the archive waits and detaches the new senior. It is
 * the lock the `team_members.team_id` FK takes at the insert anyway, so in this strength it adds no
 * lock-order edge there; on a reactivation it is new. The two stronger ones below do add one: a plain
 * UPDATE of the team waits for them, so the caller first locks the users such a writer holds.
 *
 * The archive of a regular team (its senior's archive) is a plain UPDATE, `FOR NO KEY UPDATE`, which
 * KEY SHARE does not conflict with. That one needs no wait: it closes no membership, so a member who
 * joins just before it and one who joins during it end in the same state.
 *
 * A SENIOR joins under `no key update`, the lock of `rotateSenior`: it conflicts with itself, so two
 * seniors who join one team at once serialise and the second sees the first
 * (`assertTeamHasNoActiveSenior`).
 *
 * An HR adds under `share`: his right is his own active row, which `removeTeamMember` (NO KEY UPDATE)
 * and an edit of the HR list (UPDATE) end under this team row.
 */
export async function lockJoinedTeam(
  handle: DatabaseService['db'] | DrizzleTx,
  teamId: string,
  strength: 'key share' | 'share' | 'no key update',
): Promise<void> {
  const [team] = await handle
    .select({ archivedAt: teams.archivedAt })
    .from(teams)
    .where(eq(teams.id, teamId))
    .for(strength)
  if (team?.archivedAt) throw apiError('TEAM_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
}

/**
 * The teams these users are on, `teamId` aside, keep their manager and stay live until the caller's
 * commit. The caller holds the `users` rows, so none of them joins a team meanwhile, and locks
 * `teamId` itself next, in a stronger mode. In id order, as user archive takes them.
 */
export async function lockOtherTeamsOf(
  handle: DrizzleTx,
  teamId: string,
  userIds: readonly string[],
): Promise<void> {
  const joined = handle
    .select({ id: teamMembers.teamId })
    .from(teamMembers)
    .where(and(inArray(teamMembers.userId, [...userIds]), isNull(teamMembers.leftAt)))
  await handle
    .select({ id: teams.id })
    .from(teams)
    .where(and(inArray(teams.id, joined), ne(teams.id, teamId)))
    .orderBy(asc(teams.id))
    .for('share')
}

/**
 * The same for the projects this user is the senior or an active member of. The caller holds his
 * `users` row and the team rows: teams, then projects.
 */
export async function lockTiedProjectsOf(handle: DrizzleTx, userId: string): Promise<void> {
  const joined = handle
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(and(eq(projectMembers.userId, userId), isNull(projectMembers.leftAt)))
  await handle
    .select({ id: projects.id })
    .from(projects)
    .where(or(eq(projects.seniorId, userId), inArray(projects.id, joined)))
    .orderBy(asc(projects.id))
    .for('share')
}

function throwMappedUniqueViolation(err: unknown): never {
  if (isUniqueViolation(err)) {
    throw apiError('TEAM_USER_ALREADY_MEMBER', HttpStatus.CONFLICT)
  }
  throw err
}
