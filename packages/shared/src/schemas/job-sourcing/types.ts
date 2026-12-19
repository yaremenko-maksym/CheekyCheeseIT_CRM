import type { z } from 'zod'
import type {
  jobAccountKeySchema,
  jobAccountMeterSchema,
  jobCollectionAttemptSchema,
  jobCollectionAttemptWorkerSchema,
  jobCollectionCycleSchema,
  jobCollectionCycleStatusSchema,
  jobCollectionTriggerSchema,
  jobDirtyWorkEntityKindSchema,
  jobDirtyWorkItemSchema,
  jobDirtyWorkItemWorkerSchema,
  jobDirtyWorkStatusSchema,
  jobErrorCodeSchema,
  jobMeterReservationSchema,
  jobMeterReservationStatusSchema,
  jobMeterUnitSchema,
  jobMeterWindowSchema,
  jobSourceAdminStateSchema,
  jobSourceHealthSchema,
  jobSourceMeterSchema,
  jobSourceReadinessSchema,
} from './collection-machinery'
import type {
  jobExclusionKindSchema,
  jobExclusionOriginSchema,
  jobExclusionScopeSchema,
  jobSourceBudgetWindowSchema,
  jobSourceTriggerModeSchema,
  jobSourceTypeSchema,
  jobSuggestionStatusSchema,
} from './enums'
import type {
  confirmPossibleDuplicateSchema,
  jobAvailabilitySchema,
  jobCollectionCoverageSchema,
  jobCollectionOutcomeSchema,
  jobCollectionReportSchema,
  jobIdentityKindSchema,
  jobOpportunityLinkDecisionSchema,
  jobOpportunityMatchOutcomeSchema,
  jobPossibleDuplicatesPreviewSchema,
  jobQueueScopedQuerySchema,
  jobQueueSeniorPageSchema,
  jobQueueSourcePageSchema,
  jobSourceIdentitySchema,
  jobSourceRevisionSchema,
} from './opportunity-store'
import type {
  createJobExclusionSchema,
  jobCollectionFailureSchema,
  jobCollectionResultSchema,
  jobExclusionListSchema,
  jobExclusionSchema,
  jobPostingSchema,
  jobSuggestionListSchema,
  jobSuggestionSchema,
  openJobOpportunityResultSchema,
  updateJobSuggestionStatusSchema,
} from './postings'
import type {
  jobQueueActivitySchema,
  jobQueueCardResponseSchema,
  jobQueueCardSeniorSchema,
  jobQueueEligibilitySchema,
  jobQueueForeignSubmissionSchema,
  jobQueueListItemSchema,
  jobQueueListQuerySchema,
  jobQueueListResponseSchema,
  jobQueueSalarySchema,
  jobQueueScopeQuerySchema,
  jobQueueSeniorOptionsResponseSchema,
  jobQueueSeniorsContinuationSchema,
  jobQueueSortSchema,
  jobQueueSourcesContinuationSchema,
  jobQueueSubmissionSchema,
  jobQueueTabSchema,
} from './queue-api'
import type {
  jobQueueBlockPickRequestSchema,
  jobQueueBlockPickResponseSchema,
  jobQueueCancelSubmissionRequestSchema,
  jobQueueDismissalResponseSchema,
  jobQueueDismissRequestSchema,
  jobQueueManualCardRequestSchema,
  jobQueueManualDuplicateConflictSchema,
  jobQueueManualParseRequestSchema,
  jobQueueManualParseResponseSchema,
  jobQueueOpenedRequestSchema,
  jobQueuePossibleDuplicateConflictSchema,
  jobQueueRecomputeResponseSchema,
  jobQueueSubmissionResponseSchema,
  jobQueueSubmitRequestSchema,
  jobQueueSuppressRequestSchema,
  jobQueueTeamTriageGrantRequestSchema,
  jobQueueTeamTriageRevokeRequestSchema,
  jobQueueTeamTriageSubscribeRequestSchema,
  jobQueueTeamTriageUnsubscribeRequestSchema,
  jobQueueUndoRequestSchema,
  pageBlockSchema,
} from './queue-api-requests'
import type {
  jobQueueActionKindSchema,
  jobQueueActionWorkerSchema,
  jobQueueAssignmentSchema,
  jobQueueAssignmentStateSchema,
  jobQueueAssignmentWorkerSchema,
  jobQueueDismissalSchema,
  jobQueueDismissalWorkerSchema,
  jobQueueGenerationEntryWorkerSchema,
  jobQueueGenerationSchema,
  jobQueueGenerationStatusSchema,
  jobQueueGenerationWorkerSchema,
  jobQueueScopeKindSchema,
  jobQueueScopeSchema,
} from './queue-workflow-store'
import type {
  jobCollectionRunSchema,
  jobSourceBudgetSchema,
  jobSourceBudgetStateSchema,
  jobSourceListSchema,
  jobSourceSchema,
  sourcingNoticeSchema,
} from './source-budgets'
import type {
  createJobQueueTeamTriageGrantSchema,
  createJobQueueTeamTriageSubscriptionSchema,
  jobQueueTeamTriageGrantSchema,
  jobQueueTeamTriageSubscriptionSchema,
  jobQueueTeamTriageSubscriptionWorkerSchema,
  jobRoleFamilySchema,
  jobTriageRoleFamilySchema,
  revokeJobQueueTeamTriageGrantSchema,
  revokeJobQueueTeamTriageSubscriptionSchema,
} from './team-triage'
import type {
  dismissJobQueueItemSchema,
  jobAlsoSeenOnSchema,
  jobQueueCardSchema,
  jobQueueItemSchema,
  jobQueueListSchema,
  jobQueueMatchedSeniorSchema,
  jobQueueQuerySchema,
  jobQueueStatusSchema,
  jobSeniorityLevelSchema,
  jobSignalKindSchema,
} from './vacancy-queue'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type JobSourceType = z.infer<typeof jobSourceTypeSchema>
export type JobSuggestionStatus = z.infer<typeof jobSuggestionStatusSchema>
export type JobExclusionKind = z.infer<typeof jobExclusionKindSchema>
export type JobExclusionScope = z.infer<typeof jobExclusionScopeSchema>
export type JobExclusionOrigin = z.infer<typeof jobExclusionOriginSchema>
export type JobPostingDto = z.infer<typeof jobPostingSchema>
export type JobSuggestionDto = z.infer<typeof jobSuggestionSchema>
export type JobSuggestionListDto = z.infer<typeof jobSuggestionListSchema>
export type OpenJobOpportunityResult = z.infer<typeof openJobOpportunityResultSchema>
export type UpdateJobSuggestionStatusDto = z.infer<typeof updateJobSuggestionStatusSchema>
export type JobExclusionDto = z.infer<typeof jobExclusionSchema>
export type JobExclusionListDto = z.infer<typeof jobExclusionListSchema>
export type CreateJobExclusionDto = z.infer<typeof createJobExclusionSchema>
export type JobCollectionResultDto = z.infer<typeof jobCollectionResultSchema>
export type JobCollectionFailureDto = z.infer<typeof jobCollectionFailureSchema>
export type JobCollectionRunDto = z.infer<typeof jobCollectionRunSchema>
export type SourcingNotice = z.infer<typeof sourcingNoticeSchema>
export type JobSourceBudgetWindow = z.infer<typeof jobSourceBudgetWindowSchema>
export type JobSourceBudgetState = z.infer<typeof jobSourceBudgetStateSchema>
export type JobSourceTriggerMode = z.infer<typeof jobSourceTriggerModeSchema>
export type JobSourceBudgetDto = z.infer<typeof jobSourceBudgetSchema>
export type JobSourceDto = z.infer<typeof jobSourceSchema>
export type JobSourceListDto = z.infer<typeof jobSourceListSchema>
export type JobSeniorityLevel = z.infer<typeof jobSeniorityLevelSchema>
export type JobQueueStatus = z.infer<typeof jobQueueStatusSchema>
export type JobSignalKind = z.infer<typeof jobSignalKindSchema>
export type JobAlsoSeenOn = z.infer<typeof jobAlsoSeenOnSchema>
export type JobQueueMatchedSenior = z.infer<typeof jobQueueMatchedSeniorSchema>
export type JobQueueItemDto = z.infer<typeof jobQueueItemSchema>
export type JobQueueCardDto = z.infer<typeof jobQueueCardSchema>
export type JobQueueListDto = z.infer<typeof jobQueueListSchema>
export type JobQueueQuery = z.infer<typeof jobQueueQuerySchema>
export type DismissJobQueueItemDto = z.infer<typeof dismissJobQueueItemSchema>
export type JobAvailability = z.infer<typeof jobAvailabilitySchema>
export type JobCollectionOutcome = z.infer<typeof jobCollectionOutcomeSchema>
export type JobCollectionCoverage = z.infer<typeof jobCollectionCoverageSchema>
export type JobIdentityKind = z.infer<typeof jobIdentityKindSchema>
export type JobOpportunityMatchOutcome = z.infer<typeof jobOpportunityMatchOutcomeSchema>
export type JobOpportunityLinkDecision = z.infer<typeof jobOpportunityLinkDecisionSchema>
export type JobSourceIdentity = z.infer<typeof jobSourceIdentitySchema>
export type JobSourceRevisionDto = z.infer<typeof jobSourceRevisionSchema>
export type JobCollectionReport = z.infer<typeof jobCollectionReportSchema>
export type JobQueueScopedQuery = z.infer<typeof jobQueueScopedQuerySchema>
export type JobQueueSeniorPage = z.infer<typeof jobQueueSeniorPageSchema>
export type JobQueueSourcePage = z.infer<typeof jobQueueSourcePageSchema>
export type JobPossibleDuplicatesPreview = z.infer<typeof jobPossibleDuplicatesPreviewSchema>
export type ConfirmPossibleDuplicateDto = z.infer<typeof confirmPossibleDuplicateSchema>
export type CreateJobQueueTeamTriageGrantDto = z.infer<typeof createJobQueueTeamTriageGrantSchema>
export type RevokeJobQueueTeamTriageGrantDto = z.infer<typeof revokeJobQueueTeamTriageGrantSchema>
export type JobQueueTeamTriageGrantDto = z.infer<typeof jobQueueTeamTriageGrantSchema>
export type CreateJobQueueTeamTriageSubscriptionDto = z.infer<
  typeof createJobQueueTeamTriageSubscriptionSchema
