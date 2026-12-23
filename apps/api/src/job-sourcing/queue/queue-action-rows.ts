/**
 * The single statements of the queue's writes and the answers read back from their rows. Each runs
 * on the caller's transaction and decides no scope: `JobQueueActionsService` states the order.
 */

import { HttpException, HttpStatus } from '@nestjs/common'
import {
  jobQueueDismissalResponseSchema,
  jobQueuePossibleDuplicateConflictSchema,
  jobQueueSubmissionResponseSchema,
  type JobQueueDismissalResponseDto,
  type JobQueueSubmissionResponseDto,
} from '@crm/shared'
import { sql } from 'drizzle-orm'
import { apiError } from '../../common/api-error'
import type { SqlExecutor } from '../scheduling/host-state'
import { retentionTombstone } from '../store/opportunity-purge'
import {
  type ActionReplay,
  type ExistingSubmission,
  isoInstant,
  parseActionReplay,
  scopeTeamId,
  type WriteScope,
} from './queue-actions'
import {
  possibleDuplicateJoin,
  scopedTeamRowPredicate,
  visibleOpportunityPredicate,
} from './queue-scope'
import { isSeniorCardKeptArchived } from './senior-interview-card'
import { notFound } from './senior-eligibility'

/** The duplicates preview's bound (`jobQueueDuplicatesPreviewSchema`). */
const DUPLICATES_PREVIEW_MAX = 5

export const versionConflict = () => apiError('JOB_QUEUE_VERSION_CONFLICT', HttpStatus.CONFLICT)
const idempotencyConflict = () => apiError('JOB_QUEUE_IDEMPOTENCY_CONFLICT', HttpStatus.CONFLICT)

export interface LockedCopy {
  readonly id: string
  readonly revision: number
  readonly title: string
  readonly employerName: string | null
}

export interface EarlierAction {
  /** The opportunity the logged action wrote: a manual card's retry learns its card from here. */
  readonly opportunity: string
  /** The subscription a TRIAGE_SUBSCRIBED row wrote: a subscribe retry answers with it. */
  readonly subscription: string | null
  readonly replay: ActionReplay
  readonly version: number
  readonly createdAt: string
}

export interface WrittenSubmission {
  readonly id: string
  readonly version: number
  readonly takenAt: string
}

export interface ExistingDismissal {
  readonly version: number
  readonly reason: string
  readonly undone: boolean
}

export interface ActionRow {
  readonly kind: 'TAKEN' | 'RELEASED' | 'DISMISSED' | 'UNDONE' | 'SUPPRESSED'
  readonly opportunity: string
  readonly actorId: string
  readonly scope: WriteScope
  readonly before: number | null
  readonly after: number | null
  readonly key: string
  readonly replay: ActionReplay
}

/** Zero rows means a conditional write lost its row under the lock: the generic conflict. */
export function writtenSubmission(row: Record<string, unknown> | undefined): WrittenSubmission {
  if (row === undefined) throw versionConflict()
  return {
    id: String(row['id']),
    version: Number(row['version']),
    takenAt: isoInstant(row['taken_at']),
  }
}

export function dismissalAnswer(
  opportunity: string,
  scope: WriteScope,
  earlier: EarlierAction,
  hidden: boolean,
): JobQueueDismissalResponseDto {
  return jobQueueDismissalResponseSchema.parse({
    opportunityId: opportunity,
    scope: scope.kind,
    reason: earlier.replay.dismissReason,
    hidden,
    version: earlier.version,
  })
}

/**
 * The target and its possible-duplicate set (`possibleDuplicateJoin`), locked in sorted id
 * order. A row the scope cannot see may be locked here, but no answer carries its content:
 * only the target's answer and the visible, own-scope conflict below are returned. What such a
 * lock can expose is its wait: a caller may be slowed by a write on a copy it cannot see.
 */
export async function lockDuplicateSet(
  tx: SqlExecutor,
  opportunity: string,
): Promise<LockedCopy[]> {
  const { rows } = await tx.execute(
    sql`SELECT d.id, d.revision, d.title, d.employer_name
          FROM job_opportunities t
          JOIN job_opportunities d ON ${possibleDuplicateJoin('t', 'd')}
         WHERE t.id = ${opportunity}::uuid
         ORDER BY d.id
           FOR NO KEY UPDATE OF d`,
  )
  return rows.map((r) => ({
    id: String(r['id']),
    revision: Number(r['revision']),
    title: String(r['title']),
    employerName: r['employer_name'] === null ? null : String(r['employer_name']),
  }))
}

