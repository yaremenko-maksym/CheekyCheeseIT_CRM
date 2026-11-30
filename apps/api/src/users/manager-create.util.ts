import { HttpStatus } from '@nestjs/common'
import type { Role } from '@crm/shared'
import { eq } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { isExclusivelyMine } from '../common/manager-scope'
import type { DatabaseService } from '../database/database.service'
import { projects, teams } from '../database/schema'

/**
 * Design §5 "Create users": the roles a MANAGER creates on `POST /users`. DROP is in the §5 row
 * too, but a drop is created through `POST /users/drops` (not granted to a MANAGER yet).
 */
export const MANAGER_CREATABLE_ROLES: ReadonlySet<string> = new Set<Role>([
  'SENIOR',
  'JUNIOR',
  'HR',
])

export interface ManagerCreateInput {
  role: string
  teamMode?: 'CREATE_NEW' | 'JOIN_DROP_TEAM' | undefined
  dropTeamId?: string | undefined
  hrIds?: string[] | undefined
  projectId?: string | null | undefined
}

/**
 * Manager-role plan PR 3 (design §5): what a MANAGER may tie a new user to. Runs before anything
 * is read by email or written, so a refusal leaves no half-created user and a 409 cannot answer
 * ahead of the 403.
 * - the role is one he creates;
 * - a drop team the new senior joins is one he manages;
 * - every HR enrolled into the new senior's team is exclusively his;
 * - the project a new junior joins is his.
 */
export async function assertManagerMayCreate(
  db: DatabaseService,
  managerId: string,
  input: ManagerCreateInput,
): Promise<void> {
  if (!MANAGER_CREATABLE_ROLES.has(input.role)) {
    throw apiError('MANAGER_CREATE_ROLE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }
  if (input.teamMode === 'JOIN_DROP_TEAM' && input.dropTeamId) {
    const team = await db.db.query.teams.findFirst({
      where: eq(teams.id, input.dropTeamId),
      columns: { managerId: true },
    })
    if (team?.managerId !== managerId) {
      throw apiError('MANAGER_TEAM_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
    }
  }
  for (const hrId of new Set(input.hrIds ?? [])) {
    if (!(await isExclusivelyMine(db, managerId, hrId))) {
      throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
    }
  }
  if (input.role === 'JUNIOR' && input.projectId) {
    const project = await db.db.query.projects.findFirst({
      where: eq(projects.id, input.projectId),
      columns: { managerId: true },
    })
    if (project?.managerId !== managerId) {
      throw apiError('MANAGER_PROJECT_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
    }
  }
}
