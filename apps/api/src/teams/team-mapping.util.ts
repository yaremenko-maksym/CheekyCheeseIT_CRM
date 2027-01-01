import type { Role, SessionUser } from '@crm/shared'
import {
  teams,
  type projectMembers,
  type projects,
  type teamMembers,
  type users,
} from '../database/schema'
import { hasTeamEditForm } from './team-access.util'

/**
 * The `teams` columns a write hands back to its caller: an explicit allow-list, so a new column
 * never leaks by default. `managerSharePercentOverride` is ADMIN-only and is deliberately absent
 * (#1578 SR-H-1): `create`, `update`, `createDropTeam` and `rotateSenior` are reachable by
 * non-ADMIN roles.
 */
export const TEAM_RESPONSE_COLUMNS = {
  id: teams.id,
  name: teams.name,
  type: teams.type,
  managerId: teams.managerId,
  notes: teams.notes,
  seniorSharePercentOverride: teams.seniorSharePercentOverride,
  archivedAt: teams.archivedAt,
  createdAt: teams.createdAt,
  updatedAt: teams.updatedAt,
}

/** A team row as `TEAM_RESPONSE_COLUMNS` returns it. */
export type TeamResponse = Omit<
  typeof teams.$inferSelect,
  'managerSharePercentOverride' | 'telegram' | 'telegramChannel'
>

export type TeamWithMembers = typeof teams.$inferSelect & {
  members: Array<typeof teamMembers.$inferSelect & { user: typeof users.$inferSelect | null }>
}

type TeamMemberRow = TeamWithMembers['members'][number]

// A member row whose `user` relation is loaded. The `.filter()` predicates below
// narrow to this type, so downstream code reads `m.user.*` without optional
// chaining or fail-open fallbacks (a dangling relation is excluded up front).
type TeamMemberWithUser = TeamMemberRow & { user: NonNullable<TeamMemberRow['user']> }

export type ProjectWithMembers = typeof projects.$inferSelect & {
  members: Array<typeof projectMembers.$inferSelect & { user: typeof users.$inferSelect | null }>
}

// MED-2 (security-review PR #541 follow-up): `currentUser` is REQUIRED, not
// optional. Both callers (findAll/findOne) already always supply it — an
// optional param here is a fail-open-by-omission footgun: a future caller
// that forgets to pass it would silently fall through the SENIOR/JUNIOR
// `currentUser?.role` checks below to "unmasked" instead of failing `tsc`.
/**
 * Who a team's roster lists (juniors come from projects, below). An allow-list: ADMIN and JUNIOR
 * rows stay off as before, and a role this set does not name is not listed with his contacts.
 * MANAGER is listed (owner decision 2026-11-29: ADMIN may add him as a member).
 */
const ROSTER_ROLES: ReadonlySet<string> = new Set<Role>(['SENIOR', 'HR', 'DROP', 'MANAGER'])
/** Members whose real contacts a JUNIOR viewer never sees (legend persona; a MANAGER fails closed). */
const MASKED_FOR_JUNIOR: ReadonlySet<string> = new Set<Role>(['SENIOR', 'DROP', 'MANAGER'])

/** Viewers who never learn who a (another) JUNIOR is. */
const JUNIOR_HIDDEN_FROM: ReadonlySet<string> = new Set<Role>(['SENIOR', 'DROP', 'JUNIOR'])

/**
 * Backlog 177: the one "who sees whose name" contour for teams. Returns the target's display name,
 * or `null` when the viewer must not learn who the target is. Only a JUNIOR is ever hidden:
 *  - SENIOR -> JUNIOR (mapProject redacts junior members for him: RBAC rule #1)
 *  - DROP -> JUNIOR (`mapDropTeam` never lists a junior)
 *  - JUNIOR -> another JUNIOR (a junior sees only himself among juniors)
 * A SENIOR sees the DROP of his team (owner decision 2026-12-18). Project screens keep their own
 * rule: `mapProject` still gives him no `dropName`.
 * Self is never hidden. An unknown target role is the most restricted one (JUNIOR), as in
 * mapProject's `m.user?.role ?? 'JUNIOR'`. ADMIN / HR / MANAGER viewers see every name.
 * Used by `mapTeam`, the TEAM_NEW_MEMBER producer (team-notifications.util) and the profile team
 * tab (users/team-members-preview.service).
 */
export function teamMemberNameFor(
  viewer: { id: string; role: string },
  target: { userId: string; role: string | null | undefined; displayName: string },
): string | null {
  if (target.userId === viewer.id) return target.displayName
  const hidden = JUNIOR_HIDDEN_FROM.has(viewer.role) && (target.role ?? 'JUNIOR') === 'JUNIOR'
  return hidden ? null : target.displayName
}