export async function lockTarget(tx: SqlExecutor, opportunity: string): Promise<void> {
  const { rows } = await tx.execute(
    sql`SELECT id FROM job_opportunities WHERE id = ${opportunity}::uuid FOR NO KEY UPDATE`,
  )
  if (rows.length === 0) throw notFound()
}

/** The answer of an earlier success with this key, `null` for a new key; a different request conflicts. */
export async function earlierAction(
  tx: SqlExecutor,
  actorId: string,
  key: string,
  fingerprint: string,
): Promise<EarlierAction | null> {
  const { rows } = await tx.execute(
    sql`SELECT reason, after_version, created_at, opportunity_id, subscription_id
          FROM job_queue_actions
         WHERE actor_id = ${actorId}::uuid AND idempotency_key = ${key}`,
  )
  const row = rows[0]
  if (row === undefined) return null
  const replay = parseActionReplay(row['reason'])
  if (replay === null || replay.fp !== fingerprint) throw idempotencyConflict()
  return {
    opportunity: String(row['opportunity_id']),
    subscription: row['subscription_id'] == null ? null : String(row['subscription_id']),
    replay,
    version: Number(row['after_version']),
    createdAt: isoInstant(row['created_at']),
  }
}

/**
 * The earlier success from the log (its id, instant and version): never read from the current row
 * of the opportunity and senior, which may be another team's. The senior and assignee come from
 * the caller, who took them from the verified request or from the in-scope row the key's id names.
 * Only `seniorCardArchived` is read from the card as it is now (backlog 468), and for a submit
 * only: a cancel never speaks of the card.
 */
export async function submissionAnswer(
  tx: SqlExecutor,
  opportunity: string,
  earlier: EarlierAction,
  state: 'TAKEN' | 'RELEASED',
  seniorId: string,
  assigneeId: string,
): Promise<JobQueueSubmissionResponseDto> {
  const { replay } = earlier
  return jobQueueSubmissionResponseSchema.parse({
    submission: {
      id: replay.submissionId,
      opportunityId: opportunity,
      seniorId,
      state,
      submittedAt: replay.submittedAt,
      cancelledAt: state === 'RELEASED' ? earlier.createdAt : null,
      version: earlier.version,
      submittedByName: await nameOf(tx, assigneeId),
    },
    ...(state === 'TAKEN' &&
    (await isSeniorCardKeptArchived(tx, { opportunityId: opportunity, seniorId }))
      ? { seniorCardArchived: true }
      : {}),
  })
}

export async function existingSubmission(
  tx: SqlExecutor,
  opportunity: string,
  seniorId: string,
): Promise<ExistingSubmission | null> {
  const { rows } = await tx.execute(
    sql`SELECT id, state, team_id, version FROM job_queue_assignments
         WHERE opportunity_id = ${opportunity}::uuid AND senior_id = ${seniorId}::uuid`,
  )
  const row = rows[0]
  if (row === undefined) return null
  return {
    id: String(row['id']),
    state: row['state'] as ExistingSubmission['state'],
    teamId: row['team_id'] === null ? null : String(row['team_id']),
    version: Number(row['version']),
  }
}

/**
 * The senior's live submission on another copy, inside the actor's own scope and on an opportunity
 * the scope may see: only such a row can be previewed without disclosing anything. Runs after the
 * sorted locks, so two concurrent submissions to two copies cannot both pass unconfirmed. A copy
 * removed by vacancy retention (a tombstone: no longer visible to any scope, the submission and
 * its title and employer kept) still counts (SR-M-2): the submission is the actor's own scope's,
 * so naming that copy's title and employer discloses nothing new.
 */
