/**
 * SeniorResumesService — canonical resume data for a SENIOR (task-resume-base).
 *
 * Pipeline: file (or pasted text) -> extracted text -> ONE model call ->
 * structured `ResumeContent` -> editable form -> PDF. After the single
 * extraction the system works with the STRUCTURE; the uploaded file survives
 * only as a downloadable original.
 *
 * Async by design (AC3): the upload endpoint stores the source, marks the row
 * QUEUED and returns IMMEDIATELY; the extraction runs detached and the client
 * polls. Two independent things then guarantee the row cannot get stuck:
 *   - the detached run always writes a terminal state (READY or FAILED), and
 *   - `ResumeExtractionCronService` sweeps rows left RUNNING past a deadline
 *     (container restarted mid-extraction) and re-queues abandoned QUEUED rows.
 *
 * RBAC lives in `resume-access.ts` (one pure, comparison-based rule) and is
 * applied by `assertAccess` at the top of EVERY method — read, write, source
 * download and PDF alike.
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, lt, or, sql } from 'drizzle-orm'
import {
  EMPTY_RESUME_CONTENT,
  RESUME_LIMITS,
  RESUME_SOURCE_MAX_BYTES,
  encodeResumeMessage,
  parseResumeHeader,
  resolveResumeHeader,
  resumeContentSchema,
  resumeFactsSchema,
  type ConfirmResumeInput,
  type EditStagedFieldInput,
  type RegenerateStagedFieldInput,
  type ResumeContent,
  type ResumeFacts,
  type ResumeFailureCode,
  type ResumeHeaderOverrides,
  type ResumeLayoutOptions,
  type ResumeTemplateName,
  type SeniorResumeDto,
  type SeniorResumeResponse,
  type SessionUser,
} from '@crm/shared'
import { DatabaseService } from '../database/database.service'
import { seniorResumes, type SeniorResume, type User } from '../database/schema'
import { S3Service, presignTtlForCategory } from '../documents/s3.service'
import { isS3NoSuchKey } from '../documents/s3-not-found.util'
import { markSeniorResumeDirty } from '../job-sourcing/dirty-producers'
import { isTailoredActive } from '../tailored-resumes/tailored-run'
import { ResumeAiService } from './resume-ai.service'
import {
  canAccessResume,
  canConfirmResume,
  type ManagerResumeScope,
  type ResumeAccessMode,
} from './resume-access'
import {
  canWriteResume,
  gatedWrite,
  resolveManagerResumeScope,
  resumeRights,
  resumeWriteGate,
  type ResumeWriteGate,
} from './manager-resume-scope'
import { apiError } from '../common/api-error'
import {
  ResumeVerificationService,
  draftReset,
  draftWriteGuard,
  isVerificationBusy,
  lookWriteGuard,
  notVerificationBusy,
} from './verification/resume-verification.service'
import { contentToFacts } from './verification/derive-content'
import { stagedPdfPrefix } from './verification/run-columns'
import {
  headerContacts,
  ResumeRenderError,
  ResumeTypstService,
  resolveTemplateName,
  type ResumeRenderInput,
} from './resume-typst.service'
import {
  ResumeFileUnreadableError,
  ResumeTextExtractionService,
} from './resume-text-extraction.service'
import { detectResumeSourceMime } from './resume-source.util'
import {
  describeLoadFailure,
  safeResumeContent,
  safeResumeLayout,
  sanitizeFileName,
} from './resume-sanitize'
import { headerFromUpload, ownHeaderOverrides } from './resume-header-extraction'

/**
 * How many times `deleteResume` will re-read and re-erase when an upload keeps
 * replacing the stored file underneath it. Three is plenty: each round erases
 * whatever the row points at, so losing three in a row means a genuine storm,
 * not a race.
 */
/** What `assertAccess` hands a request (CR-M-1): the target, the MANAGER scope, the write gate. */
type ResumeAccess = {
  target: User
  scope?: ManagerResumeScope | undefined
  gate?: ResumeWriteGate | undefined
}

const DELETE_RACE_ATTEMPTS = 3

/**
 * The bound on each base-object delete inside `deleteResume`'s transaction: it holds `FOR UPDATE`
 * on the senior's tailored rows, so a hung storage call must not hold them. A timeout rolls the
 * transaction back and leaves the row, like any other storage failure.
 */
export const BASE_ERASE_TIMEOUT_MS = 5_000

/** A source object younger than this may belong to an upload that has not written its row yet. */
const SOURCE_CLEANUP_GRACE_MS = 10 * 60 * 1000

/**
 * The row still holds the source key the caller read. NULL-safe: `= NULL` is never true, so a
 * resume without a stored file would never match.
 */
const sourceKeyIs = (key: string | null) =>
  sql`${seniorResumes.sourceS3Key} IS NOT DISTINCT FROM ${key}`

/** A locked `tailored_resumes` row whose run or render a worker still owns (C3). */
const isTailoredBusy = (t: Record<string, unknown>): boolean =>
  isTailoredActive(t['run_status']) || isTailoredActive(t['pdf_status'])

/** A RUNNING row older than this was abandoned (process died) — AC3 sweep. */
export const STUCK_EXTRACTION_TIMEOUT_MS = 10 * 60 * 1000

/** Whose resume it is — both fields are printed at the top of the PDF. */
type ResumeOwner = Pick<User, 'displayName' | 'email' | 'phone' | 'telegram'>

/** The 403 of every denied resume request. */
export const noAccess = () => apiError('RESUME_NO_ACCESS', HttpStatus.FORBIDDEN)
/** The 404 of a resume (or its PDF) that does not exist — one wording for every endpoint. */
const noResume = () => apiError('RESUME_NOT_CREATED', HttpStatus.NOT_FOUND)

/**
 * A render left RUNNING longer than this was abandoned.
 *
 * Far shorter than the extraction timeout because the work is bounded by a
 * 20-second SIGKILL: a render still marked RUNNING after two minutes means the
 * PROCESS that owned it is gone, not that it is slow.
 */
