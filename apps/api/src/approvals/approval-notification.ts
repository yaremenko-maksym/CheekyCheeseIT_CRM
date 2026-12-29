/**
 * task-notification-types-producers (position 6) — two notification types for the
 * admin: "the employee confirmed" and "the employee rejected, with a reason".
 * Without them, a rejection is learned only by going to look (§7.2).
 *
 * WHY HERE and not in the calling modules. `ApprovalsService` was created as a
 * foundation that "knows nothing about projects and shares", and this file moves
 * that boundary a little: three kinds of subject are listed below. The trade is
 * deliberate. Otherwise the producer would have to be added in SIX places —
 * `approveDraft` / `rejectDraft` in `ProjectDraftService`,
 * `approve|rejectSeniorShareChange` in `ProjectShareChangeService` and their twins
 * in `SeniorShareChangeService` — and spec §10 names exactly this as the main risk
 * of the position: the volume at which "update everywhere" loses one place. One
 * seam for both decisions and for every kind of subject is cheaper, and it can be
 * tested as a whole.
 *
 * The boundary moves as little as possible: the knowledge is reduced to TWO pure
 * functions in this file — which notification kind matches an approval kind, and
 * whether it needs the subject's name. The service itself still has no
 * `if (subjectType === …)`.
 */
import type { NotificationSubjectType } from '@crm/shared'

/** The kind of subject in notification terms. `null` = there is no way to describe this kind. */
export type ApprovalNotificationKind = 'PROJECT' | 'PROJECT_SHARE' | 'BASE_SHARE'

/**
 * The approval kinds introduced by positions 4 and 5. The values match
 * `PROJECT_APPROVAL_SUBJECT_TYPE` / `PROJECT_SENIOR_SHARE_SUBJECT_TYPE` from
 * `project-access.service.ts` and `SENIOR_SHARE_SUBJECT_TYPE` from
 * `user-profile.service.ts` — they are the same three strings.
 *
 * An unknown kind gives `null`, and the notification is NOT created. That is more
 * honest than falling back to "project": telling the admin about a subject whose
 * kind we do not understand means telling them something untrue about what they
 * confirmed.
 */
export function approvalNotificationKind(subjectType: string): ApprovalNotificationKind | null {
  if (subjectType === 'PROJECT') return 'PROJECT'
  if (subjectType === 'PROJECT_SENIOR_SHARE') return 'PROJECT_SHARE'
  if (subjectType === 'USER_SENIOR_SHARE') return 'BASE_SHARE'
  return null
}

/**
 * Where the admin's button leads, and whether the caption needs the subject's name.
 * For a base share the subject is the employee, and no name is needed: the caption
 * reads "base share".
 */
export function approvalNotificationSubject(kind: ApprovalNotificationKind): {
  subjectType: NotificationSubjectType
  needsProjectName: boolean
} {
  if (kind === 'BASE_SHARE') return { subjectType: 'USER', needsProjectName: false }
  return { subjectType: 'PROJECT', needsProjectName: true }
}