export async function assertNoClaimedDuplicate(
  tx: SqlExecutor,
  scope: WriteScope,
  seniorId: string,
  opportunity: string,
  copies: readonly LockedCopy[],
): Promise<void> {
  const others = copies.filter((c) => c.id !== opportunity)
  if (others.length === 0) return
  const ids = JSON.stringify(others.map((c) => c.id))
  const { rows } = await tx.execute(
    sql`SELECT a.opportunity_id FROM job_queue_assignments a
         WHERE a.senior_id = ${seniorId}::uuid AND a.state = 'TAKEN'
           AND a.opportunity_id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid)
           AND ${scopedTeamRowPredicate(scope, sql`a.team_id`)}
           AND (${visibleOpportunityPredicate(scope, sql`a.opportunity_id`)}
                OR EXISTS (SELECT 1 FROM job_opportunities tomb
                            WHERE tomb.id = a.opportunity_id AND ${retentionTombstone(sql`tomb`)}))`,
  )
  if (rows.length === 0) return
  const claimed = new Set(rows.map((r) => String(r['opportunity_id'])))
  const items = others.filter((c) => claimed.has(c.id))
  throw new HttpException(
    jobQueuePossibleDuplicateConflictSchema.parse({
      code: 'JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED',
      possibleDuplicates: {
        items: items.slice(0, DUPLICATES_PREVIEW_MAX).map((c) => ({
          opportunityId: c.id,
          title: c.title,
          companyName: c.employerName,
        })),
        totalCount: items.length,
      },
    }),
    HttpStatus.CONFLICT,
  )
}

export async function insertSubmission(
  tx: SqlExecutor,
  opportunity: string,
  seniorId: string,
  scope: WriteScope,
  actorId: string,
  /** Only the manual card names one; an ordinary submit records NULL. */
  resumeId: string | null = null,
): Promise<WrittenSubmission> {
  const { rows } = await tx.execute(
    sql`INSERT INTO job_queue_assignments
          (opportunity_id, senior_id, scope_kind, team_id, assignee_id, resume_id)
        VALUES (${opportunity}::uuid, ${seniorId}::uuid, ${scope.kind},
                ${scopeTeamId(scope)}::uuid, ${actorId}::uuid, ${resumeId}::uuid)
     RETURNING id, version, taken_at`,
  )
  return writtenSubmission(rows[0])
}

export async function reopenSubmission(
  tx: SqlExecutor,
  target: { readonly id: string; readonly version: number },
  actorId: string,
): Promise<WrittenSubmission> {
  const { rows } = await tx.execute(
    sql`UPDATE job_queue_assignments
           SET state = 'TAKEN', assignee_id = ${actorId}::uuid, taken_at = now(),
               released_at = NULL, released_by = NULL, release_reason = NULL,
               version = version + 1, updated_at = now()
         WHERE id = ${target.id}::uuid AND version = ${target.version} AND state = 'RELEASED'
     RETURNING id, version, taken_at`,
  )
  return writtenSubmission(rows[0])
}

export async function existingDismissal(
  tx: SqlExecutor,
  opportunity: string,
  scope: WriteScope,
): Promise<ExistingDismissal | null> {
  const { rows } = await tx.execute(
    sql`SELECT version, reason, undone_at FROM job_queue_dismissals
         WHERE opportunity_id = ${opportunity}::uuid AND scope_kind = ${scope.kind}
           AND team_id IS NOT DISTINCT FROM ${scopeTeamId(scope)}::uuid`,
  )
  const row = rows[0]
  if (row === undefined) return null
  return {
    version: Number(row['version']),
    reason: String(row['reason']),
    undone: row['undone_at'] !== null,
  }
}

export async function logAction(tx: SqlExecutor, action: ActionRow): Promise<void> {
  await tx.execute(
    sql`INSERT INTO job_queue_actions
          (kind, opportunity_id, actor_id, scope_kind, team_id, before_version, after_version,
           idempotency_key, reason)
        VALUES (${action.kind}, ${action.opportunity}::uuid, ${action.actorId}::uuid,
                ${action.scope.kind}, ${scopeTeamId(action.scope)}::uuid,
                ${action.before}, ${action.after}, ${action.key},
                ${JSON.stringify(action.replay)})`,
  )
}

export async function nameOf(tx: SqlExecutor, userId: string): Promise<string | null> {
  const { rows } = await tx.execute(sql`SELECT display_name FROM users WHERE id = ${userId}::uuid`)
  return rows[0] === undefined ? null : String(rows[0]['display_name'])
}
