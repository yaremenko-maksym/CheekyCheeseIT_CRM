import { isNewNotificationType } from './data'
import type { NewNotificationType } from './types'

/**
 * What "the object still exists" means for a notification:
 *   - `ROW_EXISTS`: the object's row is there (and not archived);
 *   - `AWAITS_SIGNATURE`: the contract is still `READY_TO_SIGN`. Contracts are never deleted, only
 *     their status changes, so the row alone says nothing.
 */
export type NotificationExistenceRule = 'ROW_EXISTS' | 'AWAITS_SIGNATURE'

export type NotificationExistenceRules = Record<NewNotificationType, NotificationExistenceRule>

/**
 * The single branching point of the rule: the server query and the button label both read it. Every
 * type has its own entry, so a new type does not compile until somebody decides its rule.
 */
export const NOTIFICATION_EXISTENCE_RULES: NotificationExistenceRules = {
  TRANSACTION_ADDED: 'ROW_EXISTS',
  TRANSACTION_STATUS_CHANGED: 'ROW_EXISTS',
  TEAM_MEMBER_ADDED: 'ROW_EXISTS',
  PROJECT_MEMBER_ADDED: 'ROW_EXISTS',
  TEAM_NEW_MEMBER: 'ROW_EXISTS',
  VACANCY_APPLICATION: 'ROW_EXISTS',
  INVOICE_SIGN_REQUIRED: 'ROW_EXISTS',
  PROJECT_CONFIRM_REQUIRED: 'ROW_EXISTS',
  SHARE_CONFIRM_REQUIRED: 'ROW_EXISTS',
  DOCUMENT_SIGN_REQUIRED: 'AWAITS_SIGNATURE',
  APPROVAL_CONFIRMED: 'ROW_EXISTS',
  APPROVAL_REJECTED: 'ROW_EXISTS',
  INVOICE_SIGNED: 'ROW_EXISTS',
  SOURCE_HEALTH_ALERT: 'ROW_EXISTS',
  SOURCE_HEALTH_WEEKLY_REPORT: 'ROW_EXISTS',
  SALARY_ACCRUAL_FAILED: 'ROW_EXISTS',
}

/** A type this build does not know (a stored legacy row) has no special rule. */
export function notificationExistenceRule(type: string): NotificationExistenceRule {
  return isNewNotificationType(type) ? NOTIFICATION_EXISTENCE_RULES[type] : 'ROW_EXISTS'
}
