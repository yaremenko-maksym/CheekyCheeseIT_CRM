import { HttpStatus } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { and, eq, ne, notExists } from 'drizzle-orm'
import { QueryBuilder } from 'drizzle-orm/pg-core'
import { apiError } from '../common/api-error'
import { documents, projects } from '../database/schema'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'

type LogoActor = Pick<SessionUser, 'id' | 'role'>

/**
 * The one rule for a file that becomes the logo of a project, used before the transaction and in it.
 * A file bound to a project fits that project only; on creation `projectId` is null and no bound file
 * fits. A file of no project is a draft of the person who uploaded it: only they and an ADMIN may use
 * it. For anyone else a draft, an archived file and any file that is not a logo do not exist: that
 * answer comes first, so a refusal does not tell what the file of another person is.
 */
function assertUsableLogo(
  row: typeof documents.$inferSelect | undefined,
  projectId: string | null,
  actor: LogoActor,
): void {
  const hidden =
    row !== undefined &&
    actor.role !== 'ADMIN' &&
    row.uploadedBy !== actor.id &&
    (row.projectId === null || row.category !== 'LOGO' || row.deletedAt !== null)
  if (!row || hidden) throw apiError('LOGO_DOCUMENT_NOT_FOUND', HttpStatus.BAD_REQUEST)
  if (row.category !== 'LOGO') {
    throw apiError('LOGO_DOCUMENT_WRONG_CATEGORY', HttpStatus.BAD_REQUEST)
  }
  if (row.deletedAt !== null) {
    throw apiError('LOGO_DOCUMENT_DELETED', HttpStatus.BAD_REQUEST)
  }
  if (row.projectId !== null && row.projectId !== projectId) {
    throw apiError('LOGO_DOCUMENT_WRONG_PROJECT', HttpStatus.BAD_REQUEST)
  }
}

/** The check before the write. Null clears the logo, undefined leaves it: both have no file to check. */
export async function assertLogoDocument(
  db: DatabaseService['db'],
  documentId: string | null | undefined,
  projectId: string | null,
  actor: LogoActor,
): Promise<void> {
  if (documentId === undefined || documentId === null) return
  const row = await db.query.documents.findFirst({
    where: eq(documents.id, documentId),
  })
  assertUsableLogo(row, projectId, actor)
}

/**
 * Backlog 570, 585: gives an uploaded logo to the project that shows it. Runs in the transaction that
 * inserts the project or changes its logo, and checks the file again under its row lock: one of two
 * concurrent writes takes the file, the other is refused and rolls back, and so is a write that waited
 * for a delete of the file. A logo from before this binding may have no project id and still be in
 * use, so one that another project shows is refused as well.
 */
export async function bindLogoDocument(
  tx: Pick<DrizzleTx, 'select' | 'update'>,
  documentId: string | null | undefined,
  projectId: string,
  actor: LogoActor,
): Promise<void> {
  if (documentId === undefined || documentId === null) return
  // The lock that the UPDATE below takes: of two writes that want one file, the second waits here and
  // checks what the first left. `projects.logo_document_id` has no foreign key, so it locks nothing.
  const [row] = await tx
    .select()
    .from(documents)
    .where(eq(documents.id, documentId))
    .for('no key update')
  assertUsableLogo(row, projectId, actor)
  const usedByAnother = new QueryBuilder()
    .select()
    .from(projects)
    .where(and(eq(projects.logoDocumentId, documentId), ne(projects.id, projectId)))
  const bound = await tx
    .update(documents)
    .set({ projectId })
    .where(and(eq(documents.id, documentId), notExists(usedByAnother)))
    .returning()
  if (bound.length === 0) throw apiError('LOGO_DOCUMENT_WRONG_PROJECT', HttpStatus.BAD_REQUEST)
}

/** The file is about to be deleted for good: see `clearShownFile` for the order of the locks. */
export async function clearLogoDocument(
  tx: Pick<DrizzleTx, 'update'>,
  documentId: string,
): Promise<void> {
  await tx
    .update(projects)
    .set({ logoDocumentId: null, updatedAt: new Date() })
    .where(eq(projects.logoDocumentId, documentId))
}

/** Reads without a lock: the caller holds the lock of the document, which every new logo needs. */
export async function isShownAsLogo(
  tx: Pick<DrizzleTx, 'select'>,
  documentId: string,
): Promise<boolean> {
  const [project] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.logoDocumentId, documentId))
    .limit(1)
  return project !== undefined
}
