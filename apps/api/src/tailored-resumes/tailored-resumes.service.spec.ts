import '../test/__test-helpers__/stub-heavy-packages'
import { HttpException, Logger } from '@nestjs/common'
import { EMPTY_RESUME_CONTENT, type SessionUser } from '@crm/shared'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { detailDto, pdfAnswer, rowDto, TailoredResumesService } from './tailored-resumes.service'

const authorizeSenior = vi.fn()
const visibleSeniors = vi.fn()
const startRun = vi.fn()
const loadOpportunity = vi.fn()
const assertUnderDailyCap = vi.fn()
const lockDailyCap = vi.fn()
const applyEdit = vi.fn()
vi.mock('./tailored-edit', () => ({
  applyEdit: (...a: unknown[]) => applyEdit(...a),
}))
vi.mock('./tailored-cap', () => ({
  assertUnderDailyCap: (...a: unknown[]) => assertUnderDailyCap(...a),
  lockDailyCap: (...a: unknown[]) => lockDailyCap(...a),
}))
vi.mock('./tailored-access', () => ({
  authorizeSenior: (...a: unknown[]) => authorizeSenior(...a),
  visibleSeniors: (...a: unknown[]) => visibleSeniors(...a),
}))
vi.mock('./tailored-run', async (orig) => ({
  ...(await orig<object>()),
  startRun: (...a: unknown[]) => startRun(...a),
}))
vi.mock('../job-sourcing/runtime/production-catalog', () => ({
  productionLedgerCatalog: () => ({ onDemandTypes: () => ['GREENHOUSE_ATS'] }),
}))
vi.mock('../job-sourcing/runtime/recompute-inputs', async (orig) => ({
  ...(await orig<object>()),
  loadOpportunity: (...a: unknown[]) => loadOpportunity(...a),
}))

const OPP = '0b5e0000-0000-4000-8000-0000000000a1'
const S1 = '0b5e0000-0000-4000-8000-000000000001'
const S2 = '0b5e0000-0000-4000-8000-000000000002'
const ROW = '0b5e0000-0000-4000-8000-0000000000f1'
const RUN = '0b5e0000-0000-4000-8000-0000000000e1'
const TEAM = { kind: 'TEAM', teamId: '0b5e0000-0000-4000-8000-0000000000c1' } as const
const hr = { id: '0b5e0000-0000-4000-8000-0000000000d1', role: 'HR' } as SessionUser
const dialect = new PgDialect()
const content = {
  ...EMPTY_RESUME_CONTENT,
  summary: 'Builds APIs.',
  skills: ['Go'],
  experience: [{ company: 'Acme', role: 'Dev', period: '2020', bullets: ['Shipped'] }],
}
const verification = {
  gates: [],
  revertedPaths: [],
  keptFromBase: 2,
  coverage: { matched: ['Go'], total: 3 },
  gaps: ['Rust'],
  injectionSuspected: false,
  postingPartial: true,
  postingTruncated: false,
  routes: [],
}

type Rows = Record<string, unknown>[]
type Answers = { tailored?: Rows; people?: Rows; pending?: Rows; texts?: Rows }

function fakeDb(a: Answers = {}) {
  const sqls: string[] = []
  const params: unknown[][] = []
  const execute = vi.fn(async (query: SQL) => {
    const { sql: text, params: values } = dialect.sqlToQuery(query)
    sqls.push(text)
    params.push(values)
    if (/FROM tailored_resumes/.test(text)) return { rows: a.tailored ?? [] }
    if (/FROM users u/.test(text)) return { rows: a.people ?? [] }
    if (/FROM job_dirty_work/.test(text)) return { rows: a.pending ?? [] }
    if (/FROM senior_resumes/.test(text)) return { rows: a.texts ?? [] }
    return { rows: [] }
  })
  const tx = { execute }
  const transaction = vi.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx))
  return { db: { execute, transaction }, sqls, params, execute, transaction, tx }
}

const person = (over: Record<string, unknown> = {}) => ({
  id: S1,
  display_name: 'Tara Prep',
  version: 3,
  verification_status: 'VERIFIED',
  text_latin: true,
  ...over,
})

const opportunity = (over: Record<string, unknown> = {}) => ({
  revision: 7,
  canonical: { fields: { title: 'Senior Dev' } },
  onDemandMissing: [],
  ...over,
})

function make(a: Answers = {}, cap?: number) {
  const db = fakeDb(a)
  const scopes = {
    resolve: vi.fn(async (_u?: unknown, _t?: unknown, _d?: unknown): Promise<unknown> => TEAM),
    // single-team fake: the union entry points answer exactly what `resolve` answers
    resolveView: vi.fn((u?: unknown, t?: unknown, d?: unknown) => scopes.resolve(u, t, d)),
    resolveWrite: vi.fn((u?: unknown, t?: unknown, d?: unknown, _pick?: unknown) =>
      scopes.resolve(u, t, d),
    ),
    assertVisible: vi.fn(async () => undefined),
    policy: vi.fn(<T>(fn: () => Promise<T>) => fn()),
  }
  const audit = { record: vi.fn(async (_entry?: unknown) => undefined) }
  const s3 = { getObject: vi.fn(async () => Buffer.from('%PDF')) }
  const runner = { enqueue: vi.fn(), renderEdit: vi.fn() }
  const config = cap === undefined ? undefined : { get: vi.fn(() => cap) }
  const svc = new TailoredResumesService(
    db as never,
    scopes as never,
    audit as never,
    s3 as never,
    runner as never,
    config as never,
  )
  svc.onDemandTypes = () => ['DOU'] as never
  return { svc, db, scopes, audit, s3, runner, config }
}

const codeOf = (e: unknown): { status: number; body: Record<string, unknown> } =>
  e instanceof HttpException
    ? { status: e.getStatus(), body: e.getResponse() as Record<string, unknown> }
    : { status: -1, body: { err: String(e) } }

const fail = (p: Promise<unknown>) =>
  p.then(() => ({ status: 0, body: {} as Record<string, unknown> }), codeOf)

