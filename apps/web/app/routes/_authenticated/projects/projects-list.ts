import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { ProjectDto, ProjectMemberDto } from '@crm/shared'
import { formatNumber, type Locale } from '@crm/shared'
import type { Role } from '@/lib/route-access'
import { seniorShareInForce } from '@/components/projects/senior-share-in-force'
import type { ProjectStatusFilter } from './constants'

/** Field and direction in one list: the screen has one sort control. */
export const PROJECT_SORT_MESSAGES = {
  'companyName:asc': msg`За компанією`,
  'companyName:desc': msg`За компанією, від Я до А`,
  'rate:asc': msg`За ставкою, від меншої`,
  'rate:desc': msg`За ставкою, від більшої`,
  'startDate:asc': msg`За стартом, від давніших`,
  'startDate:desc': msg`За стартом, від нових`,
} satisfies Record<string, MessageDescriptor>
export type ProjectSort = keyof typeof PROJECT_SORT_MESSAGES
export const PROJECT_SORTS = Object.keys(PROJECT_SORT_MESSAGES) as ProjectSort[]

/**
 * The rows of one status view. One answer (`archived=false`) backs three views, they are told apart
 * by `status`; the archive is an answer of its own and is shown as it came.
 */
export function projectsOfView(projects: ProjectDto[], view: ProjectStatusFilter): ProjectDto[] {
  switch (view) {
    case 'PENDING':
      return projects.filter((p) => p.status === 'DRAFT')
    case 'REJECTED':
      return projects.filter((p) => p.status === 'REJECTED')
    case 'ARCHIVED':
      return projects
    case 'ACTIVE':
      return projects.filter((p) => p.status === 'ACTIVE' && !p.archivedAt)
  }
}

/** Company, project, senior (masked to null for a JUNIOR) and technologies. */
export function searchProjects(projects: ProjectDto[], text: string): ProjectDto[] {
  // Not trimmed: a space typed inside a name is part of the search, a blank field is no search.
  if (!text.trim()) return projects
  const q = text.toLowerCase()
  return projects.filter((p) =>
    [p.companyName, p.name, p.seniorName, p.techStack].some((v) => v?.toLowerCase().includes(q)),
  )
}

export function sortProjects(projects: ProjectDto[], sort: ProjectSort): ProjectDto[] {
  const [field, direction] = sort.split(':')
  const value = (p: ProjectDto): string | number =>
    field === 'companyName'
      ? p.companyName
      : field === 'rate'
        ? // null for a JUNIOR
          (p.rate ?? 0)
        : new Date(p.startDate).getTime()
  return [...projects].sort((a, b) => {
    const [x, y] = direction === 'asc' ? [value(a), value(b)] : [value(b), value(a)]
    if (x < y) return -1
    // Stryker disable next-line EqualityOperator,ConditionalExpression: the sort of the engine tells only a negative answer from the rest
    return Number(x > y)
  })
}

/** `3 200 USD`, kept on one line; `null` where the API masks the rate. */
export function projectRate(
  project: Pick<ProjectDto, 'rate' | 'currency'>,
  locale: Locale,
): string | null {
  return project.rate === null
    ? null
    : `${formatNumber(project.rate, locale)}\u00a0${project.currency ?? ''}`.trimEnd()
}

export function activeJuniors(project: ProjectDto): ProjectMemberDto[] {
  return project.members.filter((m) => m.role === 'JUNIOR' && m.leftAt === null)
}

export interface ProjectsViewer {
  id: string | undefined
  role: Role | undefined
}

/**
 * Whether this viewer still owes a decision on the draft. Decided by identity, not by role: the ids
 * are masked for everyone they do not concern, and a party that has confirmed owes nothing more.
 */
export function owesDecision(project: ProjectDto, viewerId: string | undefined): boolean {
  if (project.status !== 'DRAFT' || project.archivedAt || !viewerId) return false
  return (
    (viewerId === project.seniorId && (project.seniorApprovalPending ?? true)) ||
    (viewerId === project.dropId && (project.dropApprovalPending ?? true))
  )
}

/** ADMIN and HR only: a JUNIOR must not learn that a DROP stands behind the legend. */
export function showsDrop(project: Pick<ProjectDto, 'dropId'>, role: Role | undefined): boolean {
  return project.dropId !== null && (role === 'ADMIN' || role === 'HR')
}

/** The share in force, for the senior's own list only (`undefined` elsewhere). `null`: not known. */
export function listedSeniorShare(
  project: ProjectDto,
  role: Role | undefined,
): number | null | undefined {
  return role === 'SENIOR' ? seniorShareInForce(project).percent : undefined
}
