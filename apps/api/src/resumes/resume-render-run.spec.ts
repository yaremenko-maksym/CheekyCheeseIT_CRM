/**
 * The statements of `ResumeRenderRuns`: which rows each write of a render may touch.
 */
import type { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RESUME_LAYOUT, EMPTY_RESUME_CONTENT, type SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import type { S3Service } from '../documents/s3.service'
import { recordingDb, rowOf } from '../test/__test-helpers__/recording-db'
import { ResumeRenderRuns } from './resume-render-run'
import { ResumeRenderError, type ResumeTypstService } from './resume-typst.service'
import { SeniorResumesService } from './resumes.service'

const NOW = new Date('2026-12-23T12:00:00.000Z')
const OWNER = { displayName: 'Test', email: 'test@example.com', phone: null, telegram: null }
const FINGERPRINT = 'fingerprint-0123456789'
const KEY = 'senior-resumes/user-1/pdf/resume-1-fingerprint-0123.pdf'

const ROW: Record<string, unknown> = {
  id: 'resume-1',
  userId: 'user-1',
  content: EMPTY_RESUME_CONTENT,
  layout: DEFAULT_RESUME_LAYOUT,
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
}
const claimed = rowOf(schema.seniorResumes, ROW)

function build(answer: (statement: string) => unknown[][]) {
  const { db, statements } = recordingDb(answer)
  const typst = {
    fingerprint: vi.fn(() => FINGERPRINT),
    render: vi.fn(async (_input: unknown, onStart: () => void) => {
      onStart()
      return Buffer.from('%PDF')
    }),
  }
  const s3 = {
    upload: vi.fn(async (..._args: unknown[]) => undefined),
    delete: vi.fn(async () => undefined),
  }
  const logger = { error: vi.fn(), warn: vi.fn(), log: vi.fn() }
  const runs = new ResumeRenderRuns(
    { db } as unknown as DatabaseService,
    s3 as unknown as S3Service,
    typst as unknown as ResumeTypstService,
    logger as unknown as Logger,
  )
  const service = new SeniorResumesService(
    { db } as never,
    s3 as never,
    {} as never,
    {} as never,
    typst as never,
    { toDtoFields: async () => ({}) } as never,
  )
  return { runs, service, statements, typst, s3, logger }
}

const T = '"senior_resumes"'
const isClaim = (statement: string) => statement.includes(`"pdf_render_status" = 'RUNNING', `)
/** The claim gives the row, every later write finds the row still held. */
const held = (statement: string) => (isClaim(statement) ? [claimed] : [['resume-1']])
const tokenOf = (statement: string | undefined) =>
  /"pdf_render_run_id" = '([0-9a-f-]{36})'/.exec(statement ?? '')?.[1]
/** The end of every write after the claim: only this resume, only while this run still holds it. */
const heldBy = (token: string | undefined) =>
  ` where (${T}."id" = 'resume-1' and ${T}."pdf_render_status" = 'RUNNING' and ${T}."pdf_render_run_id" = '${token}')`
const STARTED = `update ${T} set "pdf_render_started_at" = '2026-12-23T12:00:00.000Z'`

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the claim of a render', () => {
  it('takes only this resume, only while it is QUEUED, and gives the run its own token', async () => {
    const { runs, statements, typst } = build(() => [])
    await runs.runRender('resume-1', OWNER)
    await runs.runRender('resume-1', OWNER)

    expect(statements).toHaveLength(2)
    for (const statement of statements) {
      const token = tokenOf(statement)
      expect(token).toBeDefined()
      expect(statement.split(' returning ')[0]).toBe(
        `update ${T} set "pdf_render_status" = 'RUNNING', "pdf_render_started_at" = null, "pdf_render_claimed_at" = '2026-12-23T12:00:00.000Z', "pdf_render_run_id" = '${token}' where (${T}."id" = 'resume-1' and ${T}."pdf_render_status" = 'QUEUED')`,
      )
    }
    expect(tokenOf(statements[0])).not.toBe(tokenOf(statements[1]))
    // Nothing was claimed: another run holds the render.
    expect(typst.render).not.toHaveBeenCalled()
  })
})

