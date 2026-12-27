type AnyRow = Record<string, unknown>

/**
 * The rows `SalaryService.resolveJuniorSalaryPopulation` reads (a junior with the open project
 * memberships), built from one `{ user, project }` per membership. `project: null` = on no project.
 */
export function juniorRows(members: readonly AnyRow[]): AnyRow[] {
  const byId = new Map<unknown, AnyRow & { projectMemberships: AnyRow[] }>()
  for (const { user, project } of members) {
    const row = user as AnyRow
    const junior = byId.get(row['id']) ?? { ...row, projectMemberships: [] }
    if (project) junior.projectMemberships.push({ project })
    byId.set(row['id'], junior)
  }
  return [...byId.values()]
}
