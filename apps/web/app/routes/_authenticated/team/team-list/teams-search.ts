/**
 * Team list URL state (spec `docs/design/screens/teams/teams.md`) and the client derivation over
 * the loaded list: search and sort cost no request. Pure, so it is tested without the router.
 */
import { z } from 'zod'
import { compareNames, type SessionUser, type TeamDto } from '@crm/shared'

export type TeamsStatus = 'active' | 'archived' | 'all'
export type TeamsSort = 'name' | 'members' | 'projects'

export interface TeamsSearch {
  /** `active` is the default and is omitted. */
  status?: Exclude<TeamsStatus, 'active'>
  /** `name` is the default and is omitted. */
  sort?: Exclude<TeamsSort, 'name'>
  q?: string
}

export interface TeamsSearchPatch {
  status?: TeamsStatus | undefined
  sort?: TeamsSort | undefined
  q?: string | undefined
}

/** The length the `q` address parameter accepts; a longer value is dropped. */
export const TEAMS_QUERY_MAX = 200

// Each field drops an invalid value on its own, so one bad parameter never discards the others.
const schema = z.object({
  status: z.enum(['active', 'archived', 'all']).optional().catch(undefined),
  // `name` is the default: like an unknown value it leaves no trace in the address.
  sort: z.enum(['members', 'projects']).optional().catch(undefined),
  // Not trimmed: the field is bound to it, and a space being typed must survive.
  q: z.coerce.string().min(1).max(TEAMS_QUERY_MAX).optional().catch(undefined),
  // Old links: `?archived=true`.
  archived: z.union([z.boolean(), z.string()]).optional().catch(undefined),
})

/** `validateSearch` of `/team`: defaults are omitted, so the address stays short. */
export function parseTeamsSearch(raw: Record<string, unknown>): TeamsSearch {
  const { status, sort, q, archived } = schema.parse(raw)
  const chosen = status ?? (String(archived) === 'true' ? 'archived' : 'active')
  return {
    ...(chosen === 'active' ? {} : { status: chosen }),
    ...(sort === undefined ? {} : { sort }),
    ...(q === undefined ? {} : { q }),
  }
}

/** Applies a change; `undefined` removes the parameter. */
export function patchTeamsSearch(current: TeamsSearch, patch: TeamsSearchPatch): TeamsSearch {
  return parseTeamsSearch({ ...current, ...patch })
}

/** The status tabs a role has: an ADMIN three, a MANAGER two (#1615 g3), anyone else none. */
export function teamsStatuses(role: SessionUser['role'] | undefined): readonly TeamsStatus[] {
  if (role === 'ADMIN') return ['active', 'all', 'archived']
  if (role === 'MANAGER') return ['active', 'archived']
  return []
}

/** The status of the address, or `active` when the viewer has no such tab. */
export function teamsStatusFor(
  search: TeamsSearch,
  role: SessionUser['role'] | undefined,
): TeamsStatus {
  return search.status && teamsStatuses(role).includes(search.status) ? search.status : 'active'
}

/** Who the team is named by: the drop of a drop team, the senior of any other one. */
export function teamLead(team: TeamDto): TeamDto['members'][number] | undefined {
  return team.members.find((member) => member.role === team.type)
}

/** Active projects of each senior: a team's projects are those of its senior. */
export function countActiveProjects(
  projects: ReadonlyArray<{ archivedAt: Date | string | null; seniorId?: string | null }>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (const { archivedAt, seniorId } of projects) {
    if (archivedAt === null && seniorId) counts.set(seniorId, (counts.get(seniorId) ?? 0) + 1)
  }
  return counts
}

export function teamProjects(team: TeamDto, counts: ReadonlyMap<string, number>): number {
  const senior = team.members.find((member) => member.role === 'SENIOR')
  return (senior && counts.get(senior.userId)) ?? 0
}

/** Search and sort of the loaded teams; equal ones go by name, then by id. */
export function deriveTeams(
  teams: readonly TeamDto[],
  search: TeamsSearch,
  counts: ReadonlyMap<string, number>,
  locale: Parameters<typeof compareNames>[0],
): TeamDto[] {
  const query = (search.q ?? '').trim().toLowerCase()
  const byName = compareNames(locale)
  const size = (team: TeamDto): number => {
    if (search.sort === 'members') return team.members.length
    return search.sort === 'projects' ? teamProjects(team, counts) : 0
  }
  return teams
    .filter((team) => team.name.toLowerCase().includes(query))
    .sort((a, b) => size(b) - size(a) || byName(a.name, b.name) || a.id.localeCompare(b.id))
}

/** The desktop columns (spec «Desktop table») beside the flexible name, and their widths. */
export const TEAM_TRACK = { lead: 200, hr: 200, members: 112, projects: 96, status: 112 } as const
export type TeamColumn = keyof typeof TEAM_TRACK
const CELL_GAP = 16
const CARD_PADDING = 32
/** 1024 px with a sidebar and two classic scrollbars leave 696 for four columns. */
const TEAM_MIN = 192
/** What leaves, in order, when the room is short. */
const LEAVING: readonly TeamColumn[] = ['projects', 'hr', 'members']

/** `null`: not measured yet, every column is drawn. */
export function teamColumns(width: number | null): readonly TeamColumn[] {
  let columns = Object.keys(TEAM_TRACK) as TeamColumn[]
  const need = () =>
    CARD_PADDING + TEAM_MIN + columns.reduce((sum, key) => sum + TEAM_TRACK[key] + CELL_GAP, 0)
  for (const leaving of LEAVING) {
    if (width === null || need() <= width) break
    columns = columns.filter((key) => key !== leaving)
  }
  return columns
}
