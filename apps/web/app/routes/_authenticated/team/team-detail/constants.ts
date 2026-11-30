import type { Role } from '@crm/shared'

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
