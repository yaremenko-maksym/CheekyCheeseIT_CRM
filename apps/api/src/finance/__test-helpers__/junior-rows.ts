type AnyRow = Record<string, unknown>

/**
 * The rows `SalaryService.resolveJuniorSalaryPopulation` reads (a junior with the open project
 * memberships), built from one `{ user, project, joinedAt? }` per membership (joined long ago by default).
 * `project: null` = on no project.
 */
export function juniorRows(members: readonly AnyRow[]): AnyRow[] {
  const byId = new Map<unknown, AnyRow & { projectMemberships: AnyRow[] }>()
  for (const { user, project, joinedAt = new Date('2020-01-01T00:00:00Z') } of members) {
    const row = user as AnyRow
    const junior = byId.get(row['id']) ?? { ...row, projectMemberships: [] }
    if (project) junior.projectMemberships.push({ project, joinedAt, leftAt: null })
    byId.set(row['id'], junior)
  }
  return [...byId.values()]
}
