/**
 * Test factory for ApprovalsService.
 *
 * Centralises `new ApprovalsService(...)` so a future constructor change
 * requires one edit here instead of updating every spec.
 */
import { ApprovalsService } from '../approvals.service'
import type { DatabaseService } from '../../database/database.service'
import type { NotificationsService } from '../../notifications/notifications.service'
import { makeNotificationsStub } from '../../notifications/__test-helpers__/notifications-stub'

export interface ApprovalsServiceDeps {
  notifications?: NotificationsService
}

export function buildApprovalsService(
  db: DatabaseService,
  deps: ApprovalsServiceDeps = {},
): ApprovalsService {
  return new ApprovalsService(
    db,
    deps.notifications !== undefined ? deps.notifications : makeNotificationsStub(),
  )
}
