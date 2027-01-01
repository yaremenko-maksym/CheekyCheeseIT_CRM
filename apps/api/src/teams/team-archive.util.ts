import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import type { ArchiveImpact, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { asLockedUser } from '../common/as-locked-user'
import { lockUserRowsFirst } from '../common/lock-order'
import { projects, teamMembers, teams, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { assertArchiveCascadeInScope, type WriteActor } from '../users/manager-user-writes'
import type { UsersService } from '../users/users.service'
import { isManagersTeam } from './team-access.util'
import type { TeamsDb } from './team-membership-read.util'
import { withDeadlockRetry } from '../database/pg-errors'

/**
 * Collaborators the archive cluster needs from `TeamsService`. Passed per call
 * as closures so the DROP branch still dispatches through
 * `TeamsService.archiveDropTeam` (spied in specs) and the Users<->Teams
 * forwardRef cycle is untouched: this util never injects anything.
 */
export interface TeamArchiveDeps {
  db: TeamsDb
  usersService: Pick<UsersService, 'archive' | 'unarchive' | 'getArchiveImpact'>
  archiveDropTeam: (
    teamId: string,
    tx: DrizzleTx,
    expectedDropId?: string,
    actor?: WriteActor,
  ) => Promise<{ archivedProjects: number }>
  findOne: (teamId: string, currentUser: SessionUser) => Promise<unknown>
}

/**
 * Soft-archive a team. By business invariant, archiving the team is equivalent
 * to archiving its SENIOR — the two are inseparable. We delegate to
 * UsersService.archive(team.seniorId) which performs the pair-cascade
 * (archive senior + projects; membership of HR/Acc/Junior is left alone —
 * see task-archive-pending-modal AC9).
 */
export async function archiveTeam(deps: TeamArchiveDeps, teamId: string, currentUser: SessionUser) {
  assertArchiveRole(currentUser)
  const team = await deps.db.query.teams.findFirst({
    where: eq(teams.id, teamId),
    with: { members: { with: { user: true } } },
  })
  if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
  assertManagerArchiveScope(team, currentUser)
  if (team.archivedAt) throw apiError('TEAM_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)

  // Drop-archive round 2 (B1): dispatch by team type. Drop-teams use the
  // dedicated `archiveDropTeam` primitive (drop archived + projects
  // cascade + senior detached *without* archiving).
  //
  // task-archive-pending-modal (AC10): `archiveDropTeam` issues several
  // sequential writes (team, projects, the drop's own user row) — calling
  // it bare (no `tx`) meant a failure partway left the DB in whatever state
  // the writes-so-far produced. Wrapping the call in `db.transaction()` is
  // what makes AC7's "in one operation, not one by one" true at the
  // database level, not just in the code's shape.
  if (team.type === 'DROP') {
    await withDeadlockRetry(() =>
      deps.db.transaction(async (tx) => {
        // #1615 g3: the drop cascade (the drop, his projects) stays in a MANAGER's scope. This early
        // check is only the fast answer, before any lock; the binding one runs inside `archiveDropTeam`
        // under the drop + team locks (CR-H-2), and a drop changed since this read answers 409 via
        // `expectedDropId`.
        const dropId = await activeMemberId(tx, teamId, 'DROP')
        const isManager = currentUser.role === 'MANAGER'
        if (isManager && dropId) {
          await assertArchiveCascadeInScope({ db: tx }, currentUser.id, dropId)
        }
        // The users before the team and the projects (global lock order): the session user, whose
        // locked role decides from here on, the audit actor, and the drop as `archiveDropTeam` locks him.
        const operatorIds = [currentUser.id, currentUser.impersonatorId ?? currentUser.id]
        const lockedUsers = await lockUserRowsFirst(tx, [
          ...operatorIds.map((id) => [id, 'share'] as const),
          ...(dropId ? [[dropId, 'update'] as const] : []),
        ])
        const operator = asLockedUser(currentUser, lockedUsers)
        assertArchiveRole(operator)
        return deps.archiveDropTeam(teamId, tx, isManager ? dropId : undefined, operator)
      }),
    )
    return deps.findOne(teamId, currentUser)
  }

  const seniorMember = team.members.find((m) => m.user?.role === 'SENIOR' && m.leftAt === null)
  if (!seniorMember) {
    throw apiError('TEAM_NO_ACTIVE_SENIOR_FOR_ARCHIVE', HttpStatus.BAD_REQUEST)
  }
  await deps.usersService.archive(seniorMember.userId, currentUser.id, currentUser)
  return deps.findOne(teamId, currentUser)
}

/**
 * Pair-unarchive: restore SENIOR + team, on a drop team DROP + team. Projects remain archived, and
 * the senior a drop archive detached stays off the team (re-added via the Teams page).
 * The pair brings back ONE team, so a restore of another archived team of the same person is refused
 * (TEAM_RESTORES_ANOTHER_TEAM); `unarchivePairTx` checks that under the user row lock.
 */
export async function unarchiveTeam(
  deps: TeamArchiveDeps,
  teamId: string,
  currentUser: SessionUser,
) {
  assertArchiveRole(currentUser)
  const team = await deps.db.query.teams.findFirst({
    where: eq(teams.id, teamId),
    with: { members: true },
  })
  if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
  assertManagerArchiveScope(team, currentUser)
  if (!team.archivedAt) throw apiError('TEAM_NOT_ARCHIVED', HttpStatus.BAD_REQUEST)

  // MED-2 (security-review round 2): the ACTIVE member only. A team with rotation history also keeps
  // the detached ex-senior's row, and picking that one would restore access to the wrong person.
  const onDropTeam = team.type === 'DROP'
  const pairedId = await activeMemberId(deps.db, teamId, onDropTeam ? 'DROP' : 'SENIOR')
  if (!pairedId) {
    throw apiError(onDropTeam ? 'DROP_NOT_FOUND' : 'SENIOR_NOT_FOUND', HttpStatus.NOT_FOUND)
  }
  await deps.usersService.unarchive(pairedId, currentUser.id, currentUser, team.id)
  return deps.findOne(teamId, currentUser)
}

/**
 * Returns the archive impact for the team (pair = senior). UI uses for warnings.
 */
export async function getTeamArchiveImpact(
  deps: TeamArchiveDeps,
  teamId: string,
  currentUser: SessionUser,
): Promise<ArchiveImpact> {
  assertArchiveRole(currentUser)
  const team = await deps.db.query.teams.findFirst({
    where: eq(teams.id, teamId),
  })
  if (!team) throw apiError('TEAM_NOT_FOUND', HttpStatus.NOT_FOUND)
  assertManagerArchiveScope(team, currentUser)

  // Drop-archive round 2 (B2): branch by team type. Drop-teams have a
  // different "paired" entity — the drop (not a senior). UI keys on
  // `teamType` to render the right copy + confirm-input.
  if (team.type === 'DROP') {
    // Resolve the drop owner (paired user for the confirmation text).
    const dropRow = await deps.db
      .select({ id: users.id, displayName: users.displayName })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(eq(teamMembers.teamId, teamId), eq(users.role, 'DROP'), isNull(teamMembers.leftAt)),
      )
      .then((rows) => rows[0])
    // Active senior (informational only — gets detached without archive). Can be two: a role change
    // makes a SENIOR of an HR who is on the team, and `detachActiveSeniors` detaches both.
    const seniorRows = await deps.db
      .select({ id: users.id, displayName: users.displayName })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(eq(teamMembers.teamId, teamId), eq(users.role, 'SENIOR'), isNull(teamMembers.leftAt)),
      )
    // Active HR count. task-archive-pending-modal (AC9): these
    // are NOT detached by `archiveDropTeam` any more — they keep their
    // membership and keep earning. Kept as "how many are on this team" for
    // the warning copy. Computed cheaply with a single query excluding the
    // drop + senior rows.
    const others = await deps.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), eq(users.role, 'HR')))
    // Drop-projects count + names (AC8).
    const dropProjects = dropRow
      ? await deps.db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(and(eq(projects.dropId, dropRow.id), isNull(projects.archivedAt)))
      : []
    // task-archive-pending-modal (AC2): the drop's own pending
    // transactions — delegate to UsersService so the rule lives in ONE
    // place. Only reachable when the drop resolved (a team with no active
    // drop member has nothing to forward).
    const dropPendingTransactions = dropRow
      ? await deps.usersService
          .getArchiveImpact(dropRow.id, currentUser)
          .then((i) =>
            i.type === 'user' && i.role === 'DROP' ? (i.pendingTransactions ?? []) : [],
          )
      : []
    return {
      type: 'team',
      isPaired: true,
      teamName: team.name,
      // Keep `seniorName` for legacy clients — empty if no senior attached.
      // The new `dropName` field is what the v2 UI keys on.
      seniorName: seniorRows.map((row) => row.displayName).join(', '),
      projectsCount: dropProjects.length,
      projectNames: dropProjects.map((p) => p.name),
      membersAffected: others.length,
      teamType: 'DROP',
      dropName: dropRow?.displayName ?? '',
      seniorWillBeDetached: seniorRows.length > 0,
      pendingTransactions: dropPendingTransactions,
    }
  }

  // SENIOR team — legacy path (unchanged 1:1 from round 1).
  const seniorRow = await deps.db
    .select({ id: users.id, displayName: users.displayName })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(eq(teamMembers.teamId, teamId), eq(users.role, 'SENIOR'), isNull(teamMembers.leftAt)),
    )
    .then((rows) => rows[0])
  if (!seniorRow) {
    return {
      type: 'team',
      isPaired: true,
      teamName: team.name,
      seniorName: '',
      projectsCount: 0,
      membersAffected: 0,
      teamType: 'SENIOR',
    }
  }
  const userImpact = await deps.usersService.getArchiveImpact(seniorRow.id, currentUser)
  const seniorImpact =
    userImpact.type === 'user' && userImpact.role === 'SENIOR' ? userImpact : null
  return {
    type: 'team',
    isPaired: true,
    teamName: team.name,
    seniorName: seniorRow.displayName,
    projectsCount: seniorImpact?.projectsCount ?? 0,
    // task-archive-pending-modal (AC8/AC2): forwarded 1:1 from the senior's
    // own user-impact — archiving the team IS archiving the senior.
    projectNames: seniorImpact?.projectNames ?? [],
    membersAffected: seniorImpact?.hrAccountantsOnTeam ?? 0,
    teamType: 'SENIOR',
    pendingTransactions: seniorImpact?.pendingTransactions ?? [],
  }
}