/**
 * Backlog 370: what `mapTeam` reads from the project list, built once per request instead of a
 * scan of every project per team. `bySenior` groups projects by `seniorId`; `managerMemberIds` is
 * the MANAGER viewer's set of active members of his live projects (`null` for other viewers).
 */
export type TeamProjectIndex = {
  bySenior: ReadonlyMap<string, ProjectWithMembers[]>
  managerMemberIds: ReadonlySet<string> | null
}

export function indexTeamProjects(
  allProjects: ProjectWithMembers[],
  currentUser: SessionUser,
): TeamProjectIndex {
  const bySenior = new Map<string, ProjectWithMembers[]>()
  for (const p of allProjects) {
    const list = bySenior.get(p.seniorId)
    if (list) list.push(p)
    else bySenior.set(p.seniorId, [p])
  }
  // Manager-role plan PR 3 (design §5 people scope): of the senior's juniors, a MANAGER reads
  // only those active on his own live projects, not the ones on another manager's project.
  const managerMemberIds =
    currentUser.role === 'MANAGER'
      ? new Set(
          allProjects
            .filter((p) => p.managerId === currentUser.id && p.archivedAt === null)
            .flatMap((p) => p.members.filter((m) => m.leftAt === null).map((m) => m.userId)),
        )
      : null
  return { bySenior, managerMemberIds }
}

export function mapTeam(
  team: TeamWithMembers,
  allProjects: ProjectWithMembers[],
  currentUser: SessionUser,
  // A list caller (findAll) passes one index for all its teams; a single-team caller lets it build.
  index: TeamProjectIndex = indexTeamProjects(allProjects, currentUser),
) {
  // Drop role - phase 1: early return for drop-teams keeps the legacy
  // senior-team branch (below) byte-for-byte identical.
  if (team.type === 'DROP') {
    return mapDropTeam(team, currentUser)
  }

  // MED-2 (security-review round 2): `leftAt === null` — a rotated-out
  // (detached) senior's team_members row must not be treated as "the
  // team's senior" here. Without this, a stale/duplicate SENIOR row left
  // by a rotation could seed the wrong seniorId, deriving the wrong
  // (or an empty) junior roster for `mapTeam`'s consumers.
  const senior = team.members.find((m) => m.user?.role === 'SENIOR' && m.leftAt === null)

  const juniorMembers: Array<{
    id: string
    userId: string
    displayName: string
    email: string
    avatarUrl: string | null
    avatarDocumentId: string | null
    techStack: string[] | null
    technicalRoles: string[]
    phone: string | null
    telegram: string | null
    role: string
    joinedAt: string | Date
  }> = []

  if (senior) {
    const seniorProjects = index.bySenior.get(senior.userId) ?? []
    const seenJuniorIds = new Set<string>()
    for (const project of seniorProjects) {
      for (const pm of project.members) {
        if (pm.leftAt === null && pm.user?.role === 'JUNIOR' && !seenJuniorIds.has(pm.userId)) {
          seenJuniorIds.add(pm.userId)
          juniorMembers.push({
            id: pm.id,
            userId: pm.userId,
            displayName: pm.user.displayName,
            email: pm.user.email,
            avatarUrl: pm.user.avatarUrl ?? null,
            avatarDocumentId: pm.user.avatarDocumentId ?? null,
            techStack: pm.user.techStack ?? null,
            // The row is a JUNIOR by the filter above, and technical roles are a SENIOR
            // attribute (SR-L-1) — never ship a stale list a demotion left behind.
            technicalRoles: [],
            phone: pm.user.phone ?? null,
            telegram: pm.user.telegram ?? null,
            role: 'JUNIOR',
            joinedAt: pm.joinedAt.toISOString(),
          })
        }
      }
    }
  }

  // RBAC: filter junior list based on the viewer's role. `teamMemberNameFor` decides whose rows
  // exist at all: a JUNIOR gets only his own, a SENIOR (rule #1) and a DROP none.
  let filteredJuniorMembers = juniorMembers.filter(
    (j) => teamMemberNameFor(currentUser, j) !== null,
  )
  if (currentUser.role === 'MANAGER') {
    // See `indexTeamProjects`; an index built for another viewer lists no junior (fail closed).
    const mine = index.managerMemberIds ?? new Set<string>()
    filteredJuniorMembers = juniorMembers.filter((j) => mine.has(j.userId))
  }

  // RBAC A01 (2026-06-10): JUNIOR viewer must NOT see real contacts of SENIOR/DROP members.
  // The legend-subject persona boundary: JUNIOR interacts with the client-facing persona
  // (legend), not the real identity. displayName and avatarUrl are safe — they are the
  // persona display fields (kept by #157 single-directional rule).
  // HR, and other non-legend-subject roles are NOT masked.
  const isJuniorViewer = currentUser.role === 'JUNIOR'

  return {
    id: team.id,
    name: team.name,
    type: team.type,
    ...editFormFields(team, currentUser),
    archivedAt: team.archivedAt ? team.archivedAt.toISOString() : null,
    createdAt: team.createdAt,
    updatedAt: team.updatedAt,
    members: [
      ...team.members
        // security-review PR #541 round 3: `m.user !== null` added — a
        // dangling/unloaded user relation used to PASS this filter (neither
        // `undefined !== 'ADMIN'` nor `undefined !== 'JUNIOR'` excludes it)
        // and then default to role 'SENIOR' below, the fail-OPEN direction.
        // MEMBER-MASK-5 (senior-junior-member-mask.unit.spec.ts) already
        // pins the opposite, fail-CLOSED convention for mapProject
        // (`m.user?.role ?? 'JUNIOR'`) — a dangling identity is treated as
        // the MOST restricted role, not the least. Excluding it here
        // (same treatment as ADMIN/JUNIOR) brings this branch to the same
        // direction. The predicate is a type guard, so `m.user` is non-null
        // downstream and needs no optional chaining or fallback.
        .filter(
          (m): m is TeamMemberWithUser =>
            m.user !== null && ROSTER_ROLES.has(m.user.role) && m.leftAt === null,
        )
        .map((m) => mapRosterMember(m, isJuniorViewer)),
      ...filteredJuniorMembers,
    ],
  }
}

