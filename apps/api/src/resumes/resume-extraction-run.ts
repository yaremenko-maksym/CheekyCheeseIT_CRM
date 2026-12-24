/**
 * The extraction half of a senior resume: stored file or pasted text -> AI -> facts and header.
 * `SeniorResumesService` owns one instance and keeps the access checks.
 */
import type { Logger } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { and, asc, eq, lt, sql } from 'drizzle-orm'
import {
  RESUME_LIMITS,
  encodeResumeMessage,
  parseResumeHeader,
  resumeFactsSchema,
  type ResumeFailureCode,
} from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { seniorResumes } from '../database/schema'
import type { S3Service } from '../documents/s3.service'
import { markSeniorResumeDirty } from '../job-sourcing/dirty-producers'
import type { ResumeAiService } from './resume-ai.service'
import {
  draftReset,
  draftWriteGuard,
  type ResumeVerificationService,
} from './verification/resume-verification.service'
import { contentToFacts } from './verification/derive-content'
import {
  ResumeFileUnreadableError,
  type ResumeTextExtractionService,
} from './resume-text-extraction.service'
import { detectResumeSourceMime } from './resume-source.util'
import { describeLoadFailure } from './resume-sanitize'
import { headerFromUpload, ownHeaderOverrides } from './resume-header-extraction'
import type { ResumeOwner } from './resume-render-run'

/** A RUNNING row older than this was abandoned (process died) — AC3 sweep. */
export const STUCK_EXTRACTION_TIMEOUT_MS = 10 * 60 * 1000

export class ResumeExtractionRuns {
  constructor(
    private readonly db: DatabaseService,
    private readonly s3: S3Service,
    private readonly ai: ResumeAiService,
    private readonly extraction: ResumeTextExtractionService,
    private readonly verification: ResumeVerificationService,
    private readonly ownerFor: (userId: string) => Promise<ResumeOwner>,
    private readonly logger: Logger,
  ) {}

  /**
   * Detached kick-off. Deliberately NOT awaited by the HTTP handler — that is
   * what makes the endpoint answer immediately. Every rejection is caught here
   * so a failure can never become an unhandled rejection (which, per the
   * SalaryCron precedent, would take the scheduler/process down).
   */
  startExtraction(
    resumeId: string,
    queueEntry: string | null,
    loadText: () => Promise<string>,
  ): void {
    void this.runExtraction(resumeId, queueEntry, loadText).catch((err: unknown) => {
      this.logger.error(
        `Detached resume extraction crashed for ${resumeId}: ${err instanceof Error ? err.message : 'unknown'}`,
      )
    })
  }