export const STUCK_RENDER_TIMEOUT_MS = 2 * 60 * 1000
/**
 * The same for a render claimed but never started. Longer, because under load a live one waits for
 * its slot and the sweep must not queue it a second time; a claim whose process died is rare.
 */
export const STUCK_RENDER_CLAIM_TIMEOUT_MS = 10 * 60 * 1000

/** Every rendered PDF of one resume row lives under this prefix (`<prefix><fp16>.pdf`). */
const renderedPdfPrefix = (userId: string, resumeId: string): string =>
  `senior-resumes/${userId}/pdf/${resumeId}-`

/** The stored `pdf_render_error` of a failed upload: says nothing about the render input. */
const RENDER_STORAGE_FAILED = encodeResumeMessage('RESUME_RENDER_STORAGE_FAILED')

export interface ResumeSourceFile {
  buffer: Buffer
  /** Client-declared type. Advisory ONLY — the real check is on the bytes. */
  mimetype: string
  originalname: string
}

export interface ResumeSourceDownload {
  url: string
  expiresAt: string
  fileName: string
}

@Injectable()
export class SeniorResumesService {
  private readonly logger = new Logger(SeniorResumesService.name)

  constructor(
    private readonly db: DatabaseService,
    private readonly s3: S3Service,
    private readonly ai: ResumeAiService,
    private readonly extraction: ResumeTextExtractionService,
    private readonly typst: ResumeTypstService,
    private readonly verification: ResumeVerificationService,
  ) {}

  // ==========================================================================
  // Access
  // ==========================================================================

  /**
   * Enforce the §4 table, then confirm the target is a real SENIOR.
   *
   * Order matters: the ROLE decision happens first and never touches the DB,
   * so a JUNIOR/DROP probing arbitrary ids gets a flat 403 and learns nothing
   * about which ids exist. Only once the viewer is allowed do we look the
   * target up (404 for "no such user" / "not a senior" — a resume is a senior
   * artefact and does not exist for other roles).
   */
  private async assertAccess(
    viewer: SessionUser,
    targetUserId: string,
    // Stryker disable next-line StringLiteral: equivalent — canAccessResume reads every mode but 'read' as a write: '' refuses a SENIOR and asks exclusivity of a MANAGER as 'write' does; ADMIN/HR ignore it
    mode: ResumeAccessMode = 'write',
    refusal: () => Error = noAccess,
  ): Promise<ResumeAccess> {
    // CR-M-1: the MANAGER scope is resolved once per request and handed to the response.
    const scope = await resolveManagerResumeScope(this.db, viewer, targetUserId)
    if (mode === 'confirm' && !canConfirmResume(viewer, scope)) throw refusal()
    if (!canAccessResume(viewer, targetUserId, mode, scope)) throw refusal()
    const target = await this.db.db.query.users.findFirst({
      where: (tbl, { eq: equals }) => equals(tbl.id, targetUserId),
    })
    if (!target) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (target.role !== 'SENIOR') throw apiError('RESUME_SENIOR_ONLY', HttpStatus.NOT_FOUND)
    return { target: target as User, scope, gate: resumeWriteGate(viewer, targetUserId) }
  }

  /** The controller's upload pre-check (SR-L-4), `canWriteResume`. */
  canWrite(viewer: SessionUser, targetUserId: string): Promise<boolean> {
    return canWriteResume(this.db, viewer, targetUserId)
  }

  // ==========================================================================
  // Read
  // ==========================================================================

  /**
   * GET. `resume` is `null` when the senior has no row yet — but `canEdit` is
   * still answered, because it describes the VIEWER's rights, not the row's
   * existence. Without that, the empty state could not know whether to offer
   * the upload button (see the response schema's doc).
   */
  async getForUser(viewer: SessionUser, targetUserId: string): Promise<SeniorResumeResponse> {
    const { scope } = await this.assertAccess(viewer, targetUserId, 'read')
    const row = await this.findRow(targetUserId)
    if (!row) return this.emptyResponse(viewer, targetUserId, scope)
    return this.toResponse(row, viewer, scope)
  }

  /** Presigned download of the ORIGINAL uploaded file (never public). */
  async getSourceDownload(
    viewer: SessionUser,
    targetUserId: string,
  ): Promise<ResumeSourceDownload> {
    await this.assertAccess(viewer, targetUserId, 'read')
    const row = await this.findRow(targetUserId)
    if (!row?.sourceS3Key) throw apiError('RESUME_SOURCE_MISSING', HttpStatus.NOT_FOUND)

    const fileName = row.sourceFileName ?? 'resume'
    const { url, expiresAt } = await this.s3.getPresignedDownloadUrl(
      row.sourceS3Key,
      // RESUME is one of the sensitive categories -> short TTL + no-store,
      // reusing the documents module's single classification instead of
      // inventing a second policy here.
      presignTtlForCategory('RESUME'),
      fileName,
      'attachment',
      'RESUME',
    )
    return { url, expiresAt, fileName }
  }

