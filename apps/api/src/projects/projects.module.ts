import { Module, forwardRef } from '@nestjs/common'
import { ApprovalsModule } from '../approvals/approvals.module'
import { DatabaseModule } from '../database/database.module'
import { NotificationsModule } from '../notifications/notifications.module'
import { UsersModule } from '../users/users.module'
import { ProjectAccessService } from './project-access.service'
import { ProjectArchiveService } from './project-archive.service'
import { ProjectInterviewSeedService } from './project-interview-seed.service'
import { ProjectScopedReadService } from './project-scoped-read.service'
import { ProjectShareChangeService } from './project-share-change.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { ProjectDraftService } from './project-draft.service'
import { ProjectMembersService } from './project-members.service'
import { ProjectReadService } from './project-read.service'
import { ProjectsController } from './projects.controller'
import { ProjectsService } from './projects.service'

@Module({
  imports: [
    DatabaseModule,
    ApprovalsModule,
    // task-notification-types-producers (position 6): the producer of "you were
    // added to a project", "awaiting decision: a new project" and "awaiting
    // decision: a new share" (the project half).
    NotificationsModule,
    forwardRef(() => UsersModule),
  ],
  controllers: [ProjectsController],
  providers: [
    ProjectsService,
    ProjectAuditLogService,
    ProjectAccessService,
    ProjectMembersService,
    ProjectReadService,
    ProjectDraftService,
    ProjectArchiveService,
    ProjectInterviewSeedService,
    ProjectShareChangeService,
    ProjectScopedReadService,
  ],
  exports: [ProjectsService, ProjectAuditLogService, ProjectShareChangeService],
})
export class ProjectsModule {}
