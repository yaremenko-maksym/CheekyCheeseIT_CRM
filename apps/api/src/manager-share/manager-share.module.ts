import { Module } from '@nestjs/common'
import { ProjectsModule } from '../projects/projects.module'
import { TeamsModule } from '../teams/teams.module'
import { UsersModule } from '../users/users.module'
import { ManagerShareSettingsController } from './manager-share-settings.controller'
import { ManagerShareSettingsService } from './manager-share-settings.service'
import { TransactionManagerAttributionService } from './transaction-manager-attribution.service'

/**
 * Manager-role plan PR 5a: the ADMIN-only manager share setters; PR 5c adds the row-level manager
 * attribution of a SALARY / settlement transaction. A leaf: nothing imports it.
 */
@Module({
  imports: [UsersModule, TeamsModule, ProjectsModule],
  controllers: [ManagerShareSettingsController],
  providers: [ManagerShareSettingsService, TransactionManagerAttributionService],
})
export class ManagerShareModule {}
