import type { Logger } from '@nestjs/common'
import {
  DEFAULT_RESUME_LAYOUT,
  EMPTY_RESUME_CONTENT,
  encodeResumeMessage,
  normalizeResumeLayout,
  resumeContentSchema,
  type ResumeContent,
  type ResumeFailureCode,
  type ResumeLayoutOptions,
} from '@crm/shared'
import { ResumeFileUnreadableError } from './resume-text-extraction.service'

/** Values from outside (an upload's name, a parser's error) or from a stored JSONB column, made safe to
 * show, store or render. Pure; split out of `resumes.service.ts` (PR #1580 round 1, file size). */

/**
 * Validate the layout on the way out, exactly as `safeResumeContent` does.
 *
 * A stored layout can be stale (a section added to the enum after it was
 * written) or hand-edited, and the renderer must never receive a list it has
 * to defend itself against. `normalizeResumeLayout` makes it total.
 */
export function safeResumeLayout(raw: unknown): ResumeLayoutOptions {
  return normalizeResumeLayout(raw ?? DEFAULT_RESUME_LAYOUT)
}

/**
 * Validate on the way OUT too. The column is JSONB written by this service,
 * but a hand-edited row, a restored backup or a future migration could put
 * something else there — and this content is rendered in a browser and drawn
 * into a PDF. Falling back to empty content beats shipping unvalidated JSON.
 */
export function safeResumeContent(raw: unknown, logger: Pick<Logger, 'warn'>): ResumeContent {
  const parsed = resumeContentSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  logger.warn('Stored resume content failed validation — serving empty content')
  return EMPTY_RESUME_CONTENT
}

/**
 * Turn a "could not get the text" throw into (code, message) SAFE TO DISPLAY.
 *
 * `errorMessage` reaches the resume panel, so only messages this codebase
 * wrote may land there. `ResumeFileUnreadableError` carries exactly those — a
 * resume error code encoded by `encodeResumeMessage` (backlog 443), which the
 * web turns into the catalog line. Everything else is a storage client or a parser talking to itself:
 * bucket names, key paths, endpoint hosts, stack-shaped internals. Those are
 * logged, never shown.
 */
export function describeLoadFailure(err: unknown): [ResumeFailureCode, string] {
  if (err instanceof ResumeFileUnreadableError) return ['UNREADABLE_FILE', err.message]
  return ['MODEL_ERROR', encodeResumeMessage('RESUME_SOURCE_LOAD_FAILED')]
}

/**
 * Keep a display filename safe and bounded: no path separators (so it can
 * never be read as a path), no control characters, capped length. This is what
 * ends up in `Content-Disposition` via `S3Service` (which does its own quoting
 * on top).
 */
export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'resume'
  const cleaned = Array.from(base)
    .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
    .join('')
    .trim()
  return (cleaned === '' ? 'resume' : cleaned).slice(0, 180)
}
