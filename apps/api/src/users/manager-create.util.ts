import { HttpStatus } from '@nestjs/common'
import type { Role } from '@crm/shared'
import { eq } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { isExclusivelyMine, type ScopeDb } from '../common/manager-scope'
import { projects, teams } from '../database/schema'
import { assertNoActiveJunior } from '../projects/project-members.util'

/**
 * Design §5 "Create users": the roles a MANAGER creates on `POST /users`. DROP is in the §5 row
 * too, but a drop is created through `POST /users/drops` (`managerCreateDropSchema`).
 */
// ReadonlySet<unknown>: the controller checks the raw body's role before parsing it.
export const MANAGER_CREATABLE_ROLES: ReadonlySet<unknown> = new Set<Role>([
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

/** Design §5: every HR a MANAGER enrolls into a new team is exclusively his. */
export async function assertHrsExclusivelyMine(
  db: ScopeDb,
  managerId: string,
  hrIds: readonly string[],
): Promise<void> {
  for (const hrId of new Set(hrIds)) {
    if (!(await isExclusivelyMine(db, managerId, hrId))) {
      throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
    }
  }
}

/**
 * Manager-role plan PR 3 (design §5): what a MANAGER may tie a new user to. Runs before anything
 * is read by email or written, so a refusal leaves no half-created user and a 409 cannot answer
 * ahead of the 403. `createUser` repeats it in its transaction, under the locks of the HRs and of the
 * drop team.
 * - the role is one he creates;
 * - a drop team the new senior joins is one he manages;
 * - every HR enrolled into the new senior's team is exclusively his;
 * - the project a new junior joins is his, not archived, and has no active junior yet.
 */
export async function assertManagerMayCreate(
  db: ScopeDb,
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
  await assertHrsExclusivelyMine(db, managerId, input.hrIds ?? [])
  if (input.role === 'JUNIOR' && input.projectId) {
    const project = await db.db.query.projects.findFirst({
      where: eq(projects.id, input.projectId),
      columns: { managerId: true, archivedAt: true },
      with: { members: { columns: { leftAt: true }, with: { user: { columns: { role: true } } } } },
    })
    if (project?.managerId !== managerId) {
      throw apiError('MANAGER_PROJECT_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
    }
    // SR-M-1: an archived project accrues no salary, and one active junior per project (the rule
    // `addMember` enforces) — both refused before the user row is written.
    if (project.archivedAt) throw apiError('PROJECT_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
    assertNoActiveJunior(project.members)
  }
}
