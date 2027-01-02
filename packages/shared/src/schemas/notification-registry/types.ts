import { z } from 'zod'

// ---------------------------------------------------------------------------
// Kind of object a notification refers to
// ---------------------------------------------------------------------------

/**
 * A closed set, unlike `approvalSubjectTypeSchema`, which is a free string on
 * purpose. The difference is who owns the value: for approvals the calling module
 * sets the kind of object, while here the interface builds a ROUTE from it, so the
 * client must know the value. An unknown kind = the button has nowhere to lead.
 */
export const notificationSubjectTypeSchema = z.enum([
  'PROJECT',
  'TEAM',
  'USER',
  'TRANSACTION',
  'EMPLOYEE_CONTRACT',
])
export type NotificationSubjectType = z.infer<typeof notificationSubjectTypeSchema>

// ---------------------------------------------------------------------------
// Thirteen types (ten original + three formerly frozen, task-i18n-stage4-task6)
// ---------------------------------------------------------------------------

/** They inform (§7.2) and are freely configurable. */
export const INFORMING_NOTIFICATION_TYPES = [
  'TRANSACTION_ADDED',
  'TRANSACTION_STATUS_CHANGED',
  'TEAM_MEMBER_ADDED',
  'PROJECT_MEMBER_ADDED',
  'TEAM_NEW_MEMBER',
  // task-i18n-stage4-task6 (Step 3 of the plan): two of the three frozen types
  // (invoices, vacancies) belong here, not in `ACTION_REQUIRED_NOTIFICATION_TYPES`.
  //
  // COPY-M-2 (copy-review round 1, #714): the reason is not the popup title budget.
  // Measured in pixels, `INVOICE_SIGN_REQUIRED` fits the same budget as the
  // `ACTION_REQUIRED_NOTIFICATION_TYPES` titles (see COPY-M-1, the title was
  // shortened). By meaning `INVOICE_SIGN_REQUIRED` does require an action
  // (the counterparty must sign), but the email button of
  // `ACTION_REQUIRED_NOTIFICATION_TYPES` leads to `/pending`, a screen with no invoices
  // at all (it shows only approvals). Moving the type into that group would mean either
  // a separate invoice route on `/pending` or an email button that leads nowhere. Both
  // are architecture choices, not wording. Whether to lock the email channel of
  // `INVOICE_SIGN_REQUIRED` (§3, `isEmailChannelLocked`) is also a question for the
  // owner, not for copy-review, and stays open until a separate business task. Until
  // then none of the three types sends an email (CR-M-1/SR-M-1, see
  // `NOTIFICATION_TYPES_WITHOUT_EMAIL_TEMPLATE` in the API).
  'VACANCY_APPLICATION',
  'INVOICE_SIGN_REQUIRED',
] as const

/**
 * They require an action (§7.2): the email cannot be switched off.
 *
 * COPY-L-3 (copy-review round 2, #664): do not bring back the verbal prefix
 * "Awaiting a decision", which copy-review removed (COPY-H-1). The shared
 * `TypeIcon` marks the family: the subject is the first word of the title, and the
 * icon says that a decision is expected from you.
 *
 * task-i18n-stage4-task6: the three formerly frozen types are NOT in this list, see the
 * comment in `INFORMING_NOTIFICATION_TYPES` above (COPY-M-2, #714: the reason is the
 * email button route to `/pending`, not the popup budget, which would allow it).
 */
export const ACTION_REQUIRED_NOTIFICATION_TYPES = [
  'PROJECT_CONFIRM_REQUIRED',
  'SHARE_CONFIRM_REQUIRED',
  'DOCUMENT_SIGN_REQUIRED',
] as const

/**
 * The reader is expected to ANSWER: to decide, not just to look.
 *
 * A separate predicate, because two different decisions use this property of the type
 * and must not be confused: the email button of these types leads to `/pending` (the
 * screen where the answer can be given), and their email setting is locked (§3).
 * The second follows from the first (`isEmailChannelLocked` calls this function and
 * does not repeat the list), but not the reverse: if an informing type's channel is
 * ever locked, the button route must not change because of it.
 */
export function isActionRequiredNotificationType(type: string): boolean {
  return (ACTION_REQUIRED_NOTIFICATION_TYPES as readonly string[]).includes(type)
}

/**
 * For the admin (§7.2): without these, a refusal is found only by going to look.
 *
 * task-i18n-stage4-task6: `INVOICE_SIGNED` is here in the same sense as
 * `APPROVAL_CONFIRMED` and `APPROVAL_REJECTED`: the admin is told about something another person did.
 */
export const ADMIN_NOTIFICATION_TYPES = [
  'APPROVAL_CONFIRMED',
  'APPROVAL_REJECTED',
  'INVOICE_SIGNED',
] as const

/**
 * Operational alerts for ADMIN users only (source fetch strategy U5a, ADR 2026-10-25 section 11):
 * a job source entering a bad health state, the Monday report, and monthly salaries the cron could
 * not create. Deliberately NOT in `ADMIN_NOTIFICATION_TYPES`: that group is "decisions on your
 * proposals" in the settings tab, and these are neither a proposal nor configurable there. The
 * producer sends them to active ADMIN users only; the type itself carries no recipient rule.
 */
export const OPERATIONS_NOTIFICATION_TYPES = [
  'SOURCE_HEALTH_ALERT',
  'SOURCE_HEALTH_WEEKLY_REPORT',
  'SALARY_ACCRUAL_FAILED',
] as const

/**
 * The types a person can switch the email channel of (`GET/PUT /notifications/preferences`). The
 * operational types are NOT among them: they go to active ADMIN users only, are
 * decided by the system, and listing them for every role would hand SENIOR/JUNIOR/HR/MANAGER/
 * DROP a switch for a message they can never receive.
 */
export const CONFIGURABLE_NOTIFICATION_TYPES = [
  ...INFORMING_NOTIFICATION_TYPES,
  ...ACTION_REQUIRED_NOTIFICATION_TYPES,
  ...ADMIN_NOTIFICATION_TYPES,
] as const

export const NEW_NOTIFICATION_TYPES = [
  ...CONFIGURABLE_NOTIFICATION_TYPES,
  ...OPERATIONS_NOTIFICATION_TYPES,
] as const
export type NewNotificationType = (typeof NEW_NOTIFICATION_TYPES)[number]
