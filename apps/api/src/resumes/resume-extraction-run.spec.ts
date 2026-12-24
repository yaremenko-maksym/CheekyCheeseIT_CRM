/**
 * The statements of `ResumeExtractionRuns`: which rows each write of an extraction may touch.
 */
import type { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_RESUME_CONTENT } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import type { S3Service } from '../documents/s3.service'
import { markSeniorResumeDirty } from '../job-sourcing/dirty-producers'
import { recordingDb, rowOf } from '../test/__test-helpers__/recording-db'
import type { ResumeAiService } from './resume-ai.service'
import { ResumeExtractionRuns } from './resume-extraction-run'
import {
  ResumeFileUnreadableError,
  type ResumeTextExtractionService,
} from './resume-text-extraction.service'
import { SeniorResumesService } from './resumes.service'
import type { ResumeVerificationService } from './verification/resume-verification.service'

vi.mock('../job-sourcing/dirty-producers')

const NOW = new Date('2026-12-23T12:00:00.000Z')
const TEXT = 'Jane Q Doe builds payment systems. '.repeat(2)
const CURRENT = ['resume-1', 'staged-key', EMPTY_RESUME_CONTENT, null, 'user-1', null]

const T = '"senior_resumes"'
const isClaim = (statement: string) => statement.includes(`"status" = 'RUNNING', `)
const isRead = (statement: string) => statement.startsWith('select "id", "staged')
/** Every statement finds the row, and this run still holds it. */
const held = (statement: string) =>
  isRead(statement)
    ? [CURRENT]
    : statement.includes(`"status" = 'READY'`)
      ? [['resume-1', 'user-1', EMPTY_RESUME_CONTENT, null]]
      : [['resume-1']]
const tokenOf = (statement: string | undefined) =>
  /"extraction_run_id" = '([0-9a-f-]{36})'/.exec(statement ?? '')?.[1]
/** Only this resume, only while this run still holds it. */
const guardOf = (statement: string | undefined) =>
  `(${T}."id" = 'resume-1' and ${T}."status" = 'RUNNING' and ${T}."extraction_run_id" = '${tokenOf(statement)}')`
const failed = (code: string, message: string, quota = 'null', tokens = 'null') =>
  `update ${T} set "status" = 'FAILED', "error_code" = '${code}', "error_message" = '{"code":"${message}"}', "quota_resets_at" = ${quota}, "extraction_started_at" = null, "extraction_run_id" = null, "last_extraction_tokens" = ${tokens}, "updated_at" = '2026-12-23T12:00:00.000Z' where `

function build(answer: (statement: string) => unknown[][] = held) {
  const { db, statements } = recordingDb(answer)
  const ai = {
    extractStructure: vi.fn(async (_text: string): Promise<unknown> => ({
      ok: true,
      content: EMPTY_RESUME_CONTENT,
      contacts: { name: 'Jane Q Doe', email: '', phone: '', telegram: '' },
      tokensUsed: 42,
    })),
  }
  const s3 = { getObject: vi.fn(async (_key: string) => Buffer.from('%PDF-1.7')) }
  const extraction = { extract: vi.fn(async (_file: Buffer, _mime: string) => TEXT) }
  const verification = { deleteStagedObject: vi.fn(async () => undefined) }
  const ownerFor = vi.fn(async (_userId: string) => ({
    displayName: 'Jane Doe',
    email: 'jane@example.com',
    phone: null,
    telegram: null,
  }))
  const logger = { error: vi.fn(), warn: vi.fn(), log: vi.fn() }
  const runs = new ResumeExtractionRuns(
    { db } as unknown as DatabaseService,
    s3 as unknown as S3Service,
    ai as unknown as ResumeAiService,
    extraction as unknown as ResumeTextExtractionService,
    verification as unknown as ResumeVerificationService,
    ownerFor,
    logger as unknown as Logger,
  )
  const service = new SeniorResumesService(
    { db } as never,
    s3 as never,
    ai as never,
    extraction as never,
    {} as never,
    verification as never,
  )
  return { runs, service, statements, ai, s3, extraction, verification, ownerFor, logger }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.mocked(markSeniorResumeDirty).mockClear()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the claim of an extraction', () => {
  it.each([
    ['the entry it was queued with', 'entry-1', `'entry-1'`],
    ['no entry', null, 'null'],
  ])('takes only this resume, only while it is QUEUED with %s', async (_, queueEntry, param) => {
    const { runs, statements, ai } = build(() => [])
    const loadText = vi.fn(async () => TEXT)
    await runs.runExtraction('resume-1', queueEntry, loadText)

    expect(statements).toEqual([
      `update ${T} set "status" = 'RUNNING', "extraction_started_at" = '2026-12-23T12:00:00.000Z', "extraction_run_id" = '${tokenOf(statements[0])}' where (${T}."id" = 'resume-1' and ${T}."status" = 'QUEUED' and ${T}."extraction_run_id" IS NOT DISTINCT FROM ${param}) returning "id"`,
    ])
    // Nothing was claimed: another run holds the extraction.
    expect(loadText).not.toHaveBeenCalled()
    expect(ai.extractStructure).not.toHaveBeenCalled()
  })
})

