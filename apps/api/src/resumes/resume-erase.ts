/**
 * The erase of a senior resume: the row, its stored files and the tailored rows that hang on it.
 * `SeniorResumesService` owns one instance and keeps the access checks.
 */
import { HttpStatus, type Logger } from '@nestjs/common'
import { and, eq, sql } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { seniorResumes, type SeniorResume } from '../database/schema'
import type { S3Service } from '../documents/s3.service'
import { markSeniorResumeDirty } from '../job-sourcing/dirty-producers'
import { isTailoredActive } from '../tailored-resumes/tailored-run'
import { renderedPdfPrefix } from './resume-render-run'
import { isVerificationBusy } from './verification/resume-verification.service'
import { stagedPdfPrefix } from './verification/run-columns'

/**
 * How many times `deleteResume` will re-read and re-erase when an upload keeps
 * replacing the stored file underneath it. Three is plenty: each round erases
 * whatever the row points at, so losing three in a row means a genuine storm,
 * not a race.
 */
const DELETE_RACE_ATTEMPTS = 3

/**
 * The bound on each base-object delete inside `deleteResume`'s transaction: it holds `FOR UPDATE`
 * on the senior's tailored rows, so a hung storage call must not hold them. A timeout rolls the
 * transaction back and leaves the row, like any other storage failure.
 */
export const BASE_ERASE_TIMEOUT_MS = 5_000

/**
 * The row still holds the source key the caller read. NULL-safe: `= NULL` is never true, so a
 * resume without a stored file would never match.
 */
export const sourceKeyIs = (key: string | null) =>
  sql`${seniorResumes.sourceS3Key} IS NOT DISTINCT FROM ${key}`

/** A locked `tailored_resumes` row whose run or render a worker still owns (C3). */
const isTailoredBusy = (t: Record<string, unknown>): boolean =>
  isTailoredActive(t['run_status']) || isTailoredActive(t['pdf_status'])

/** The 404 of a resume (or its PDF) that does not exist — one wording for every endpoint. */
export const noResume = () => apiError('RESUME_NOT_CREATED', HttpStatus.NOT_FOUND)

export class ResumeErasure {
  constructor(
    private readonly db: DatabaseService,
    private readonly s3: S3Service,
    private readonly findRow: (userId: string) => Promise<SeniorResume | undefined>,
    private readonly logger: Logger,
  ) {}

