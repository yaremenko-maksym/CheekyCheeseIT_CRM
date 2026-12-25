/**
 * The render half of a senior resume: template + data -> PDF, out of the request path.
 * `SeniorResumesService` owns one instance and keeps the access checks.
 */
import type { Logger } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { encodeResumeMessage, resolveResumeHeader } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { seniorResumes, type SeniorResume, type User } from '../database/schema'
import type { S3Service } from '../documents/s3.service'
import { isS3NoSuchKey } from '../documents/s3-not-found.util'
import {
  headerContacts,
  ResumeRenderError,
  type ResumeTypstService,
  resolveTemplateName,
  type ResumeRenderInput,
} from './resume-typst.service'
import { safeResumeContent, safeResumeLayout } from './resume-sanitize'

/** Whose resume it is — both fields are printed at the top of the PDF. */
export type ResumeOwner = Pick<User, 'displayName' | 'email' | 'phone' | 'telegram'>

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
export const renderedPdfPrefix = (userId: string, resumeId: string): string =>
  `senior-resumes/${userId}/pdf/${resumeId}-`

/** The stored `pdf_render_error` of a failed upload: says nothing about the render input. */
const RENDER_STORAGE_FAILED = encodeResumeMessage('RESUME_RENDER_STORAGE_FAILED')

export class ResumeRenderRuns {
  constructor(
    private readonly db: DatabaseService,
    private readonly s3: S3Service,
    private readonly typst: ResumeTypstService,
    private readonly logger: Logger,
  ) {}

  /**
   * Everything the template is allowed to see, assembled in one place.
   *
   * ONE function builds this, and both the freshness check and the render call
   * it. If the read path and the write path assembled the input separately they
   * would eventually disagree about some field, and the fingerprint would stop
   * meaning "these bytes are current" without anything failing loudly.
   */
  renderInputFor(row: SeniorResume, profile: ResumeOwner): ResumeRenderInput {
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
  async enqueueRender(resumeId: string, owner?: ResumeOwner): Promise<void> {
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
   * The resume owner's name, email, phone and Telegram, all printed at the top of the PDF.
   * Empty when the owner row is gone: the skeleton then titles the PDF
   * `Resume` and prints no name (PDF content is English-only).
   */
  async ownerFor(userId: string): Promise<ResumeOwner> {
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

  /** The live PDF of `row`, or why it is not ready; a stale one is queued for a render. */
  async renderedPdf(
    row: SeniorResume,
    target: ResumeOwner,
  ): Promise<
    | { ready: true; pdfBuffer: Buffer; displayName: string }
    | { ready: false; status: 'QUEUED' | 'RUNNING' | 'FAILED'; message: string | null }
  > {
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

    // A queued render, or one running and inside its sweep limit, is left alone:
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

  /**
   * RUNNING and inside the limit `sweepStuckRenders` uses for that state: a started render has
   * STUCK_RENDER_TIMEOUT_MS, one still waiting for a slot has STUCK_RENDER_CLAIM_TIMEOUT_MS.
   */
  private renderIsFresh(row: SeniorResume): boolean {
    if (row.pdfRenderStatus !== 'RUNNING') return false
    const [since, limit] = row.pdfRenderStartedAt
      ? [row.pdfRenderStartedAt, STUCK_RENDER_TIMEOUT_MS]
      : [row.pdfRenderClaimedAt ?? row.updatedAt, STUCK_RENDER_CLAIM_TIMEOUT_MS]
    return since.getTime() >= Date.now() - limit
  }
}
