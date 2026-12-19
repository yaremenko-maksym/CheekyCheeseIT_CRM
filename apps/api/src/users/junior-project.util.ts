import { HttpStatus } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { getHrScope, hrScopeCoversProject } from '../common/hr-access.service'
import type { DatabaseService } from '../database/database.service'
import { projectMembers, projects } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { assertNoActiveJunior } from '../projects/project-members.util'

/**
 * A JUNIOR created on a project joins it in the transaction that creates him, under the refusals of
 * `ProjectMembersService.addMember`. No unique index covers "one active junior per project": the
 * project lock does. `NO KEY UPDATE` conflicts with itself and with every edit of the row, so two
 * creations, an add, an archive and a change of manager wait for each other. Taken after the user's
 * own writes: user first, then project, the global lock order.
 */
export async function joinJuniorProject(
  tx: DrizzleTx,
  juniorId: string,
  projectId: string,
  actor: { id: string; role: string },
): Promise<void> {
  const [project] = await tx
    .select({
      seniorId: projects.seniorId,
      dropId: projects.dropId,
      managerId: projects.managerId,
      archivedAt: projects.archivedAt,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('no key update')
  if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
  if (actor.role === 'HR') {
    // `getHrScope` only reads `db.db`, which a transaction answers as well.
    const scope = await getHrScope({ db: tx } as unknown as DatabaseService, actor.id)
    if (!hrScopeCoversProject(scope, project)) {
      throw apiError('PROJECT_NOT_IN_YOUR_TEAMS', HttpStatus.FORBIDDEN)
    }
  }
  if (actor.role === 'MANAGER') {
    if (project.managerId !== actor.id) {
      throw apiError('MANAGER_PROJECT_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
    }
    // As in `addMember`: ADMIN and HR may still staff an archived project.
    if (project.archivedAt) throw apiError('PROJECT_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
  }
  assertNoActiveJunior(
    await tx.query.projectMembers.findMany({
      where: and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt)),
      with: { user: { columns: { role: true } } },
    }),
  )
  await tx.insert(projectMembers).values({ projectId, userId: juniorId })
}