/**
 * The fields of the team edit form: they come with that form. `seniorSharePercentOverride`: null = no
 * team override (the resolver falls through); on a drop-team it applies to the drop-projects routed
 * through the team.
 */
export function editFormFields(
  team: Pick<TeamWithMembers, 'members' | 'notes' | 'seniorSharePercentOverride'>,
  viewer: SessionUser,
): { notes?: string | null; seniorSharePercentOverride?: number | null } {
  if (!hasTeamEditForm(team, viewer)) return {}
  return {
    notes: team.notes ?? null,
    seniorSharePercentOverride: team.seniorSharePercentOverride ?? null,
  }
}

/**
 * Drop-team variant: returns DROP owner + active SENIOR (if any) + HR(s).
 * JUNIORs are NOT computed via project_members (drop-teams
 * don't propagate juniors through the senior — Phase 2 will add the
 * drop-project distribution; for now juniors remain a senior-team
 * concept only).
 */
// MED-2 (security-review PR #541 follow-up): `currentUser` required here
// too — mapTeam (its only caller) now always supplies it; keeping this one
// optional would just move the same footgun one level down.
function mapDropTeam(team: TeamWithMembers, currentUser: SessionUser) {
  // security-review PR #541 round 3: `m.user !== null` added — mirrors the
  // identical fail-open→fail-closed fix in mapTeam's senior-team branch
  // just above (same class of bug: a dangling user relation used to pass
  // this filter and default to role 'DROP' below).
  const activeMembers = team.members.filter(
    (m): m is TeamMemberWithUser =>
      m.leftAt === null && m.user !== null && ROSTER_ROLES.has(m.user.role),
  )
  // RBAC A01 (2026-06-10): JUNIOR viewer must NOT see real contacts of SENIOR/DROP
  // members — same legend-persona boundary as mapTeam (senior-team branch).
  const isJuniorViewer = currentUser.role === 'JUNIOR'
  return {
    id: team.id,
    name: team.name,
    type: team.type,
    ...editFormFields(team, currentUser),
    archivedAt: team.archivedAt ? team.archivedAt.toISOString() : null,
    createdAt: team.createdAt,
    updatedAt: team.updatedAt,
    members: activeMembers.map((m) => mapRosterMember(m, isJuniorViewer)),
  }
}

/**
 * One static roster row, shared by `mapTeam` and `mapDropTeam`. RBAC A01: a JUNIOR viewer gets no
 * real contacts of a legend subject (SENIOR / DROP / MANAGER); the name and avatar are the persona
 * display fields and stay.
 */
function mapRosterMember(m: TeamMemberWithUser, isJuniorViewer: boolean) {
  const maskContacts = isJuniorViewer && MASKED_FOR_JUNIOR.has(m.user.role)
  return {
    id: m.id,
    userId: m.userId,
    displayName: m.user.displayName,
    email: maskContacts ? null : m.user.email,
    avatarUrl: m.user.avatarUrl ?? null,
    avatarDocumentId: m.user.avatarDocumentId ?? null,
    techStack: m.user.techStack ?? null,
    technicalRoles: m.user.role === 'SENIOR' ? m.user.technicalRoles : [],
    phone: maskContacts ? null : (m.user.phone ?? null),
    telegram: maskContacts ? null : (m.user.telegram ?? null),
    role: m.user.role,
    joinedAt: m.joinedAt,
    leftAt: m.leftAt ? m.leftAt.toISOString() : null,
  }
}
