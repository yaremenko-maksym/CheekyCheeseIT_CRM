import { z } from 'zod'

export const auditActionSchema = z.enum([
  'profile_created',
  'profile_edit',
  'requisites_edit',
  // Read-access audit, no longer written: the retired ACCOUNTANT role viewed
  // another user's payment requisites (RNOKPP / IBAN / wallet).
  // The base audit log only tracked *writes*; this closed
  // the gap for the company-wide payroll read scope (pre-deploy MEDIUM).
  'requisites_read',
  'role_change',
  'salary_change',
  'note_set',
  'team_membership',
  'project_reassignment',
  'user_archived',
  'user_unarchived',
  'legal_name_change',
  // security-review PR #623 round 4 (SR-M-12): the resend-invite write had
  // no audit trail at all (the only write endpoint on UsersController
  // without one) — it reissues credentials and sends mail, both auditable
  // actions elsewhere in this file. Recorded directly via
  // `AuditLogService.record()` from `UsersService.resendPersonalEmailInvite`
  // rather than the `@AuditLog` decorator: that decorator's automatic
  // before/after diff (`AuditInterceptor`) compares the `users` TABLE row —
  // a resend touches `user_email_invites` only, which never shows up in
  // that diff, so decorating the controller method alone would silently
  // record nothing.
  'personal_email_invite_resend',
  // security-review PR #623 round 4, owner decision (see
  // `changePersonalEmailSchema`'s doc, packages/shared/src/schemas/users.ts):
  // admin change/removal of a user's personal address — revokes login on
  // whatever address was there before. Same reasoning as the action above:
  // recorded directly via `AuditLogService.record()`, not the `@AuditLog`
  // decorator, because the change lives in `user_emails`, not `users`.
  'personal_email_changed',
  // PR #1337 SR-L-2: a senior's availability (`senior_availability`, not `users`) set by the
  // senior or an ADMIN. Recorded directly via `AuditLogService.record()` from
  // `SeniorAvailabilityService.set` for the same reason as the two actions above.
  'availability_change',
  // Tailored resume (spec §9, plan D13): HR or an ADMIN started a generation run (POST) or saved an
  // edit (PUT) for a senior on one opportunity. Recorded directly via `AuditLogService.record()`
  // with ids and flags only (opportunity, team, run or render id, overwrite), never text.
  'tailored_resume_generate',
  'tailored_resume_edit',
  // Backlog 215: a consent decision (sign, accept, approve/reject, preferences) refused under
  // "log in as". Written by `denyUnderImpersonation` with the code and route only; actor is the
  // real operator, target the impersonated employee.
  'impersonation_denied',
  // Company details edited by ADMIN on the company details page.
  'company_details_update',
])

export const auditChangeSchema = z.object({
  before: z.unknown(),
  after: z.unknown(),
})

export const auditLogEntrySchema = z.object({
  id: z.string().uuid(),
  actorId: z.string().uuid().nullable(),
  targetId: z.string().uuid(),
  action: auditActionSchema,
  changes: z.record(z.string(), auditChangeSchema),
  createdAt: z.coerce.date(),
})

export const auditLogListSchema = z.object({
  entries: z.array(auditLogEntrySchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
})

export type AuditAction = z.infer<typeof auditActionSchema>
export type AuditChange = z.infer<typeof auditChangeSchema>
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>
export type AuditLogList = z.infer<typeof auditLogListSchema>
