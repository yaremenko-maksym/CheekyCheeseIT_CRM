import type { Role, TeamDto } from '@crm/shared'

export const container = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.1 } },
}

export const item = {
  hidden: { opacity: 0, y: 16 },
  show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.25, 0.1, 0.25, 1] as const } },
}

/**
 * Who the add-member picker may offer. ADMIN is never a team member; a MANAGER is offered only to
 * an ADMIN viewer, because the API refuses anyone else (`TEAM_ADD_MANAGER_ADMIN_ONLY`).
 */
export function isAddMemberCandidate(candidateRole: string, viewerRole: Role | undefined): boolean {
  if (candidateRole === 'ADMIN') return false
  return candidateRole !== 'MANAGER' || viewerRole === 'ADMIN'
}

/**
 * Who sees the rotate-senior action: a live DROP team, viewed by ADMIN, an HR member of it, or a
 * MANAGER (#1615 group 4). `GET /teams/:id` serves a MANAGER only a live team he manages, so his
 * scope needs no `managerId` here; the API re-checks it and the senior's exclusivity.
 */
export function canRotateSeniorOn(
  viewer: { id: string; role: Role } | null | undefined,
  team: (Pick<TeamDto, 'type' | 'archivedAt'> & { members: { userId: string }[] }) | undefined,
): boolean {
  if (!viewer || !team || team.type !== 'DROP' || team.archivedAt) return false
  if (viewer.role === 'ADMIN' || viewer.role === 'MANAGER') return true
  return viewer.role === 'HR' && team.members.some((m) => m.userId === viewer.id)
}

/** The `/users` list feeds both pickers: add member (`canManage`) and rotate senior (`canRotateSenior`). */
export function needsUserList(canManage: boolean | undefined, canRotateSenior: boolean): boolean {
  return !!canManage || canRotateSenior
}
