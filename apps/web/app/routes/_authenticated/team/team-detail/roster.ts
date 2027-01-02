import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { compareNames, type Locale, type ProjectDto, type Role, type TeamDto } from '@crm/shared'
import type { UserOption } from './api'
import { isAddMemberCandidate } from './constants'

export type TeamMember = TeamDto['members'][number]

export const activeMember = (team: TeamDto, role: Role): TeamMember | null =>
  team.members.find((m) => m.role === role && !m.leftAt) ?? null

/** Names are plain text for them, and a member row says more. */
export const opensNoProfile = (role: Role | undefined): boolean =>
  role === 'DROP' || role === 'SENIOR'

/** SENIOR and JUNIOR do not see who the juniors are (RBAC rule #1). */
export const visibleMembers = (
  members: TeamDto['members'],
  viewer: Role | undefined,
): TeamDto['members'] =>
  viewer === 'JUNIOR' || viewer === 'SENIOR' ? members.filter((m) => m.role !== 'JUNIOR') : members

/** Whose profile this viewer cannot open: a MANAGER is closed to an HR and to another MANAGER. */
export const isProfileClosed = (
  member: TeamMember,
  viewer: { role: Role | undefined; id: string | undefined },
): boolean =>
  opensNoProfile(viewer.role) ||
  (member.role === 'MANAGER' && viewer.role !== 'ADMIN' && member.userId !== viewer.id)

/** ADMIN removes anyone but a senior, a junior and the last HR; anybody else only themselves. */
export function canRemoveMember(
  member: TeamMember,
  members: readonly TeamMember[],
  viewer: { role: Role | undefined; id: string | undefined },
): boolean {
  if (member.role === 'SENIOR' || member.role === 'JUNIOR') return false
  if (member.role === 'HR' && members.filter((m) => m.role === 'HR').length <= 1) return false
  return viewer.role === 'ADMIN' || member.userId === viewer.id
}

/** A drop team owns its projects through the drop, a senior team through its senior. */
export function teamActiveProjects(team: TeamDto, projects: readonly ProjectDto[]): ProjectDto[] {
  const drop = activeMember(team, 'DROP')?.userId
  return projects.filter((p) => {
    if (p.archivedAt !== null) return false
    if (team.type === 'DROP') return p.dropId === drop
    return team.members.some((m) => m.role === 'SENIOR' && m.userId === p.seniorId)
  })
}

export interface CandidateUser extends UserOption {
  /** Why they cannot be added; none: they can. */
  disabledReason?: MessageDescriptor
}

/** Who may be offered for the team: those who can be added first, then the others with a reason. */
export function addMemberCandidates(
  users: readonly UserOption[],
  team: TeamDto,
  projects: readonly ProjectDto[],
  viewerRole: Role | undefined,
  locale: Locale,
): CandidateUser[] {
  const inTeam = new Set(team.members.map((m) => m.userId))
  const hasSenior = team.members.some((m) => m.role === 'SENIOR')
  const onProject = new Set(
    projects
      .filter((p) => p.archivedAt === null)
      .flatMap(
        // Stryker disable next-line ArrayDeclaration: equivalent, a text has no `leftAt`, so the filter below drops it
        (p) => p.members ?? [],
      )
      .filter((m) => m.leftAt === null)
      .map((m) => m.userId),
  )
  const byName = compareNames(locale)
  return users
    .filter((u) => isAddMemberCandidate(u.role, viewerRole))
    .map((u): CandidateUser => {
      if (inTeam.has(u.id)) return { ...u, disabledReason: msg`Уже в команді` }
      if (u.role === 'SENIOR' && hasSenior)
        return { ...u, disabledReason: msg`У команді вже є сеньйор` }
      if (viewerRole !== 'ADMIN' && (u.role === 'SENIOR' || u.role === 'DROP'))
        return { ...u, disabledReason: msg`Додає лише адміністратор` }
      if (u.role === 'JUNIOR' && onProject.has(u.id))
        return { ...u, disabledReason: msg`Уже має активний проєкт` }
      return u
    })
    .sort(
      (a, b) =>
        Number(!!a.disabledReason) - Number(!!b.disabledReason) ||
        byName(a.displayName, b.displayName),
    )
}

/** Seniors without an active team: the API refuses any other. */
export function vacantSeniors(
  users: readonly UserOption[],
  teams: readonly TeamDto[],
  locale: Locale,
): UserOption[] {
  const taken = new Set(
    teams
      .filter((team) => !team.archivedAt)
      .flatMap((team) => team.members.filter((m) => !m.leftAt))
      .map((m) => m.userId),
  )
  const byName = compareNames(locale)
  return users
    .filter((u) => u.role === 'SENIOR' && !taken.has(u.id))
    .sort((a, b) => byName(a.displayName, b.displayName))
}
