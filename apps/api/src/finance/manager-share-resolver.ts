import type { ManagerSharePercentSource } from '@crm/shared'

/**
 * Manager-role design §4.3 / plan PR 5a: the manager's share of a profit-layer row, with its
 * provenance. Written verbatim into `transactions.manager_id`, `manager_share_percent` and
 * `manager_share_percent_source` at insert and never recomputed on read (only the re-snapshot
 * rule of `manager-share-resnapshot.util.ts` rewrites it).
 *
 * `percent` and `source` are null when the project has no manager, and also when it has one but
 * no percent is configured at any level: the senior resolver's hard-coded fallback has no
 * counterpart here, so an unconfigured share is recorded as unknown rather than as a number.
 *
 * SR-M-1 (#1578): a manager whose row is gone, archived, or no longer role MANAGER at write time
 * gets no snapshot at all (all three null), whatever the PROJECT / TEAM levels say.
 */
export type ResolvedManagerShare = {
  managerId: string | null
  percent: number | null
  source: ManagerSharePercentSource | null
}

export type ManagerShareResolverInput = {
  /** `projects.managerId` is the only source of the manager (design §4.3). */
  project: { managerId: string | null; managerSharePercentOverride: number | null | undefined }
  /** The manager's user row, read at write time; null when it could not be read. */
  manager: {
    managerSharePercent: number | null | undefined
    archivedAt: Date | null
    role: string
  } | null
  /** Live teams of the project's senior / drop whose manager is the project's manager. */
  teams: { managerSharePercentOverride: number | null | undefined }[]
}

/**
 * Precedence PROJECT -> TEAM -> USER_DEFAULT, the shape of `resolveSeniorShare`: a team override
 * applies only when exactly one of `teams` carries one (several = ambiguous, fall through).
 */
export function resolveManagerShare(input: ManagerShareResolverInput): ResolvedManagerShare {
  const managerId = input.project.managerId
  const manager = input.manager
  if (managerId === null || !manager || manager.archivedAt !== null || manager.role !== 'MANAGER') {
    return { managerId: null, percent: null, source: null }
  }

  const projectOverride = input.project.managerSharePercentOverride
  if (projectOverride != null) return { managerId, percent: projectOverride, source: 'PROJECT' }

  const teamOverrides = input.teams
    .map((t) => t.managerSharePercentOverride)
    .filter((p): p is number => p != null)
  if (teamOverrides.length === 1) {
    return { managerId, percent: teamOverrides[0]!, source: 'TEAM' }
  }

  const userDefault = manager.managerSharePercent
  if (userDefault != null) return { managerId, percent: userDefault, source: 'USER_DEFAULT' }

  return { managerId, percent: null, source: null }
}
