import { HttpStatus } from '@nestjs/common'
import { and, eq, isNull, ne, notExists, or } from 'drizzle-orm'
import { QueryBuilder } from 'drizzle-orm/pg-core'
import { apiError } from '../common/api-error'
import { documents, projects } from '../database/schema'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'

/**
 * Validate that the supplied `logoDocumentId` references a document with
 * `category = 'LOGO'`. A document bound to a project fits that project only; on creation `projectId`
 * is null and no bound document fits. Throws via `apiError(...)` with `HttpStatus.BAD_REQUEST`.
 * Null is treated as a clear-logo operation and short-circuits.
 */
export async function assertLogoDocument(
  db: DatabaseService['db'],
  documentId: string | null | undefined,
  projectId: string | null,
): Promise<void> {
  if (documentId === undefined || documentId === null) return
  const row = await db.query.documents.findFirst({
    where: eq(documents.id, documentId),
  })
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
}

/**
 * Backlog 570, 585: gives an uploaded logo to the project that shows it. Runs in the transaction that
 * inserts the project or changes its logo; the `project_id` predicate lets one of two concurrent
 * writes take the file, the other is refused and rolls back. A logo from before this binding may have
 * no project id and still be in use, so one that another project shows is refused as well.
 */
export async function bindLogoDocument(
  tx: Pick<DrizzleTx, 'update'>,
  documentId: string | null | undefined,
  projectId: string,
): Promise<void> {
  if (documentId === undefined || documentId === null) return
  const usedByAnother = new QueryBuilder()
    .select()
    .from(projects)
    .where(and(eq(projects.logoDocumentId, documentId), ne(projects.id, projectId)))
  const bound = await tx
    .update(documents)
    .set({ projectId })
    .where(
      and(
        eq(documents.id, documentId),
        or(isNull(documents.projectId), eq(documents.projectId, projectId)),
        notExists(usedByAnother),
      ),
    )
    .returning()
  if (bound.length === 0) throw apiError('LOGO_DOCUMENT_WRONG_PROJECT', HttpStatus.BAD_REQUEST)
}
