/**
 * DocumentsController — HTTP surface for PHASE 6 documents.
 *
 * Upload uses Fastify's native multipart support (@fastify/multipart is
 * registered globally in main.ts with the 10 MB cap). The controller pulls
 * exactly one file field + arbitrary metadata fields, defers all business
 * logic to DocumentsService.
 *
 * Endpoints (all prefixed `/api/documents` by the global prefix):
 *   POST   /                upload (multipart)
 *   GET    /                list (RBAC-filtered)
 *   GET    /:id/download    presigned URL { url, expiresAt }
 *   DELETE /:id             soft delete (owner or ADMIN)
 *   POST   /:id/restore     restore from trash (ADMIN)
 *   DELETE /:id/hard        hard delete (ADMIN, requires prior soft delete)
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import {
  DOCUMENT_MAX_BYTES,
  createDocumentMetadataSchema,
  documentListFiltersSchema,
  reconcileOrphansOptionsSchema,
  reconcileReportSchema,
  type CreateDocumentMetadata,
  type SessionUser,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { CurrentUser } from '../auth/current-user.decorator'
import { Roles } from '../common/decorators/roles.decorator'
import { RolesGuard } from '../common/guards/roles.guard'
import { DocumentsService } from './documents.service'
import { DocumentsReconciliationService } from './documents-reconciliation.service'

/** Minimal shape of a multipart field as returned by @fastify/multipart. */
interface MultipartField {
  type: 'field' | 'file'
  fieldname: string
  value?: unknown
  toBuffer?: () => Promise<Buffer>
  /** The file part's stream; a skipped file must be drained or `req.parts()` never moves on. */
  file?: { resume: () => unknown }
  mimetype?: string
  filename?: string
}

