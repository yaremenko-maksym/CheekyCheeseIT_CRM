/**
 * Unit spec of `ResumeVerificationService.confirm`, `editStagedField` and `regenerateStagedField`
 * (Task 15) over a recording DB double: the refusals, the CAS writes and what follows them. The
 * same paths on a real Postgres are in resume-verification-confirm.integration.spec.ts; this spec
 * is what the mutation gate can see.
 */
import { BadRequestException, HttpException } from '@nestjs/common'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { EMPTY_RESUME_HEADER, RESUME_LIMITS, type ResumeContent } from '@crm/shared'
import type { SeniorResume } from '../../database/schema'
import { fakeRunDb } from '../../test/fake-run-db'
import { ResumeVerificationService } from './resume-verification.service'
import { editPathCap, isRegeneratePath } from './staged-paths'
import { markSeniorResumeDirty } from '../../job-sourcing/dirty-producers'
import { CLEARED_STAGED } from './verification-runner'
import { renderOwnerKey } from './run-columns'

// Senior roles PR 4: the roster dirty mark is covered by resume-dirty.integration.spec.ts.
vi.mock('../../job-sourcing/dirty-producers')

const RUN = 'a15e0000-0000-4000-8000-000000000001'
const HR0 = 'a15e0000-0000-4000-8000-0000000000b0'
const HR1 = 'a15e0000-0000-4000-8000-0000000000b1'
const STAGED: ResumeContent = {
  summary: 'Backend engineer.',
  skills: ['TypeScript'],
  experience: [
    {
      company: 'Acme Corp',
      role: 'Tech Lead',
      period: 'Mar 2021 – Present',
      bullets: ['Led the payments team', 'Moved billing to PostgreSQL'],
    },
    {
      company: 'Globex',
      role: 'Engineer',
      period: 'Jan 2018 – Feb 2021',
      bullets: ['Built the billing service'],
    },
  ],
  education: [],
  languages: [],
  links: [],
}

const ROW = {
  id: 'r-1',
  userId: 'u-1',
  templateSource: null,
  verificationStatus: 'AWAITING_CONFIRM',
  verificationRunId: RUN,
  stagedContent: STAGED,
  stagedEditedPaths: [],
  stagedPdfS3Key: 'resumes/r-1/staged/run.pdf',
  pdfS3Key: 'resumes/r-1/live.pdf',
  version: 7,
  verificationReport: {
    gates: [],
    fallbacks: [],
    ownerKey: renderOwnerKey({
      displayName: 'Jane Doe',
      email: 'jane@unit.spec',
      legalFullName: null,
      phone: null,
      telegram: null,
    }),
  },
} as unknown as SeniorResume
/** The owner the staged run rendered with, as the confirm reads it. */
const OWNER_REF = {
  displayName: 'Jane Doe',
  email: 'jane@unit.spec',
  legalFullName: null,
  phone: null,
  telegram: null,
}

const dialect = new PgDialect()
const OWNER = [
  {
    displayName: 'Jane Doe',
    email: 'jane@unit.spec',
    legalFullName: null,
    phone: null,
    telegram: null,
  },
]

function service(results: unknown[][]) {
  const db = fakeRunDb(results)
  const s3 = { delete: vi.fn(async (_key: string) => {}) }
  const runner = { run: vi.fn(async (_id: string, _run: string) => {}) }
  const svc = new ResumeVerificationService(db.service, s3 as never, runner as never)
  return { svc, s3, runner, log: db.log }
}

async function refusal(p: Promise<unknown>): Promise<HttpException> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  )
  if (!(err instanceof HttpException)) throw new Error('expected an HttpException')
  return err
}

async function expectCode(p: Promise<unknown>, status: number, code: string, params?: object) {
  const err = await refusal(p)
  expect(err.getStatus()).toBe(status)
  expect(err.getResponse()).toMatchObject(params ? { code, params } : { code })
}