  /**
   * The rendered PDF — SERVED, not produced, here.
   *
   * This is the whole point of the render being a job. The handler does three
   * cheap things: check access, compare the stored fingerprint with the current
   * one, and stream bytes out of object storage. Typesetting is unbounded CPU
   * on untrusted content and has no business inside a request; when the stored
   * copy is stale the caller gets `pending` and a render is enqueued, exactly
   * as the extraction pipeline behaves.
   *
   * Returning a discriminated result rather than throwing on "not ready": the
   * controller answers 202 with a state the UI already knows how to poll, and a
   * pending render is a normal moment in the life of a resume, not an error.
   */
  async getRenderedPdf(
    viewer: SessionUser,
    targetUserId: string,
  ): Promise<
    | { ready: true; pdfBuffer: Buffer; displayName: string }
    | { ready: false; status: 'QUEUED' | 'RUNNING' | 'FAILED'; message: string | null }
  > {
    const { target } = await this.assertAccess(viewer, targetUserId, 'read')
    const row = await this.findRow(targetUserId)
    if (!row) throw noResume()

    const wanted = this.typst.fingerprint(this.renderInputFor(row, target))
    // A Typst failure records the failed input's fingerprint and clears pdfS3Key; a row failed
    // before that change may still hold the OLDER key, so a matching fingerprint does not vouch for
    // it. A storage failure records nothing about the input: its fingerprint and key belong together.
    const inputFailed =
      row.pdfRenderStatus === 'FAILED' && row.pdfRenderError !== RENDER_STORAGE_FAILED
    if (row.pdfS3Key && row.pdfFingerprint === wanted && !inputFailed) {
      const pdfBuffer = await this.s3.getObject(row.pdfS3Key).catch((error: unknown) => {
        if (isS3NoSuchKey(error)) return null
        throw error
      })
      if (pdfBuffer) {
        return {
          ready: true,
          pdfBuffer,
          displayName: resolveResumeHeader(target, row.header).displayName,
        }
      }
      // Backlog 447: the row says ready but the object is gone, so it is re-rendered below.
    }

    // A queued render, or one running and younger than the stuck-render cutoff, is left alone:
    // re-queuing disowns it on every poll (backlog 459). If its input has changed since, the first
    // poll after it lands sees the older fingerprint and queues the new one.
    if (row.pdfRenderStatus === 'QUEUED') return { ready: false, status: 'QUEUED', message: null }
    if (this.renderIsFresh(row)) return { ready: false, status: 'RUNNING', message: null }

    if (inputFailed && row.pdfFingerprint === wanted) {
      return { ready: false, status: 'FAILED', message: row.pdfRenderError }
    }

    // Stale or never built — make sure something is working on it.
    await this.enqueueRender(row.id, target)
    return { ready: false, status: 'QUEUED', message: null }
  }

  /** RUNNING and started, or claimed if not yet started, within STUCK_RENDER_TIMEOUT_MS. */
  private renderIsFresh(row: SeniorResume): boolean {
    const since = row.pdfRenderStartedAt ?? row.pdfRenderClaimedAt
    return (
      row.pdfRenderStatus === 'RUNNING' &&
      since !== null &&
      since.getTime() >= Date.now() - STUCK_RENDER_TIMEOUT_MS
    )
  }

  /**
   * GET staged-pdf: the check run's PDF awaiting Confirm, streamed from storage. No read access and
   * no staged PDF both answer the live PDF endpoint's 404, so a denied viewer learns nothing.
   */
  async getStagedPdf(
    viewer: SessionUser,
    targetUserId: string,
  ): Promise<{ pdfBuffer: Buffer; displayName: string }> {
    const { target } = await this.assertAccess(viewer, targetUserId, 'read', noResume)
    const row = await this.findRow(targetUserId)
    if (!row?.stagedPdfS3Key) throw noResume()
    const pdfBuffer = await this.s3.getObject(row.stagedPdfS3Key).catch((error: unknown) => {
      // A key whose object is gone (cleanup raced the read) is a missing file, not a server fault.
      if (isS3NoSuchKey(error)) throw apiError('DOCUMENT_NOT_FOUND', HttpStatus.NOT_FOUND)
      throw error
    })
    return { pdfBuffer, displayName: resolveResumeHeader(target, row.header).displayName }
  }

  // ==========================================================================
  // Write
  // ==========================================================================

  /**
   * Manual save of the whole structure. Bumps `version` and clears any FAILED
   * banner — a hand-filled resume is a perfectly valid resume, so an earlier
   * extraction failure must not keep shouting at the user afterwards.
   */
  async updateContent(
    viewer: SessionUser,
    targetUserId: string,
    content: ResumeContent,
  ): Promise<SeniorResumeResponse> {
    const { target, scope, gate } = await this.assertAccess(viewer, targetUserId)
    // Re-validate server-side: never persist client-shaped JSON unchecked.
    const validated = resumeContentSchema.parse(content)
    const existing = await this.ensureRow(targetUserId, gate)

    // Senior roles PR 4: the resume skills feed the matching profile, so the write commits with
    // its roster dirty row.
    const [updated] = await this.db.db.transaction(async (tx) => {
      await gate?.(tx)
      const rows = await tx
        .update(seniorResumes)
        .set({
          content: validated,
          // Status rule: a content write resets to DRAFT. `draftReset` bumps
          // `version` IN SQL, not read-modify-write: two concurrent saves that
          // computed the next value from a separate read would lose an increment,
          // and `version` is what task-resume-tailoring reads to notice a stale base.
          ...draftReset(),
          status: 'READY',
          errorCode: null,
          errorMessage: null,
          quotaResetsAt: null,
          extractionStartedAt: null,
          // Disown any extraction in flight: the human just decided what this
          // resume says, and a model that started earlier must not land on top
          // of that decision a few seconds later.
          extractionRunId: null,
          updatedByUserId: viewer.id,
          updatedAt: new Date(),
        })
        .where(draftWriteGuard(existing))
        .returning()
      // `after` is the row the UPDATE returned, never a hand-built pair (SR-L-3): a mirror of the
      // `.set()` clause drifts silently the day the clause gains a skill-bearing column, and the
      // guard would then read a stale value and skip the mark.
      if (rows[0])
        await markSeniorResumeDirty(tx, rows[0].userId, { before: existing, after: rows[0] })
      return rows
    })

    if (!updated) return this.verification.resolveMiss(existing.id)
    await this.verification.deleteStagedObject(existing.stagedPdfS3Key)
    // The data changed, so the PDF is stale. Queued, never rendered here: the
    // save must not wait on a typesetter (task §2, "рендер вне пути запроса").
    await this.enqueueRender(updated.id, target)
    return this.toResponse(updated, viewer, scope)
  }