/** #1615 g3 (owner 2026-12-10, supersedes OQ-5 of PR #1559): the ADMIN, and a MANAGER on his team. */
function assertArchiveRole(currentUser: SessionUser): void {
  if (currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER') {
    throw new ForbiddenException()
  }
}

/**
 * A MANAGER archives, unarchives and previews only a team with `managerId = me`, checked right after
 * the 404 and before any state answer. The cascade itself is checked where it runs: the senior's in
 * `UserArchiveService.archive` / `unarchivePairTx`, the drop's in `TeamsService.archiveDropTeam`
 * under its drop + team locks, where this check is made again on the locked team.
 */
export function assertManagerArchiveScope(
  team: { managerId: string | null },
  currentUser: Pick<SessionUser, 'id' | 'role'>,
): void {
  if (currentUser.role === 'MANAGER' && !isManagersTeam(team, currentUser)) {
    throw apiError('MANAGER_TEAM_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
}

/** The active SENIOR or DROP a team is paired with, if any. */
async function activeMemberId(
  db: TeamsDb | DrizzleTx,
  teamId: string,
  role: 'SENIOR' | 'DROP',
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: users.id })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(teamMembers.teamId, teamId), eq(users.role, role), isNull(teamMembers.leftAt)))
  return row?.id
}