describe('editPathCap / isRegeneratePath (P8, P10)', () => {
  it('caps a summary at the summary limit and a bullet at the bullet limit', () => {
    expect(editPathCap('summary', STAGED)).toBe(RESUME_LIMITS.summary)
    expect(editPathCap('experience.0.bullets.1', STAGED)).toBe(RESUME_LIMITS.bullet)
    expect(editPathCap('experience.1.bullets.0', STAGED)).toBe(RESUME_LIMITS.bullet)
  })

  it('names no text for an out-of-bounds or foreign path', () => {
    for (const path of [
      'experience.0.bullets.2',
      'experience.2.bullets.0',
      'experience.0.bullets',
      'headline',
      'xexperience.0.bullets.0',
      'experience.0.bullets.0x',
      'summary.0',
    ]) {
      expect(editPathCap(path, STAGED)).toBeNull()
    }
  })

  it('refuses a leading-zero index: an accepted path has one spelling (SR-H-1)', () => {
    for (const path of [
      'experience.01.bullets.0',
      'experience.0.bullets.00',
      'experience.00.bullets.0',
      'experience.0.bullets.01',
    ]) {
      expect(editPathCap(path, STAGED)).toBeNull()
    }
  })

  it('reads multi-digit item and bullet indexes', () => {
    const item = { ...STAGED.experience[0]!, bullets: Array.from({ length: 101 }, () => 'b') }
    const wide = { ...STAGED, experience: Array.from({ length: 101 }, () => item) }
    expect(editPathCap('experience.10.bullets.10', wide)).toBe(RESUME_LIMITS.bullet)
    expect(editPathCap('experience.100.bullets.100', wide)).toBe(RESUME_LIMITS.bullet)
    expect(editPathCap('experience.10.bullets.101', wide)).toBeNull()
  })

  it('accepts summary and an in-bounds item as regenerate paths, nothing else', () => {
    expect(isRegeneratePath('summary', STAGED)).toBe(true)
    expect(isRegeneratePath('experience.0.bullets', STAGED)).toBe(true)
    expect(isRegeneratePath('experience.1.bullets', STAGED)).toBe(true)
    expect(isRegeneratePath('experience.2.bullets', STAGED)).toBe(false)
    expect(isRegeneratePath('experience.0.bullets.0', STAGED)).toBe(false)
    expect(isRegeneratePath('headline', STAGED)).toBe(false)
    expect(isRegeneratePath('experience.01.bullets', STAGED)).toBe(false)
  })
})

