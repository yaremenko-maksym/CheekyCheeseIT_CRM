import { z } from 'zod'
import { currencySchema, hiredProjectSchema, itDomainSchema } from './projects'

// Security: `.url()` alone accepts `javascript:` / `data:` (WHATWG-valid), which
// would execute on click when rendered into an `href`. Allow-list http(s) only.
const httpUrlSchema = z
  .string()
  .url('zod.LINK_FORMAT')
  .refine((v) => /^https?:\/\//i.test(v), { message: 'zod.LINK_FORMAT' })

export const interviewStageSchema = z.enum([
  /**
   * task-sources-07c: HR submitted the senior to a vacancy out of the sourcing queue, no answer
   * yet. First, matching the Postgres enum order (`interview_stage`, SUBMITTED BEFORE HR_SCREEN).
   */
  'SUBMITTED',
  'HR_SCREEN',
  'ENGLISH_CHECK',
  'TECH_INTERVIEW',
  'FINAL_INTERVIEW',
  'CLIENT_INTERVIEW',
  'OFFER_RECEIVED',
  'HIRED',
  'REJECTED',
  'ARCHIVED',
])

export const interviewSchema = z.object({
  id: z.string().uuid(),
  seniorId: z.string().uuid(),
  seniorName: z.string(),
  hrId: z.string().uuid().nullable(),
  hrName: z.string().nullable(),
  companyName: z.string(),
  vacancyUrl: z.string().nullable(),
  callUrl: z.string().nullable(),
  /**
   * When the call is scheduled to start (ISO-8601); gates meeting-recorder auto-match.
   *
   * `.nullish()`, not `.nullable()`: during a deploy window a new web bundle can
   * talk to an API that predates this field, and `LinkRecordingDialog` parses this
   * schema — a missing key must not blank the dialog's interview list.
   */
  scheduledAt: z.string().datetime().nullish(),
  stage: interviewStageSchema,
  /**
   * Backlog 468: HR submitted the vacancy again while this card stayed in the archive its senior
   * put it in. Only yes or no: the board is also read by an HR of another team, from whom the queue
   * hides that submission, so its time stays on the server. Optional for the same deploy window.
   */
  resubmitted: z.boolean().optional(),
  notesDomain: itDomainSchema.nullable(),
  notesTechStack: z.string().nullable(),
  notesTeamSize: z.string().nullable(),
  notesBenefits: z.string().nullable(),
  notesPaymentType: z.string().nullable(),
  notesSalaryReview: z.string().nullable(),
  notesCorpTech: z.string().nullable(),
  notesGeneral: z.string().nullable(),
  position: z.number(),
  createdProjectId: z.string().uuid().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

/**
 * Scheduled call start, ISO-8601 with an explicit offset. The meeting recorder
 * auto-links a recording only when it started within ±30 min of this.
 */
export const interviewScheduledAtSchema = z.string().datetime({ offset: true })

export const createInterviewSchema = z.object({
  seniorId: z.string().uuid(),
  companyName: z.string().min(1, 'zod.COMPANY_NAME_REQUIRED').max(255),
  vacancyUrl: httpUrlSchema.nullable().optional(),
  callUrl: httpUrlSchema.nullable().optional(),
  scheduledAt: interviewScheduledAtSchema.nullable().optional(),
})

// Audit (HIGH): `stage` is intentionally NOT updatable through this schema.
// Stage transitions are owned exclusively by `move()` (PATCH /interviews/:id/move),
// which holds the transition logic + the HIRED → auto-create-project side-effect.
// Allowing `stage` here let a client set HIRED directly (bypassing project
// creation) or roll back a terminal HIRED. Zod strips the unknown `stage` key on
// `.parse()`, so a stray `stage` in an update payload is silently dropped, never
// written. Pinned by interviews-rbac.integration.spec.ts (PATCH stage → ignored).
export const updateInterviewSchema = z.object({
  companyName: z.string().min(1, 'zod.COMPANY_NAME_REQUIRED').max(255).optional(),
  vacancyUrl: httpUrlSchema.nullable().optional(),
  callUrl: httpUrlSchema.nullable().optional(),
  scheduledAt: interviewScheduledAtSchema.nullable().optional(),
  notesDomain: itDomainSchema.nullable().optional(),
  notesTechStack: z.string().max(500).nullable().optional(),
  notesTeamSize: z.string().max(100).nullable().optional(),
  notesBenefits: z.string().max(500).nullable().optional(),
  notesPaymentType: z.string().max(100).nullable().optional(),
  notesSalaryReview: z.string().max(255).nullable().optional(),
  notesCorpTech: z.string().max(255).nullable().optional(),
  notesGeneral: z.string().max(1000).nullable().optional(),
})

export const moveInterviewSchema = z
  .object({
    stage: interviewStageSchema,
    position: z.number().int().min(0),
    // QA-M-40: the hire dialog's values; the project the move to HIRED creates is born with them.
    project: hiredProjectSchema.optional(),
  })
  .refine((move) => move.project === undefined || move.stage === 'HIRED', {
    message: 'zod.PROJECT_ONLY_WITH_HIRED',
    path: ['project'],
  })

export type InterviewStage = z.infer<typeof interviewStageSchema>
export type InterviewDto = z.infer<typeof interviewSchema>
export type CreateInterviewDto = z.infer<typeof createInterviewSchema>
export type UpdateInterviewDto = z.infer<typeof updateInterviewSchema>
export type MoveInterviewDto = z.infer<typeof moveInterviewSchema>

// ---------------------------------------------------------------------------
// HR summary DTO (HR dashboard / HR-хаб)
// ---------------------------------------------------------------------------
//
// KPI snapshot for the HR рекрутинг хаб-дашборд (and ADMIN, who sees the same
// recruiting scope). Surfaced by GET /api/interviews/hr-summary — RBAC: HR +
// ADMIN only; every other role gets 403 (the endpoint would otherwise leak
// team-scoped recruiting figures).
//
// Fields:
//   openInterviews  — number of interview cards still in an ACTIVE stage (every
//                     stage except the terminal HIRED / REJECTED / ARCHIVED),
//                     scoped to the boards the HR can access (own teams' seniors
//                     via getAccessibleSeniorIds; ADMIN sees all).
//   hiredThisMonth  — number of interviews that reached the HIRED stage during
//                     the current calendar month (Kyiv boundary, by updatedAt),
//                     within the same team-scope.
//   activeProjects  — number of non-archived projects whose seniorId belongs to
//                     the HR's accessible seniors (HR-scoped; ADMIN sees all).
//                     Uses the same team-scope logic as openInterviews.
export const hrSummarySchema = z.object({
  openInterviews: z.number().int().nonnegative(),
  hiredThisMonth: z.number().int().nonnegative(),
  activeProjects: z.number().int().nonnegative(),
})

export type HrSummaryDto = z.infer<typeof hrSummarySchema>

// ---------------------------------------------------------------------------
// Board senior DTO — GET /api/interviews/seniors
// ---------------------------------------------------------------------------
//
// task-hr-drop-team-senior-board — single source of truth for "whose
// interview board can the viewer open". Replaces the client-side
// GET /users × GET /teams intersection the board selector used to compute,
// which silently diverged from the server's own access gate: TeamsService
// .findAll filters out DROP-type teams for an HR caller (a DIFFERENT,
// unrelated decision about the team-list page), so a SENIOR whose only team
// was a drop-team fell out of the selector even though
// InterviewsService.getAccessibleSeniorIds — the function that actually
// gates GET /interviews — granted that HR access to the board all along.
// This endpoint is backed by that SAME function for HR, so the selector and
// the list endpoint can never disagree again.
//
// Allow-list DTO (security-review §3 masking pattern) — id/displayName/
// avatar only. No email, no techStack, no payment/finance fields.
export const boardSeniorSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string(),
  avatarUrl: z.string().url().nullable(),
  avatarDocumentId: z.string().uuid().nullable(),
  /**
   * Whether the viewer may write this board (create / move / delete). False only where a MANAGER
   * shares the senior with another manager (the API answers 403 MANAGER_USER_NOT_EXCLUSIVE);
   * every other role's writes stay gated by its own role rules.
   */
  canWrite: z.boolean(),
})

export type BoardSeniorDto = z.infer<typeof boardSeniorSchema>
