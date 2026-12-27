/**
 * Pairs of resume limits compared with EACH OTHER (backlog 32). Every number here comes from the
 * constant in force, so moving one side without the other turns a test red. The pairs that need a
 * real document or render against a deadline are in `resume-render-responsiveness.timing.spec.ts`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RESUME_DOCX_MIME,
  RESUME_LIMITS,
  RESUME_PDF_MIME,
  RESUME_SOURCE_MAX_BYTES,
  encodeResumeMessage,
} from '@crm/shared'
import { buildDocx, buildPdfWithRawContentStream, repeatedBuffer } from '../test/resume-fixtures'
import { RESUME_EXTRACTION_MODELS, ResumeAiService } from './resume-ai.service'
import { MAX_DOCX_PARSED_BYTES, MAX_DOCX_UNCOMPRESSED_BYTES } from './resume-source.util'
import {
  EXTRACTION_CPU_SECONDS,
  EXTRACTION_TIMEOUT_MS,
  ResumeTextExtractionService,
} from './resume-text-extraction.service'
import { RENDER_CPU_SECONDS, RENDER_TIMEOUT_MS } from './resume-typst.service'
import { STUCK_EXTRACTION_TIMEOUT_MS, STUCK_RENDER_TIMEOUT_MS } from './resumes.service'
import { runSandboxed } from './sandboxed-process'
import { REAL_SANDBOX } from '../test/real-sandbox'

// Call-through: the real sandbox runs, the spy only records the limits it was given.
vi.mock('./sandboxed-process', async (importOriginal) => {
  const original = await importOriginal<typeof import('./sandboxed-process')>()
  return { ...original, runSandboxed: vi.fn(original.runSandboxed) }
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** Drive one structuring run down its longest path: an unavailable model, then two unusable answers. */
async function longestModelRun(
  resumeText: string,
): Promise<{ delays: number[]; bodies: string[] }> {
  const config: Record<string, string> = {
    CLOUDFLARE_ACCOUNT_ID: 'acct-1',
    CLOUDFLARE_AI_TOKEN: 'tok-1',
  }
  const service = new ResumeAiService(
    { get: (key: string) => config[key] } as never,
    { reserveCall: () => Promise.resolve(true), releaseCall: () => Promise.resolve() } as never,
  )
  const timers = vi.spyOn(globalThis, 'setTimeout')
  const bodies: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
    bodies.push(String(init?.body))
    const unavailable = bodies.length < RESUME_EXTRACTION_MODELS.length
    const payload = { success: !unavailable, result: { response: 'not json' } }
    return Promise.resolve({
      ok: !unavailable,
      status: unavailable ? 503 : 200,
      text: () => Promise.resolve(JSON.stringify(payload)),
    } as Response)
  })
  await service.extractStructure(resumeText).catch(() => undefined)
  return { delays: timers.mock.calls.map(([, delay]) => delay ?? 0), bodies }
}

describe('resume limits: each one against the limit it must fit', () => {
  it.each([
    ['extraction', EXTRACTION_CPU_SECONDS, EXTRACTION_TIMEOUT_MS],
    ['render', RENDER_CPU_SECONDS, RENDER_TIMEOUT_MS],
  ])('%s: the kernel CPU limit is a backstop above the wall clock', (_name, cpu, timeout) => {
    expect(cpu * 1000).toBeGreaterThan(timeout)
  })

  it('a render that is still inside its deadline is never reported as stuck', () => {
    expect(STUCK_RENDER_TIMEOUT_MS).toBeGreaterThan(RENDER_TIMEOUT_MS)
  })

  it('the longest extraction run ends before it is reported as stuck', async () => {
    const { delays, bodies } = await longestModelRun('Ann Lee, engineer')

    // Every model but the last is skipped as unavailable; the last one answers and is retried once.
    expect(bodies).toHaveLength(RESUME_EXTRACTION_MODELS.length + 1)
    expect(delays).toHaveLength(bodies.length)
    const modelMs = delays.reduce((sum, delay) => sum + delay, 0)
    expect(STUCK_EXTRACTION_TIMEOUT_MS).toBeGreaterThan(EXTRACTION_TIMEOUT_MS + modelMs)
  })

  it('the longest extracted text reaches the model cut to exactly the input cap', async () => {
    const { bodies } = await longestModelRun('§'.repeat(RESUME_LIMITS.extractionRawChars))

    expect(RESUME_LIMITS.extractionRawChars).toBeGreaterThan(RESUME_LIMITS.extractionInputChars)
    expect(bodies.length).toBeGreaterThan(0)
    for (const body of bodies) {
      expect(body.split('§').length - 1).toBe(RESUME_LIMITS.extractionInputChars)
    }
  })

  it.skipIf(!REAL_SANDBOX)(
    'the longest text the worker may emit fits the pipe cap, even fully escaped',
    async () => {
      await new ResumeTextExtractionService().extract(buildDocx(['Ann Lee']), RESUME_DOCX_MIME)

      const pipeCap = vi.mocked(runSandboxed).mock.lastCall?.[0].maxStdoutBytes
      // A control character is JSON's longest escape: six characters for one.
      const text = '\u0001'.repeat(RESUME_LIMITS.extractionRawChars)
      expect(pipeCap).toBeGreaterThanOrEqual(JSON.stringify({ ok: true, text }).length)
    },
  )

  // Stored once, it fits the byte cap; read once per page, it did not finish in 240 s.
  it('a PDF whose 30 pages share 31 MiB is refused before the parser starts', async () => {
    vi.mocked(runSandboxed).mockClear()
    const pdf = buildPdfWithRawContentStream(repeatedBuffer('q Q ', 31 * 1024 * 1024), 30)

    await expect(
      new ResumeTextExtractionService().extract(pdf, RESUME_PDF_MIME, { timeoutMs: 1 }),
    ).rejects.toThrow(encodeResumeMessage('RESUME_FILE_TOO_COMPLEX'))
    expect(runSandboxed).not.toHaveBeenCalled()
  })

  it('each DOCX budget can be reached under the budget around it', () => {
    expect(MAX_DOCX_UNCOMPRESSED_BYTES).toBeGreaterThan(MAX_DOCX_PARSED_BYTES)
    // A stored (not compressed) upload at the byte cap still fits the unpacked budget.
    expect(MAX_DOCX_UNCOMPRESSED_BYTES).toBeGreaterThan(RESUME_SOURCE_MAX_BYTES)
  })
})