describe('ResumeVerificationService.confirm', () => {
  const input = { runId: RUN, version: 7 }

  it('promotes in one locked transaction with a CAS on run, version, status and template', async () => {
    const won = { ...ROW, verificationStatus: 'VERIFIED' }
    vi.mocked(markSeniorResumeDirty).mockClear()
    const { svc, s3, log } = service([OWNER, [{ key: 'resumes/r-1/live.pdf' }], [won]])
    const out = await svc.confirm(ROW, input, HR1, 'fp-1', OWNER_REF)
    expect(out).toBe(won)
    // SR-L-1: the promoted row is the `after` side, the pre-confirm row the `before` side; the
    // producer compares the matcher's skill read set across exactly that pair.
    expect(vi.mocked(markSeniorResumeDirty).mock.calls).toEqual([
      [expect.anything(), ROW.userId, { before: ROW, after: won }],
    ])
    expect(log.map((q) => [q.op, q.lock, q.inTransaction])).toEqual([
      ['select', 'share', true],
      ['select', 'update', true],
      ['update', undefined, true],
    ])
    // Backlog 442: the owner is read again under FOR SHARE, first, inside the transaction.
    expect(log[0]?.columns).toEqual(['displayName', 'email', 'legalFullName', 'phone', 'telegram'])
    expect(log[0]?.where?.params).toEqual([ROW.userId])
    const update = log[2]
    expect(update?.set).toMatchObject({
      pdfFingerprint: 'fp-1',
      pdfRenderStatus: 'READY',
      pdfRenderError: null,
      pdfRenderRunId: null,
      pdfRenderStartedAt: null,
      verifiedByUserId: HR1,
      verificationStatus: 'VERIFIED',
      verificationRunId: null,
      verificationKind: null,
      verificationTargetPath: null,
      verificationBaseVersion: null,
      verificationQueuedAt: null,
      verificationStartedAt: null,
      verificationErrorCode: null,
      updatedByUserId: HR1,
      ...CLEARED_STAGED,
    })
    expect(update?.set?.['verifiedAt']).toBeInstanceOf(Date)
    expect(update?.set?.['updatedAt']).toBe(update?.set?.['verifiedAt'])
    expect(update?.where?.sql).toContain('"template_source" is null')
    expect(update?.where?.sql).toContain('"verification_status" = $')
    expect(update?.where?.params).toEqual(
      expect.arrayContaining(['r-1', RUN, 7, 'AWAITING_CONFIRM', 'QUEUED', 'RUNNING']),
    )
    expect(update?.where?.sql).toContain('"status" not in')
    // the replaced live object goes after the commit
    expect(s3.delete).toHaveBeenCalledTimes(1)
    expect(s3.delete).toHaveBeenCalledWith('resumes/r-1/live.pdf')
  })

  it('locks the live key only, and promotes the staged columns with version + 1', async () => {
    const { svc, log } = service([OWNER, [{ key: null }], [ROW]])
    await svc.confirm(ROW, input, HR1, 'fp', OWNER_REF)
    expect(log[1]?.columns).toEqual(['key', 'header'])
    const set = log[2]?.set as Record<string, SQL>
    const compiled = (key: string) => dialect.sqlToQuery(set[key] as SQL).sql
    expect(compiled('content')).toBe('"senior_resumes"."staged_content"')
    expect(compiled('layout')).toBe('"senior_resumes"."staged_layout"')
    expect(compiled('templateName')).toBe('"senior_resumes"."staged_template_name"')
    expect(compiled('pdfS3Key')).toBe('"senior_resumes"."staged_pdf_s3_key"')
    expect(compiled('version')).toBe('"senior_resumes"."version" + 1')
    expect(compiled('verifiedVersion')).toBe('"senior_resumes"."version" + 1')
  })

  it.each([
    ['Latin', STAGED, true],
    ['Cyrillic', { ...STAGED, summary: 'Інженер' }, false],
    ['no', null, null],
  ])('stores whether the promoted text is Latin-script: %s text', async (_, staged, latin) => {
    const { svc, log } = service([OWNER, [{ key: null }], [ROW]])
    await svc.confirm({ ...ROW, stagedContent: staged }, input, HR1, 'fp', OWNER_REF)
    expect(log[2]?.set?.['verifiedTextLatin']).toBe(latin)
    expect(log[2]?.set?.['verifiedTextLatinAt']).toBe(log[2]?.set?.['verifiedAt'])
  })

  it('a row gone from the locked read still confirms and deletes nothing', async () => {
    const { svc, s3 } = service([OWNER, [], [ROW]])
    await expect(svc.confirm(ROW, input, HR1, 'fp', OWNER_REF)).resolves.toBe(ROW)
    expect(s3.delete).not.toHaveBeenCalled()
  })

  it('a CAS miss answers 409 and deletes nothing', async () => {
    const { svc, s3 } = service([OWNER, [{ key: 'resumes/r-1/live.pdf' }], []])
    await expectCode(svc.confirm(ROW, input, HR1, 'fp', OWNER_REF), 409, 'RESUME_CONFIRM_STALE')
    expect(s3.delete).not.toHaveBeenCalled()
  })

  it.each([
    ['a Telegram handle', { telegram: '@jane' }],
    ['a legal name', { legalFullName: 'Jana Kowalska' }],
    ['a display name', { displayName: 'Jane Smith' }],
  ])(
    '%s changed after the caller read the owner: 409 from the locked read, no UPDATE (backlog 442)',
    async (_l, change) => {
      const { svc, s3, log } = service([[{ ...OWNER[0], ...change }]])
      await expectCode(svc.confirm(ROW, input, HR1, 'fp', OWNER_REF), 409, 'RESUME_CONFIRM_STALE')
      expect(log.map((q) => [q.op, q.lock])).toEqual([
        ['select', 'share'],
        ['select', 'update'],
      ])
      expect(s3.delete).not.toHaveBeenCalled()
    },
  )

  it('a header override changed after the caller read the owner: 409, no UPDATE', async () => {
    const header = { ...EMPTY_RESUME_HEADER, phone: '+380 50 000 0000' }
    const { svc, s3, log } = service([OWNER, [{ key: 'resumes/r-1/live.pdf', header }]])
    await expectCode(svc.confirm(ROW, input, HR1, 'fp', OWNER_REF), 409, 'RESUME_CONFIRM_STALE')
    expect(log.map((q) => q.op)).toEqual(['select', 'select'])
    expect(s3.delete).not.toHaveBeenCalled()
  })

  it('the caller passes the resolved header: an override printed at both reads confirms', async () => {
    const header = { ...EMPTY_RESUME_HEADER, phone: '+380 50 000 0000' }
    const printed = { ...OWNER_REF, phone: '+380 50 000 0000' }
    const row = {
      ...ROW,
      verificationReport: { gates: [], fallbacks: [], ownerKey: renderOwnerKey(printed) },
    } as SeniorResume
    const { svc } = service([OWNER, [{ key: null, header }], [row]])
    await expect(svc.confirm(row, input, HR1, 'fp', printed)).resolves.toBe(row)
  })

  it('under a name override, a profile name edit since the run is 409 (the run redacted the old name)', async () => {
    const header = { ...EMPTY_RESUME_HEADER, displayName: 'Jane Override' }
    const printed = { ...OWNER_REF, displayName: 'Jane Override', profile: OWNER_REF }
    const row = {
      ...ROW,
      verificationReport: { gates: [], fallbacks: [], ownerKey: renderOwnerKey(printed) },
    } as SeniorResume
    // The caller read the same profile as the run; the locked read sees the edited one.
    const edited = [{ ...OWNER[0], displayName: 'Jane Smith' }]
    const { svc, s3 } = service([edited, [{ key: null, header }]])
    await expectCode(svc.confirm(row, input, HR1, 'fp', printed), 409, 'RESUME_CONFIRM_STALE')
    expect(s3.delete).not.toHaveBeenCalled()
    // the same profile at the locked read confirms: the locked key covers the profile too
    const same = service([OWNER, [{ key: null, header }], [row]])
    await expect(same.svc.confirm(row, input, HR1, 'fp', printed)).resolves.toBe(row)
  })

  it('an owner gone at the locked read: 409, no UPDATE', async () => {
    const { svc, log } = service([[]])
    await expectCode(svc.confirm(ROW, input, HR1, 'fp', OWNER_REF), 409, 'RESUME_CONFIRM_STALE')
    expect(log).toHaveLength(1)
  })

  it('a row with no live PDF deletes nothing after a confirm', async () => {
    const { svc, s3 } = service([OWNER, [{ key: null }], [ROW]])
    await svc.confirm(ROW, input, HR1, 'fp', OWNER_REF)
    expect(s3.delete).not.toHaveBeenCalled()
  })

  it('refuses before any query when the row is not AWAITING_CONFIRM or names another run', async () => {
    for (const row of [
      { ...ROW, verificationStatus: 'CHECKING' },
      { ...ROW, verificationRunId: 'a15e0000-0000-4000-8000-000000000002' },
    ] as SeniorResume[]) {
      const { svc, log } = service([])
      await expectCode(svc.confirm(row, input, HR1, 'fp', OWNER_REF), 409, 'RESUME_CONFIRM_STALE')
      expect(log).toHaveLength(0)
    }
  })

  it.each([
    ['a changed display name', { ...OWNER_REF, displayName: 'Jane Smith' }],
    ['a changed email', { ...OWNER_REF, email: 'jane@other.spec' }],
    ['a set legal name (backlog 442)', { ...OWNER_REF, legalFullName: 'Jana Kowalska' }],
    ['a set Telegram handle (backlog 442)', { ...OWNER_REF, telegram: '@jane' }],
  ])('%s since the run is 409 RESUME_CONFIRM_STALE before any query (B10)', async (_l, owner) => {
    const { svc, s3, log } = service([])
    await expectCode(svc.confirm(ROW, input, HR1, 'fp', owner), 409, 'RESUME_CONFIRM_STALE')
    expect(log).toHaveLength(0)
    expect(s3.delete).not.toHaveBeenCalled()
  })

  it.each([
    ['no report', null],
    ['a report from before the owner key', { gates: [], fallbacks: [] }],
    ['a malformed owner key', { gates: [], fallbacks: [], ownerKey: 7 }],
  ])('%s is 409 RESUME_CONFIRM_STALE: the run must be repeated', async (_l, verificationReport) => {
    const { svc, log } = service([])
    const row = { ...ROW, verificationReport } as unknown as SeniorResume
    await expectCode(svc.confirm(row, input, HR1, 'fp', OWNER_REF), 409, 'RESUME_CONFIRM_STALE')
    expect(log).toHaveLength(0)
  })
})