  /**
   * Erase the resume: the row AND the stored original file.
   *
   * A resume is personal data — employment history, education, contacts — held
   * on behalf of a person who can ask for it to be removed. Until now there was
   * no way to do that at all: content could be blanked field by field, but the
   * row survived and, more to the point, so did the uploaded PDF/DOCX in
   * object storage, which is the copy that actually holds the raw document.
   *
   * Order is deliberate. The storage object goes first: if that fails we abort
   * with the row still present and the operation can be retried honestly.
   * Deleting the row first and then failing on storage would leave an orphaned
   * file no code path can ever reach again — undeletable personal data.
   *
   * That order alone is not enough, though, because the key can CHANGE while we
   * are using it. Read key, delete object, delete row — and an upload landing in
   * that window replaces `source_s3_key`, so we erase the old object and then
   * drop the row that pointed at the NEW one. The user is told "deleted" while
   * their raw resume stays in the bucket, unreferenced and unreachable until the
   * orphan sweep's 24 h grace runs out.
   *
   * Once the row is gone, every PDF under the row's own prefixes goes too: a Typst
   * failure clears the key of the older PDF and a superseded render leaves its
   * upload, so the bucket can hold copies the row no longer cites.
   *
   * So the row is only removed while its key still matches the object we just
   * erased (`source_s3_key IS NOT DISTINCT FROM <what we deleted>` — NULL-safe,
   * because "no file" is a legitimate value). If the row moved under us, the
   * loop runs again and erases the newer object too, and only a genuinely
   * pathological upload storm exhausts the attempts.
   */
  async erase(viewer: SessionUser, targetUserId: string): Promise<void> {
    for (let attempt = 0; attempt < DELETE_RACE_ATTEMPTS; attempt += 1) {
      const row = await this.findRow(targetUserId)
      if (!row) {
        if (attempt === 0) throw noResume()
        // Another erase removed the row after it erased the files the row named, so this one is done.
        return
      }
      // CD-4: a run owning the row would upload a staged PDF no row points at any more.
      if (isVerificationBusy(row)) throw apiError('RESUME_VERIFICATION_BUSY', HttpStatus.CONFLICT)
      // C3: a tailored run reads this base and a tailored render is built from it; refuse while
      // either is active. One that starts after this read fails on the missing base (benign).
      const { rows: tailoredBusy } = await this.db.db.execute(
        sql`SELECT id FROM tailored_resumes WHERE senior_user_id = ${row.userId}::uuid
              AND (run_status IN ('QUEUED', 'RUNNING') OR pdf_status IN ('QUEUED', 'RUNNING'))
            LIMIT 1`,
      )
      if (tailoredBusy.length > 0) throw apiError('RESUME_DELETE_BUSY', HttpStatus.CONFLICT)

      const key = row.sourceS3Key
      // BOTH stored objects go: the uploaded original AND the rendered PDF.
      // The render was added by this task and is a second copy of the same
      // personal data — a delete that erased only the source would leave a
      // full CV in the bucket while telling the user it was gone.
      const pdfKey = row.pdfS3Key
      // P5: the staged PDF is a third copy (it carries the real name).
      const stagedKey = row.stagedPdfS3Key

      // Senior roles PR 4: deleting drops the resume skills; the dirty row commits with it.
      // Hoisted so the directive below is a leading comment of a statement: on a chained
      // `.returning(...)` line Stryker does not attach it (see meeting-recorder-retention.cron.ts).
      // Stryker disable next-line ObjectLiteral: only gone.length is consumed; the RETURNING columns cannot change which row the guarded delete matched, and the query shape is observable only against real Postgres (resume-dirty.integration.spec.ts)
      const returningProjection = { id: seniorResumes.id }
      const { removed, tailoredKeys } = await this.db.db.transaction(async (tx) => {
        // The base FK cascades into the tailored rows, and publish locks a tailored row before
        // the base: take the tailored rows first, in the same order, so the two cannot deadlock.
        // SR-M-2: the lock re-checks the rows that exist now; a run or render that started after
        // the fast-path read above is seen here, and the transaction rolls back untouched. A row
        // inserted after the lock (a first generate racing this delete) is not seen: that run fails
        // on the missing base, and its PDF, if any, is left to the orphan sweep.
        const { rows: locked } = await tx.execute(
          sql`SELECT id, run_status, pdf_status, pdf_s3_key FROM tailored_resumes
                WHERE senior_user_id = ${row.userId}::uuid ORDER BY id FOR UPDATE`,
        )
        if (locked.some(isTailoredBusy)) throw apiError('RESUME_DELETE_BUSY', HttpStatus.CONFLICT)
        // The objects go before the row (R-INT-12g): `deleteOrThrow`, so a storage failure or a
        // timeout rolls the transaction back and leaves the row, and the erase can be retried; a
        // refusal above leaves every object. Bounded, because the tailored rows stay locked.
        const bounded = { timeoutMs: BASE_ERASE_TIMEOUT_MS }
        try {
          if (key) await this.s3.deleteOrThrow(key, bounded)
          if (pdfKey) await this.s3.deleteOrThrow(pdfKey, bounded)
          if (stagedKey) await this.s3.deleteOrThrow(stagedKey, bounded)
        } catch (err: unknown) {
          this.logger.error(
            `Resume ${row.id}: storage erase failed, row kept: ${err instanceof Error ? err.message : 'unknown'}`,
          )
          throw apiError('RESUME_DELETE_STORAGE_FAILED', HttpStatus.SERVICE_UNAVAILABLE)
        }
        const gone = await tx
          .delete(seniorResumes)
          .where(
            and(
              eq(seniorResumes.id, row.id),
              sourceKeyIs(key),
              // The render key moves independently of the source key (a layout
              // change rewrites one and not the other), so the guard has to cover
              // it too — otherwise a render landing mid-delete orphans its PDF.
              // Stryker disable next-line StringLiteral: a raw SQL fragment is only observable against Postgres — resume-dirty.integration.spec.ts covers the guarded delete
              sql`${seniorResumes.pdfS3Key} IS NOT DISTINCT FROM ${pdfKey}`,
              // Stryker disable next-line StringLiteral: a raw SQL fragment is only observable against Postgres — resume-dirty.integration.spec.ts covers the guarded delete
              sql`${seniorResumes.stagedPdfS3Key} IS NOT DISTINCT FROM ${stagedKey}`,
            ),
          )
          .returning(returningProjection)
        // The row is gone, so the matcher reads no skills for it at all.
        if (gone.length > 0) await markSeniorResumeDirty(tx, row.userId, { before: row, after: {} })
        const tailoredKeys = locked.flatMap((t) =>
          typeof t['pdf_s3_key'] === 'string' ? [t['pdf_s3_key']] : [],
        )
        return { removed: gone, tailoredKeys }
      })

      if (removed.length > 0) {
        // The FK cascade removed the tailored rows with the base; their PDFs go after the commit
        // (SR-M-1). `s3.delete` logs and swallows a failure; the orphan sweep takes what is left.
        for (const tailoredKey of tailoredKeys) await this.s3.delete(tailoredKey)
        await this.deleteUnder(row.id, renderedPdfPrefix(row.userId, row.id))
        await this.deleteUnder(row.id, stagedPdfPrefix(row.id))
        this.logger.log(`Resume of ${targetUserId} deleted by ${viewer.id}`)
        return
      }

      // The row changed between the read and the delete — almost certainly a
      // new upload. Go round again and erase whatever it points at now.
      this.logger.warn(
        `Resume of ${targetUserId}: source changed mid-delete, retrying (attempt ${attempt + 1})`,
      )
    }

    throw apiError('RESUME_DELETE_BUSY', HttpStatus.CONFLICT)
  }

  /**
   * Delete every object under `prefix` that `doomed` accepts. A failure is logged and swallowed,
   * like `s3.delete`: no row cites these objects, and the orphan sweep takes what is left.
   */
  async deleteUnder(
    resumeId: string,
    prefix: string,
    doomed: (object: { key: string; lastModified: Date }) => boolean = () => true,
  ): Promise<void> {
    try {
      let token: string | undefined
      do {
        const page = await this.s3.listObjects(token, prefix)
        for (const object of page.objects) if (doomed(object)) await this.s3.delete(object.key)
        token = page.nextContinuationToken
      } while (token)
    } catch (err: unknown) {
      this.logger.warn(
        `Resume ${resumeId}: could not list ${prefix} for deletion: ${err instanceof Error ? err.message : 'unknown'}`,
      )
    }
  }
}
