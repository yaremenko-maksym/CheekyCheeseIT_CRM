import { Module } from '@nestjs/common'
import { DatabaseModule } from '../database/database.module'
import { NotificationsModule } from '../notifications/notifications.module'
import { ApprovalsService } from './approvals.service'

/**
 * Foundation module (task 3 of the notifications-and-confirmations plan) —
 * no controller yet. Future modules (positions 4/5: project creation, share
 * change) import this module and call `ApprovalsService` directly; the "what is
 * waiting for me" screen and any HTTP surface are position 7.
 */
@Module({
  // task-notification-types-producers (position 6): the approvals foundation itself
  // tells the author of a proposal about the employee's decision — one seam, not six.
  imports: [DatabaseModule, NotificationsModule],
  providers: [ApprovalsService],
  exports: [ApprovalsService],
})
export class ApprovalsModule {}