  /**
   * QUEUED -> RUNNING -> READY | FAILED. Public so the cron can re-drive an
   * abandoned QUEUED row through exactly the same code path.
   *
   * Every write below carries the run token from `claimForExtraction`. That is
   * what makes a slow run harmless: if anything superseded it while the model
   * was thinking — a newer upload, a pasted text, a manual save by HR — the
   * token no longer matches, the UPDATE touches zero rows, and this run drops
   * its result instead of overwriting fresher data (or resurrecting the
   * contents of a file that has since been deleted from storage).
   *
   * The token is also checked BEFORE the model is called, which is the
   * difference between discarding a result and never buying it. Two uploads in
   * a row used to mean two paid Workers AI calls even though only one answer
   * could ever be kept — the loser's tokens were spent purely to be thrown
   * away. Now the superseded run notices at the last cheap moment and stops.
   */
  async runExtraction(
    resumeId: string,
    queueEntry: string | null,
    loadText: () => Promise<string>,
  ): Promise<void> {
    const runId = await this.claimForExtraction(resumeId, queueEntry)
    if (runId === null) return // someone else is already running it

    let text: string
    try {
      text = await loadText()
    } catch (err: unknown) {
      // Detail stays in the server log; the user gets our own wording.
      this.logger.warn(
        `Resume ${resumeId}: could not load text — ${err instanceof Error ? err.message : 'unknown'}`,
      )
      await this.failExtraction(resumeId, runId, ...describeLoadFailure(err))
      return
    }

    if (text.trim().length < RESUME_LIMITS.minExtractableChars) {
      await this.failExtraction(resumeId, runId, 'NO_TEXT', encodeResumeMessage('RESUME_NO_TEXT'))
      return
    }

    // Last checkpoint before the only step that costs money. Reading the file
    // and extracting its text are cheap and local; the model call is neither.
    if (!(await this.stillOwnsRun(resumeId, runId))) {
      this.logger.log(
        `Resume ${resumeId}: superseded before the model call — skipping it (no tokens spent)`,
      )
      return
    }

    const result = await this.ai.extractStructure(text)
    if (!result.ok) {
      await this.failExtraction(
        resumeId,
        runId,
        result.code,
        result.message,
        result.quotaResetsAt,
        result.tokensUsed,
      )
      return
    }

    // Spec §4 step 2: the upload fills the FACTS, never the dynamic fields, so
    // `content` (and with it the PDF) stays as it was. The facts are validated
    // like a PUT facts body: a parsed period outside the schema range fails the run.
    const facts = resumeFactsSchema.safeParse(contentToFacts(result.content))
    if (!facts.success) {
      this.logger.warn(`Resume ${resumeId}: extracted facts failed validation — not stored`)
      await this.failExtraction(
        resumeId,
        runId,
        'MODEL_INVALID_JSON',
        encodeResumeMessage('RESUME_AI_VALUES_OUT_OF_RANGE'),
        null,
        result.tokensUsed,
      )
      return
    }

    const [current] = await this.db.db
      .select({
        id: seniorResumes.id,
        stagedPdfS3Key: seniorResumes.stagedPdfS3Key,
        // SR-L-1: the skills before the write, read in the select that was already here.
        content: seniorResumes.content,
        facts: seniorResumes.facts,
        userId: seniorResumes.userId,
        header: seniorResumes.header,
      })
      .from(seniorResumes)
      .where(eq(seniorResumes.id, resumeId))
      .limit(1)
    if (!current) return
    // The contacts printed in the file become the header (headerFromUpload), not the CRM profile.
    const header = ownHeaderOverrides(
      headerFromUpload(result.contacts, text, parseResumeHeader(current.header)),
      await this.ownerFor(current.userId),
    )
    // Senior roles PR 4: new facts are new resume skills; the dirty row commits with them.
    const written = await this.db.db.transaction(async (tx) => {
      const rows = await tx
        .update(seniorResumes)
        .set({
          facts: facts.data,
          header,
          ...draftReset(),
          status: 'READY',
          errorCode: null,
          errorMessage: null,
          quotaResetsAt: null,
          extractionStartedAt: null,
          extractionRunId: null,
          lastExtractionTokens: result.tokensUsed,
          // `draftReset` bumps `version`: the facts changed, and a stable version
          // under changed facts is exactly what task-resume-tailoring would miss.
          updatedAt: new Date(),
        })
        .where(and(this.ownedByRun(resumeId, runId), draftWriteGuard(current)))
        // `content` and `facts` are here for the dirty guard below, which reads the row the UPDATE
        // returned rather than mirroring the `.set()` clause by hand (SR-L-3).
        .returning({
          id: seniorResumes.id,
          userId: seniorResumes.userId,
          content: seniorResumes.content,
          facts: seniorResumes.facts,
        })
      if (rows[0])
        await markSeniorResumeDirty(tx, rows[0].userId, { before: current, after: rows[0] })
      return rows
    })

    if (written.length === 0) {
      this.logger.log(
        `Resume ${resumeId}: extraction result discarded — the row was superseded while the model ran`,
      )
      return
    }
    await this.verification.deleteStagedObject(current.stagedPdfS3Key)
  }

  /**
   * Atomically move QUEUED -> RUNNING and stamp a fresh run token.
   *
   * The `status = 'QUEUED'` predicate is the lock: a second worker (cron
   * re-drive racing the detached run) updates zero rows and backs off, so the
   * model is never paid twice. `queueEntry` keeps a run that starts late from
   * taking the queue entry of a newer upload or pasted text. Returns the token the run must
   * present on its terminal write, or `null` when the claim was lost.
   */
  private async claimForExtraction(
    resumeId: string,
    queueEntry: string | null,
  ): Promise<string | null> {
    const runId = randomUUID()
    const claimed = await this.db.db
      .update(seniorResumes)
      .set({ status: 'RUNNING', extractionStartedAt: new Date(), extractionRunId: runId })
      .where(
        and(
          eq(seniorResumes.id, resumeId),
          eq(seniorResumes.status, 'QUEUED'),
          // NULL: a row queued before the entries had a name.
          sql`${seniorResumes.extractionRunId} IS NOT DISTINCT FROM ${queueEntry}`,
        ),
      )
      .returning({ id: seniorResumes.id })
    return claimed.length > 0 ? runId : null
  }

  /**
   * "This row, still RUNNING, still owned by MY attempt." Every terminal write
   * of an extraction is gated on it — see `runExtraction`.
   */
  private ownedByRun(resumeId: string, runId: string) {
    return and(
      eq(seniorResumes.id, resumeId),
      eq(seniorResumes.status, 'RUNNING'),
      eq(seniorResumes.extractionRunId, runId),
    )
  }

