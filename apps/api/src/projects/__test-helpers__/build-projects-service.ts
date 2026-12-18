/**
 * Test factory for ProjectsService.
 *
 * Centralises `new ProjectsService(...)` so a future constructor change
 * requires one edit here instead of updating every spec.
 */
import { ProjectsService } from '../projects.service'
import type { DatabaseService } from '../../database/database.service'
import { makeProposeInTxStub } from '../../approvals/__test-helpers__/approvals-stub'
import { makeNotificationsStub } from '../../notifications/__test-helpers__/notifications-stub'

type ProjectsCtorParams = ConstructorParameters<typeof ProjectsService>

export interface ProjectsServiceDeps {
  projectAuditLogService: ProjectsCtorParams[1]
  usersService: ProjectsCtorParams[2]
  hrAccess: ProjectsCtorParams[3]
  approvals: ProjectsCtorParams[4]
  notifications: ProjectsCtorParams[5]
  access: ProjectsCtorParams[6]
  members: ProjectsCtorParams[7]
  read: ProjectsCtorParams[8]
  draft: ProjectsCtorParams[9]
  archiveService: ProjectsCtorParams[10]
  shareChange: ProjectsCtorParams[11]
  interviewSeed: ProjectsCtorParams[12]
  scopedRead: ProjectsCtorParams[13]
}

export function buildProjectsService(
  db: DatabaseService,
  deps: Partial<ProjectsServiceDeps> = {},
): ProjectsService {
  const projectAuditLogService =
    deps.projectAuditLogService !== undefined
      ? deps.projectAuditLogService
      : ({} as unknown as ProjectsCtorParams[1])
  const usersService =
    deps.usersService !== undefined ? deps.usersService : ({} as unknown as ProjectsCtorParams[2])
  const hrAccess =
    deps.hrAccess !== undefined ? deps.hrAccess : ({} as unknown as ProjectsCtorParams[3])
  const approvals =
    deps.approvals !== undefined
      ? deps.approvals
      : ({ proposeInTx: makeProposeInTxStub() } as unknown as ProjectsCtorParams[4])
  const notifications =
    deps.notifications !== undefined ? deps.notifications : makeNotificationsStub()

  return new ProjectsService(
    db,
    projectAuditLogService,
    usersService,
    hrAccess,
    approvals,
    notifications,
    deps.access,
    deps.members,
    deps.read,
    deps.draft,
    deps.archiveService,
    deps.shareChange,
    deps.interviewSeed,
    deps.scopedRead,
  )
}