>
export type RevokeJobQueueTeamTriageSubscriptionDto = z.infer<
  typeof revokeJobQueueTeamTriageSubscriptionSchema
>
export type JobQueueTeamTriageSubscriptionDto = z.infer<typeof jobQueueTeamTriageSubscriptionSchema>
export type JobQueueTeamTriageSubscriptionWorkerDto = z.infer<
  typeof jobQueueTeamTriageSubscriptionWorkerSchema
>
export type JobRoleFamily = z.infer<typeof jobRoleFamilySchema>
export type JobTriageRoleFamily = z.infer<typeof jobTriageRoleFamilySchema>
export type JobQueueTeamTriageGrantRequest = z.infer<typeof jobQueueTeamTriageGrantRequestSchema>
export type JobQueueTeamTriageRevokeRequest = z.infer<typeof jobQueueTeamTriageRevokeRequestSchema>
export type JobQueueTeamTriageSubscribeRequest = z.infer<
  typeof jobQueueTeamTriageSubscribeRequestSchema
>
export type JobQueueTeamTriageUnsubscribeRequest = z.infer<
  typeof jobQueueTeamTriageUnsubscribeRequestSchema
>
export type JobQueueScopeKind = z.infer<typeof jobQueueScopeKindSchema>
export type JobQueueScope = z.infer<typeof jobQueueScopeSchema>
export type JobQueueAssignmentState = z.infer<typeof jobQueueAssignmentStateSchema>
export type JobQueueActionKind = z.infer<typeof jobQueueActionKindSchema>
export type JobQueueGenerationStatus = z.infer<typeof jobQueueGenerationStatusSchema>
export type JobQueueAssignmentWorkerDto = z.infer<typeof jobQueueAssignmentWorkerSchema>
export type JobQueueAssignmentDto = z.infer<typeof jobQueueAssignmentSchema>
export type JobQueueDismissalDto = z.infer<typeof jobQueueDismissalSchema>
export type JobQueueDismissalWorkerDto = z.infer<typeof jobQueueDismissalWorkerSchema>
export type JobQueueActionWorkerDto = z.infer<typeof jobQueueActionWorkerSchema>
export type JobQueueGenerationWorkerDto = z.infer<typeof jobQueueGenerationWorkerSchema>
export type JobQueueGenerationDto = z.infer<typeof jobQueueGenerationSchema>
export type JobQueueGenerationEntryWorkerDto = z.infer<typeof jobQueueGenerationEntryWorkerSchema>
export type JobCollectionTrigger = z.infer<typeof jobCollectionTriggerSchema>
export type JobCollectionCycleStatus = z.infer<typeof jobCollectionCycleStatusSchema>
export type JobSourceReadiness = z.infer<typeof jobSourceReadinessSchema>
export type JobSourceAdminState = z.infer<typeof jobSourceAdminStateSchema>
export type JobMeterUnit = z.infer<typeof jobMeterUnitSchema>
export type JobMeterWindow = z.infer<typeof jobMeterWindowSchema>
export type JobMeterReservationStatus = z.infer<typeof jobMeterReservationStatusSchema>
export type JobDirtyWorkEntityKind = z.infer<typeof jobDirtyWorkEntityKindSchema>
export type JobDirtyWorkStatus = z.infer<typeof jobDirtyWorkStatusSchema>
export type JobAccountKey = z.infer<typeof jobAccountKeySchema>
export type JobErrorCode = z.infer<typeof jobErrorCodeSchema>
export type JobSourceMeterDto = z.infer<typeof jobSourceMeterSchema>
export type JobAccountMeterDto = z.infer<typeof jobAccountMeterSchema>
export type JobMeterReservationDto = z.infer<typeof jobMeterReservationSchema>
export type JobCollectionCycleDto = z.infer<typeof jobCollectionCycleSchema>
export type JobCollectionAttemptWorkerDto = z.infer<typeof jobCollectionAttemptWorkerSchema>
export type JobCollectionAttemptDto = z.infer<typeof jobCollectionAttemptSchema>
export type JobDirtyWorkItemDto = z.infer<typeof jobDirtyWorkItemSchema>
export type JobSourceHealthDto = z.infer<typeof jobSourceHealthSchema>
export type JobDirtyWorkItemWorkerDto = z.infer<typeof jobDirtyWorkItemWorkerSchema>
export type JobQueueTab = z.infer<typeof jobQueueTabSchema>
export type JobQueueSort = z.infer<typeof jobQueueSortSchema>
export type JobQueueEligibility = z.infer<typeof jobQueueEligibilitySchema>
export type JobQueueActivity = z.infer<typeof jobQueueActivitySchema>
export type JobQueueListQuery = z.infer<typeof jobQueueListQuerySchema>
export type JobQueueScopeQuery = z.infer<typeof jobQueueScopeQuerySchema>
export type JobQueueSeniorOptionsResponseDto = z.infer<typeof jobQueueSeniorOptionsResponseSchema>
export type JobQueueListItemDto = z.infer<typeof jobQueueListItemSchema>
export type JobQueueSalary = z.infer<typeof jobQueueSalarySchema>
export type JobQueueListResponseDto = z.infer<typeof jobQueueListResponseSchema>
export type JobQueueSubmissionDto = z.infer<typeof jobQueueSubmissionSchema>
export type JobQueueForeignSubmissionDto = z.infer<typeof jobQueueForeignSubmissionSchema>
export type JobQueueCardSeniorDto = z.infer<typeof jobQueueCardSeniorSchema>
export type JobQueueSeniorsContinuationDto = z.infer<typeof jobQueueSeniorsContinuationSchema>
export type JobQueueSourcesContinuationDto = z.infer<typeof jobQueueSourcesContinuationSchema>
export type JobQueueCardResponseDto = z.infer<typeof jobQueueCardResponseSchema>
export type JobQueueSubmitRequestDto = z.infer<typeof jobQueueSubmitRequestSchema>
export type JobQueueManualCardRequestDto = z.infer<typeof jobQueueManualCardRequestSchema>
export type JobQueueManualParseRequest = z.infer<typeof jobQueueManualParseRequestSchema>
export type JobQueueManualParseResponse = z.infer<typeof jobQueueManualParseResponseSchema>
export type PageBlock = z.infer<typeof pageBlockSchema>
export type JobQueueBlockPickRequest = z.infer<typeof jobQueueBlockPickRequestSchema>
export type JobQueueBlockPickResponse = z.infer<typeof jobQueueBlockPickResponseSchema>
export type JobQueueCancelSubmissionRequestDto = z.infer<
  typeof jobQueueCancelSubmissionRequestSchema
>
export type JobQueueSubmissionResponseDto = z.infer<typeof jobQueueSubmissionResponseSchema>
export type JobQueueManualDuplicateConflictDto = z.infer<
  typeof jobQueueManualDuplicateConflictSchema
>
export type JobQueuePossibleDuplicateConflictDto = z.infer<
  typeof jobQueuePossibleDuplicateConflictSchema
>
export type JobQueueDismissRequestDto = z.infer<typeof jobQueueDismissRequestSchema>
export type JobQueueUndoRequestDto = z.infer<typeof jobQueueUndoRequestSchema>
export type JobQueueDismissalResponseDto = z.infer<typeof jobQueueDismissalResponseSchema>
export type JobQueueOpenedRequestDto = z.infer<typeof jobQueueOpenedRequestSchema>
export type JobQueueSuppressRequestDto = z.infer<typeof jobQueueSuppressRequestSchema>
export type JobQueueRecomputeResponseDto = z.infer<typeof jobQueueRecomputeResponseSchema>