beforeEach(() => {
  vi.clearAllMocks()
  authorizeSenior.mockResolvedValue(TEAM)
  loadOpportunity.mockResolvedValue(opportunity())
})

describe('rowDto', () => {
  const base = { version: 3, verificationStatus: 'VERIFIED', textLatin: true }
  const tara = { displayName: 'Tara', base }
  const published = {
    runStatus: 'SUCCEEDED',
    runStage: null,
    runErrorCode: null,
    published: true,
    content,
    pdfStatus: 'READY',
    pdfRenderId: null,
    baseVersion: 3,
    opportunityRevision: 7,
  } as const

  it('no row: idle, unpublished, eligibility from the base', () => {
    expect(
      rowDto({ seniorId: S1, row: undefined, person: tara, revision: 7, pending: false }),
    ).toEqual({
      seniorId: S1,
      eligibility: 'READY',
      runStatus: null,
      runStage: null,
      runErrorCode: null,
      published: false,
      pdfStatus: 'IDLE',
      pdfRenderId: null,
      baseChanged: false,
    })
  })

  it('a pending posting fetch is POSTING_PENDING; no base or no senior is NO_VERIFIED_RESUME', () => {
    const r = (person: { displayName: string; base?: typeof base } | undefined, pending: boolean) =>
      rowDto({ seniorId: S1, row: undefined, person: person as never, revision: 7, pending })
        .eligibility
    expect(r(tara, true)).toBe('POSTING_PENDING')
    expect(r({ displayName: 'Tara' }, false)).toBe('NO_VERIFIED_RESUME')
    expect(r(undefined, false)).toBe('NO_VERIFIED_RESUME')
    expect(r({ displayName: 'Тара', base }, false)).toBe('NON_LATIN_NAME')
  })

  it('baseChanged: the base version or the opportunity revision moved, only for a published row', () => {
    const changed = (
      row: Record<string, unknown>,
      b: typeof base | undefined = base,
      revision = 7,
    ) =>
      rowDto({
        seniorId: S1,
        row: row as never,
        person: { displayName: 'Tara', base: b },
        revision,
        pending: false,
      }).baseChanged
    expect(changed(published)).toBe(false)
    expect(changed(published, { ...base, version: 4 })).toBe(true)
    expect(changed(published, base, 8)).toBe(true)
    expect(
      rowDto({
        seniorId: S1,
        row: published as never,
        person: undefined,
        revision: 7,
        pending: false,
      }).baseChanged,
    ).toBe(true)
    expect(
      rowDto({
        seniorId: S1,
        row: published as never,
        person: { displayName: 'Tara', base: undefined },
        revision: 7,
        pending: false,
      }).baseChanged,
    ).toBe(true)
    expect(changed({ ...published, published: false, content: null, baseVersion: null })).toBe(
      false,
    )
    expect(
      changed({ ...published, published: false, content: null, baseVersion: null }, base, 8),
    ).toBe(false)
    expect(
      rowDto({ seniorId: S1, row: published as never, person: tara, revision: 7, pending: false })
        .published,
    ).toBe(true)
  })

  it('carries the run and render columns of the row', () => {
    const row = {
      ...published,
      runStatus: 'RUNNING',
      runStage: 'GENERATE',
      runErrorCode: 'BASE_CHANGED',
      pdfStatus: 'RUNNING',
      pdfRenderId: RUN,
    }
    expect(
      rowDto({ seniorId: S1, row: row as never, person: tara, revision: 7, pending: false }),
    ).toMatchObject({
      runStatus: 'RUNNING',
      runStage: 'GENERATE',
      runErrorCode: 'BASE_CHANGED',
      published: true,
      pdfStatus: 'RUNNING',
      pdfRenderId: RUN,
    })
  })
})

describe('detailDto', () => {
  // Built inside each test: a throw at collection time would hide every test of this file.
  const row0 = () =>
    rowDto({ seniorId: S1, row: undefined, person: undefined, revision: 1, pending: false })

  it('nothing published: every published field is null', () => {
    expect(detailDto(row0(), undefined)).toMatchObject({
      coverLetter: null,
      editable: null,
      summary: null,
      generatedAt: null,
      editedAt: null,
    })
  })

  it('a published variant: editable fields, the short summary and ISO times', () => {
    const at = new Date('2026-11-20T10:00:00.000Z')
    const got = detailDto(row0(), {
      content,
      coverLetter: 'Dear Hiring Team,',
      verification,
      generatedAt: at,
      editedAt: null,
    } as never)
    expect(got.coverLetter).toBe('Dear Hiring Team,')
    expect(got.editable).toEqual({
      summary: 'Builds APIs.',
      skills: ['Go'],
      experience: [{ company: 'Acme', role: 'Dev', period: '2020', bullets: ['Shipped'] }],
    })
    expect(got.summary).toEqual({
      keptFromBase: 2,
      gaps: ['Rust'],
      coverage: { matched: ['Go'], total: 3 },
      postingPartial: true,
    })
    expect(got.generatedAt).toBe('2026-11-20T10:00:00.000Z')
    expect(got.editedAt).toBeNull()
  })

  it('content without verification keeps the summary null', () => {
    const got = detailDto(row0(), {
      content,
      coverLetter: null,
      verification: null,
      generatedAt: null,
      editedAt: new Date('2026-11-21T00:00:00.000Z'),
    } as never)
    expect(got.summary).toBeNull()
    expect(got.editedAt).toBe('2026-11-21T00:00:00.000Z')
  })
})

describe('pdfAnswer', () => {
  const r = (over: Record<string, unknown>) =>
    pdfAnswer({ runStatus: null, pdfStatus: 'IDLE', pdfS3Key: null, ...over } as never)
  it('a render in flight is pending even with an old key', () => {
    expect(r({ pdfStatus: 'QUEUED', pdfS3Key: 'k' })).toEqual({ kind: 'PENDING' })
    expect(r({ pdfStatus: 'RUNNING', pdfS3Key: 'k' })).toEqual({ kind: 'PENDING' })
  })
  it('during a regenerate the previous PDF is served', () => {
    expect(r({ runStatus: 'RUNNING', pdfStatus: 'READY', pdfS3Key: 'k' })).toEqual({
      kind: 'SERVE',
      key: 'k',
    })
  })
  it('the first run is pending; nothing at all is 404', () => {
    expect(r({ runStatus: 'QUEUED' })).toEqual({ kind: 'PENDING' })
    expect(r({ runStatus: 'RUNNING' })).toEqual({ kind: 'PENDING' })
    expect(r({ runStatus: 'FAILED' })).toEqual({ kind: 'NONE' })
    expect(pdfAnswer(undefined)).toEqual({ kind: 'NONE' })
  })
})

