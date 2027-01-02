/**
 * The extraction log names the error and never prints its message: V8 quotes the input in a
 * `JSON.parse` error, and the input here is the text of a CV.
 */
import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RESUME_DOCX_MIME, RESUME_PDF_MIME } from '@crm/shared'
import { buildDocx, buildPdfWithText } from '../test/resume-fixtures'
import { ResumeTextExtractionService } from './resume-text-extraction.service'

vi.mock('./sandboxed-process', () => ({
  runSandboxed: () =>
    Promise.resolve({ code: 0, stdout: 'Jane Doe, engineer', stderr: '', timedOut: false }),
}))

describe('ResumeTextExtractionService failure log', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['PDF', RESUME_PDF_MIME, () => buildPdfWithText(['Jane Doe'])],
    ['DOCX', RESUME_DOCX_MIME, () => Promise.resolve(buildDocx(['Jane Doe']))],
  ] as const)('%s: CV text quoted by the error stays out of the log', async (kind, mime, build) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(new ResumeTextExtractionService().extract(await build(), mime)).rejects.toThrow()

    expect(warn.mock.calls).toEqual([[`${kind} extraction failed: SyntaxError`]])
  })
})
