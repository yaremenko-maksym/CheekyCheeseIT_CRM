/**
 * The stored row as the client sees it: ISO dates, no server-only column, the PDF freshness.
 */
import type { Logger } from '@nestjs/common'
import { parseResumeHeader, type SeniorResumeDto } from '@crm/shared'
import type { SeniorResume } from '../database/schema'
import type { ResumeOwner } from './resume-render-run'
import { safeResumeContent, safeResumeLayout } from './resume-sanitize'
import { resolveTemplateName } from './resume-typst.service'
import type { VerificationDtoFields } from './verification/resume-verification.service'

export function resumeDto(
  row: SeniorResume,
  owner: ResumeOwner,
  updatedByName: string | null,
  pdfUpToDate: boolean,
  verification: VerificationDtoFields,
  logger: Pick<Logger, 'warn'>,
): SeniorResumeDto {
  return {
    id: row.id,
    userId: row.userId,
    content: safeResumeContent(row.content, logger),
    status: row.status,
    errorCode: (row.errorCode as SeniorResumeDto['errorCode']) ?? null,
    errorMessage: row.errorMessage,
    quotaResetsAt: row.quotaResetsAt?.toISOString() ?? null,
    sourceFileName: row.sourceFileName,
    sourceFileSizeBytes: row.sourceFileSizeBytes,
    hasSourceFile: Boolean(row.sourceS3Key),
    version: row.version,
    updatedByUserId: row.updatedByUserId,
    updatedByName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),

    layout: safeResumeLayout(row.layout),
    // A LABEL. `template_source` is never serialised: the template is code,
    // it stays server-side, and keeping it out of the DTO is what makes
    // "the template is not part of the data" true rather than intended.
    templateName: resolveTemplateName(row.templateName),
    hasCustomTemplate: row.templateSource !== null,

    renderStatus: row.pdfRenderStatus,
    renderError: row.pdfRenderError,
    pdfUpToDate,
    ...verification,
    header: parseResumeHeader(row.header),
    headerDefaults: owner,
  }
}