describe('ResumeVerificationService.editStagedField', () => {
  it('stages the edited text, records the editor and starts a staged-edit run', async () => {
    const row = {
      ...ROW,
      stagedEditedPaths: [
        { path: 'summary', userId: HR0 },
        { path: 'experience.0.bullets.1', userId: HR0 },
      ],
    } as unknown as SeniorResume
    const started = { ...row, verificationStatus: 'QUEUED' }
    const { svc, runner, log } = service([OWNER, [], [started]])
    const out = await svc.editStagedField(
      row,
      { runId: RUN, path: 'experience.0.bullets.1', text: 'Moved billing to PostgreSQL 16' },
      HR1,
    )
    expect(out).toBe(started)
    const update = log[2]
    expect(update?.op).toBe('update')
    const set = update?.set as Record<string, unknown>
    expect((set['stagedContent'] as ResumeContent).experience.map((e) => e.bullets)).toEqual([
      ['Led the payments team', 'Moved billing to PostgreSQL 16'],
      ['Built the billing service'],
    ])
    expect((set['stagedContent'] as ResumeContent).summary).toBe('Backend engineer.')
    expect(set['stagedEditedPaths']).toEqual([
      { path: 'summary', userId: HR0 },
      { path: 'experience.0.bullets.1', userId: HR1 },
    ])
    expect(set).toMatchObject({
      verificationStatus: 'QUEUED',
      verificationKind: 'staged-edit',
      verificationTargetPath: 'experience.0.bullets.1',
      verificationStartedAt: null,
      verificationErrorCode: null,
    })
    expect(set['verificationQueuedAt']).toBeInstanceOf(Date)
    const newRun = set['verificationRunId'] as string
    expect(newRun).toMatch(/^[0-9a-f-]{36}$/)
    expect(newRun).not.toBe(RUN)
    // CD-2: an extraction claimed after the read makes the start a miss.
    expect(update?.where?.params).toEqual(['r-1', RUN, 'AWAITING_CONFIRM', 'QUEUED', 'RUNNING'])
    expect(update?.where?.sql).toContain('"status" not in')
    expect(runner.run).toHaveBeenCalledWith('r-1', newRun)
  })

  it('rewrites the named item only, and the run base is the row version', async () => {
    const { svc, log } = service([OWNER, [], [ROW]])
    await svc.editStagedField(
      ROW,
      { runId: RUN, path: 'experience.1.bullets.0', text: 'New.' },
      'h',
    )
    const set = log[2]?.set as Record<string, unknown>
    expect((set['stagedContent'] as ResumeContent).experience.map((e) => e.bullets)).toEqual([
      ['Led the payments team', 'Moved billing to PostgreSQL'],
      ['New.'],
    ])
    expect(dialect.sqlToQuery(set['verificationBaseVersion'] as SQL).sql).toBe(
      '"senior_resumes"."version"',
    )
  })

  it('an owner with no user row adds no contact rule', async () => {
    const { svc, runner } = service([[], [ROW]])
    await svc.editStagedField(ROW, { runId: RUN, path: 'summary', text: 'Ask Jane Doe' }, 'h')
    expect(runner.run).toHaveBeenCalledTimes(1)
  })

  it('an empty text at a path that names no staged text is 400', async () => {
    const { svc, log } = service([])
    await expect(
      svc.editStagedField(ROW, { runId: RUN, path: 'headline', text: '' }, 'h'),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(log).toHaveLength(0)
  })

  it.each([
    ['summary', ''],
    ['summary', '   '],
    ['experience.0.bullets.1', ''],
    ['experience.0.bullets.1', ' \n '],
  ])('a blank text at %s (%j) is 400 and nothing is staged (FR-A-3)', async (path, text) => {
    const { svc, log, runner } = service([])
    await expect(svc.editStagedField(ROW, { runId: RUN, path, text }, 'h')).rejects.toBeInstanceOf(
      BadRequestException,
    )
    expect(log).toHaveLength(0)
    expect(runner.run).not.toHaveBeenCalled()
  })

  it('rewrites the summary only when the path is summary', async () => {
    const { svc, log } = service([OWNER, [], [ROW]])
    await svc.editStagedField(ROW, { runId: RUN, path: 'summary', text: 'New summary.' }, HR1)
    const staged = log[2]?.set?.['stagedContent'] as ResumeContent
    expect(staged.summary).toBe('New summary.')
    expect(staged.experience).toEqual(STAGED.experience)
  })

  it('a bullet at its cap is accepted, one over is 400', async () => {
    const ok = service([OWNER, [], [ROW]])
    const atCap = 'x'.repeat(RESUME_LIMITS.bullet)
    await ok.svc.editStagedField(
      ROW,
      { runId: RUN, path: 'experience.1.bullets.0', text: atCap },
      'h',
    )
    expect(ok.runner.run).toHaveBeenCalledTimes(1)
    const over = service([])
    await expect(
      over.svc.editStagedField(
        ROW,
        { runId: RUN, path: 'experience.1.bullets.0', text: `${atCap}x` },
        'h',
      ),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(over.log).toHaveLength(0)
  })

  it('Cyrillic → 422 NON_LATIN before any query', async () => {
    const { svc, log, runner } = service([])
    await expectCode(
      svc.editStagedField(ROW, { runId: RUN, path: 'summary', text: 'Бекенд' }, 'h'),
      422,
      'RESUME_STAGED_TEXT_INVALID',
      { reason: 'NON_LATIN' },
    )
    expect(log).toHaveLength(0)
    expect(runner.run).not.toHaveBeenCalled()
  })

  it('a contact of the senior → 422 CONTACT_IN_TEXT, the text never echoed, no write', async () => {
    for (const text of ['Mail jane@unit.spec today', 'Ask Jane Doe', 'Mail home@unit.spec']) {
      const { svc, log, runner } = service([OWNER, [{ email: 'home@unit.spec' }]])
      const err = await refusal(
        svc.editStagedField(ROW, { runId: RUN, path: 'summary', text }, 'h'),
      )
      expect(err.getStatus()).toBe(422)
      expect(err.getResponse()).toMatchObject({
        code: 'RESUME_STAGED_TEXT_INVALID',
        params: { reason: 'CONTACT_IN_TEXT' },
      })
      expect(JSON.stringify(err.getResponse())).not.toContain(text)
      expect(log.filter((q) => q.op === 'update')).toHaveLength(0)
      expect(runner.run).not.toHaveBeenCalled()
    }
  })

  it('a stale run id or a row not awaiting confirm → 409 before any query', async () => {
    const { svc, log } = service([])
    const other = 'a15e0000-0000-4000-8000-000000000002'
    await expectCode(
      svc.editStagedField(ROW, { runId: other, path: 'summary', text: 'x' }, 'h'),
      409,
      'RESUME_CONFIRM_STALE',
    )
    await expectCode(
      svc.editStagedField(
        { ...ROW, verificationStatus: 'QUEUED' } as SeniorResume,
        { runId: RUN, path: 'summary', text: 'x' },
        'h',
      ),
      409,
      'RESUME_CONFIRM_STALE',
    )
    expect(log).toHaveLength(0)
  })

  it('an awaiting row whose staged content does not parse → 409 before any query', async () => {
    const { svc, log } = service([])
    const broken = { ...ROW, stagedContent: { summary: 1 } } as unknown as SeniorResume
    await expectCode(
      svc.editStagedField(broken, { runId: RUN, path: 'summary', text: 'x' }, 'h'),
      409,
      'RESUME_CONFIRM_STALE',
    )
    await expectCode(
      svc.regenerateStagedField(broken, { runId: RUN, path: 'summary' }),
      409,
      'RESUME_CONFIRM_STALE',
    )
    expect(log).toHaveLength(0)
  })

  it('a start UPDATE that matches nothing → 409 and no run', async () => {
    const { svc, runner } = service([OWNER, [], []])
    await expectCode(
      svc.editStagedField(ROW, { runId: RUN, path: 'summary', text: 'New.' }, 'h'),
      409,
      'RESUME_CONFIRM_STALE',
    )
    expect(runner.run).not.toHaveBeenCalled()
  })
})

describe('ResumeVerificationService.regenerateStagedField', () => {
  const edited = [
    { path: 'summary', userId: HR0 },
    { path: 'experience.0.bullets.0', userId: HR0 },
    { path: 'experience.0.bullets.1', userId: HR0 },
    { path: 'experience.1.bullets.0', userId: HR0 },
    { path: 'experience.0.bulletsx', userId: HR0 },
  ]
  const row = { ...ROW, stagedEditedPaths: edited } as unknown as SeniorResume

  it('starts an item run and drops every edit under the path', async () => {
    const { svc, runner, log } = service([[row]])
    await svc.regenerateStagedField(row, { runId: RUN, path: 'experience.0.bullets' })
    const set = log[0]?.set as Record<string, unknown>
    expect(set['stagedEditedPaths']).toEqual([
      { path: 'summary', userId: HR0 },
      { path: 'experience.1.bullets.0', userId: HR0 },
      { path: 'experience.0.bulletsx', userId: HR0 },
    ])
    expect(set).toMatchObject({
      verificationKind: 'item',
      verificationTargetPath: 'experience.0.bullets',
    })
    expect(set['stagedContent']).toBeUndefined()
    expect(runner.run).toHaveBeenCalledWith('r-1', set['verificationRunId'])
  })

  it('regenerating the summary drops the summary edit only', async () => {
    const { svc, log } = service([[row]])
    await svc.regenerateStagedField(row, { runId: RUN, path: 'summary' })
    expect(log[0]?.set?.['stagedEditedPaths']).toEqual(edited.slice(1))
  })

  it('a bullet path is not a regenerate path (400, no query)', async () => {
    const { svc, log } = service([])
    await expect(
      svc.regenerateStagedField(row, { runId: RUN, path: 'experience.0.bullets.0' }),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(log).toHaveLength(0)
  })
})

describe('leading-zero staged paths (SR-H-1) → 400, no query, no run', () => {
  it('edit refuses experience.01.bullets.0 and experience.0.bullets.00', async () => {
    for (const path of ['experience.01.bullets.0', 'experience.0.bullets.00']) {
      const { svc, log, runner } = service([])
      await expect(
        svc.editStagedField(ROW, { runId: RUN, path, text: 'Led the team' }, 'h'),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(log).toHaveLength(0)
      expect(runner.run).not.toHaveBeenCalled()
    }
  })

  it('regenerate refuses experience.01.bullets', async () => {
    const { svc, log, runner } = service([])
    await expect(
      svc.regenerateStagedField(ROW, { runId: RUN, path: 'experience.01.bullets' }),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(log).toHaveLength(0)
    expect(runner.run).not.toHaveBeenCalled()
  })
})

describe('an extraction in flight: staged edit, regenerate and confirm are 409 busy (CD-2)', () => {
  it.each(['QUEUED', 'RUNNING'])(
    'extraction %s → 409 RESUME_VERIFICATION_BUSY, no query',
    async (status) => {
      const { svc, log, runner } = service([])
      const row = { ...ROW, status } as unknown as SeniorResume
      await expectCode(
        svc.editStagedField(row, { runId: RUN, path: 'summary', text: 'New.' }, 'h'),
        409,
        'RESUME_VERIFICATION_BUSY',
      )
      await expectCode(
        svc.regenerateStagedField(row, { runId: RUN, path: 'summary' }),
        409,
        'RESUME_VERIFICATION_BUSY',
      )
      await expectCode(
        svc.confirm(row, { runId: RUN, version: 7 }, HR1, 'fp-1', OWNER_REF),
        409,
        'RESUME_VERIFICATION_BUSY',
      )
      expect(log).toHaveLength(0)
      expect(runner.run).not.toHaveBeenCalled()
    },
  )
})

describe('a staged run snapshots the result it replaces (FR-A-2)', () => {
  const row = {
    ...ROW,
    stagedLayout: { density: 'compact' },
    stagedTemplateName: 'modern',
    stagedEditedPaths: [{ path: 'summary', userId: HR0 }],
    verificationKind: 'full',
    verificationTargetPath: null,
    verificationBaseVersion: 7,
  } as unknown as SeniorResume
  const SNAPSHOT = {
    content: STAGED,
    layout: { density: 'compact' },
    templateName: 'modern',
    pdfKey: 'resumes/r-1/staged/run.pdf',
    editedPaths: [{ path: 'summary', userId: HR0 }],
    runId: RUN,
    kind: 'full',
    targetPath: null,
    baseVersion: 7,
    report: ROW.verificationReport,
  }

  it('staged-edit: the start UPDATE writes the previous staged result', async () => {
    const { svc, log } = service([OWNER, [], [row]])
    await svc.editStagedField(row, { runId: RUN, path: 'summary', text: 'New summary.' }, HR1)
    expect(log[2]?.set?.['stagedPrevious']).toEqual(SNAPSHOT)
  })

  it('item: the start UPDATE writes the previous staged result', async () => {
    const { svc, log } = service([[row]])
    await svc.regenerateStagedField(row, { runId: RUN, path: 'summary' })
    expect(log[0]?.set?.['stagedPrevious']).toEqual(SNAPSHOT)
  })
})

// PR #1580 round 2 (SR-M-R2-2): a MANAGER's write gate runs inside each write's transaction, before
// its first query there; a refused gate writes nothing. The gate records how many queries ran before it.
describe('the MANAGER write gate on confirm, staged edit and regenerate', () => {
  const EDIT = { runId: RUN, path: 'summary', text: 'Backend engineer, payments.' }
  const ops = {
    // Confirm: the owner (FOR SHARE) and the live key (FOR UPDATE) are read inside the transaction.
    confirm: {
      results: [OWNER, [{ key: null }], [ROW]],
      before: 0,
      run: (svc: ResumeVerificationService, gate: never) =>
        svc.confirm(ROW, { runId: RUN, version: 7 }, HR1, 'fp', OWNER_REF, gate),
    },
    // A staged edit reads the owner's contacts on the pool first (two queries), then writes.
    edit: {
      results: [OWNER, [], [ROW]],
      before: 2,
      run: (svc: ResumeVerificationService, gate: never) =>
        svc.editStagedField(ROW, EDIT, HR1, gate),
    },
    regenerate: {
      results: [[ROW]],
      before: 0,
      run: (svc: ResumeVerificationService, gate: never) =>
        svc.regenerateStagedField(ROW, { runId: RUN, path: 'summary' }, gate),
    },
  }

  it.each(Object.keys(ops) as (keyof typeof ops)[])(
    '%s: the gate runs once, then every later query is on the transaction',
    async (op) => {
      const { svc, log } = service(ops[op].results)
      const seen: number[] = []
      const gate = vi.fn(async (_tx: unknown) => void seen.push(log.length))
      await ops[op].run(svc, gate as never)
      expect(gate).toHaveBeenCalledTimes(1)
      // CR-L-R3-1 (PR #1580 round 3): the gate gets the transaction handle; the pool has `transaction`.
      expect(gate.mock.calls[0]?.[0]).toMatchObject({ update: expect.any(Function) })
      expect(gate.mock.calls[0]?.[0]).not.toHaveProperty('transaction')
      expect(seen).toEqual([ops[op].before])
      const after = log.slice(ops[op].before)
      expect(after.length).toBeGreaterThan(0)
      expect(after.every((q) => q.inTransaction)).toBe(true)
    },
  )

  it.each(Object.keys(ops) as (keyof typeof ops)[])(
    '%s: a refused gate writes nothing and starts no run',
    async (op) => {
      const { svc, log, runner } = service(ops[op].results)
      const refused = new Error('MANAGER_USER_NOT_EXCLUSIVE')
      await expect(ops[op].run(svc, (() => Promise.reject(refused)) as never)).rejects.toBe(refused)
      expect(log.filter((q) => q.op === 'update')).toEqual([])
      expect(runner.run).not.toHaveBeenCalled()
    },
  )
})