describe('a run without an owner', () => {
  it('reads the user of the claimed resume and prints that name', async () => {
    const { runs, statements, typst } = build((statement) =>
      statement.includes('"users"')
        ? [['Jane Doe', 'jane@example.com', null, null]]
        : held(statement),
    )
    await runs.runRender('resume-1')

    expect(statements[1]).toBe(
      `select "display_name", "email", "phone", "telegram" from "users" "users" where "users"."id" = 'user-1' limit '1'`,
    )
    expect(typst.render.mock.calls[0]?.[0]).toMatchObject({
      displayName: 'Jane Doe',
      email: 'jane@example.com',
    })
  })
})

describe('the writes of a run touch the row only while the run holds it', () => {
  it('the start of the compiler and the finished PDF', async () => {
    const { runs, statements, s3 } = build(held)
    await runs.runRender('resume-1', OWNER)

    const guard = heldBy(tokenOf(statements[0]))
    expect(statements.slice(1)).toEqual([
      `${STARTED}${guard}`,
      `update ${T} set "pdf_s3_key" = '${KEY}', "pdf_fingerprint" = '${FINGERPRINT}', "pdf_render_status" = 'READY', "pdf_render_error" = null, "pdf_render_started_at" = null, "pdf_render_run_id" = null${guard} returning "id"`,
    ])
    expect(s3.upload).toHaveBeenCalledWith(KEY, Buffer.from('%PDF'), 'application/pdf', 'RESUME')
  })

  it('a render that Typst refused', async () => {
    const { runs, statements, typst, logger } = build(held)
    typst.render.mockRejectedValueOnce(new ResumeRenderError('bad template'))
    await runs.runRender('resume-1', OWNER)

    expect(statements.slice(1)).toEqual([
      `update ${T} set "pdf_s3_key" = null, "pdf_fingerprint" = '${FINGERPRINT}', "pdf_render_status" = 'FAILED', "pdf_render_error" = 'bad template', "pdf_render_started_at" = null, "pdf_render_run_id" = null${heldBy(tokenOf(statements[0]))}`,
    ])
    expect(logger.warn).toHaveBeenCalledWith('Resume resume-1: render failed — bad template')
  })

  it('a PDF that the storage did not take', async () => {
    const { runs, statements, s3 } = build(held)
    s3.upload.mockRejectedValueOnce(new Error('storage down'))
    await runs.runRender('resume-1', OWNER)

    const guard = heldBy(tokenOf(statements[0]))
    expect(statements.slice(1)).toEqual([
      `${STARTED}${guard}`,
      `update ${T} set "pdf_render_status" = 'FAILED', "pdf_render_error" = '{"code":"RESUME_RENDER_STORAGE_FAILED"}', "pdf_render_started_at" = null, "pdf_render_run_id" = null${guard}`,
    ])
  })
})

describe('the sweep of stuck renders', () => {
  it('gives back the stuck renders, then runs the 20 that wait longest', async () => {
    const { runs, statements } = build((statement) => {
      if (statement.startsWith('select "id", "user_id"')) {
        return [
          ['resume-1', 'user-1'],
          ['resume-2', 'user-2'],
        ]
      }
      return isClaim(statement) ? [] : [['resume-3']]
    })
    await expect(runs.sweepStuckRenders(NOW)).resolves.toBe(3)

    expect(statements.slice(0, 2)).toEqual([
      `update ${T} set "pdf_render_status" = 'QUEUED', "pdf_render_started_at" = null, "pdf_render_run_id" = null where (${T}."pdf_render_status" = 'RUNNING' and (${T}."pdf_render_started_at" < '2026-12-23T11:58:00.000Z' or (${T}."pdf_render_started_at" is null and coalesce(${T}."pdf_render_claimed_at", ${T}."updated_at") < '2026-12-23T11:50:00.000Z'))) returning "id"`,
      `select "id", "user_id" from ${T} where (${T}."pdf_render_status" = 'QUEUED' and ${T}."updated_at" < '2026-12-23T11:58:00.000Z') order by ${T}."updated_at" asc limit '20'`,
    ])
    const claims = statements.slice(2)
    expect(claims.map(isClaim)).toEqual([true, true])
    expect(claims.map((claim) => /"id" = '([^']+)'/.exec(claim)?.[1])).toEqual([
      'resume-1',
      'resume-2',
    ])
  })
})