  /**
   * Accept an uploaded PDF/DOCX: validate the BYTES, store the original, mark
   * QUEUED and return at once. Extraction happens detached (AC3).
   */
  async uploadSource(
    viewer: SessionUser,
    targetUserId: string,
    file: ResumeSourceFile,
  ): Promise<SeniorResumeResponse> {
    const { scope, gate } = await this.assertAccess(viewer, targetUserId)

    if (file.buffer.length === 0)
      throw apiError('RESUME_FILE_EMPTY', HttpStatus.UNSUPPORTED_MEDIA_TYPE)
    if (file.buffer.length > RESUME_SOURCE_MAX_BYTES) {
      throw apiError('RESUME_FILE_TOO_LARGE', HttpStatus.PAYLOAD_TOO_LARGE, {
        mb: Math.floor(RESUME_SOURCE_MAX_BYTES / 1024 / 1024),
      })
    }

    // AC2 — the ONLY thing that decides the type is the content. The
    // filename extension and the client's Content-Type are both attacker
    // controlled and are deliberately not consulted.
    const detected = detectResumeSourceMime(file.buffer)
    if (detected === null) {
      throw apiError('RESUME_FILE_UNSUPPORTED', HttpStatus.UNSUPPORTED_MEDIA_TYPE)
    }

    const row = await this.ensureRow(targetUserId, gate)
    // P5: refuse at the start, before paying for the upload; the WHERE below re-checks.
    if (isVerificationBusy(row)) throw apiError('RESUME_VERIFICATION_BUSY', HttpStatus.CONFLICT)
    // Read before this upload: however long storage stalls below, a newer upload stays in the grace.
    const cutoff = Date.now() - SOURCE_CLEANUP_GRACE_MS
    // Unique, not only a timestamp: with a shared key the losing upload deletes the winner's object.
    const key = `senior-resumes/${targetUserId}/${row.id}-${Date.now()}-${randomUUID()}`
    await this.s3.upload(key, file.buffer, detected, 'RESUME')

    const previousKey = row.sourceS3Key
    const queueEntry = randomUUID()
    // Nothing points at the object if the write below is refused or misses (a MANAGER lock refused
    // because the senior was shared meanwhile, too): a failed delete is an orphan to log, never a 500.
    const dropUpload = () =>
      this.s3
        .delete(key)
        .catch(() => this.logger.warn(`Unreferenced resume source not deleted: ${key}`))
    const [queued] = await gatedWrite(this.db, gate, (conn) =>
      conn
        .update(seniorResumes)
        .set({
          sourceS3Key: key,
          sourceFileName: sanitizeFileName(file.originalname),
          sourceFileSizeBytes: file.buffer.length,
          sourceMimeType: detected,
          status: 'QUEUED',
          errorCode: null,
          errorMessage: null,
          quotaResetsAt: null,
          extractionStartedAt: null,
          // Re-arming the queue from ANY state (including RUNNING) is deliberate
          // — the newest upload is what the user wants — but it must also DISOWN
          // whatever is still running, or the older run finishes second and wins,
          // writing the contents of the file we are about to delete. The new value
          // names this queue entry: only the run started for it can claim the row.
          extractionRunId: queueEntry,
          updatedByUserId: viewer.id,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(seniorResumes.id, row.id),
            notVerificationBusy(),
            // CR-H-2: a newer upload that committed meanwhile may have cleaned this object up.
            sourceKeyIs(previousKey),
          ),
        )
        .returning(),
    ).catch(async (error: unknown) => {
      // The write can land and only its answer be lost, so the object goes only when the row surely
      // does not name it. NOWAIT: this read fails on a write still in flight, and the object stays.
      const maybeNamed = await this.db.db
        .select({ sourceS3Key: seniorResumes.sourceS3Key })
        .from(seniorResumes)
        .where(eq(seniorResumes.id, row.id))
        .for('share', { noWait: true })
        .then(
          ([now]) => now?.sourceS3Key === key,
          () => true,
        )
      if (!maybeNamed) await dropUpload()
      throw error
    })
    if (!queued) {
      await dropUpload()
      const [now] = await this.db.db
        .select({ sourceS3Key: seniorResumes.sourceS3Key })
        .from(seniorResumes)
        .where(eq(seniorResumes.id, row.id))
        .limit(1)
      if (now && now.sourceS3Key !== previousKey)
        throw apiError('RESUME_SOURCE_REPLACED', HttpStatus.CONFLICT)
      return this.verification.resolveMiss(row.id)
    }

    // Detached, and it reads the buffer, so it does not wait for the storage calls below.
    this.startExtraction(row.id, queueEntry, () => this.extraction.extract(file.buffer, detected))

    // Replacing the source must not leave the previous object orphaned in R2. The new source is
    // already committed: a failed delete leaves an orphan to log, never a 500 for a stored upload.
    if (previousKey) {
      try {
        await this.s3.delete(previousKey)
      } catch {
        this.logger.warn(`Superseded resume source not deleted: ${previousKey}`)
      }
      // A source whose delete failed, now or at an earlier replacement, goes too (backlog 459).
      await this.deleteUnder(
        row.id,
        `senior-resumes/${targetUserId}/${row.id}-`,
        // Epoch 0 is a missing LastModified: unknown age, keep it.
        (o) => o.key !== key && o.lastModified.getTime() > 0 && o.lastModified.getTime() < cutoff,
      )
    }

    return this.toResponse(queued, viewer, scope)
  }