  /**
   * Cheap read of the same condition, for bailing out BEFORE spending money.
   *
   * There is still a window between this check and the model call — a second
   * upload landing in those microseconds is paid for. Closing it completely
   * would need a lock held across a multi-second HTTP request to Cloudflare,
   * which trades a rare wasted call for a common stuck row. This turns "always
   * pays twice" into "pays twice only if the second upload lands inside the
   * same tick", and the ownership predicate still guarantees the RESULT is
   * correct either way.
   */
  private async stillOwnsRun(resumeId: string, runId: string): Promise<boolean> {
    const [row] = await this.db.db
      .select({ id: seniorResumes.id })
      .from(seniorResumes)
      .where(this.ownedByRun(resumeId, runId))
      .limit(1)
    return row !== undefined
  }

  private async failExtraction(
    resumeId: string,
    runId: string,
    code: ResumeFailureCode,
    message: string,
    quotaResetsAt: string | null = null,
    tokensUsed: number | null = null,
  ): Promise<void> {
    await this.db.db
      .update(seniorResumes)
      .set({
        status: 'FAILED',
        errorCode: code,
        errorMessage: message,
        quotaResetsAt: quotaResetsAt ? new Date(quotaResetsAt) : null,
        extractionStartedAt: null,
        extractionRunId: null,
        lastExtractionTokens: tokensUsed,
        updatedAt: new Date(),
      })
      .where(this.ownedByRun(resumeId, runId))
  }

  /**
   * Fail a row the sweep found abandoned in QUEUED.
   *
   * There is no run token to present — nothing ever claimed the row — so the
   * guard has to be the STATE THE SWEEP SAW. `updatedAt` is that snapshot: the
   * sweep selected rows whose `updatedAt` was older than the cutoff, and any
   * write since (a new upload, a pasted text, a manual save, another worker
   * claiming it) moves that column.
   *
   * Without it this UPDATE was unconditional, so between the sweep's SELECT and
   * this write it could stamp FAILED over a row that had just been re-queued —
   * showing the user a failure for work that is running, and orphaning the run
   * that had already taken the row (its terminal write then finds no match).
   */
  private async failUnclaimed(
    resumeId: string,
    expectedUpdatedAt: Date,
    code: ResumeFailureCode,
    message: string,
  ): Promise<void> {
    await this.db.db
      .update(seniorResumes)
      .set({
        status: 'FAILED',
        errorCode: code,
        errorMessage: message,
        extractionStartedAt: null,
        extractionRunId: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(seniorResumes.id, resumeId),
          eq(seniorResumes.status, 'QUEUED'),
          eq(seniorResumes.updatedAt, expectedUpdatedAt),
        ),
      )
  }

  /**
   * Sweep rows abandoned in RUNNING (the container died mid-extraction). Called
   * by the cron; returns how many were swept so the job can log honestly.
   */
  async sweepStuckExtractions(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - STUCK_EXTRACTION_TIMEOUT_MS)
    const swept = await this.db.db
      .update(seniorResumes)
      .set({
        status: 'FAILED',
        errorCode: 'STALLED',
        errorMessage: encodeResumeMessage('RESUME_EXTRACTION_STALLED_FILE'),
        extractionStartedAt: null,
        extractionRunId: null,
        updatedAt: now,
      })
      .where(
        and(eq(seniorResumes.status, 'RUNNING'), lt(seniorResumes.extractionStartedAt, cutoff)),
      )
      .returning({ id: seniorResumes.id })
    return swept.length
  }

  /**
   * Rows left QUEUED with no worker (process restarted between the INSERT and
   * the detached run). Without the stored source there is nothing to re-read,
   * so a file-less QUEUED row is failed rather than silently spinning forever.
   */
  async requeueAbandoned(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - STUCK_EXTRACTION_TIMEOUT_MS)
    const abandoned = await this.db.db
      .select()
      .from(seniorResumes)
      .where(and(eq(seniorResumes.status, 'QUEUED'), lt(seniorResumes.updatedAt, cutoff)))
      // Oldest first: the row that has been stuck longest is the one a user is
      // most likely staring at, and a deterministic order makes the batch's
      // behaviour reproducible instead of dependent on physical row layout.
      .orderBy(asc(seniorResumes.updatedAt))
      .limit(20)

    let handled = 0
    for (const row of abandoned) {
      const key = row.sourceS3Key
      const mime = row.sourceMimeType
      if (!key || !mime) {
        // This row is still QUEUED — nothing ever claimed it, so there is no
        // run token to present; fail it directly.
        await this.failUnclaimed(
          row.id,
          row.updatedAt,
          'STALLED',
          encodeResumeMessage('RESUME_EXTRACTION_STALLED_TEXT'),
        )
        handled += 1
        continue
      }
      await this.runExtraction(row.id, row.extractionRunId, async () => {
        const buffer = await this.s3.getObject(key)
        const detected = detectResumeSourceMime(buffer)
        if (detected === null)
          throw new ResumeFileUnreadableError(encodeResumeMessage('RESUME_SOURCE_CORRUPT'))
        return this.extraction.extract(buffer, detected)
      })
      handled += 1
    }
    return handled
  }
}
