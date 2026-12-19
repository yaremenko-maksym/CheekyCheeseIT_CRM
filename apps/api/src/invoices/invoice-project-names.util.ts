import { inArray } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { projects } from '../database/schema'

/**
 * Names of the projects behind a payout's linked incomes: distinct, in first-seen row order, read
 * with one query (backlog 407) and with none when no row has a project. A missing project is skipped.
 */
export async function resolveProjectNames(
  db: DatabaseService['db'],
  rows: readonly { projectId: string | null }[],
): Promise<string[]> {
  const projectIds = [...new Set(rows.flatMap((row) => (row.projectId ? [row.projectId] : [])))]
  if (projectIds.length === 0) return []
  const found = await db.query.projects.findMany({
    where: inArray(projects.id, projectIds),
    columns: { id: true, name: true },
  })
  const nameById = new Map(found.map((project) => [project.id, project.name]))
  return projectIds.flatMap((id) => nameById.get(id) ?? [])
}
