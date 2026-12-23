import { createHash } from 'node:crypto'
import { ForbiddenException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common'
import {
  jobQueueDismissalResponseSchema,
  jobQueueDismissReasonSchema,
  jobQueueManualDuplicateConflictSchema,
  jobQueueSubmissionResponseSchema,
  type JobQueueTeamTriageGrantDto,
  type JobQueueTeamTriageGrantRequest,
  type JobQueueTeamTriageRevokeRequest,
  type JobQueueTeamTriageSubscribeRequest,
  type JobQueueTeamTriageSubscriptionDto,
  type JobQueueTeamTriageUnsubscribeRequest,
  type JobQueueCancelSubmissionRequestDto,
  type JobQueueDismissalResponseDto,
  type JobQueueDismissRequestDto,
  type JobQueueManualCardRequestDto,
  type JobQueueOpenedRequestDto,
  type JobQueueSubmissionResponseDto,
  type JobQueueSubmitRequestDto,
  type JobQueueSuppressRequestDto,
  type JobQueueUndoRequestDto,
  type SessionUser,
} from '@crm/shared'
import { sql } from 'drizzle-orm'
import { apiError } from '../../common/api-error'
import { DatabaseService } from '../../database/database.service'
import { isDeadlock, uniqueViolationConstraint } from '../../database/pg-errors'
import { normalizeCompanyName, normalizeTitle } from '../identity/resolver'
import { canonicalizePostingUrl } from '../job-source.provider'
import type { SqlExecutor } from '../scheduling/host-state'
import { lockSeniorRow } from '../../interviews/senior-board-lock'
import {
  archiveSubmittedInterviewCard,
  createSubmittedInterviewCard,
  isSeniorCardKeptArchived,
} from './senior-interview-card'
import {
  decideDismiss,
  decideSubmit,
  isoInstant,
  requestFingerprint,
  scopeTeamId,
  type WriteScope,
} from './queue-actions'
import { invalidateGenerationsForManualCard } from './queue-generation'
import {
  canonicalUuid,
  scopedTeamRowPredicate,
  type TeamScope,
  visibleOpportunityPredicate,
} from './queue-scope'
import { firstHolding, firstTeam, JobQueueScopeService } from './queue-scope.service'
import { assertSeniorEligible, notFound } from './senior-eligibility'
import {
  lockDuplicateSet,
  lockTarget,
  earlierAction,
  submissionAnswer,
  existingSubmission,
  assertNoClaimedDuplicate,
  insertSubmission,
  reopenSubmission,
  existingDismissal,
  logAction,
  nameOf,
  dismissalAnswer,
  versionConflict,
} from './queue-action-rows'
import { TeamTriageActions } from './team-triage-actions'

const IDEMPOTENCY_CONSTRAINT = 'uq_job_queue_actions_actor_idempotency'
const SUBMISSION_CONSTRAINT = 'uq_job_queue_assignments_opportunity_senior'
const DISMISSAL_CONSTRAINT = 'uq_job_queue_dismissals_opportunity_scope'

const seniorIneligible = () =>
  apiError('JOB_QUEUE_SENIOR_INELIGIBLE', HttpStatus.UNPROCESSABLE_ENTITY)
const resumeUnusable = () => apiError('JOB_QUEUE_RESUME_UNUSABLE', HttpStatus.UNPROCESSABLE_ENTITY)
/** The generic envelope; `opportunityId` only for a card the actor can already open. */
const manualDuplicate = (opportunityId: string | undefined) => {
  const generic = apiError('JOB_QUEUE_MANUAL_DUPLICATE', HttpStatus.CONFLICT)
  if (opportunityId === undefined) return generic
  return new HttpException(
    jobQueueManualDuplicateConflictSchema.parse({
      ...(generic.getResponse() as object),
      opportunityId,
    }),
    HttpStatus.CONFLICT,
  )
}
/**
 * The advisory-lock class of a manual card's application-URL key: two concurrent creates with one
 * link serialize on it, so the second sees the first card. The second key is `hashtext(urlKey)`.
 */
const MANUAL_URL_LOCK_CLASS = 0x6d616e75

function withoutFragment(raw: string): string {
  const url = new URL(raw)
  url.hash = ''
  return url.href
}

/**
 * A's LIVE submission of a senior shared with the actor's team (owner decision A3, option (a)): the
 * generic conflict plus the bare marker. Built from the generic body, so it can carry nothing of
 * the foreign row; the raw-JSON absence is pinned by the specs.
 */
function submittedElsewhere(): HttpException {
  const generic = versionConflict().getResponse() as Record<string, unknown>
  return new HttpException({ ...generic, submittedElsewhere: true }, HttpStatus.CONFLICT)
}

/**
 * r5 Task 6.3 — the queue's writes. The button records a submission and sends nothing to anyone:
 * nothing here has an outward side effect.
 *
 * Every write is one transaction, in this order:
 *   1. the scope, resolved INSIDE the transaction (`JobQueueScopeService.resolve`, never cached);
 *   2. the opportunity rows locked, in sorted id order (`FOR NO KEY UPDATE`: mutually exclusive
 *      between writers, and it does not block the FK checks of other tables' inserts);
 *   3. the actor's live role, the scope's team and the actor's membership, `FOR SHARE`: a demotion,
 *      an archival or a leave either committed first (the statement sees it and refuses) or waits
 *      for this commit;
 *   4. the target: visible in the scope, or for cancel and undo a row inside the scope;
 *   5. the idempotency key: a retry answers from the log. After the locks, so a concurrent retry
 *      of one key on one opportunity waits and finds the first one's row; and after step 4, so a
 *      key is no existence oracle: a hidden target and a missing one answer the same 404 whatever
 *      the key, and a retry whose target has since become invisible gets that 404 too (fail closed);
 *   6. the action's own policy;
 *   7. the versioned write and its `job_queue_actions` row, so an audit failure rolls it back.
 *
 * WHY CANCEL AND UNDO DO NOT CALL `assertVisible`, and only they: they correct a record the actor's
 * own scope wrote, and reveal nothing the scope does not already hold. An opportunity stops being
 * visible on every revision bump until its recompute, and for good once its only matching senior
 * has left; with the check, a team could then never correct "logged by mistake". They still need a
 * live scope, a live actor and a row inside the scope (`scopedTeamRowPredicate`), and anything else
 * is the same 404. The same holds after an ADMIN's suppression (r5 Task 6.4): a team may still
 * cancel its own submission or undo its own dismissal on a suppressed opportunity, because the
 * answer carries only that team's own row and the opportunity stays absent from every read.
 *
 * WHY A STOP-LISTED OR INELIGIBLE SENIOR IS A 404: HR sees how many seniors excluded an opportunity,
 * not who (plan §4). The shared 404 hides the reason, not the senior: HR names the senior in the
 * request, so comparing the answers for its team's seniors still shows which of them cannot be
 * submitted. It cannot tell a stop-list from a lost eligibility, or a missing posting.
 */
@Injectable()
export class JobQueueActionsService {
  private readonly triage: TeamTriageActions

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(JobQueueScopeService) private readonly scopes: JobQueueScopeService,
  ) {
    this.triage = new TeamTriageActions(scopes, (body) => this.write(body))
  }

  async submit(
    user: SessionUser,
    opportunityId: string,
    request: JobQueueSubmitRequestDto,
  ): Promise<JobQueueSubmissionResponseDto> {
    const opportunity = canonicalUuid(opportunityId)
    const seniorId = canonicalUuid(request.seniorId)
    if (opportunity === null || seniorId === null) throw notFound()
    return this.write(async (tx) => {
      // From a union: the first team that has this senior and sees the opportunity.
      const scope = await this.writeScope(user, request.teamId, tx, (teams) =>
        this.scopes.firstWhere(
          teams,
          async (team) =>
            team.seniorIds.includes(seniorId) &&
            (await this.scopes.isVisible(team, opportunity, tx)),
        ),
      )
      const copies = await lockDuplicateSet(tx, opportunity)
      const target = copies.find((c) => c.id === opportunity)
      if (target === undefined) throw notFound()
      await this.scopes.lockActor(tx, user, scope)
      await this.scopes.assertVisible(scope, opportunity, tx)
      const fingerprint = requestFingerprint([
        'TAKEN',
        opportunity,
        scope.kind,
        scopeTeamId(scope),
        seniorId,
        request.expectedOpportunityRevision,
        request.expectedVersion ?? null,
        request.confirmPossibleDuplicate,
        // Only when sent: a retry of a request without it must still match the digest it logged.
        ...(request.expectedSubmissionId === undefined ? [] : [request.expectedSubmissionId]),
      ])
      const earlier = await earlierAction(tx, user.id, request.idempotencyKey, fingerprint)
      if (earlier !== null) {
        return submissionAnswer(tx, opportunity, earlier, 'TAKEN', seniorId, user.id)
      }

      // Backlog 476: the board's row lock before eligibility's `FOR SHARE`, never an upgrade after it.
      await lockSeniorRow(tx, seniorId)
      await assertSeniorEligible(this.scopes, tx, scope, seniorId, opportunity)
      if (target.revision !== request.expectedOpportunityRevision) throw versionConflict()

      const decision = decideSubmit(
        await existingSubmission(tx, opportunity, seniorId),
        scope,
        request.expectedVersion,
        request.expectedSubmissionId,
      )
      if (decision.kind === 'ELSEWHERE') throw submittedElsewhere()
      if (decision.kind === 'STALE') throw versionConflict()
      if (!request.confirmPossibleDuplicate) {
        await assertNoClaimedDuplicate(tx, scope, seniorId, opportunity, copies)
      }

      if (decision.kind === 'REPLACE') {
        // `job_queue_actions` has no FK to this table: the cancelled team's history stays in the log.
        await tx.execute(
          sql`DELETE FROM job_queue_assignments WHERE id = ${decision.id}::uuid AND state = 'RELEASED'`,
        )
      }
      const row =
        decision.kind === 'UPDATE'
          ? await reopenSubmission(tx, decision, user.id)
          : await insertSubmission(tx, opportunity, seniorId, scope, user.id)
      // task-sources-07c: the senior's half of this submission, in the same transaction. Placed
      // here and NOT inside `insertSubmission` on purpose — `decision.kind === 'UPDATE'` reopens
      // the existing assignment row and never reaches that helper, and a reopen is exactly the
      // cancel-then-resubmit case whose archived card has to come back.
      const cardId = await createSubmittedInterviewCard(tx, {
        opportunityId: opportunity,
        seniorId,
        actorId: user.id,
        actorIsHr: user.role === 'HR',
      })
      // Backlog 468: HR is told when the card stays in the archive its senior put it in.
      const keptArchived =
        cardId === null &&
        (await isSeniorCardKeptArchived(tx, { opportunityId: opportunity, seniorId }))
      const before = decision.kind === 'UPDATE' ? decision.version : 0
      await logAction(tx, {
        kind: 'TAKEN',
        opportunity,
        actorId: user.id,
        scope,
        before,
        after: row.version,
        key: request.idempotencyKey,
        replay: { fp: fingerprint, submissionId: row.id, submittedAt: row.takenAt },
      })
      return jobQueueSubmissionResponseSchema.parse({
        submission: {
          id: row.id,
          opportunityId: opportunity,
          seniorId,
          state: 'TAKEN',
          submittedAt: row.takenAt,
          cancelledAt: null,
          version: row.version,
          submittedByName: await nameOf(tx, user.id),
        },
        ...(keptArchived ? { seniorCardArchived: true } : {}),
      })
    })
  }

  /**
   * r5 Phase 6 — POST /job-queue/manual: an HR / ADMIN creates a card for a vacancy found outside
   * the sources, and the same transaction submits a senior of the named team to it, so a card never
   * exists without its submission: any refusal below rolls the card back with everything else.
   *
   * The card is owned by the team (`manual_team_id`): only that team sees it (the MANUAL branch of
   * `visibleOpportunityPredicate`). It has no source record and no match row, and every match
   * evaluation path skips it (the recompute enqueue, the roster fan-out, the reconciliation sweep,
   * and the evaluation worker, which completes such work unevaluated); `openOpportunity` grants no
   * match-based access to it either: only its own team ever works on it.
   * The role re-check behind the controller's `@Roles` is `resolve`'s: a role outside ADMIN / HR is
   * a 403 there. The scope must be TEAM: an HR outside the team, like an unknown or archived team,
   * is the 404.
   * Unlike `submit`, an ineligible senior or an unusable resume is a 422: the actor creates the card
   * and names both, so the refusal discloses nothing about an existing opportunity.
   *
   * Duplicates, two layers. (1) An `applicationUrl` is reduced to the posting dedupe key
   * (`canonicalizePostingUrl`, stored as `application_url_key`); an opportunity already carrying
   * that key or exactly that link refuses the create with `JOB_QUEUE_MANUAL_DUPLICATE` (409). Another
   * team's manual card does not count: each team keeps its own card for a vacancy. A collected
   * opportunity counts whatever its visibility; the 409 carries its `opportunityId` only when the
   * actor can see it, so it names nothing the actor could not already open. A card without a link
   * cannot be checked this way. (2) The senior's live submission to a possible duplicate in the
   * actor's scope is `submit`'s `JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED` until the request confirms.
   */
  async createManualCard(
    user: SessionUser,
    request: JobQueueManualCardRequestDto,
  ): Promise<JobQueueSubmissionResponseDto> {
    const teamId = canonicalUuid(request.submission.teamId)
    const seniorId = canonicalUuid(request.submission.seniorId)
    const resumeId = canonicalUuid(request.submission.resumeId)
    if (teamId === null || seniorId === null || resumeId === null) throw notFound()
    const descriptionSha256 = createHash('sha256').update(request.descriptionMd).digest('hex')
    const applicationUrl = request.applicationUrl ?? null
    // The schema admits https only, which the dedupe key always accepts.
    const urlKey = canonicalizePostingUrl(applicationUrl)
    // A sourced row stores its link as the parsed href with the fragment cleared.
    const urlHref = applicationUrl === null ? null : withoutFragment(applicationUrl)
    return this.write(async (tx) => {
      const scope = await this.writeScope(user, teamId, tx)
      if (scope.kind !== 'TEAM') throw notFound()
      await this.scopes.lockActor(tx, user, scope)
      const fingerprint = requestFingerprint([
        'MANUAL',
        teamId,
        seniorId,
        resumeId,
        request.title,
        request.companyName,
        applicationUrl,
        descriptionSha256,
        request.confirmPossibleDuplicate,
      ])
      const earlier = await earlierAction(tx, user.id, request.idempotencyKey, fingerprint)
      if (earlier !== null) {
        await this.scopes.assertVisible(scope, earlier.opportunity, tx)
        return submissionAnswer(tx, earlier.opportunity, earlier, 'TAKEN', seniorId, user.id)
      }

      if (urlKey !== null) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(${MANUAL_URL_LOCK_CLASS}::int, hashtext(${urlKey}))`,
        )
        // Another team's manual card does not count. Of the rest, a card the actor can see first
        // (the team's own before a collected one), so the refusal names a card whenever one is visible.
        const taken = await tx.execute(
          sql`SELECT o.id, (${visibleOpportunityPredicate(scope, sql`o.id`)}) AS visible
                FROM job_opportunities o
               WHERE (o.application_url_key = ${urlKey} OR o.application_url = ${urlHref})
                 AND (o.manual_team_id IS NULL OR o.manual_team_id = ${teamId}::uuid)
               ORDER BY visible DESC, (o.manual_team_id IS NOT NULL) DESC
               LIMIT 1`,
        )
        const row = taken.rows[0] as { id: string; visible: boolean } | undefined
        if (row !== undefined) throw manualDuplicate(row.visible ? row.id : undefined)
      }

      await tx.execute(
        sql`INSERT INTO job_text_blobs (sha256, text)
            VALUES (${descriptionSha256}, ${request.descriptionMd})
            ON CONFLICT (sha256) DO NOTHING`,
      )
      const card = await tx.execute(
        sql`INSERT INTO job_opportunities
              (title, title_key, employer_name, employer_key, application_url,
               application_url_key, description_sha256, manual_team_id)
            VALUES (${request.title}, ${normalizeTitle(request.title)}, ${request.companyName},
                    ${normalizeCompanyName(request.companyName)}, ${applicationUrl},
                    ${urlKey}, ${descriptionSha256}, ${teamId}::uuid)
         RETURNING id`,
      )
      const opportunity = String(card.rows[0]?.['id'])
      const copies = await lockDuplicateSet(tx, opportunity)
      // Backlog 476: the board's row lock before eligibility's `FOR SHARE`, never an upgrade after it.
      await lockSeniorRow(tx, seniorId)
      await assertSeniorEligible(this.scopes, tx, scope, seniorId, opportunity, seniorIneligible)
      const resume = await this.scopes.policy(() =>
        tx.execute(
          sql`SELECT id FROM senior_resumes
               WHERE id = ${resumeId}::uuid AND user_id = ${seniorId}::uuid AND status = 'READY'
                 FOR SHARE`,
        ),
      )
      if (resume.rows.length === 0) throw resumeUnusable()
      if (!request.confirmPossibleDuplicate) {
        await assertNoClaimedDuplicate(tx, scope, seniorId, opportunity, copies)
      }

      const row = await insertSubmission(tx, opportunity, seniorId, scope, user.id, resumeId)
      // task-sources-07c: a hand-entered vacancy is a submission like any other, so the senior
      // gets the same card. The opportunity was INSERTed a few statements above, so there is
      // never an existing card to restore here — the upsert simply inserts.
      await createSubmittedInterviewCard(tx, {
        opportunityId: opportunity,
        seniorId,
        actorId: user.id,
        actorIsHr: user.role === 'HR',
      })
      await logAction(tx, {
        kind: 'TAKEN',
        opportunity,
        actorId: user.id,
        scope,
        before: 0,
        after: row.version,
        key: request.idempotencyKey,
        replay: { fp: fingerprint, submissionId: row.id, submittedAt: row.takenAt, resumeId },
      })
      await invalidateGenerationsForManualCard(tx, teamId)
      return jobQueueSubmissionResponseSchema.parse({
        submission: {
          id: row.id,
          opportunityId: opportunity,
          seniorId,
          state: 'TAKEN',
          submittedAt: row.takenAt,
          cancelledAt: null,
          version: row.version,
          submittedByName: await nameOf(tx, user.id),
        },
      })
    })
  }

  async cancelSubmission(
    user: SessionUser,
    opportunityId: string,
    submissionId: string,
    request: JobQueueCancelSubmissionRequestDto,
  ): Promise<JobQueueSubmissionResponseDto> {
    const opportunity = canonicalUuid(opportunityId)
    const submission = canonicalUuid(submissionId)
    if (opportunity === null || submission === null) throw notFound()
    return this.write(async (tx) => {
      // From a union: the team whose row this submission is.
      const scope = await this.writeScope(user, request.teamId, tx, async (teams) => {
        const { rows: own } = await this.scopes.policy(() =>
          tx.execute(
            sql`SELECT a.team_id FROM job_queue_assignments a
                 WHERE a.id = ${submission}::uuid
                   AND ${scopedTeamRowPredicate({ kind: 'TEAMS', teams }, sql`a.team_id`)}`,
          ),
        )
        // none of the HR's teams holds it: the first team, so the read below answers the usual 404
        return firstHolding(teams, own) ?? firstTeam(teams)
      })
      await lockTarget(tx, opportunity)
      await this.scopes.lockActor(tx, user, scope)
      const { rows } = await tx.execute(
        sql`SELECT a.senior_id, a.assignee_id, a.state, a.version, a.taken_at
              FROM job_queue_assignments a
             WHERE a.id = ${submission}::uuid AND a.opportunity_id = ${opportunity}::uuid
               AND ${scopedTeamRowPredicate(scope, sql`a.team_id`)}`,
      )
      const row = rows[0]
      if (row === undefined) throw notFound()
      const assigneeId = String(row['assignee_id'])
      const seniorId = String(row['senior_id'])
      const fingerprint = requestFingerprint([
        'RELEASED',
        opportunity,
        scope.kind,
        scopeTeamId(scope),
        submission,
        request.expectedVersion,
      ])
      const earlier = await earlierAction(tx, user.id, request.idempotencyKey, fingerprint)
      if (earlier !== null) {
        return submissionAnswer(tx, opportunity, earlier, 'RELEASED', seniorId, assigneeId)
      }

      if (row['state'] !== 'TAKEN' || row['version'] !== request.expectedVersion) {
        throw versionConflict()
      }
      const updated = await tx.execute(
        sql`UPDATE job_queue_assignments
               SET state = 'RELEASED', released_at = now(), released_by = ${user.id}::uuid,
                   version = version + 1, updated_at = now()
             WHERE id = ${submission}::uuid AND version = ${request.expectedVersion}
                   AND state = 'TAKEN'
         RETURNING version, released_at`,
      )
      const after = updated.rows[0]
      if (after === undefined) throw versionConflict()
      // task-sources-07c: HR withdrew the senior, so the card comes off their active board.
      // ARCHIVED, never REJECTED — nobody rejected them — and every note they wrote survives, so
      // a later re-submit of the same pair restores this very card.
      await archiveSubmittedInterviewCard(tx, {
        opportunityId: opportunity,
        seniorId,
        actorId: user.id,
      })
      const submittedAt = isoInstant(row['taken_at'])
      await logAction(tx, {
        kind: 'RELEASED',
        opportunity,
        actorId: user.id,
        scope,
        before: request.expectedVersion,
        after: Number(after['version']),
        key: request.idempotencyKey,
        replay: { fp: fingerprint, submissionId: submission, submittedAt },
      })
      return jobQueueSubmissionResponseSchema.parse({
        submission: {
          id: submission,
          opportunityId: opportunity,
          seniorId,
          state: 'RELEASED',
          submittedAt,
          cancelledAt: isoInstant(after['released_at']),
          version: Number(after['version']),
          submittedByName: await nameOf(tx, assigneeId),
        },
      })
    })
  }

  async dismiss(
    user: SessionUser,
    opportunityId: string,
    request: JobQueueDismissRequestDto,
  ): Promise<JobQueueDismissalResponseDto> {
    const opportunity = canonicalUuid(opportunityId)
    if (opportunity === null) throw notFound()
    return this.write(async (tx) => {
      // From a union: the team the card's dismissal belongs to (`dismissalOwner`).
      const scope = await this.writeScope(user, request.teamId, tx, (teams) =>
        this.scopes.dismissalOwner(teams, opportunity, tx),
      )
      // An HR never resolves to STUDIO, so a STUDIO dismissal is ADMIN-only by this comparison.
      if (scope.kind !== request.scope) throw notFound()
      await lockTarget(tx, opportunity)
      await this.scopes.lockActor(tx, user, scope)
      await this.scopes.assertVisible(scope, opportunity, tx)
      const fingerprint = requestFingerprint([
        'DISMISSED',
        opportunity,
        scope.kind,
        scopeTeamId(scope),
        request.reason,
        request.expectedVersion ?? null,
      ])
      const earlier = await earlierAction(tx, user.id, request.idempotencyKey, fingerprint)
      if (earlier !== null) return dismissalAnswer(opportunity, scope, earlier, true)

      const existing = await existingDismissal(tx, opportunity, scope)
      const currentVersion = existing?.version ?? null
      const decision = decideDismiss(currentVersion, request.expectedVersion)
      if (decision === 'STALE') throw versionConflict()
      const { rows } = await tx.execute(
        decision === 'INSERT'
          ? sql`INSERT INTO job_queue_dismissals
                  (opportunity_id, scope_kind, team_id, reason, dismissed_by)
                VALUES (${opportunity}::uuid, ${scope.kind}, ${scopeTeamId(scope)}::uuid,
                        ${request.reason}, ${user.id}::uuid)
             RETURNING version`
          : sql`UPDATE job_queue_dismissals
                   SET reason = ${request.reason}, dismissed_by = ${user.id}::uuid,
                       dismissed_at = now(), undone_at = NULL, undone_by = NULL,
                       version = version + 1, updated_at = now()
                 WHERE opportunity_id = ${opportunity}::uuid AND scope_kind = ${scope.kind}
                   AND team_id IS NOT DISTINCT FROM ${scopeTeamId(scope)}::uuid
                   AND version = ${currentVersion}
             RETURNING version`,
      )
      const after = rows[0]
      if (after === undefined) throw versionConflict()
      const version = Number(after['version'])
      await logAction(tx, {
        kind: 'DISMISSED',
        opportunity,
        actorId: user.id,
        scope,
        before: currentVersion ?? 0,
        after: version,
        key: request.idempotencyKey,
        replay: { fp: fingerprint, dismissReason: request.reason },
      })
      return jobQueueDismissalResponseSchema.parse({
        opportunityId: opportunity,
        scope: scope.kind,
        reason: request.reason,
        hidden: true,
        version,
      })
    })
  }

  async undo(
    user: SessionUser,
    opportunityId: string,
    request: JobQueueUndoRequestDto,
  ): Promise<JobQueueDismissalResponseDto> {
    const opportunity = canonicalUuid(opportunityId)
    if (opportunity === null) throw notFound()
    return this.write(async (tx) => {
      const scope = await this.writeScope(user, request.teamId, tx, (teams) =>
        this.scopes.dismissalOwner(teams, opportunity, tx),
      )
      if (scope.kind !== request.scope) throw notFound()
      await lockTarget(tx, opportunity)
      await this.scopes.lockActor(tx, user, scope)
      const existing = await existingDismissal(tx, opportunity, scope)
      if (existing === null) throw notFound()
      const fingerprint = requestFingerprint([
        'UNDONE',
        opportunity,
        scope.kind,
        scopeTeamId(scope),
        request.expectedVersion,
      ])
      const earlier = await earlierAction(tx, user.id, request.idempotencyKey, fingerprint)
      if (earlier !== null) return dismissalAnswer(opportunity, scope, earlier, false)

      if (existing.undone || existing.version !== request.expectedVersion) throw versionConflict()
      const { rows } = await tx.execute(
        sql`UPDATE job_queue_dismissals
               SET undone_at = now(), undone_by = ${user.id}::uuid,
                   version = version + 1, updated_at = now()
             WHERE opportunity_id = ${opportunity}::uuid AND scope_kind = ${scope.kind}
               AND team_id IS NOT DISTINCT FROM ${scopeTeamId(scope)}::uuid
               AND version = ${request.expectedVersion} AND undone_at IS NULL
         RETURNING version`,
      )
      const after = rows[0]
      if (after === undefined) throw versionConflict()
      const version = Number(after['version'])
      await logAction(tx, {
        kind: 'UNDONE',
        opportunity,
        actorId: user.id,
        scope,
        before: request.expectedVersion,
        after: version,
        key: request.idempotencyKey,
        replay: { fp: fingerprint, dismissReason: existing.reason },
      })
      return jobQueueDismissalResponseSchema.parse({
        opportunityId: opportunity,
        scope: scope.kind,
        reason: jobQueueDismissReasonSchema.parse(existing.reason),
        hidden: false,
        version,
      })
    })
  }

  /**
   * Idempotent click telemetry per actor + opportunity + source record (the partial UNIQUE
   * `uq_job_queue_actions_opened_once`). No opportunity lock: it moves no state and must not queue
   * behind a submission. The actor is checked live, like every write, and the source record must be
   * a live link of this opportunity.
   */
  async opened(
    user: SessionUser,
    opportunityId: string,
    request: JobQueueOpenedRequestDto,
  ): Promise<void> {
    const opportunity = canonicalUuid(opportunityId)
    const sourceRecord = canonicalUuid(request.sourceRecordId)
    if (opportunity === null || sourceRecord === null) throw notFound()
    await this.write(async (tx) => {
      const scope = await this.writeScope(user, request.teamId, tx, this.seeing(opportunity, tx))
      await this.scopes.lockActor(tx, user, scope)
      await this.scopes.assertVisible(scope, opportunity, tx)
      const link = await this.scopes.policy(() =>
        tx.execute(
          sql`SELECT 1 AS linked FROM job_opportunity_sources
               WHERE opportunity_id = ${opportunity}::uuid
                 AND source_record_id = ${sourceRecord}::uuid AND unlinked_at IS NULL`,
        ),
      )
      if (link.rows.length === 0) throw notFound()
      await tx.execute(
        sql`INSERT INTO job_queue_actions
              (kind, opportunity_id, source_record_id, actor_id, scope_kind, team_id, idempotency_key)
            VALUES ('OPENED', ${opportunity}::uuid, ${sourceRecord}::uuid, ${user.id}::uuid,
                    ${scope.kind}, ${scopeTeamId(scope)}::uuid,
                    ${`opened:${opportunity}:${sourceRecord}`})
            ON CONFLICT DO NOTHING`,
      )
    })
  }

  /**
   * ADMIN-only. No entity holds suppression state (the schema's `ck_job_queue_actions_versions`
   * lets SUPPRESSED carry no version for that reason), so the action row IS the record, and
   * `visibleOpportunityPredicate` reads it: every TEAM read and write that checks visibility stops
   * seeing the opportunity. The request is the wire schema the route has already parsed.
   */
  async suppress(
    user: SessionUser,
    opportunityId: string,
    { idempotencyKey }: JobQueueSuppressRequestDto,
  ): Promise<void> {
    const opportunity = canonicalUuid(opportunityId)
    if (opportunity === null) throw notFound()
    await this.write(async (tx) => {
      const scope = await this.scopes.resolve(user, undefined, tx)
      if (scope.kind !== 'STUDIO') throw new ForbiddenException()
      await lockTarget(tx, opportunity)
      await this.scopes.lockActor(tx, user, scope)
      const fingerprint = requestFingerprint(['SUPPRESSED', opportunity])
      const earlier = await earlierAction(tx, user.id, idempotencyKey, fingerprint)
      if (earlier !== null) return
      await logAction(tx, {
        kind: 'SUPPRESSED',
        opportunity,
        actorId: user.id,
        scope,
        before: null,
        after: null,
        key: idempotencyKey,
        replay: { fp: fingerprint },
      })
    })
  }

  grantTeamTriage(
    user: SessionUser,
    opportunityId: string,
    request: JobQueueTeamTriageGrantRequest,
  ): Promise<JobQueueTeamTriageGrantDto> {
    return this.triage.grantTeamTriage(user, opportunityId, request)
  }

  revokeTeamTriage(
    user: SessionUser,
    opportunityId: string,
    teamIdParam: string,
    request: JobQueueTeamTriageRevokeRequest,
  ): Promise<JobQueueTeamTriageGrantDto> {
    return this.triage.revokeTeamTriage(user, opportunityId, teamIdParam, request)
  }

  subscribeTeamTriage(
    user: SessionUser,
    request: JobQueueTeamTriageSubscribeRequest,
  ): Promise<JobQueueTeamTriageSubscriptionDto> {
    return this.triage.subscribeTeamTriage(user, request)
  }

  unsubscribeTeamTriage(
    user: SessionUser,
    subscriptionId: string,
    request: JobQueueTeamTriageUnsubscribeRequest,
  ): Promise<JobQueueTeamTriageSubscriptionDto> {
    return this.triage.unsubscribeTeamTriage(user, subscriptionId, request)
  }

  /**
   * One transaction, and what the locks do not make impossible. The same key used concurrently on
   * ANOTHER opportunity shares no lock: its 23505 rolled this attempt back, so one rerun answers
   * from the log (the replay or the idempotency conflict). Lock order is not global (a sibling write
   * can hold a user row this one waits for), so a deadlock victim gets the same one rerun: its
   * transaction rolled back whole, so nothing is applied twice. A submission or dismissal violation
   * is a lost race on a key the locks should have serialized: the generic conflict, which names no
   * row. Anything else, a second deadlock included, is not anticipated and stays an error.
   */
  private async write<T>(body: (tx: SqlExecutor) => Promise<T>, mayRerun = true): Promise<T> {
    try {
      return await this.database.db.transaction((tx) => body(tx))
    } catch (err: unknown) {
      const constraint = uniqueViolationConstraint(err)
      if (constraint === SUBMISSION_CONSTRAINT || constraint === DISMISSAL_CONSTRAINT) {
        throw versionConflict()
      }
      if (mayRerun && (constraint === IDEMPOTENCY_CONSTRAINT || isDeadlock(err))) {
        return this.write(body, false)
      }
      throw err
    }
  }

  /**
   * The one scope a write runs under. An HR who reads a union (two or more teams, none named) gets
   * the team `pick` chooses among theirs (task-hr-queue-all-teams); without a `pick`, the first.
   */
  private async writeScope(
    user: SessionUser,
    teamId: string | undefined,
    tx: SqlExecutor,
    // Stryker disable next-line ArrowFunction: equivalent — the one caller without a pick (`createManualCard`) always names its team, and `resolveWrite` calls `pick` only when no team is named
    pick: (teams: readonly TeamScope[]) => Promise<TeamScope> = async (teams) =>
      teams[0] as TeamScope,
  ): Promise<WriteScope> {
    const scope = await this.scopes.resolveWrite(user, teamId, tx, pick)
    if (scope.kind === 'NONE') throw notFound()
    return scope
  }

  /** The first of the union's teams that sees the opportunity. */
  private seeing(opportunity: string, tx: SqlExecutor) {
    return (teams: readonly TeamScope[]) =>
      this.scopes.firstWhere(teams, (team) => this.scopes.isVisible(team, opportunity, tx))
  }
}
