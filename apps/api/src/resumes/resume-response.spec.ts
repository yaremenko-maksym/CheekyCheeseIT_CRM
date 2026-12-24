/**
 * `resumeDto`: every field of the stored row that the client gets, and only those.
 */
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_RESUME_LAYOUT, EMPTY_RESUME_CONTENT, EMPTY_RESUME_HEADER } from '@crm/shared'
import type { SeniorResume } from '../database/schema'
import { resumeDto } from './resume-response'
import type { VerificationDtoFields } from './verification/resume-verification.service'

const OWNER = {
  displayName: 'Jane Doe',
  email: 'jane@example.com',
  phone: '+380441234567',
  telegram: '@jane_doe',
}
const CONTENT = { ...EMPTY_RESUME_CONTENT, summary: 'Builds payment systems.' }
const LAYOUT = { ...DEFAULT_RESUME_LAYOUT, density: 'compact' as const }
const HEADER = { displayName: 'Jane Q Doe', email: null, phone: null, telegram: null }
const VERIFICATION = {
  verificationStatus: 'VERIFIED',
  verifiedVersion: 7,
  verificationBusy: false,
} as VerificationDtoFields

/** Every column that reaches the client is filled, and one that must not: the template code. */
const ROW = {
  id: 'resume-1',
  userId: 'user-1',
  content: CONTENT,
  status: 'FAILED',
  errorCode: 'QUOTA_EXHAUSTED',
  errorMessage: 'stored message',
  quotaResetsAt: new Date('2026-12-25T00:00:00.000Z'),
  sourceS3Key: 'source-key',
  sourceFileName: 'cv.pdf',
  sourceFileSizeBytes: 1234,
  version: 7,
  templateSource: 'template code',
  templateName: 'modern',
  layout: LAYOUT,
  pdfRenderStatus: 'FAILED',
  pdfRenderError: 'render message',
  header: HEADER,
  updatedByUserId: 'hr-1',
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-02T11:00:00.000Z'),
} as SeniorResume

const DTO = {
  id: 'resume-1',
  userId: 'user-1',
  content: CONTENT,
  status: 'FAILED',
  errorCode: 'QUOTA_EXHAUSTED',
  errorMessage: 'stored message',
  quotaResetsAt: '2026-12-25T00:00:00.000Z',
  sourceFileName: 'cv.pdf',
  sourceFileSizeBytes: 1234,
  hasSourceFile: true,
  version: 7,
  updatedByUserId: 'hr-1',
  updatedByName: 'Helen',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T11:00:00.000Z',
  layout: LAYOUT,
  templateName: 'modern',
  hasCustomTemplate: true,
  renderStatus: 'FAILED',
  renderError: 'render message',
  pdfUpToDate: true,
  ...VERIFICATION,
  header: HEADER,
  headerDefaults: OWNER,
}

function dtoOf(row: SeniorResume) {
  const logger = { warn: vi.fn() }
  const dto = resumeDto(row, OWNER, 'Helen', true, VERIFICATION, logger)
  return { dto, logger }
}

describe('resumeDto', () => {
  it('gives each stored field, and the template only as its name', () => {
    const { dto, logger } = dtoOf(ROW)
    expect(dto).toStrictEqual(DTO)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('gives null for what is not stored, and the defaults for the template and the header', () => {
    const { dto } = dtoOf({
      ...ROW,
      errorCode: null,
      quotaResetsAt: null,
      sourceS3Key: null,
      templateSource: null,
      templateName: null,
      header: null,
    })
    expect(dto).toStrictEqual({
      ...DTO,
      errorCode: null,
      quotaResetsAt: null,
      hasSourceFile: false,
      hasCustomTemplate: false,
      templateName: 'classic',
      header: EMPTY_RESUME_HEADER,
    })
  })

  it('gives empty content, with a warning, for stored content that is not valid', () => {
    const { dto, logger } = dtoOf({ ...ROW, content: { summary: 1 } as never })
    expect(dto.content).toStrictEqual(EMPTY_RESUME_CONTENT)
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('gives the default layout for a stored layout that is not valid', () => {
    const { dto } = dtoOf({ ...ROW, layout: { density: 'huge' } as never })
    expect(dto.layout).toStrictEqual(DEFAULT_RESUME_LAYOUT)
  })
})
