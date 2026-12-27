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
 * it, for anyone else it does not exist.
 */
function assertUsableLogo(
  row: typeof documents.$inferSelect | undefined,
  projectId: string | null,
  actor: LogoActor,
): void {
  if (!row) throw apiError('LOGO_DOCUMENT_NOT_FOUND', HttpStatus.BAD_REQUEST)
  if (row.category !== 'LOGO') {
    throw apiError('LOGO_DOCUMENT_WRONG_CATEGORY', HttpStatus.BAD_REQUEST)
  }
  if (row.deletedAt !== null) {
    throw apiError('LOGO_DOCUMENT_DELETED', HttpStatus.BAD_REQUEST)
  }
  if (row.projectId !== null && row.projectId !== projectId) {
    throw apiError('LOGO_DOCUMENT_WRONG_PROJECT', HttpStatus.BAD_REQUEST)
  }
  if (row.projectId === null && actor.role !== 'ADMIN' && row.uploadedBy !== actor.id) {
    throw apiError('LOGO_DOCUMENT_NOT_FOUND', HttpStatus.BAD_REQUEST)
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
  // NO KEY: the project written before holds KEY SHARE on the file (its foreign key), and so may a
  // concurrent project; with FOR UPDATE the two would wait for each other.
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