  /**
   * Fallback path (§2): the user pastes the resume as text. Goes through the
   * SAME queue + model + validation as a file, so an image-only PDF is never a
   * dead end.
   */
  async ingestText(
    viewer: SessionUser,
    targetUserId: string,
    text: string,
  ): Promise<SeniorResumeResponse> {
    const { scope, gate } = await this.assertAccess(viewer, targetUserId)
    const row = await this.ensureRow(targetUserId, gate)

    const queueEntry = randomUUID()
    const [queued] = await gatedWrite(this.db, gate, (conn) =>
      conn
        .update(seniorResumes)
        .set({
          status: 'QUEUED',
          errorCode: null,
          errorMessage: null,
          quotaResetsAt: null,
          extractionStartedAt: null,
          // Same reason as in `uploadSource`: supersede, and disown what ran.
          extractionRunId: queueEntry,
          updatedByUserId: viewer.id,
          updatedAt: new Date(),
        })
        .where(and(eq(seniorResumes.id, row.id), notVerificationBusy()))
        .returning(),
    )
    if (!queued) return this.verification.resolveMiss(row.id)

    this.startExtraction(row.id, queueEntry, () => Promise.resolve(text))
    return this.toResponse(queued, viewer, scope)
  }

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
   *
   * Returns the same envelope every other endpoint answers with, so the client
   * lands straight back on the empty state.
   */
  async deleteResume(viewer: SessionUser, targetUserId: string): Promise<SeniorResumeResponse> {
    // CR-H-1: erasing a resume stays ADMIN / HR (as deleting an application), before any lookup.
    if (viewer.role === 'MANAGER') {
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    }
    const { scope } = await this.assertAccess(viewer, targetUserId)

    for (let attempt = 0; attempt < DELETE_RACE_ATTEMPTS; attempt += 1) {
      const row = await this.findRow(targetUserId)
      if (!row) {
        if (attempt === 0) throw noResume()
        break // a racing writer removed it first — the end state is the same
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
        return this.emptyResponse(viewer, targetUserId, scope)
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
  private async deleteUnder(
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

  // ==========================================================================
  // Extraction pipeline
  // ==========================================================================

  /**
   * Detached kick-off. Deliberately NOT awaited by the HTTP handler — that is
   * what makes the endpoint answer immediately. Every rejection is caught here
   * so a failure can never become an unhandled rejection (which, per the
   * SalaryCron precedent, would take the scheduler/process down).
   */
  private startExtraction(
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

  // ==========================================================================
  // Render pipeline (template + data -> PDF), out of the request path
  // ==========================================================================

  /**
   * Everything the template is allowed to see, assembled in one place.
   *
   * ONE function builds this, and both the freshness check and the render call
   * it. If the read path and the write path assembled the input separately they
   * would eventually disagree about some field, and the fingerprint would stop
   * meaning "these bytes are current" without anything failing loudly.
   */
  private renderInputFor(row: SeniorResume, profile: ResumeOwner): ResumeRenderInput {
    // The header HR set for this resume, each field defaulting to the profile.
    const owner = resolveResumeHeader(profile, row.header)
    return {
      displayName: owner.displayName,
      email: owner.email,
      ...headerContacts(owner),
      content: safeResumeContent(row.content, this.logger),
      layout: safeResumeLayout(row.layout),
      templateName: resolveTemplateName(row.templateName),
      templateSource: row.templateSource,
    }
  }

  /**
   * Mark the row QUEUED and kick a detached render.
   *
   * Deliberately not awaited by any caller: a save returns as soon as the data
   * is saved, and the PDF catches up. Re-queuing from RUNNING is allowed and
   * clears the run token, so a render already in flight is disowned rather than
   * cancelled — it finishes, finds the token gone, and drops its bytes.
   */
  private async enqueueRender(resumeId: string, owner?: ResumeOwner): Promise<void> {
    await this.db.db
      .update(seniorResumes)
      .set({
        pdfRenderStatus: 'QUEUED',
        pdfRenderError: null,
        pdfRenderStartedAt: null,
        pdfRenderRunId: null,
      })
      .where(eq(seniorResumes.id, resumeId))

    void this.runRender(resumeId, owner).catch((err: unknown) => {
      this.logger.error(
        `Detached resume render crashed for ${resumeId}: ${err instanceof Error ? err.message : 'unknown'}`,
      )
    })
  }

  /**
   * QUEUED -> RUNNING -> READY | FAILED.
   *
   * Public so the sweep can re-drive an abandoned row through the identical
   * path. Every terminal write carries the run token, for the same reason
   * extraction does: by the time a render finishes, the content it rendered may
   * already be two saves old, and writing its key would advertise a stale PDF
   * as the current one.
   */
  async runRender(resumeId: string, owner?: ResumeOwner): Promise<void> {
    const runId = randomUUID()
    const claimed = await this.db.db
      .update(seniorResumes)
      .set({
        pdfRenderStatus: 'RUNNING',
        // NULL until a SLOT IS HELD — see `markRenderStarted`. The claim is
        // still taken here, atomically, because that is what stops two workers
        // rendering the same row; but the clock the stuck-sweep reads must not
        // start while this render is merely waiting its turn.
        pdfRenderStartedAt: null,
        pdfRenderClaimedAt: new Date(),
        pdfRenderRunId: runId,
      })
      .where(and(eq(seniorResumes.id, resumeId), eq(seniorResumes.pdfRenderStatus, 'QUEUED')))
      .returning()
    const row = claimed[0]
    if (!row) return // someone else owns this render

    const input = this.renderInputFor(row, owner ?? (await this.ownerFor(row.userId)))
    const fingerprint = this.typst.fingerprint(input)

    let pdf: Buffer
    try {
      pdf = await this.typst.render(input, () => {
        // Fire-and-forget: advisory timestamp, and the render is already
        // underway by the time it lands. A failure here can only make the
        // sweep more conservative, never less.
        void this.markRenderStarted(resumeId, runId)
      })
    } catch (err: unknown) {
      const message =
        err instanceof ResumeRenderError ? err.message : encodeResumeMessage('RESUME_RENDER_FAILED')
      this.logger.warn(`Resume ${resumeId}: render failed — ${message}`)
      // Recorded so a repeated request for the SAME input reports the
      // failure instead of queuing a render that will fail identically — a
      // Typst error is a pure function of the input, so retrying it changes
      // nothing.
      await this.failRender(resumeId, runId, message, fingerprint)
      return
    }

    const key = `${renderedPdfPrefix(row.userId, row.id)}${fingerprint.slice(0, 16)}.pdf`
    try {
      await this.s3.upload(key, pdf, 'application/pdf', 'RESUME')
    } catch (err: unknown) {
      // bug-44: this used to sit OUTSIDE any try/catch, so a rejected upload
      // propagated out of `runRender` uncaught and the row stayed RUNNING —
      // exactly as it had just been claimed — until the stuck-render sweep
      // reclaimed it two minutes later. The document itself is fine, Typst
      // already produced it; the bytes simply never reached the bucket.
      //
      // Deliberately NOT retried here and NOT persisted anywhere for manual
      // recovery: a PutObject either lands whole or not at all, so there is
      // no partial object at `key` to finish or clean up, and the S3 client
      // already retries transient errors internally before rejecting — a
      // second attempt in-process would mostly repeat a failure that just
      // repeated itself. The in-memory `pdf` buffer is simply dropped.
      //
      // `pdfFingerprint`/`pdfS3Key` are deliberately left UNTOUCHED (unlike
      // the render-failure path above): a storage failure says nothing
      // about the INPUT the way a Typst error does, so the row keeps citing
      // its last successfully uploaded PDF, if any, rather than being
      // marked "this content is doomed". Recovery is the same motion as a
      // render failure — the next explicit save re-renders and re-uploads
      // from scratch.
      const message = RENDER_STORAGE_FAILED
      this.logger.warn(
        `Resume ${resumeId}: PDF upload failed — ${err instanceof Error ? err.message : 'unknown'}`,
      )
      await this.failRender(resumeId, runId, message)
      return
    }

    const written = await this.db.db
      .update(seniorResumes)
      .set({
        pdfS3Key: key,
        pdfFingerprint: fingerprint,
        pdfRenderStatus: 'READY',
        pdfRenderError: null,
        pdfRenderStartedAt: null,
        pdfRenderRunId: null,
      })
      .where(this.ownedByRenderRun(resumeId, runId))
      .returning({ id: seniorResumes.id })

    if (written.length === 0) {
      // Superseded mid-render. While the row exists the upload is not deleted here: a newer run of
      // the SAME input writes this very key and may land it at any moment, so a delete could erase
      // the live PDF; the orphan sweep (24 h grace, re-checked before each delete) takes it. A row
      // deleted mid-render has no newer run, and its delete has already listed its prefix.
      // Stryker disable next-line ObjectLiteral: the unit double holds one row, so dropping the id filter is unobservable there; the filter is the row's own primary key
      const current = await this.db.db.query.seniorResumes.findFirst({
        where: eq(seniorResumes.id, resumeId),
        // Stryker disable next-line ObjectLiteral,BooleanLiteral: only "row or no row" is read, so which columns are projected is unobservable
        columns: { id: true },
      })
      if (!current) {
        await this.s3.delete(key)
        return
      }
      this.logger.log(`Resume ${resumeId}: render superseded — leaving ${key} to the orphan sweep`)
      return
    }

    // Only now is the previous PDF genuinely unreferenced.
    if (row.pdfS3Key && row.pdfS3Key !== key) await this.s3.delete(row.pdfS3Key)
  }

  /**
   * Start the stuck-clock, at the moment work actually begins.
   *
   * Separate from the claim because the two answer different questions. The
   * claim asks "is this row mine to render" and must happen before anything
   * else. This asks "since when has the renderer been busy with it", and the
   * gap between them is queue time — up to `MAX_CONCURRENT_RENDERS` slots'
   * worth, unbounded in principle. Aging a render from the claim would let the
   * sweep restart healthy work that was simply waiting its turn, which is
   * strictly worse than not sweeping at all: it multiplies the queue it was
   * meant to clear.
   */
  private async markRenderStarted(resumeId: string, runId: string): Promise<void> {
    await this.db.db
      .update(seniorResumes)
      .set({ pdfRenderStartedAt: new Date() })
      .where(this.ownedByRenderRun(resumeId, runId))
  }

  private ownedByRenderRun(resumeId: string, runId: string) {
    return and(
      eq(seniorResumes.id, resumeId),
      eq(seniorResumes.pdfRenderStatus, 'RUNNING'),
      eq(seniorResumes.pdfRenderRunId, runId),
    )
  }

  /**
   * The one place `runRender` writes a terminal FAILURE — shared by BOTH
   * halves of the pipeline (Typst render, S3 upload) so a storage failure
   * cannot invent a second way of telling the user "this attempt did not
   * work" (bug-44 AC2). Scoped by `ownedByRenderRun`, same as the READY
   * write: a run superseded mid-flight must not stamp failure over a newer
   * attempt's state.
   *
   * `fingerprint` is optional and caller-decided: pass it when the failure is
   * a pure function of the render INPUT (Typst error — retrying changes
   * nothing, so recording it stops an identical request from re-queuing);
   * omit it when the failure says nothing about the input (a storage
   * hiccup), so the row keeps citing whatever it pointed at before this
   * attempt instead of being marked "this content is doomed".
   */
  private async failRender(
    resumeId: string,
    runId: string,
    message: string,
    fingerprint?: string,
  ): Promise<void> {
    await this.db.db
      .update(seniorResumes)
      .set({
        pdfRenderStatus: 'FAILED',
        pdfRenderError: message,
        pdfRenderStartedAt: null,
        pdfRenderRunId: null,
        // The key is cleared with it: the older PDF is not of this input, and a row citing it
        // beside the new fingerprint would serve it once the row leaves FAILED. The orphan sweep
        // removes the object.
        ...(fingerprint === undefined ? {} : { pdfFingerprint: fingerprint, pdfS3Key: null }),
      })
      .where(this.ownedByRenderRun(resumeId, runId))
  }

  /**
   * Renders abandoned mid-flight (the container died) — swept back to QUEUED.
   *
   * QUEUED rather than FAILED, unlike the extraction sweep: a render needs no
   * uploaded file and no paid model call to retry, so the honest recovery is to
   * simply do it again. Also re-drives rows left QUEUED with nobody working on
   * them. A render that never started ages from its claim; a row claimed before
   * claims had a time ages from `updated_at`.
   */
  async sweepStuckRenders(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - STUCK_RENDER_TIMEOUT_MS)
    const claimCutoff = new Date(now.getTime() - STUCK_RENDER_CLAIM_TIMEOUT_MS)
    const lastSign = sql`coalesce(${seniorResumes.pdfRenderClaimedAt}, ${seniorResumes.updatedAt})`
    const stuck = await this.db.db
      .update(seniorResumes)
      .set({ pdfRenderStatus: 'QUEUED', pdfRenderStartedAt: null, pdfRenderRunId: null })
      .where(
        and(
          eq(seniorResumes.pdfRenderStatus, 'RUNNING'),
          or(
            lt(seniorResumes.pdfRenderStartedAt, cutoff),
            and(isNull(seniorResumes.pdfRenderStartedAt), lt(lastSign, claimCutoff)),
          ),
        ),
      )
      .returning({ id: seniorResumes.id })

    const abandoned = await this.db.db
      .select({ id: seniorResumes.id, userId: seniorResumes.userId })
      .from(seniorResumes)
      .where(and(eq(seniorResumes.pdfRenderStatus, 'QUEUED'), lt(seniorResumes.updatedAt, cutoff)))
      .orderBy(asc(seniorResumes.updatedAt))
      .limit(20)

    for (const candidate of abandoned) {
      await this.runRender(candidate.id)
    }
    return stuck.length + abandoned.length
  }

  /**
   * Save the layout switches (§3) and rebuild the PDF.
   *
   * The switches are the ONLY typesetting a human may change. There is no
   * endpoint that writes `template_source`, and this method does not become
   * one: it takes a validated `ResumeLayoutOptions` and nothing else. Bumping
   * `version` is deliberate — the rendered artefact changed, and `version` is
   * what the tailoring task reads to notice a stale derivative.
   */
  async updateLayout(
    viewer: SessionUser,
    targetUserId: string,
    layout: ResumeLayoutOptions,
  ): Promise<SeniorResumeResponse> {
    const { target, scope, gate } = await this.assertAccess(viewer, targetUserId)
    const existing = await this.ensureRow(targetUserId, gate)
    const updated = await this.verification.setLayout(existing, layout, viewer.id, gate)
    return this.afterLookWrite(updated, target, viewer, scope)
  }

  /** PUT facts — RBAC here, the status rule in the verification service. */
  async saveFacts(
    viewer: SessionUser,
    targetUserId: string,
    facts: ResumeFacts,
  ): Promise<SeniorResumeResponse> {
    const { scope, gate } = await this.assertAccess(viewer, targetUserId)
    const existing = await this.ensureRow(targetUserId, gate)
    // Facts are not render input: the live PDF stays current.
    const saved = await this.verification.saveFacts(existing, facts, viewer.id, gate)
    return this.toResponse(saved, viewer, scope)
  }

  /** POST submit — queue the check run; the owner's name and Telegram feed the completeness check. */
  async submit(viewer: SessionUser, targetUserId: string): Promise<SeniorResumeResponse> {
    const { target, scope, gate } = await this.assertAccess(viewer, targetUserId)
    const existing = await this.ensureRow(targetUserId, gate)
    // The completeness check reads the name and Telegram the PDF prints (HR's header override).
    const { displayName, telegram } = resolveResumeHeader(target, existing.header)
    const submitted = await this.verification.submit(
      existing,
      displayName,
      viewer.id,
      telegram,
      gate,
    )
    return this.toResponse(submitted, viewer, scope)
  }

  /**
   * POST confirm — ADMIN/HR only (spec Q-C: a senior cannot verify their own resume). The
   * fingerprint of the promoted render input is taken here, where the render input is built (P11).
   */
  async confirm(
    viewer: SessionUser,
    targetUserId: string,
    input: ConfirmResumeInput,
  ): Promise<SeniorResumeResponse> {
    const { target, scope, gate } = await this.assertAccess(viewer, targetUserId, 'confirm')
    const existing = await this.existingRow(targetUserId)
    const promoted: SeniorResume = {
      ...existing,
      content: existing.stagedContent ?? existing.content,
      layout: existing.stagedLayout ?? existing.layout,
      templateName: existing.stagedTemplateName ?? existing.templateName,
    }
    const fingerprint = this.typst.fingerprint(this.renderInputFor(promoted, target))
    // The owner key is taken over the header the staged PDF prints (overrides applied) and the
    // profile values the run redacted.
    const owner = { ...resolveResumeHeader(target, existing.header), profile: target }
    const confirmed = await this.verification.confirm(
      existing,
      input,
      viewer.id,
      fingerprint,
      owner,
      gate,
    )
    return this.toResponse(confirmed, viewer, scope)
  }

  /** PUT staged — one staged text rewritten by a person, then a staged-edit run (write rule). */
  async editStagedField(
    viewer: SessionUser,
    targetUserId: string,
    input: EditStagedFieldInput,
  ): Promise<SeniorResumeResponse> {
    const { scope, gate } = await this.assertAccess(viewer, targetUserId)
    const existing = await this.existingRow(targetUserId)
    const edited = await this.verification.editStagedField(existing, input, viewer.id, gate)
    return this.toResponse(edited, viewer, scope)
  }

  /** POST staged/regenerate — an item run for one staged path (write rule). */
  async regenerateStagedField(
    viewer: SessionUser,
    targetUserId: string,
    input: RegenerateStagedFieldInput,
  ): Promise<SeniorResumeResponse> {
    const { scope, gate } = await this.assertAccess(viewer, targetUserId)
    const existing = await this.existingRow(targetUserId)
    const queued = await this.verification.regenerateStagedField(existing, input, gate)
    return this.toResponse(queued, viewer, scope)
  }

  /** PUT template — same status rule as a layout write. */
  async setTemplate(
    viewer: SessionUser,
    targetUserId: string,
    name: ResumeTemplateName,
  ): Promise<SeniorResumeResponse> {
    const { target, scope, gate } = await this.assertAccess(viewer, targetUserId)
    const existing = await this.ensureRow(targetUserId, gate)
    const updated = await this.verification.setTemplate(existing, name, viewer.id, gate)
    return this.afterLookWrite(updated, target, viewer, scope)
  }

  /**
   * PUT header — HR's overrides of the PDF header; a `null` field follows the profile. The header is
   * owner data, not resume text, so it is written like a profile edit: no version bump and no check
   * run, the live PDF re-renders by its fingerprint. 409 while a check runs (its staged PDF prints the
   * header it read); an AWAITING_CONFIRM result printed the old header, so it is discarded (DRAFT).
   */
  async updateHeader(
    viewer: SessionUser,
    targetUserId: string,
    header: ResumeHeaderOverrides,
  ): Promise<SeniorResumeResponse> {
    const { target, scope, gate } = await this.assertAccess(viewer, targetUserId)
    const existing = await this.ensureRow(targetUserId, gate)
    const awaiting = existing.verificationStatus === 'AWAITING_CONFIRM'
    const [updated] = await gatedWrite(this.db, gate, (conn) =>
      conn
        .update(seniorResumes)
        .set({
          header: ownHeaderOverrides(header, target),
          ...(awaiting ? draftReset() : {}),
          updatedByUserId: viewer.id,
          updatedAt: new Date(),
        })
        // The status CAS: `awaiting` chose the DRAFT reset, so a row that moved since is a miss.
        .where(lookWriteGuard(existing))
        .returning(),
    )
    if (!updated) return this.verification.resolveMiss(existing.id)
    if (awaiting) await this.verification.deleteStagedObject(existing.stagedPdfS3Key)
    await this.enqueueRender(updated.id, target)
    return this.toResponse(updated, viewer, scope)
  }

  /** A VERIFIED row kept its live look (a template run started): nothing to render. */
  private async afterLookWrite(
    updated: SeniorResume,
    target: ResumeOwner,
    viewer: SessionUser,
    scope: ManagerResumeScope | undefined,
  ): Promise<SeniorResumeResponse> {
    if (updated.verificationStatus !== 'VERIFIED') await this.enqueueRender(updated.id, target)
    return this.toResponse(updated, viewer, scope)
  }

  /**
   * The resume owner's name, email, phone and Telegram, all printed at the top of the PDF.
   * Empty when the owner row is gone: the skeleton then titles the PDF
   * `Resume` and prints no name (PDF content is English-only).
   */
  private async ownerFor(userId: string): Promise<ResumeOwner> {
    const user = await this.db.db.query.users.findFirst({
      where: (tbl, { eq: equals }) => equals(tbl.id, userId),
      columns: { displayName: true, email: true, phone: true, telegram: true },
    })
    return {
      displayName: user?.displayName ?? '',
      email: user?.email ?? '',
      phone: user?.phone ?? null,
      telegram: user?.telegram ?? null,
    }
  }

  // ==========================================================================
  // Row helpers
  // ==========================================================================

  private findRow(targetUserId: string): Promise<SeniorResume | undefined> {
    return this.db.db.query.seniorResumes.findFirst({
      where: (tbl, { eq: equals }) => equals(tbl.userId, targetUserId),
    })
  }

  /** A write that needs a staged result: no row means nothing to confirm or edit (404). */
  private async existingRow(targetUserId: string): Promise<SeniorResume> {
    const row = await this.findRow(targetUserId)
    if (!row) throw noResume()
    return row
  }

  /**
   * Get-or-create. `senior_resumes.user_id` is UNIQUE, so if two requests race
   * the loser's INSERT is skipped by `onConflictDoNothing` and it simply re-reads
   * the winner's row — no duplicate, no 500.
   */
  private async ensureRow(targetUserId: string, gate?: ResumeWriteGate): Promise<SeniorResume> {
    const existing = await this.findRow(targetUserId)
    if (existing) return existing

    const templateName = await this.verification.templateForNewResume(targetUserId)
    await gatedWrite(this.db, gate, (conn) =>
      conn
        .insert(seniorResumes)
        .values({ userId: targetUserId, content: EMPTY_RESUME_CONTENT, templateName })
        .onConflictDoNothing({ target: seniorResumes.userId }),
    )

    const created = await this.findRow(targetUserId)
    if (!created) throw apiError('RESUME_CREATE_FAILED', HttpStatus.NOT_FOUND)
    return created
  }

  private async toResponse(
    row: SeniorResume,
    viewer: SessionUser,
    scope: ManagerResumeScope | undefined,
  ): Promise<SeniorResumeResponse> {
    const editor = row.updatedByUserId
      ? await this.db.db.query.users.findFirst({
          where: (tbl, { eq: equals }) => equals(tbl.id, row.updatedByUserId as string),
          columns: { displayName: true },
        })
      : undefined

    const layout = safeResumeLayout(row.layout)
    const owner = await this.ownerFor(row.userId)

    return {
      resume: {
        id: row.id,
        userId: row.userId,
        content: safeResumeContent(row.content, this.logger),
        status: row.status,
        errorCode: (row.errorCode as SeniorResumeDto['errorCode']) ?? null,
        errorMessage: row.errorMessage,
        quotaResetsAt: row.quotaResetsAt?.toISOString() ?? null,
        sourceFileName: row.sourceFileName,
        sourceFileSizeBytes: row.sourceFileSizeBytes,
        hasSourceFile: Boolean(row.sourceS3Key),
        version: row.version,
        updatedByUserId: row.updatedByUserId,
        updatedByName: editor?.displayName ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),

        layout,
        // A LABEL. `template_source` is never serialised: the template is code,
        // it stays server-side, and keeping it out of the DTO is what makes
        // "the template is not part of the data" true rather than intended.
        templateName: resolveTemplateName(row.templateName),
        hasCustomTemplate: row.templateSource !== null,

        renderStatus: row.pdfRenderStatus,
        renderError: row.pdfRenderError,
        // Freshness is a COMPARISON of fingerprints, not a status check: a
        // READY render of yesterday's content is not an up-to-date PDF.
        // The name is the resume OWNER's — it is printed at the top of the
        // document, so it is part of the render input like any other field.
        pdfUpToDate:
          Boolean(row.pdfS3Key) &&
          row.pdfFingerprint === this.typst.fingerprint(this.renderInputFor(row, owner)),
        ...(await this.verification.toDtoFields(row)),
        header: parseResumeHeader(row.header),
        headerDefaults: owner,
      },
      // Server-computed, never echoed from the client.
      ...resumeRights(viewer, row.userId, scope),
    }
  }

  private emptyResponse(
    viewer: SessionUser,
    targetUserId: string,
    scope: ManagerResumeScope | undefined,
  ): SeniorResumeResponse {
    return { resume: null, ...resumeRights(viewer, targetUserId, scope) }
  }
}