describe('a detached render', () => {
  it.each([
    ['an Error by its name only', new Error('no fonts'), 'Error'],
    ['any other value as unknown', 'private text', 'unknown error'],
  ])('logs %s when it crashes', async (_, thrown, reason) => {
    const { runs, statements, typst, logger } = build(held)
    typst.fingerprint.mockImplementationOnce(() => {
      throw thrown
    })
    await runs.enqueueRender('resume-1', OWNER)
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalled())

    expect(logger.error.mock.calls).toEqual([
      [`Detached resume render crashed for resume-1: ${reason}`],
    ])
    expect(statements[0]).toBe(
      `update ${T} set "pdf_render_status" = 'QUEUED', "pdf_render_error" = null, "pdf_render_started_at" = null, "pdf_render_run_id" = null where ${T}."id" = 'resume-1'`,
    )
  })
})

describe('pdfUpToDate of the response', () => {
  it.each([
    ['the fingerprint of the current input', FINGERPRINT, true],
    ['another fingerprint', 'fingerprint-of-yesterday', false],
  ])('a PDF with %s: %s -> %s', async (_, pdfFingerprint, expected) => {
    // Nothing of the input is a default: another row, or a part left out, gives another call.
    const input = {
      content: { ...EMPTY_RESUME_CONTENT, summary: 'Live.' },
      layout: { ...DEFAULT_RESUME_LAYOUT, density: 'compact' },
      templateName: 'modern',
      templateSource: '= custom',
    }
    const { service, typst } = build((statement) => {
      if (statement.includes('from "senior_resumes"')) {
        return [rowOf(schema.seniorResumes, { ...ROW, ...input, pdfS3Key: KEY, pdfFingerprint })]
      }
      return statement.includes('"role"') // the access check reads the whole user
        ? [rowOf(schema.users, { id: 'user-1', role: 'SENIOR' })]
        : [['Jane Doe', 'jane@example.com', '+380 44', 'jane']]
    })
    const viewer = { id: 'user-1', email: 'jane@example.com', role: 'SENIOR' } as SessionUser

    const { resume } = await service.getForUser(viewer, 'user-1')
    expect(resume?.pdfUpToDate).toBe(expected)
    expect(typst.fingerprint.mock.calls).toEqual([
      [
        {
          displayName: 'Jane Doe',
          email: 'jane@example.com',
          phone: '+380 44',
          telegram: '@jane',
          ...input,
        },
      ],
    ])
  })
})

describe('what the response adds to the stored row', () => {
  async function responseFor(columns: Record<string, unknown>, editor: unknown[][] = []) {
    const { service } = build((statement) => {
      if (statement.includes('from "senior_resumes"')) {
        return [rowOf(schema.seniorResumes, { ...ROW, ...columns })]
      }
      if (statement.includes('"role"')) {
        return [rowOf(schema.users, { id: 'user-1', role: 'SENIOR' })]
      }
      return statement.includes("'hr-1'") ? editor : [['Jane Doe', 'jane@example.com', null, null]]
    })
    const viewer = { id: 'user-1', email: 'jane@example.com', role: 'SENIOR' } as SessionUser
    return (await service.getForUser(viewer, 'user-1')).resume
  }

  it.each([
    ['the name of the editor', 'hr-1', [['Helen']], 'Helen'],
    ['null for an editor whose account is gone', 'hr-1', [], null],
    ['null when nobody edited the resume', null, [['Helen']], null],
  ])('updatedByName is %s', async (_, updatedByUserId, editor, expected) => {
    expect((await responseFor({ updatedByUserId }, editor))?.updatedByName).toBe(expected)
  })

  it('pdfUpToDate is false without a PDF: a refused render stores its fingerprint too', async () => {
    const resume = await responseFor({ pdfS3Key: null, pdfFingerprint: FINGERPRINT })
    expect(resume?.pdfUpToDate).toBe(false)
  })
})
