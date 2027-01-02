import { Module, forwardRef } from '@nestjs/common'
import { DatabaseModule } from '../database/database.module'
import { NotificationsModule } from '../notifications/notifications.module'
import { UsersModule } from '../users/users.module'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsController } from './teams.controller'
import { TeamsService } from './teams.service'

@Module({
  imports: [
    DatabaseModule,
    forwardRef(() => UsersModule),
    // task-notification-types-producers (position 6): the producer of "you were
    // added to a team" / "a new member in the team".
    NotificationsModule,
  ],
  controllers: [TeamsController],
  providers: [TeamsService, TeamAuditLogService],
  exports: [TeamsService, TeamAuditLogService],
})
export class TeamsModule {}
