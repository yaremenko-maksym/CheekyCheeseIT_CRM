import { EMPTY_RESUME_CONTENT, encodeResumeMessage, normalizeResumeLayout } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'

import {
  describeLoadFailure,
  safeResumeContent,
  safeResumeLayout,
  sanitizeFileName,
} from './resume-sanitize'
import { ResumeFileUnreadableError } from './resume-text-extraction.service'

describe('safeResumeContent', () => {
  it('a valid stored content goes out as parsed, with no warning', () => {
    const logger = { warn: vi.fn() }
    const content = { ...EMPTY_RESUME_CONTENT, summary: 'Ten years of TypeScript' }
    expect(safeResumeContent(content, logger)).toEqual(content)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('an invalid stored content is replaced by the empty content and logged', () => {
    const logger = { warn: vi.fn() }
    expect(safeResumeContent({ summary: 42 }, logger)).toBe(EMPTY_RESUME_CONTENT)
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      'Stored resume content failed validation — serving empty content',
    )
  })
})

describe('safeResumeLayout', () => {
  it('a missing layout is the normalized default', () => {
    expect(safeResumeLayout(null)).toEqual(normalizeResumeLayout(undefined))
  })
})

describe('describeLoadFailure', () => {
  it('an unreadable file keeps its own (already safe) message', () => {
    expect(describeLoadFailure(new ResumeFileUnreadableError('encoded'))).toEqual([
      'UNREADABLE_FILE',
      'encoded',
    ])
  })

  it('anything else is a generic model error, never the raw message', () => {
    expect(describeLoadFailure(new Error('s3://bucket/key'))).toEqual([
      'MODEL_ERROR',
      encodeResumeMessage('RESUME_SOURCE_LOAD_FAILED'),
    ])
  })
})

describe('sanitizeFileName', () => {
  it('keeps only the last path segment', () => {
    expect(sanitizeFileName('a/b\\cv.pdf')).toBe('cv.pdf')
  })

  it('drops control characters (0x1f and DEL) but keeps the space (0x20)', () => {
    expect(sanitizeFileName('my\x1fcv\x7f resume.pdf')).toBe('mycv resume.pdf')
  })

  it('an empty result is "resume"', () => {
    expect(sanitizeFileName('dir/\x01 ')).toBe('resume')
  })

  it('caps the length at 180', () => {
    expect(sanitizeFileName('x'.repeat(300))).toHaveLength(180)
  })
})
