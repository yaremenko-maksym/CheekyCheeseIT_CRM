import { Module } from '@nestjs/common'
import { ProjectsModule } from '../projects/projects.module'
import { TeamsModule } from '../teams/teams.module'
import { UsersModule } from '../users/users.module'
import { ManagerShareSettingsController } from './manager-share-settings.controller'
import { ManagerShareSettingsService } from './manager-share-settings.service'

/** Manager-role plan PR 5a: the ADMIN-only manager share setters. A leaf: nothing imports it. */
@Module({
  imports: [UsersModule, TeamsModule, ProjectsModule],
  controllers: [ManagerShareSettingsController],
  providers: [ManagerShareSettingsService],
})
export class ManagerShareModule {}
