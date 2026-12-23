/**
 * The stalled-run sweep of the resume verification: it ends the runs whose process died.
 * Called through `ResumeVerificationService.sweepStalledVerifications` (cron).
 */
import type { Logger } from '@nestjs/common'
import { and, eq, inArray, isNotNull, lt, notInArray, sql, type SQL } from 'drizzle-orm'
import type { DatabaseService } from '../../database/database.service'
import { describeDbError } from '../../database/pg-errors'
import type { S3Service } from '../../documents/s3.service'
import { seniorResumes, type SeniorResume } from '../../database/schema'
import {
  CLEARED_RUN,
  KEEPS_PREVIOUS,
  readSnapshot,
  restoredColumns,
  storedFallbacks,
  warnRunFailed,
} from './run-columns'
import {
  CLEARED_STAGED,
  deleteStagedQuietly,
  stagedPdfKey,
  VERIFICATION_DEADLINE_MS,
  type VerificationRunner,
} from './verification-runner'

/**
 * The stalled-run sweep (Task 16, cron): the process of a run died. The runner fails an over-budget
 * run itself (P2), so only a run queued before `now - VERIFICATION_DEADLINE_MS` is reaped. Each
 * UPDATE repeats the selection predicate on the status and run id read, so a run that ended in
 * between is not touched. QUEUED / CHECKING → FAILED `STALLED` (the runner's FAILED rule); a staged
 * run (`staged-edit` / `item`) with a readable snapshot → back to the result it started from,
 * AWAITING_CONFIRM `STALLED`, like `failRun` (FR-A-2, FX-2); VERIFIED with a template run → run and
 * staged columns cleared, `STALLED`, still VERIFIED. After commit the staged object goes (none for a
 * restored row: its PDF is the kept one), and the run's derived key too (a crash between upload and
 * CAS). Each swept row writes the run-failed warn line.
 * The clock starts at the claim when there is one, else at the queue: a run that waited for a
 * slot of the per-process cap (backlog 436) keeps its whole budget, as the runner measures it from
 * its claim. A run still waiting for a slot in this process is alive, so it is skipped; the list
 * dies with the process, so the rows of a dead process are still reaped.
 * Returns the number of rows reaped.
 */
export async function sweepStalledVerifications(
  db: DatabaseService,
  s3: S3Service,
  logger: Logger,
  runner: VerificationRunner,
  now: Date,
): Promise<number> {
  const waiting = runner.waitingRunIds()
  const stalled = and(
    isNotNull(seniorResumes.verificationRunId),
    lt(
      sql`coalesce(${seniorResumes.verificationStartedAt}, ${seniorResumes.verificationQueuedAt})`,
      new Date(now.getTime() - VERIFICATION_DEADLINE_MS),
    ),
    inArray(seniorResumes.verificationStatus, ['QUEUED', 'CHECKING', 'VERIFIED']),
    // No waiting run, no extra term: the predicate stays the one the select and the CAS share.
    waiting.length > 0 ? notInArray(seniorResumes.verificationRunId, waiting) : undefined,
  )
  const rows = await db.db
    .select({
      id: seniorResumes.id,
      runId: seniorResumes.verificationRunId,
      status: seniorResumes.verificationStatus,
    })
    .from(seniorResumes)
    .where(stalled)
  let swept = 0
  for (const { id, runId, status } of rows) {
    let won: { key: string | null; kind: string | null; kept: boolean } | null
    try {
      won = await sweepRow(db, id, runId as string, status, stalled)
    } catch (err) {
      // One bad row must not stop the tick (SR-L-3). Value-free: SQLSTATE or the error name only.
      const why = describeDbError(err) ?? (err instanceof Error ? err.name : 'unknown')
      logger.error(`Verification sweep of resume ${id} failed (${why})`)
      continue
    }
    if (!won) continue
    swept += 1
    warnRunFailed(logger, {
      runId: runId as string,
      resumeId: id,
      kind: won.kind,
      code: 'STALLED',
      origin: { provider: null, reason: 'SWEPT' },
      // SO-1: only a won row reaches here (`if (!won) continue` above).
      applied: true,
      kept: won.kept,
    })
    await deleteStagedQuietly(s3, logger, won.key)
    const derived = stagedPdfKey(id, runId as string)
    if (derived !== won.key) await deleteStagedQuietly(s3, logger, derived)
  }
  return swept
}

/** One row of the sweep: the lock, then the CAS that repeats the selection; null when it lost. */
function sweepRow(
  db: DatabaseService,
  id: string,
  runId: string,
  status: SeniorResume['verificationStatus'],
  stalled: SQL | undefined,
): Promise<{ key: string | null; kind: string | null; kept: boolean } | null> {
  return db.db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        key: seniorResumes.stagedPdfS3Key,
        report: seniorResumes.verificationReport,
        kind: seniorResumes.verificationKind,
        previous: seniorResumes.stagedPrevious,
      })
      .from(seniorResumes)
      .where(eq(seniorResumes.id, id))
      .for('update')
    const kind = current?.kind ?? null
    // A staged run keeps the result it started from; an unreadable snapshot is a full clear.
    // Stryker disable next-line OptionalChaining: a staged kind was read from this row, so it is defined here; the `?.` is type narrowing only
    const snapshot = KEEPS_PREVIOUS.has(kind) ? readSnapshot(current?.previous) : null
    const [updated] = await tx
      .update(seniorResumes)
      .set(
        snapshot
          ? {
              verificationStatus: 'AWAITING_CONFIRM' as const,
              verificationErrorCode: 'STALLED',
              ...restoredColumns(snapshot),
            }
          : {
              ...(status === 'VERIFIED' ? {} : { verificationStatus: 'FAILED' as const }),
              verificationErrorCode: 'STALLED',
              // A VERIFIED row still shows the confirmed text: its fallbacks stay on record (SR-L-2).
              verificationReport: {
                gates: [],
                fallbacks: status === 'VERIFIED' ? storedFallbacks(current?.report) : [],
              },
              ...CLEARED_RUN,
              ...CLEARED_STAGED,
            },
      )
      .where(
        and(
          eq(seniorResumes.id, id),
          stalled,
          eq(seniorResumes.verificationStatus, status),
          eq(seniorResumes.verificationRunId, runId),
        ),
      )
      .returning({ id: seniorResumes.id })
    if (!updated) return null
    // A restored row's staged key is the kept PDF: only the run's derived key goes (the caller).
    return { key: snapshot ? null : (current?.key ?? null), kind, kept: snapshot !== null }
  })
}
