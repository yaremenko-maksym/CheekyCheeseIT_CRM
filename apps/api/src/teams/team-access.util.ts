import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { apiError } from '../common/api-error'
import { asLockedUser } from '../common/as-locked-user'
import { lockUserRowsFirst } from '../common/lock-order'
import type { DrizzleTx } from '../database/types'
import type { Role, SessionUser } from '@crm/shared'
import type { ProjectWithMembers, TeamWithMembers } from './team-mapping.util'

// HIGH-1 (security-audit authz-hardening): `team.members` returns EVERY row,
// including soft-deleted ones (`leftAt != null` — set by removeMember).
// Without the `leftAt === null` filter a member removed from the team keeps
// being recognized as an active HR (or, in assertAccess below, as
// any active member) for as long as their JWT is valid (up to 7 days) —
// they retain read/write access, can rename the team, remove other members,
// and reactivate their own row via addMember. The DROP case of
// assertAccess is covered by the same `leftAt === null` membership check; this is
// the norm for every membership check in this file.
export function isHrOfTeam(team: Pick<TeamWithMembers, 'members'>, userId: string) {
  return team.members.some((m) => m.userId === userId && m.user?.role === 'HR' && m.leftAt === null)
}

/** Who gets the edit form of a team: an ADMIN, and an active HR of the team. */
export function hasTeamEditForm(
  team: Pick<TeamWithMembers, 'members'>,
  viewer: Pick<SessionUser, 'id' | 'role'>,
): boolean {
  return viewer.role === 'ADMIN' || (viewer.role === 'HR' && isHrOfTeam(team, viewer.id))
}

/** Roles a team membership row grants team access to. A MANAGER member row grants nothing (default deny). */
export const MEMBER_ROLES: ReadonlySet<string> = new Set<Role>(['SENIOR', 'JUNIOR', 'HR', 'DROP'])

export function assertAccess(
  team: TeamWithMembers,
  currentUser: SessionUser,
  allProjects: ProjectWithMembers[],
) {
  if (currentUser.role === 'ADMIN') return
  // Manager-role plan PR 3 (design §5): a MANAGER reads the teams he manages, nothing else.
  // #1615 g3 (owner 2026-12-10, supersedes CR-M-3): his archived team opens too, read-only — every
  // write keeps `assertManagerOwnsTeam`, which still refuses an archived team.
  if (isManagersTeam(team, currentUser)) return

  // HIGH-1: `leftAt === null` — a soft-deleted (removed) static membership
  // must not keep granting access. This also covers the DROP role (fail-closed):
  // a DROP is allowed ONLY as a CURRENT member (`leftAt === null`); a foreign or
  // left team falls through to the final ForbiddenException, and a DROP is never
  // JUNIOR so the project derivation below can never grant it access.
  // manager-role plan PR 2 (AC 3): membership grants only the roles named here; any other role
  // (MANAGER, or one added later) falls through to the deny tail.
  if (
    MEMBER_ROLES.has(currentUser.role) &&
    team.members.some((m) => m.userId === currentUser.id && m.leftAt === null)
  )
    return

  // For JUNIORs: check if they have an active project with this team's senior
  // MED-2 (security-review round 2): `leftAt === null` — same fix as
  // the JUNIOR branch of the team listing; a rotated-out senior's stale row must
  // not seed this lookup (mirror-image bug of the general membership check:
  // it could both wrongly grant access via a departed senior AND wrongly
  // deny access by shadowing the current one).
  if (currentUser.role === 'JUNIOR') {
    const senior = team.members.find((m) => m.user?.role === 'SENIOR' && m.leftAt === null)
    if (senior) {
      const seniorProjects = allProjects.filter((p) => p.seniorId === senior.userId)
      const hasActiveProjectWithSenior = seniorProjects.some((p) =>
        p.members.some((m) => m.userId === currentUser.id && m.leftAt === null),
      )
      if (hasActiveProjectWithSenior) return
    }
  }

  throw new ForbiddenException()
}

/**
 * #1615 g3 (owner 2026-12-10): a team he manages, in any archive state — the scope of his reads and
 * of archive / unarchive / archive-impact.
 */
export function isManagersTeam(
  team: { managerId: string | null },
  currentUser: Pick<SessionUser, 'id' | 'role'>,
): boolean {
  return currentUser.role === 'MANAGER' && team.managerId === currentUser.id
}

/**
 * Manager-role plan PR 3, part 2: a MANAGER writes only on a live team he manages
 * (`teams.managerId = me`; owner Q1: an archived one is out of his scope). No-op for other roles.
 */
export function assertManagerOwnsTeam(
  team: { managerId: string | null; archivedAt: Date | null },
  currentUser: Pick<SessionUser, 'id' | 'role'>,
): void {
  if (currentUser.role !== 'MANAGER') return
  if (team.managerId !== currentUser.id || team.archivedAt !== null) {
    throw apiError('MANAGER_TEAM_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
}

/**
 * The first lock of a team write that people join: every `users` row it needs in one ascending pass,
 * the session user (and the ADMIN behind an impersonation) with them, so his role holds until the
 * commit. The checks made before the lock used his session role, so the locked one must be the same:
 * archived, or a role outside `allowed`, is a 403, another allowed role a 409. After this call the
 * role of `actor` is the locked one. An actor who is also one of the `others` is locked once, in the
 * stronger of the two. Returns the locked rows.
 */
export async function lockTeamActor(
  tx: DrizzleTx,
  actor: SessionUser,
  others: Parameters<typeof lockUserRowsFirst>[1],
  allowed: readonly Role[],
): ReturnType<typeof lockUserRowsFirst> {
  const locked = await lockUserRowsFirst(tx, [
    [actor.id, 'share'],
    [actor.impersonatorId ?? actor.id, 'share'],
    ...others,
  ])
  const { role } = asLockedUser(actor, locked)
  if (!allowed.includes(role)) throw new ForbiddenException()
  if (role !== actor.role) {
    throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
  }
  return locked
}