describe('the writes of a run touch the row only while the run holds it', () => {
  it('the extracted facts, with the draft guard on the row that was read', async () => {
    const { runs, statements, ai, ownerFor, verification } = build()
    await runs.runExtraction('resume-1', null, async () => TEXT)

    const guard = guardOf(statements[0])
    expect(statements[1]).toBe(`select "id" from ${T} where ${guard} limit '1'`)
    expect(ai.extractStructure).toHaveBeenCalledWith(TEXT)
    expect(statements[2]).toBe(
      `select "id", "staged_pdf_s3_key", "content", "facts", "user_id", "header" from ${T} where ${T}."id" = 'resume-1' limit '1'`,
    )
    expect(ownerFor).toHaveBeenCalledWith('user-1')
    const [set, where] = statements[3]?.split(' where ') ?? []
    for (const part of [
      `"status" = 'READY', "error_code" = null, "error_message" = null, "quota_resets_at" = null, "extraction_started_at" = null, "extraction_run_id" = null, "last_extraction_tokens" = '42', "version" = ${T}."version" + 1, "facts" = '{"headline":""`,
      `"verification_status" = 'DRAFT'`,
      `"header" = '{"displayName":"Jane Q Doe","email":null,"phone":null,"telegram":null}', "updated_at" = '2026-12-23T12:00:00.000Z'`,
    ]) {
      expect(set).toContain(part)
    }
    expect(where).toBe(
      `(${guard} and (${T}."id" = 'resume-1' and (${T}."verification_status" not in ('QUEUED', 'CHECKING') and (${T}."verification_status" <> 'VERIFIED' OR ${T}."verification_run_id" is null)) and ${T}."staged_pdf_s3_key" IS NOT DISTINCT FROM 'staged-key')) returning "id", "user_id", "content", "facts"`,
    )
    expect(statements).toHaveLength(4)
    expect(markSeniorResumeDirty).toHaveBeenCalledWith(expect.anything(), 'user-1', {
      before: expect.objectContaining({ id: 'resume-1', stagedPdfS3Key: 'staged-key' }),
      after: { id: 'resume-1', userId: 'user-1', content: EMPTY_RESUME_CONTENT, facts: null },
    })
    expect(verification.deleteStagedObject).toHaveBeenCalledWith('staged-key')
  })

  it('a result that lost its row: nothing is marked, the staged PDF stays', async () => {
    const { runs, verification, logger } = build((statement) =>
      statement.includes(`"status" = 'READY'`) ? [] : held(statement),
    )
    await runs.runExtraction('resume-1', null, async () => TEXT)

    expect(markSeniorResumeDirty).not.toHaveBeenCalled()
    expect(verification.deleteStagedObject).not.toHaveBeenCalled()
    expect(logger.log.mock.calls).toEqual([
      ['Resume resume-1: extraction result discarded — the row was superseded while the model ran'],
    ])
  })

  it('a resume deleted while the model ran: no write', async () => {
    const { runs, statements } = build((statement) => (isRead(statement) ? [] : held(statement)))
    await runs.runExtraction('resume-1', null, async () => TEXT)
    expect(statements).toHaveLength(3)
  })

  it('a run that lost its row before the model call spends no tokens', async () => {
    const { runs, statements, ai, logger } = build((statement) =>
      isClaim(statement) ? [['resume-1']] : [],
    )
    await runs.runExtraction('resume-1', null, async () => TEXT)

    expect(statements).toHaveLength(2)
    expect(ai.extractStructure).not.toHaveBeenCalled()
    expect(logger.log.mock.calls).toEqual([
      ['Resume resume-1: superseded before the model call — skipping it (no tokens spent)'],
    ])
  })

  it.each([
    [
      'an unreadable file',
      new ResumeFileUnreadableError('{"code":"RESUME_SOURCE_CORRUPT"}'),
      failed('UNREADABLE_FILE', 'RESUME_SOURCE_CORRUPT'),
      '{"code":"RESUME_SOURCE_CORRUPT"}',
    ],
    [
      'a thrown value without a message',
      'private text',
      failed('MODEL_ERROR', 'RESUME_SOURCE_LOAD_FAILED'),
      'unknown',
    ],
  ])('%s', async (_, thrown, write, reason) => {
    const { runs, statements, ai, logger } = build()
    await runs.runExtraction('resume-1', null, async () => {
      throw thrown
    })

    expect(statements.slice(1)).toEqual([write + guardOf(statements[0])])
    expect(ai.extractStructure).not.toHaveBeenCalled()
    expect(logger.warn.mock.calls).toEqual([[`Resume resume-1: could not load text — ${reason}`]])
  })

  it('a text one character too short, spaces not counted', async () => {
    const { runs, statements, ai } = build()
    await runs.runExtraction('resume-1', null, async () => ` ${'x'.repeat(39)} `)
    expect(statements.slice(1)).toEqual([
      failed('NO_TEXT', 'RESUME_NO_TEXT') + guardOf(statements[0]),
    ])

    await runs.runExtraction('resume-1', null, async () => 'x'.repeat(40))
    expect(ai.extractStructure).toHaveBeenCalledTimes(1)
  })

  it('an answer the model did not give, with the quota reset and the tokens', async () => {
    const { runs, statements, ai } = build()
    ai.extractStructure.mockResolvedValueOnce({
      ok: false,
      code: 'QUOTA_EXCEEDED',
      message: '{"code":"RESUME_AI_QUOTA"}',
      quotaResetsAt: '2026-12-24T00:00:00.000Z',
      tokensUsed: 7,
    })
    await runs.runExtraction('resume-1', null, async () => TEXT)

    expect(statements.slice(2)).toEqual([
      failed('QUOTA_EXCEEDED', 'RESUME_AI_QUOTA', `'2026-12-24T00:00:00.000Z'`, `'7'`) +
        guardOf(statements[0]),
    ])
  })

  it('facts outside the range of the schema', async () => {
    const { runs, statements, ai, logger } = build()
    ai.extractStructure.mockResolvedValueOnce({
      ok: true,
      content: {
        ...EMPTY_RESUME_CONTENT,
        experience: [{ company: 'OldCo', role: 'Clerk', period: '1900-05 — 2005-01', bullets: [] }],
      },
      contacts: {},
      tokensUsed: 7,
    })
    await runs.runExtraction('resume-1', null, async () => TEXT)

    expect(statements.slice(2)).toEqual([
      failed('MODEL_INVALID_JSON', 'RESUME_AI_VALUES_OUT_OF_RANGE', 'null', `'7'`) +
        guardOf(statements[0]),
    ])
    expect(logger.warn.mock.calls).toEqual([
      ['Resume resume-1: extracted facts failed validation — not stored'],
    ])
  })
})

