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
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import {
  EMPTY_RESUME_CONTENT,
  RESUME_SOURCE_MAX_BYTES,
  parseResumeHeader,
  resolveResumeHeader,
  resumeContentSchema,
  type ConfirmResumeInput,
  type EditStagedFieldInput,
  type RegenerateStagedFieldInput,
  type ResumeContent,
  type ResumeFacts,
  type ResumeHeaderOverrides,
  type ResumeLayoutOptions,
  type ResumeTemplateName,
  type SeniorResumeDto,
  type SeniorResumeResponse,
  type SessionUser,
} from '@crm/shared'
import { DatabaseService } from '../database/database.service'
import { findPgError } from '../database/pg-errors'
import { seniorResumes, type SeniorResume, type User } from '../database/schema'
import { S3Service, presignTtlForCategory } from '../documents/s3.service'
import { isS3NoSuchKey } from '../documents/s3-not-found.util'
import { markSeniorResumeDirty } from '../job-sourcing/dirty-producers'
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
import { ResumeTypstService, resolveTemplateName } from './resume-typst.service'
import { ResumeTextExtractionService } from './resume-text-extraction.service'
import { detectResumeSourceMime } from './resume-source.util'
import { safeResumeContent, safeResumeLayout, sanitizeFileName } from './resume-sanitize'
import { ownHeaderOverrides } from './resume-header-extraction'
import { ResumeErasure, noResume, sourceKeyIs } from './resume-erase'
import { ResumeExtractionRuns } from './resume-extraction-run'
import { ResumeRenderRuns, type ResumeOwner } from './resume-render-run'

export { BASE_ERASE_TIMEOUT_MS } from './resume-erase'
export { STUCK_EXTRACTION_TIMEOUT_MS } from './resume-extraction-run'
export { STUCK_RENDER_CLAIM_TIMEOUT_MS, STUCK_RENDER_TIMEOUT_MS } from './resume-render-run'

/** What `assertAccess` hands a request (CR-M-1): the target, the MANAGER scope, the write gate. */
type ResumeAccess = {
  target: User
  scope?: ManagerResumeScope | undefined
  gate?: ResumeWriteGate | undefined
}

/** A source object younger than this may belong to an upload that has not written its row yet. */
const SOURCE_CLEANUP_GRACE_MS = 10 * 60 * 1000

/** The 403 of every denied resume request. */
export const noAccess = () => apiError('RESUME_NO_ACCESS', HttpStatus.FORBIDDEN)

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
  private readonly renders: ResumeRenderRuns
  private readonly extractions: ResumeExtractionRuns
  private readonly erasure: ResumeErasure

  constructor(
    private readonly db: DatabaseService,
    private readonly s3: S3Service,
    ai: ResumeAiService,
    private readonly extraction: ResumeTextExtractionService,
    private readonly typst: ResumeTypstService,
    private readonly verification: ResumeVerificationService,
  ) {
    this.renders = new ResumeRenderRuns(db, s3, typst, this.logger)
    this.erasure = new ResumeErasure(db, s3, (userId) => this.findRow(userId), this.logger)
    this.extractions = new ResumeExtractionRuns(
      db,
      s3,
      ai,
      extraction,
      verification,
      (userId) => this.ownerFor(userId),
      this.logger,
    )
  }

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

    return this.renders.renderedPdf(row, target)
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
      // Only the gate or a statement the database rolled back proves that no row names the object.
      // After anything else (a lost connection, FATAL) the write may have landed or may still land,
      // so the object stays: at worst an orphan for the daily sweep.
      if (error instanceof HttpException || findPgError(error)?.['severity'] === 'ERROR')
        await dropUpload()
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
    this.extractions.startExtraction(row.id, queueEntry, () =>
      this.extraction.extract(file.buffer, detected),
    )

    // Replacing the source must not leave the previous object orphaned in R2. The new source is
    // already committed: a failed delete leaves an orphan to log, never a 500 for a stored upload.
    if (previousKey) {
      try {
        await this.s3.delete(previousKey)
      } catch {
        this.logger.warn(`Superseded resume source not deleted: ${previousKey}`)
      }
      // A source whose delete failed, now or at an earlier replacement, goes too (backlog 459).
      await this.erasure.deleteUnder(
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

    this.extractions.startExtraction(row.id, queueEntry, () => Promise.resolve(text))
    return this.toResponse(queued, viewer, scope)
  }

  /**
   * Erase the resume: the row AND the stored files, see `ResumeErasure.erase`.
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
    await this.erasure.erase(viewer, targetUserId)
    return this.emptyResponse(viewer, targetUserId, scope)
  }

  // ==========================================================================
  // Extraction pipeline, see `resume-extraction-run.ts`
  // ==========================================================================

  /** Public so a test can drive one extraction to its end. */
  runExtraction(
    resumeId: string,
    queueEntry: string | null,
    loadText: () => Promise<string>,
  ): Promise<void> {
    return this.extractions.runExtraction(resumeId, queueEntry, loadText)
  }

  /** Cron. Returns the number of runs that were ended as stalled. */
  sweepStuckExtractions(now: Date = new Date()): Promise<number> {
    return this.extractions.sweepStuckExtractions(now)
  }

  /** Cron. Returns the number of queued rows that were taken or ended. */
  requeueAbandoned(now: Date = new Date()): Promise<number> {
    return this.extractions.requeueAbandoned(now)
  }

  // ==========================================================================
  // Render pipeline (template + data -> PDF), see `resume-render-run.ts`
  // ==========================================================================

  private enqueueRender(resumeId: string, owner?: ResumeOwner): Promise<void> {
    return this.renders.enqueueRender(resumeId, owner)
  }

  /** Public so a test can drive one render to its end. */
  runRender(resumeId: string, owner?: ResumeOwner): Promise<void> {
    return this.renders.runRender(resumeId, owner)
  }

  /** Cron. Returns the number of renders restarted. */
  sweepStuckRenders(now: Date = new Date()): Promise<number> {
    return this.renders.sweepStuckRenders(now)
  }

  private ownerFor(userId: string): Promise<ResumeOwner> {
    return this.renders.ownerFor(userId)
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
    const fingerprint = this.typst.fingerprint(this.renders.renderInputFor(promoted, target))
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
          row.pdfFingerprint === this.typst.fingerprint(this.renders.renderInputFor(row, owner)),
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