describe('generate (POST)', () => {
  const body = { overwrite: false }

  it('STARTED: authorizes in the tx, starts from the base version, audits ids only, enqueues after commit', async () => {
    const { svc, db, audit, runner } = make({ people: [person()] })
    let committed = false
    db.transaction.mockImplementation(async (cb) => {
      const out = await cb(db.tx)
      committed = true
      return out
    })
    runner.enqueue.mockImplementation(() => expect(committed).toBe(true))
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: RUN })
    expect(await svc.generate(hr, OPP, S1.toUpperCase(), { ...body, teamId: TEAM.teamId })).toEqual(
      { runId: RUN },
    )
    expect(authorizeSenior).toHaveBeenCalledWith(
      expect.anything(),
      hr,
      OPP,
      S1,
      TEAM.teamId,
      db.tx,
      'write',
    )
    expect(startRun).toHaveBeenCalledWith(db.tx, {
      opportunityId: OPP,
      seniorId: S1,
      userId: hr.id,
      baseVersion: 3,
      overwrite: false,
    })
    expect(audit.record).toHaveBeenCalledWith(
      {
        actorId: hr.id,
        targetId: S1,
        action: 'tailored_resume_generate',
        changes: {
          opportunityId: { before: null, after: OPP },
          teamId: { before: null, after: TEAM.teamId },
          runId: { before: null, after: RUN },
          overwrite: { before: null, after: false },
        },
      },
      db.tx,
    )
    expect(runner.enqueue).toHaveBeenCalledWith(ROW, RUN)
    expect(loadOpportunity).toHaveBeenCalledWith(db.tx, OPP, ['DOU'])
    // both reads ask for exactly this senior; no record is missing, so no dirty-work read
    expect(db.params.filter((p) => p.includes(JSON.stringify([S1])))).toHaveLength(2)
    expect(db.sqls.some((s) => /job_dirty_work/.test(s))).toBe(false)
  })

  it('the default on-demand types come from the production catalog', () => {
    const svc = new TailoredResumesService(
      ...([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ] as unknown as ConstructorParameters<typeof TailoredResumesService>),
    )
    expect(svc.onDemandTypes()).toEqual(['GREENHOUSE_ATS'])
  })

  it('a senior the read no longer finds is 422 NO_VERIFIED_RESUME, nothing starts', async () => {
    const { svc } = make({ people: [] })
    const got = await fail(svc.generate(hr, OPP, S1, body))
    expect([got.status, got.body['params']]).toEqual([422, { eligibility: 'NO_VERIFIED_RESUME' }])
    expect(startRun).not.toHaveBeenCalled()
  })

  it('a STUDIO scope audits teamId "studio"', async () => {
    const { svc, audit } = make({ people: [person()] })
    authorizeSenior.mockResolvedValueOnce({ kind: 'STUDIO' })
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: RUN })
    await svc.generate(hr, OPP, S1, { overwrite: true })
    expect(audit.record.mock.calls[0]?.[0]).toMatchObject({
      changes: {
        teamId: { before: null, after: 'studio' },
        overwrite: { before: null, after: true },
      },
    })
  })

  it('an active run answers 202 with it before starting: no start, no audit, no enqueue', async () => {
    const { svc, audit, runner } = make({
      people: [person()],
      tailored: [{ id: ROW, senior_user_id: S1, run_status: 'RUNNING', run_id: RUN }],
    })
    expect(await svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    expect(startRun).not.toHaveBeenCalled()
    expect(audit.record).not.toHaveBeenCalled()
    expect(runner.enqueue).not.toHaveBeenCalled()
  })

  it('a QUEUED run is active too; a finished one is not', async () => {
    const queued = make({
      people: [person()],
      tailored: [{ id: ROW, senior_user_id: S1, run_status: 'QUEUED', run_id: RUN }],
    })
    expect(await queued.svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    expect(startRun).not.toHaveBeenCalled()
    const done = make({
      people: [person()],
      tailored: [{ id: ROW, senior_user_id: S1, run_status: 'FAILED', run_id: RUN }],
    })
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: 'n' })
    expect(await done.svc.generate(hr, OPP, S1, body)).toEqual({ runId: 'n' })
  })

  it('startRun ACTIVE (a racing POST won) answers 202 with that run, no audit, no enqueue', async () => {
    const { svc, audit, runner } = make({ people: [person()] })
    startRun.mockResolvedValueOnce({ kind: 'ACTIVE', rowId: ROW, runId: RUN })
    expect(await svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    expect(audit.record).not.toHaveBeenCalled()
    expect(runner.enqueue).not.toHaveBeenCalled()
  })

  it.each(['PUBLISHED', 'RENDERING', 'BUSY'])(
    'C5: startRun CONFLICT %s is the retryable 409, never a 500',
    async (reason) => {
      const { svc, runner } = make({ people: [person()] })
      startRun.mockResolvedValueOnce({ kind: 'CONFLICT', reason })
      const got = await fail(svc.generate(hr, OPP, S1, body))
      expect(got.status).toBe(409)
      expect(got.body).toMatchObject({ code: 'TAILORED_RESUME_CONFLICT' })
      expect(runner.enqueue).not.toHaveBeenCalled()
    },
  )

  it('eligibility POSTING_PENDING is 422 with params.eligibility, before any start', async () => {
    const { svc } = make({ people: [person()], pending: [{ one: 1 }] })
    loadOpportunity.mockResolvedValue(
      opportunity({ onDemandMissing: [{ recordId: ROW, version: 4 }] }),
    )
    const got = await fail(svc.generate(hr, OPP, S1, body))
    expect(got.status).toBe(422)
    expect(got.body).toMatchObject({
      code: 'TAILORED_RESUME_NOT_ELIGIBLE',
      params: { eligibility: 'POSTING_PENDING' },
    })
    expect(startRun).not.toHaveBeenCalled()
  })

  it('a missing record of a pending fetch (no PENDING/CLAIMED row) is READY', async () => {
    const { svc, db } = make({ people: [person()], pending: [] })
    loadOpportunity.mockResolvedValue(
      opportunity({ onDemandMissing: [{ recordId: ROW, version: 4 }] }),
    )
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: RUN })
    expect(await svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    const pendingSql = db.sqls.find((s) => /FROM job_dirty_work/.test(s)) ?? ''
    expect(pendingSql).toMatch(/status IN \('PENDING', 'CLAIMED'\)/)
    expect(pendingSql).toMatch(/entity_kind = 'SOURCE_RECORD'/)
  })

  it('no base resume is 422 NO_VERIFIED_RESUME; an unverified base too', async () => {
    const none = make({
      people: [person({ version: null, verification_status: null, text_latin: null })],
    })
    expect((await fail(none.svc.generate(hr, OPP, S1, body))).body).toMatchObject({
      params: { eligibility: 'NO_VERIFIED_RESUME' },
    })
    const draft = make({ people: [person({ verification_status: 'DRAFT' })] })
    expect((await fail(draft.svc.generate(hr, OPP, S1, body))).status).toBe(422)
  })

  it('POST uses a computed answer without storing it: no lock on the base resume', async () => {
    const texts = [{ user_id: S1, content, verified_at: '2026-12-01 10:00:00+00' }]
    const { svc, db } = make({ people: [person({ text_latin: null })], texts })
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: RUN })
    expect(await svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    expect(db.sqls.some((s) => /UPDATE senior_resumes/.test(s))).toBe(false)
  })

  it('a malformed senior id or a gone opportunity is the uniform 404', async () => {
    const { svc } = make({ people: [person()] })
    const bad = await fail(svc.generate(hr, OPP, 'nope', body))
    expect(bad.status).toBe(404)
    expect(bad.body).toMatchObject({ code: 'JOB_OPPORTUNITY_NOT_FOUND' })
    expect(authorizeSenior).not.toHaveBeenCalled()
    loadOpportunity.mockResolvedValueOnce(null)
    expect((await fail(svc.generate(hr, OPP, S1, body))).status).toBe(404)
  })

  it('a throwing audit insert rolls back: the error surfaces and nothing is enqueued', async () => {
    const { svc, audit, runner } = make({ people: [person()] })
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: RUN })
    audit.record.mockRejectedValueOnce(new Error('insert failed'))
    expect((await fail(svc.generate(hr, OPP, S1, body))).body).toEqual({
      err: 'Error: insert failed',
    })
    expect(runner.enqueue).not.toHaveBeenCalled()
  })

  it('a deadlock gets one rerun; a second is the retryable 409', async () => {
    const deadlock = Object.assign(new Error('deadlock'), { code: '40P01' })
    const { svc, db } = make({ people: [person()] })
    startRun.mockRejectedValueOnce(deadlock)
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: RUN })
    expect(await svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    expect(db.transaction).toHaveBeenCalledTimes(2)
    startRun.mockRejectedValueOnce(deadlock).mockRejectedValueOnce(deadlock)
    const got = await fail(svc.generate(hr, OPP, S1, body))
    expect(got.status).toBe(409)
    expect(got.body).toMatchObject({ code: 'TAILORED_RESUME_CONFLICT' })
  })

  it('the daily cap runs in the POST tx after eligibility, before startRun, keyed by the team', async () => {
    const { svc, db } = make({ people: [person()] })
    const order: string[] = []
    assertUnderDailyCap.mockImplementationOnce(async () => void order.push('cap'))
    startRun.mockImplementationOnce(async () => {
      order.push('start')
      return { kind: 'STARTED', rowId: ROW, runId: RUN }
    })
    const before = Date.now()
    await svc.generate(hr, OPP, S1, body)
    expect(order).toEqual(['cap', 'start'])
    const [tx, key, cap, now] = assertUnderDailyCap.mock.calls[0] as [unknown, string, number, Date]
    expect([tx, key, cap]).toEqual([db.tx, TEAM.teamId, 50])
    expect(now.getTime()).toBeGreaterThanOrEqual(before)
    expect(now.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('the scope lock is taken before the active-run read, in the POST tx (double click at the cap)', async () => {
    const { svc, db } = make({
      people: [person()],
      tailored: [{ id: ROW, senior_user_id: S1, run_status: 'RUNNING', run_id: RUN }],
    })
    expect(await svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    expect(lockDailyCap.mock.calls).toEqual([[db.tx, TEAM.teamId]])
    const firstRead = db.execute.mock.invocationCallOrder[0] as number
    expect(lockDailyCap.mock.invocationCallOrder[0]).toBeLessThan(firstRead)
  })

  it('an ADMIN studio POST counts under "studio"; the configured cap is used', async () => {
    const { svc, config } = make({ people: [person()] }, 7)
    authorizeSenior.mockResolvedValueOnce({ kind: 'STUDIO' })
    startRun.mockResolvedValueOnce({ kind: 'STARTED', rowId: ROW, runId: RUN })
    await svc.generate(hr, OPP, S1, body)
    expect(assertUnderDailyCap.mock.calls[0]?.slice(1, 3)).toEqual(['studio', 7])
    expect(lockDailyCap.mock.calls[0]?.[1]).toBe('studio')
    expect(config?.get).toHaveBeenCalledWith('TAILORED_RESUME_DAILY_TEAM_CAP', { infer: true })
  })

  it('at the cap: 429, no start, no audit, no enqueue', async () => {
    const { svc, audit, runner } = make({ people: [person()] })
    const { apiError } = await import('../common/api-error')
    assertUnderDailyCap.mockRejectedValueOnce(apiError('TAILORED_RESUME_DAILY_CAP', 429))
    const got = await fail(svc.generate(hr, OPP, S1, body))
    expect([got.status, got.body['code']]).toEqual([429, 'TAILORED_RESUME_DAILY_CAP'])
    expect(startRun).not.toHaveBeenCalled()
    expect(audit.record).not.toHaveBeenCalled()
    expect(runner.enqueue).not.toHaveBeenCalled()
  })

  it('team at the cap + an active run → 202 with that run; the cap is never asked', async () => {
    const { svc } = make({
      people: [person()],
      tailored: [{ id: ROW, senior_user_id: S1, run_status: 'RUNNING', run_id: RUN }],
    })
    assertUnderDailyCap.mockRejectedValue(new Error('must not be called'))
    expect(await svc.generate(hr, OPP, S1, body)).toEqual({ runId: RUN })
    expect(assertUnderDailyCap).not.toHaveBeenCalled()
    assertUnderDailyCap.mockReset()
  })
})

/** The state columns every non-detail read selects (Sonnet 2), in their order. */
const STATE = [
  'senior_user_id',
  'run_status',
  'run_id',
  'run_stage',
  'run_error_code',
  'pdf_status',
  'pdf_render_id',
  'pdf_s3_key',
  'base_version',
  'opportunity_revision',
  'generated_at',
  'edited_at',
  'content IS NOT NULL AS published',
].join(', ')

describe('list (batch GET)', () => {
  const ids = (n: number) =>
    Array.from({ length: n }, (_, i) => `0b5e0000-0000-4000-8000-${String(i).padStart(12, '0')}`)

  it('a fixed number of queries for 1 and for 100 seniors, and it never enqueues', async () => {
    const one = make({ people: [person()] })
    visibleSeniors.mockResolvedValueOnce(ids(1))
    await one.svc.list(hr, OPP, { seniorIds: ids(1) })
    const hundred = make({ people: ids(100).map((id) => person({ id })) })
    visibleSeniors.mockResolvedValueOnce(ids(100))
    const rows = await hundred.svc.list(hr, OPP, { seniorIds: ids(100) })
    expect(rows).toHaveLength(100)
    expect(one.db.execute.mock.calls.length).toBeGreaterThan(0)
    expect(hundred.db.execute).toHaveBeenCalledTimes(one.db.execute.mock.calls.length)
    expect(hundred.runner.enqueue).not.toHaveBeenCalled()
    expect(hundred.db.transaction).not.toHaveBeenCalled()
  })

  it('Sonnet 2: the batch reads the state columns only, never the variant text', async () => {
    const { svc, db } = make({ people: [person()] })
    visibleSeniors.mockResolvedValueOnce([S1])
    await svc.list(hr, OPP, { seniorIds: [S1] })
    const tailored = db.sqls.filter((q) => /FROM tailored_resumes/.test(q))
    expect(tailored).toHaveLength(1)
    expect(tailored[0]).toMatch(new RegExp(`^SELECT ${STATE} FROM tailored_resumes`))
    expect(tailored[0]).not.toMatch(/SELECT \*|cover_letter|verification|content,/)
  })

  it('backlog 489: the people read answers from the stored flag and never selects the resume text', async () => {
    const { svc, db } = make({
      people: [person(), person({ id: S2, text_latin: false })],
    })
    visibleSeniors.mockResolvedValueOnce([S1, S2])
    const rows = await svc.list(hr, OPP, { seniorIds: [S1, S2] })
    expect(rows.map((r) => r.eligibility)).toEqual(['READY', 'NON_ENGLISH'])
    const people = db.sqls.filter((q) => /FROM users u/.test(q))
    expect(people).toHaveLength(1)
    expect(people[0]).not.toMatch(/content/)
    expect(people[0]).toMatch(
      /CASE WHEN r\.verified_text_latin_at = r\.verified_at THEN r\.verified_text_latin END\s+AS text_latin/,
    )
    expect(db.sqls.some((q) => /FROM senior_resumes|UPDATE/.test(q))).toBe(false)
  })

  it('a verified base with no stored answer: its text is read once and the answer stored', async () => {
    const { svc, db } = make({
      people: [person({ text_latin: null }), person({ id: S2, text_latin: null })],
      texts: [
        { user_id: S1, content, verified_at: '2026-12-01 10:00:00+00' },
        {
          user_id: S2,
          content: { ...content, summary: 'Інженер' },
          verified_at: '2026-12-02 10:00:00+00',
        },
      ],
    })
    visibleSeniors.mockResolvedValueOnce([S1, S2])
    const rows = await svc.list(hr, OPP, { seniorIds: [S1, S2] })
    expect(rows.map((r) => r.eligibility)).toEqual(['READY', 'NON_ENGLISH'])
    const read = db.sqls.findIndex((q) => /FROM senior_resumes/.test(q))
    expect(db.sqls[read]).toMatch(/verification_status = 'VERIFIED'/)
    expect(db.params[read]).toEqual([JSON.stringify([S1, S2])])
    const updates = db.sqls.filter((q) => /^UPDATE senior_resumes/.test(q))
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatch(
      /s\.verified_at = a\.verified_at\s+FOR NO KEY UPDATE OF s SKIP LOCKED/,
    )
    expect(db.params[db.sqls.indexOf(updates[0]!)]).toEqual([
      JSON.stringify([
        { user_id: S1, verified_at: '2026-12-01 10:00:00+00', latin: true },
        { user_id: S2, verified_at: '2026-12-02 10:00:00+00', latin: false },
      ]),
    ])
  })

  it('CR-L-1: a base that left VERIFIED before its text was read is not verified, not NON_ENGLISH', async () => {
    const { svc, db } = make({ people: [person({ text_latin: null })], texts: [] })
    visibleSeniors.mockResolvedValueOnce([S1])
    const rows = await svc.list(hr, OPP, { seniorIds: [S1] })
    expect(rows.map((r) => r.eligibility)).toEqual(['NO_VERIFIED_RESUME'])
    expect(db.sqls.some((q) => /^UPDATE/.test(q))).toBe(false)
  })

  it.each([
    {
      name: 'a database error, wrapped by drizzle',
      error: Object.assign(new Error('Failed query: secret'), {
        cause: Object.assign(new Error('secret'), { code: '42501', severity: 'ERROR' }),
      }),
      code: '42501',
    },
    {
      name: 'a lost connection, wrapped by drizzle',
      error: Object.assign(new Error('Failed query: secret'), {
        cause: Object.assign(new Error('secret'), { code: 'ECONNRESET' }),
      }),
      code: 'ECONNRESET',
    },
    ...[
      ['the shortest code', 'E1'],
      ['the longest code', 'E'.repeat(64)],
      ['a code with an underscore', 'ERR_SOCKET_CLOSED'],
    ].map(([name, code]) => ({
      name,
      error: Object.assign(new Error('secret'), { code }),
      code,
    })),
    { name: 'an error without a code', error: new Error('secret'), code: undefined },
    ...[
      ['that is a sentence', 'ROW secret ROW'],
      ['of 1 character', 'E'],
      ['of 65 characters', 'E'.repeat(65)],
      ['in lower case', 'econnreset'],
      ['with punctuation', 'ECONN-RESET'],
    ].map(([what, code]) => ({
      name: `a code ${what} is not logged`,
      error: Object.assign(new Error('secret'), { code }),
      code: undefined,
    })),
  ])('CR-L-2: the answer is given although it cannot be stored: $name', async ({ error, code }) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { svc, db } = make({
      people: [person({ text_latin: null })],
      texts: [{ user_id: S1, content, verified_at: '2026-12-01 10:00:00+00' }],
    })
    const answer = db.execute.getMockImplementation()!
    db.execute.mockImplementation(async (query) => {
      if (/^UPDATE/.test(dialect.sqlToQuery(query).sql)) throw error
      return answer(query)
    })
    visibleSeniors.mockResolvedValueOnce([S1])
    const rows = await svc.list(hr, OPP, { seniorIds: [S1] })
    expect(rows.map((r) => r.eligibility)).toEqual(['READY'])
    expect(warn.mock.calls).toEqual([
      [JSON.stringify({ event: 'TAILORED_TEXT_LATIN_NOT_STORED', userIds: [S1], code })],
    ])
    warn.mockRestore()
  })

  it('an unverified base or a missing one is never read for its text', async () => {
    const { svc, db } = make({
      people: [
        person({ verification_status: 'DRAFT', text_latin: null }),
        person({ id: S2, version: null, verification_status: null, text_latin: null }),
      ],
    })
    visibleSeniors.mockResolvedValueOnce([S1, S2])
    const rows = await svc.list(hr, OPP, { seniorIds: [S1, S2] })
    expect(rows.map((r) => r.eligibility)).toEqual(['NO_VERIFIED_RESUME', 'NO_VERIFIED_RESUME'])
    expect(db.sqls.some((q) => /FROM senior_resumes/.test(q))).toBe(false)
  })

  it('Sonnet 2: published comes from the read flag, not from the text', async () => {
    const { svc } = make({
      people: [person()],
      tailored: [
        { senior_user_id: S1, run_status: 'FAILED', pdf_status: 'IDLE', published: false },
      ],
    })
    visibleSeniors.mockResolvedValueOnce([S1])
    const [row] = await svc.list(hr, OPP, { seniorIds: [S1] })
    expect(row?.published).toBe(false)
    expect(row?.runStatus).toBe('FAILED')
  })

  it('resolves and checks visibility, then answers only the visible seniors, in their order', async () => {
    const [a, b] = ids(2) as [string, string]
    const { svc, scopes, db } = make({
      people: [person({ id: a }), person({ id: b, display_name: 'Ж' })],
      tailored: [
        { id: ROW, senior_user_id: b, run_status: 'QUEUED', run_id: RUN, pdf_status: 'IDLE' },
      ],
    })
    visibleSeniors.mockResolvedValueOnce([b, a])
    const rows = await svc.list(hr, OPP, {
      teamId: TEAM.teamId,
      seniorIds: [a, b, ids(3)[2] as string],
    })
    expect(scopes.resolve).toHaveBeenCalledWith(hr, TEAM.teamId, db.db)
    expect(scopes.assertVisible).toHaveBeenCalledWith(TEAM, OPP, db.db)
    expect(visibleSeniors).toHaveBeenCalledWith(scopes, TEAM, OPP, [a, b, ids(3)[2]], db.db)
    expect(rows.map((r) => [r.seniorId, r.eligibility, r.runStatus])).toEqual([
      [b, 'NON_LATIN_NAME', 'QUEUED'],
      [a, 'READY', null],
    ])
  })

  it("judges the name the PDF prints: the base resume's header override over the profile", async () => {
    const [a, b] = ids(2) as [string, string]
    const header = { displayName: 'Zhanna Koval', email: null, phone: null, telegram: null }
    const { svc } = make({
      people: [person({ id: a, display_name: 'Ж' }), person({ id: b, display_name: 'Ж', header })],
    })
    visibleSeniors.mockResolvedValueOnce([a, b])
    const rows = await svc.list(hr, OPP, { seniorIds: [a, b] })
    expect(rows.map((r) => [r.seniorId, r.eligibility])).toEqual([
      [a, 'NON_LATIN_NAME'],
      [b, 'READY'],
    ])
  })

  it('a NONE scope is the uniform 404; no visible senior answers [] without reads', async () => {
    const { svc, scopes, db } = make()
    scopes.resolve.mockResolvedValueOnce({ kind: 'NONE' } as never)
    expect((await fail(svc.list(hr, OPP, { seniorIds: [S1] }))).status).toBe(404)
    visibleSeniors.mockResolvedValueOnce([])
    expect(await svc.list(hr, OPP, { seniorIds: [S1] })).toEqual([])
    expect(db.execute).not.toHaveBeenCalled()
  })
})

describe('detail and pdf (GET)', () => {
  const published = {
    id: ROW,
    senior_user_id: S1,
    run_status: 'SUCCEEDED',
    run_id: RUN,
    pdf_status: 'READY',
    pdf_s3_key: 'tailored-resumes/x/run-y.pdf',
    published: true,
    content,
    cover_letter: 'Dear Hiring Team,',
    verification,
    base_version: 3,
    opportunity_revision: 7,
    generated_at: new Date('2026-11-20T10:00:00.000Z'),
    edited_at: new Date('2026-11-21T08:30:00.000Z'),
  }

  it('detail authorizes the senior on the root handle and answers the published variant', async () => {
    const { svc, db } = make({ people: [person()], tailored: [published] })
    const got = await svc.detail(hr, OPP, S1, TEAM.teamId)
    expect(authorizeSenior).toHaveBeenCalledWith(
      expect.anything(),
      hr,
      OPP,
      S1,
      TEAM.teamId,
      db.db,
      'read',
    )
    expect(got).toMatchObject({
      seniorId: S1,
      published: true,
      baseChanged: false,
      coverLetter: 'Dear Hiring Team,',
      generatedAt: '2026-11-20T10:00:00.000Z',
      editedAt: '2026-11-21T08:30:00.000Z',
    })
    expect(db.params.filter((p) => p.includes(JSON.stringify([S1])))).toHaveLength(2)
  })

  it('Sonnet 2: only the detail selects the variant text', async () => {
    const { svc, db } = make({ people: [person()], tailored: [published] })
    await svc.detail(hr, OPP, S1, undefined)
    const tailored = db.sqls.filter((q) => /FROM tailored_resumes/.test(q))
    expect(tailored).toHaveLength(1)
    expect(tailored[0]).toMatch(
      new RegExp(`^SELECT ${STATE}, content, cover_letter, verification FROM tailored_resumes`),
    )
  })

  it('Sonnet 2: the pdf read selects the state only', async () => {
    const { svc, db } = make({ people: [person()], tailored: [published] })
    await svc.pdf(hr, OPP, S1, undefined)
    const tailored = db.sqls.filter((q) => /FROM tailored_resumes/.test(q))
    expect(tailored.length).toBeGreaterThan(0)
    for (const q of tailored)
      expect(q).toMatch(new RegExp(`^SELECT ${STATE} FROM tailored_resumes`))
  })

  it('a senior deleted after the authorize is the uniform 404 on detail and pdf', async () => {
    const { svc, s3 } = make({ people: [], tailored: [published] })
    for (const got of [
      await fail(svc.detail(hr, OPP, S1, undefined)),
      await fail(svc.pdf(hr, OPP, S1, undefined)),
    ]) {
      expect([got.status, got.body['code']]).toEqual([404, 'JOB_OPPORTUNITY_NOT_FOUND'])
    }
    expect(s3.getObject).not.toHaveBeenCalled()
  })

  it('pdf serves the published key with the D15 file name', async () => {
    const { svc, s3 } = make({ people: [person()], tailored: [published] })
    const got = await svc.pdf(hr, OPP, S1, undefined)
    expect(s3.getObject).toHaveBeenCalledWith('tailored-resumes/x/run-y.pdf')
    expect(got).toEqual({
      kind: 'PDF',
      body: Buffer.from('%PDF'),
      filename: {
        ascii: 'Tara Prep - Senior Dev - CV.pdf',
        utf8: 'Tara%20Prep%20-%20Senior%20Dev%20-%20CV.pdf',
      },
    })
  })

  describe('pdf racing a publish (SR-L-4)', () => {
    const NEW_KEY = 'tailored-resumes/x/run-z.pdf'
    const gone = () =>
      Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' })

    it('the published key vanished: the row is re-read once and the new key served', async () => {
      const rows: Record<string, unknown>[] = [{ ...published }]
      const { svc, s3 } = make({ people: [person()], tailored: rows })
      s3.getObject.mockImplementationOnce(async () => {
        rows[0] = { ...published, pdf_s3_key: NEW_KEY }
        throw gone()
      })
      const got = await svc.pdf(hr, OPP, S1, undefined)
      expect(s3.getObject.mock.calls).toEqual([['tailored-resumes/x/run-y.pdf'], [NEW_KEY]])
      expect(got).toMatchObject({ kind: 'PDF', body: Buffer.from('%PDF') })
    })

    it('still missing after the re-read → the uniform 404, not a 500', async () => {
      const { svc, s3 } = make({ people: [person()], tailored: [published] })
      s3.getObject.mockRejectedValue(gone())
      const got = await fail(svc.pdf(hr, OPP, S1, undefined))
      expect(got.status).toBe(404)
      expect(s3.getObject).toHaveBeenCalledTimes(2)
    })

    it('the re-read finds a render in flight → pending', async () => {
      const rows: Record<string, unknown>[] = [{ ...published }]
      const { svc, s3 } = make({ people: [person()], tailored: rows })
      s3.getObject.mockImplementationOnce(async () => {
        rows[0] = { ...published, pdf_status: 'RUNNING' }
        throw gone()
      })
      expect(await svc.pdf(hr, OPP, S1, undefined)).toEqual({ kind: 'PENDING' })
      expect(s3.getObject).toHaveBeenCalledTimes(1)
    })

    it('another storage error is not a 404: it propagates, no re-read', async () => {
      const { svc, s3, db } = make({ people: [person()], tailored: [published] })
      s3.getObject.mockRejectedValueOnce(new Error('R2 unavailable'))
      const reads = () => db.sqls.filter((q) => /FROM tailored_resumes/.test(q)).length
      await expect(svc.pdf(hr, OPP, S1, undefined)).rejects.toThrow('R2 unavailable')
      expect(reads()).toBe(1)
    })
  })

  it('pdf: 202-pending during the first run, 404 when nothing exists', async () => {
    const first = make({
      people: [person()],
      tailored: [
        { id: ROW, senior_user_id: S1, run_status: 'RUNNING', run_id: RUN, pdf_status: 'IDLE' },
      ],
    })
    expect(await first.svc.pdf(hr, OPP, S1, undefined)).toEqual({ kind: 'PENDING' })
    expect(first.s3.getObject).not.toHaveBeenCalled()
    const none = make({ people: [person()] })
    const got = await fail(none.svc.pdf(hr, OPP, S1, undefined))
    expect(got.status).toBe(404)
    expect(got.body).toMatchObject({ code: 'JOB_OPPORTUNITY_NOT_FOUND' })
  })

  it('detail: a senior whose resume is gone has no base, so a published variant changed', async () => {
    const { svc } = make({
      people: [person({ version: null, verification_status: null, text_latin: null })],
      tailored: [{ ...published, base_version: 0 }],
    })
    expect(await svc.detail(hr, OPP, S1, undefined)).toMatchObject({
      eligibility: 'NO_VERIFIED_RESUME',
      published: true,
      baseChanged: true,
    })
  })

  it('detail: a never-edited variant reads editedAt null', async () => {
    const { svc } = make({ people: [person()], tailored: [{ ...published, edited_at: null }] })
    expect(await svc.detail(hr, OPP, S1, undefined)).toMatchObject({
      editedAt: null,
      generatedAt: '2026-11-20T10:00:00.000Z',
    })
  })

  it('a malformed senior id is the 404 before authorize', async () => {
    const { svc } = make()
    expect((await fail(svc.detail(hr, OPP, 'x', undefined))).status).toBe(404)
    expect((await fail(svc.pdf(hr, OPP, 'x', undefined))).status).toBe(404)
    expect(authorizeSenior).not.toHaveBeenCalled()
  })
})

describe('edit (PUT)', () => {
  const edit = { summary: 'S', skills: ['Go'], bullets: [['b']], coverLetter: 'Dear team.' }
  const RENDER = '0b5e0000-0000-4000-8000-0000000000b1'

  it('authorizes in the tx, applies on the row, audits ids only, renders after the commit', async () => {
    const { svc, db, audit, runner } = make({ tailored: [{ id: ROW }] })
    let committed = false
    db.transaction.mockImplementation(async (cb) => {
      const out = await cb(db.tx)
      committed = true
      return out
    })
    runner.renderEdit.mockImplementation(() => expect(committed).toBe(true))
    applyEdit.mockResolvedValueOnce({ renderId: RENDER })
    const body = { ...edit, teamId: TEAM.teamId }
    expect(await svc.edit(hr, OPP, S1.toUpperCase(), body)).toEqual({ renderId: RENDER })
    expect(authorizeSenior).toHaveBeenCalledWith(
      expect.anything(),
      hr,
      OPP,
      S1,
      TEAM.teamId,
      db.tx,
      'write',
    )
    expect(applyEdit).toHaveBeenCalledWith(db.tx, { rowId: ROW, userId: hr.id, edit: body })
    expect(db.params.at(-1)).toEqual([OPP, S1])
    expect(audit.record).toHaveBeenCalledWith(
      {
        actorId: hr.id,
        targetId: S1,
        action: 'tailored_resume_edit',
        changes: {
          opportunityId: { before: null, after: OPP },
          teamId: { before: null, after: TEAM.teamId },
          renderId: { before: null, after: RENDER },
        },
      },
      db.tx,
    )
    expect(runner.renderEdit).toHaveBeenCalledWith(ROW, RENDER)
  })

  it('a studio edit audits teamId "studio"', async () => {
    const { svc, audit } = make({ tailored: [{ id: ROW }] })
    authorizeSenior.mockResolvedValueOnce({ kind: 'STUDIO' })
    applyEdit.mockResolvedValueOnce({ renderId: RENDER })
    await svc.edit(hr, OPP, S1, edit)
    expect(audit.record.mock.calls[0]?.[0]).toMatchObject({
      changes: { teamId: { before: null, after: 'studio' } },
    })
  })

  it.each([
    ['no row at all', [] as Record<string, unknown>[]],
    ['applyEdit refuses (a run or a render active, nothing published)', [{ id: ROW }]],
  ])('%s → 409 TAILORED_RESUME_CONFLICT, no audit, no render', async (_l, tailored) => {
    const { svc, audit, runner } = make({ tailored })
    if (tailored.length > 0) applyEdit.mockResolvedValueOnce(null)
    const got = await fail(svc.edit(hr, OPP, S1, edit))
    expect([got.status, got.body['code']]).toEqual([409, 'TAILORED_RESUME_CONFLICT'])
    // no row: nothing to edit, applyEdit is never reached
    expect(applyEdit).toHaveBeenCalledTimes(tailored.length)
    expect(audit.record).not.toHaveBeenCalled()
    expect(runner.renderEdit).not.toHaveBeenCalled()
  })

  it('a malformed senior id is the uniform 404 before any query', async () => {
    const { svc, db } = make()
    const got = await fail(svc.edit(hr, OPP, 'nope', edit))
    expect([got.status, got.body['code']]).toEqual([404, 'JOB_OPPORTUNITY_NOT_FOUND'])
    expect(db.transaction).not.toHaveBeenCalled()
  })
})

describe('list (batch GET) from an HR union (task-hr-queue-all-teams)', () => {
  const SEES = { kind: 'TEAM', teamId: '0b5e0000-0000-4000-8000-0000000000c2' } as const
  const BLIND = { kind: 'TEAM', teamId: '0b5e0000-0000-4000-8000-0000000000c3' } as const

  it('each team that sees the opportunity answers for its own seniors, once each, in order', async () => {
    const { svc, scopes, db } = make({ people: [person(), person({ id: S2 })] })
    const union = { kind: 'TEAMS', teams: [TEAM, BLIND, SEES] }
    scopes.resolve.mockResolvedValueOnce(union)
    const isVisible = vi.fn(async (team: { teamId: string }) => team.teamId !== BLIND.teamId)
    Object.assign(scopes, { isVisible })
    visibleSeniors.mockResolvedValueOnce([S1]).mockResolvedValueOnce([S2, S1])
    const rows = await svc.list(hr, OPP, { seniorIds: [S1, S2] })
    expect(scopes.assertVisible).toHaveBeenCalledWith(union, OPP, db.db)
    expect(isVisible.mock.calls.map((c) => c[0])).toEqual([TEAM, BLIND, SEES])
    expect(visibleSeniors.mock.calls.map((c) => c[1])).toEqual([TEAM, SEES])
    expect(rows.map((r) => r.seniorId)).toEqual([S1, S2])
  })
})