describe('a detached extraction', () => {
  it.each([
    ['an Error with its message', new Error('no database'), 'no database'],
    ['any other value as unknown', 'private text', 'unknown'],
  ])('logs %s when it crashes', async (_, thrown, reason) => {
    const { runs, ai, logger } = build()
    ai.extractStructure.mockRejectedValueOnce(thrown)
    runs.startExtraction('resume-1', null, async () => TEXT)
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalled())

    expect(logger.error.mock.calls).toEqual([
      [`Detached resume extraction crashed for resume-1: ${reason}`],
    ])
  })
})

describe('the sweeps', () => {
  it('fails the extractions that run longer than ten minutes', async () => {
    const { runs, statements } = build(() => [['resume-1'], ['resume-2']])
    await expect(runs.sweepStuckExtractions(NOW)).resolves.toBe(2)
    expect(statements).toEqual([
      `update ${T} set "status" = 'FAILED', "error_code" = 'STALLED', "error_message" = '{"code":"RESUME_EXTRACTION_STALLED_FILE"}', "extraction_started_at" = null, "extraction_run_id" = null, "updated_at" = '2026-12-23T12:00:00.000Z' where (${T}."status" = 'RUNNING' and ${T}."extraction_started_at" < '2026-12-23T11:50:00.000Z') returning "id"`,
    ])
  })

  const queued = (values: Record<string, unknown>) =>
    rowOf(schema.seniorResumes, {
      createdAt: '2026-12-23T10:00:00.000Z',
      updatedAt: '2026-12-23T11:00:00.000Z',
      ...values,
    })
  const file = { sourceS3Key: 'source-key', sourceMimeType: 'application/pdf' }

  it('takes the 20 that wait longest, runs a file and fails what has no file', async () => {
    const { runs, statements, s3, extraction, ai } = build((statement) =>
      statement.includes('order by')
        ? [
            queued({ id: 'resume-1', extractionRunId: 'entry-1', ...file }),
            queued({ id: 'resume-2', sourceS3Key: 'source-key' }),
            queued({ id: 'resume-3', sourceMimeType: 'application/pdf' }),
          ]
        : held(statement),
    )
    await expect(runs.requeueAbandoned(NOW)).resolves.toBe(3)

    expect(statements[0]).toMatch(/^select .* from "senior_resumes" where /)
    expect(statements[0]?.split(' where ')[1]).toBe(
      `(${T}."status" = 'QUEUED' and ${T}."updated_at" < '2026-12-23T11:50:00.000Z') order by ${T}."updated_at" asc limit '20'`,
    )
    expect(statements[1]).toContain(
      `where (${T}."id" = 'resume-1' and ${T}."status" = 'QUEUED' and ${T}."extraction_run_id" IS NOT DISTINCT FROM 'entry-1')`,
    )
    expect(s3.getObject.mock.calls).toEqual([['source-key']])
    expect(extraction.extract.mock.calls).toEqual([[Buffer.from('%PDF-1.7'), 'application/pdf']])
    expect(ai.extractStructure).toHaveBeenCalledWith(TEXT)
    // Only while the row is still the one that was read: a new upload is not failed.
    expect(statements.slice(-2)).toEqual(
      ['resume-2', 'resume-3'].map(
        (id) =>
          `update ${T} set "status" = 'FAILED', "error_code" = 'STALLED', "error_message" = '{"code":"RESUME_EXTRACTION_STALLED_TEXT"}', "extraction_started_at" = null, "extraction_run_id" = null, "updated_at" = '2026-12-23T12:00:00.000Z' where (${T}."id" = '${id}' and ${T}."status" = 'QUEUED' and ${T}."updated_at" = '2026-12-23T11:00:00.000Z')`,
      ),
    )
  })

  it('fails a stored file that is neither PDF nor DOCX', async () => {
    const { runs, statements, s3, extraction } = build((statement) =>
      statement.includes('order by') ? [queued({ id: 'resume-1', ...file })] : held(statement),
    )
    s3.getObject.mockResolvedValueOnce(Buffer.from('plain text'))
    await runs.requeueAbandoned(NOW)

    expect(extraction.extract).not.toHaveBeenCalled()
    expect(statements.slice(2)).toEqual([
      failed('UNREADABLE_FILE', 'RESUME_SOURCE_CORRUPT') + guardOf(statements[1]),
    ])
  })
})