// Auth enforced by global JwtAuthGuard (see AppModule APP_GUARD).
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly documentsService: DocumentsService,
    private readonly reconciliationService: DocumentsReconciliationService,
  ) {}

  // ---------------------------------------------------------------------------
  // POST /api/documents — upload (multipart)
  // ---------------------------------------------------------------------------

  @Post()
  async upload(@Req() req: FastifyRequest, @CurrentUser() user: SessionUser) {
    if (!req.isMultipart()) {
      throw apiError('DOCUMENT_MULTIPART_REQUIRED', HttpStatus.BAD_REQUEST)
    }

    // Drain the multipart stream into in-memory parts. With @fastify/multipart
    // configured to attach fields to the body (attachFieldsToBody: 'keyValues'
    // mode), we can iterate via req.parts() and collect both file + fields.
    let file: { buffer: Buffer; mimetype: string; originalname: string } | null = null
    const fields: Record<string, string> = {}

    // Backlog 450: the route owns its size limit (the global one in main.ts is only a fallback), and
    // the plugin's uncoded 413 becomes the documents area's own. Iterator and toBuffer both reject with it.
    try {
      for await (const part of req.parts({
        limits: { fileSize: DOCUMENT_MAX_BYTES },
      }) as AsyncIterable<MultipartField>) {
        if (part.type === 'file' && part.fieldname === 'file') {
          // Only one file per upload — first one wins.
          if (file) {
            part.file?.resume()
            continue
          }
          const buffer = await (part.toBuffer
            ? part.toBuffer()
            : Promise.reject(new Error('Multipart file has no toBuffer()')))
          file = {
            buffer,
            mimetype: part.mimetype ?? 'application/octet-stream',
            originalname: part.filename ?? 'upload',
          }
        } else if (part.type === 'file') {
          part.file?.resume() // a file under another fieldname is skipped, so drain it
        } else {
          // value is unknown — coerce to string for our Zod schema.
          if (typeof part.value === 'string') {
            fields[part.fieldname] = part.value
          }
        }
      }
    } catch (err) {
      throw uploadLimitError(err)
    }

    if (!file) {
      throw apiError('DOCUMENT_FILE_FIELD_MISSING', HttpStatus.BAD_REQUEST)
    }

    const meta: CreateDocumentMetadata = createDocumentMetadataSchema.parse({
      category: fields['category'],
      projectId: fields['projectId'] || undefined,
      ownerId: fields['ownerId'] || undefined,
      name: fields['name'] || undefined,
      transactionId: fields['transactionId'] || undefined,
    })

    return this.documentsService.upload(user, file, meta)
  }

  // ---------------------------------------------------------------------------
  // GET /api/documents — list
  // ---------------------------------------------------------------------------

  @Get()
  list(@Query() query: Record<string, string>, @CurrentUser() user: SessionUser) {
    // Coerce includeDeleted from string → boolean before zod parse.
    const filters = documentListFiltersSchema.parse({
      category: query['category'] || undefined,
      ownerId: query['ownerId'] || undefined,
      projectId: query['projectId'] || undefined,
      includeDeleted: query['includeDeleted'] === 'true',
    })
    return this.documentsService.list(user, filters)
  }

  // ---------------------------------------------------------------------------
  // GET /api/documents/:id/download — presigned URL
  // ---------------------------------------------------------------------------

  @Get(':id/download')
  download(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.documentsService.getDownloadUrl(user, id)
  }

  // ---------------------------------------------------------------------------
  // GET /api/documents/:id/preview — inline presigned URL for PDF viewers
  // ---------------------------------------------------------------------------

  /**
   * Returns a presigned URL with `Content-Disposition: inline` so that the
   * browser renders the document inside an <iframe> rather than offering a
   * Save dialog. Intended for in-app PDF preview panels (e.g. invoice detail
   * dialog). Auth is the same as /download — only the owner or an authorised
   * viewer can obtain the URL.
   */
  @Get(':id/preview')
  preview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.documentsService.getPreviewUrl(user, id)
  }

  // ---------------------------------------------------------------------------
  // GET /api/documents/:id/thumbnail — presigned thumbnail URL (or 204)
  // ---------------------------------------------------------------------------

  /**
   * Returns the presigned URL for the document's 256x256 JPEG thumbnail.
   * 200 with `{ url, expiresAt }` when a thumbnail exists; 204 (No Content)
   * when the document has no thumbnail (PDFs, legacy rows). The UI falls
   * back to a category icon on the 204 response.
   */
  @Get(':id/thumbnail')
  async thumbnail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    const result = await this.documentsService.getThumbnailUrl(user, id)
    if (!result) {
      // Returning null short-circuits to a JSON null body which the frontend
      // treats as "no thumbnail" — simpler than a 204 + status check on the
      // fetch side.
      return null
    }
    return result
  }

  // ---------------------------------------------------------------------------
  // DELETE /api/documents/:id — soft delete
  // ---------------------------------------------------------------------------

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async softDelete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
  ): Promise<void> {
    await this.documentsService.softDelete(user, id)
  }

  // ---------------------------------------------------------------------------
  // POST /api/documents/:id/restore — restore from trash (ADMIN)
  // ---------------------------------------------------------------------------

  @Post(':id/restore')
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  restore(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: SessionUser) {
    return this.documentsService.restore(user, id)
  }

  // ---------------------------------------------------------------------------
  // DELETE /api/documents/:id/hard — hard delete (ADMIN, after soft delete)
  // ---------------------------------------------------------------------------

  @Delete(':id/hard')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  async hardDelete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
  ): Promise<void> {
    await this.documentsService.hardDelete(user, id)
  }

  // ---------------------------------------------------------------------------
  // POST /api/documents/reconcile-orphans — S3 orphan reconciliation (ADMIN)
  //
  // Finds S3 objects with no matching `documents` row and optionally deletes
  // them. Safe defaults: dryRun=true, graceHours=48.
  //
  // Security: ADMIN-only. The destructive path (dryRun=false) is gated by an
  // explicit caller choice — no cron / auto-run is configured in this PR.
  // ---------------------------------------------------------------------------

  @Post('reconcile-orphans')
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  async reconcileOrphans(@Body() body: unknown) {
    const opts = reconcileOrphansOptionsSchema.parse(body ?? {})
    const report = await this.reconciliationService.reconcileOrphans(opts)
    // Serialize Date fields to ISO strings before schema validation —
    // the service works with Date objects internally, but the HTTP response
    // (and reconcileReportSchema) uses z.string().datetime() for JSON wire format.
    const serialized = {
      ...report,
      orphans: report.orphans.map((o) => ({
        ...o,
        lastModified: o.lastModified.toISOString(),
      })),
    }
    return reconcileReportSchema.parse(serialized)
  }
}

/**
 * The multipart plugin's limit errors are 413s with no code: `FST_REQ_FILE_TOO_LARGE` past the per-route
 * `fileSize`, `FST_FILES_LIMIT` / `FST_PARTS_LIMIT` for a second file or too many parts. Any other error goes on as it is.
 */
function uploadLimitError(err: unknown): unknown {
  const code = (err as { code?: unknown } | null)?.code
  if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT') {
    return apiError('DOCUMENT_UPLOAD_TOO_MANY_PARTS', HttpStatus.PAYLOAD_TOO_LARGE)
  }
  if (code !== 'FST_REQ_FILE_TOO_LARGE') return err
  return apiError('DOCUMENT_TOO_LARGE', HttpStatus.PAYLOAD_TOO_LARGE, {
    maxMb: Math.floor(DOCUMENT_MAX_BYTES / 1024 / 1024),
  })
}
