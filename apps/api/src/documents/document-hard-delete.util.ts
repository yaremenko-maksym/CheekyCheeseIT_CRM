/**
 * Hard-delete execution for DocumentsService (L9 leaf extraction, behavior-preserving
 * MOVE). Free functions over explicit arguments — no DI edge. Bodies are verbatim from
 * DocumentsService; they encode PERMANENT-deletion ordering: S3 objects first (thumbnail,
 * then main), DB row last. The RBAC / soft-delete gates (`hardDelete` role + deletedAt
 * checks) stay on the facade and run BEFORE any of these.
 */
import { HttpStatus, type Logger } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { documents } from '../database/schema'
import { apiError } from '../common/api-error'
import { keyWithoutName, type S3Service } from './s3.service'

type HardDeletableDoc = Pick<typeof documents.$inferSelect, 'id' | 's3Key' | 'thumbnailS3Key'>

/** The longest wait for one stored file: `hardDelete` holds a row lock and a connection meanwhile. */
const HARD_DELETE_STORAGE_TIMEOUT_MS = 3_000

/**
 * Permanently remove S3 object(s) and the DB row for an already-resolved document.
 *
 * Order chosen for safety:
 *  1. S3 delete first (a missing key is not an error). The thumbnail first if present (NULL when
 *     no thumb exists, e.g. PDFs), then the main object. A failure or a timeout ends in 503
 *     and the row stays, so the delete can be repeated; while the thumbnail cannot be removed,
 *     the file itself is still there and the document can be restored.
 *  2. DB row delete second. A crash between the two leaves a row without its file: the download
 *     is broken, but the row still names the keys and a repeated delete finishes the job. The
 *     other order would leave a file that nothing points at. FK cascades (ON DELETE SET NULL)
 *     happen on the row delete.
 */
export async function executeHardDelete(
  db: { db: Pick<DatabaseService['db'], 'delete'> },
  s3: S3Service,
  logger: Logger,
  doc: HardDeletableDoc,
): Promise<void> {
  const bounded = { timeoutMs: HARD_DELETE_STORAGE_TIMEOUT_MS }
  try {
    if (doc.thumbnailS3Key) await s3.deleteOrThrow(doc.thumbnailS3Key, bounded)
    await s3.deleteOrThrow(doc.s3Key, bounded)
  } catch (err) {
    logger.error(`Document ${doc.id}: storage delete failed, row kept: ${(err as Error).message}`)
    throw apiError('DOCUMENT_DELETE_STORAGE_FAILED', HttpStatus.SERVICE_UNAVAILABLE)
  }
  await db.db.delete(documents).where(eq(documents.id, doc.id))
}

/**
 * Internal hard-delete bypass — NO RBAC, trusted server code only (e.g. TransactionsService
 * replacing a SENIOR_INCOME receipt). Does NOT require the document to be soft-deleted.
 * Throws DOCUMENT_NOT_FOUND (404) when the row does not exist.
 */
export async function hardDeleteById(
  db: DatabaseService,
  s3: S3Service,
  logger: Logger,
  docId: string,
): Promise<void> {
  const doc = await db.db.query.documents.findFirst({
    where: eq(documents.id, docId),
  })
  if (!doc) throw apiError('DOCUMENT_NOT_FOUND', HttpStatus.NOT_FOUND)
  await executeHardDelete(db, s3, logger, doc)
}

/**
 * Best-effort S3-only cleanup (post-commit, DB row already deleted inside a transaction).
 * Errors are swallowed + warned — a dangling S3 object costs pennies; rolling back the DB
 * for an S3 hiccup would be worse. Main key and thumbnail key are attempted independently.
 */
export async function deleteS3Keys(
  s3: S3Service,
  logger: Logger,
  mainKey: string,
  thumbKey: string | null | undefined,
): Promise<void> {
  try {
    await s3.delete(mainKey)
  } catch (err) {
    logger.warn(
      `deleteS3Keys: failed to delete main key="${keyWithoutName(mainKey)}": ${(err as Error).message}`,
    )
  }
  if (thumbKey) {
    try {
      await s3.delete(thumbKey)
    } catch (err) {
      logger.warn(
        `deleteS3Keys: failed to delete thumb key="${keyWithoutName(thumbKey)}": ${(err as Error).message}`,
      )
    }
  }
}