describe('the service gives the work to its extraction runs', () => {
  it('with its own read of the owner: a name equal to the profile is no override', async () => {
    const { service, statements } = build((statement) =>
      statement.includes('"users"')
        ? [['Jane Q Doe', 'jane@example.com', null, null]]
        : held(statement),
    )
    await service.runExtraction('resume-1', null, async () => TEXT)
    expect(statements.find((statement) => statement.includes('"users"'))).toContain(`'user-1'`)
    expect(statements.at(-1)).toContain('"header" = \'{"displayName":null,')
  })

  it('and gives the cron both counts, at the time the cron names', async () => {
    const later = new Date('2026-12-23T18:00:00.000Z')
    const cutoff = `< '2026-12-23T17:50:00.000Z')`
    const stuck = build(() => [['resume-1'], ['resume-2']])
    await expect(stuck.service.sweepStuckExtractions(later)).resolves.toBe(2)
    expect(stuck.statements[0]).toContain(cutoff)

    const row = rowOf(schema.seniorResumes, { id: 'resume-1', updatedAt: NOW.toISOString() })
    const waiting = build((statement) => (statement.includes('order by') ? [row] : []))
    await expect(waiting.service.requeueAbandoned(later)).resolves.toBe(1)
    expect(waiting.statements[0]).toContain(cutoff)
  })

  it('and its three classes log as the service', () => {
    const { service } = build()
    expect(service['extractions']['logger']).toBe(service['logger'])
    expect(service['renders']['logger']).toBe(service['logger'])
    expect(service['erasure']['logger']).toBe(service['logger'])
  })
})
