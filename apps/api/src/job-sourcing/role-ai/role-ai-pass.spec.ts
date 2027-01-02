import type { TechnicalRole } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import {
  decideRoleAi,
  logRoleAiError,
  ROLE_AI_BACKOFF,
  ROLE_AI_CRON,
  ROLE_AI_JEV_MAX_ITEM_FAILURES,
  ROLE_AI_JEV_PROBE,
  ROLE_AI_MAX_ATTEMPTS,
  ROLE_AI_MAX_CONSECUTIVE_ERRORS,
  ROLE_AI_MIN_CONFIDENCE,
  ROLE_AI_PASS_LIMIT,
  ROLE_AI_REASON,
  type RoleAiCandidate,
  type RoleAiStore,
  type RoleAiTerminal,
  runRoleAiLoop,
} from './role-ai-pass'
import type { Unavailable } from '../../resumes/verification/inference-clients'
import {
  classifyRolesRequest,
  type RoleAiReply,
  type RoleClassifierInput,
} from './role-classifier.client'

const MIN = 60_000
const NOW = new Date('2026-11-17T10:00:00Z')
const TITLE = 'TITLE-MARKER-wizard'
const DESCRIPTION = 'DESCRIPTION-MARKER-text'

const candidate = (n: number, extra: Partial<RoleAiCandidate> = {}): RoleAiCandidate => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  title: `${TITLE}-${n}`,
  titleKey: `${TITLE.toLowerCase()}-${n}`,
  descriptionSha256: `sha-${n}`,
  description: `${DESCRIPTION}-${n}`,
  categories: ['backend'],
  ...extra,
})

type Applied = { id: string; terminal: RoleAiTerminal; writeCache: boolean }

function fakeStore(
  rows: readonly RoleAiCandidate[],
  opts: {
    cached?: Record<string, RoleAiTerminal>
    stale?: string[]
    candidatesThrow?: Error
    /** Rows recordFailure finds reclassified (returns false). */
    failureStale?: string[]
    failureThrows?: Error
  } = {},
) {
  const applied: Applied[] = []
  const failures: { id: string; now: Date }[] = []
  const asked: { now: Date; limit: number }[] = []
  const store: RoleAiStore = {
    async candidates(now, limit) {
      asked.push({ now, limit })
      if (opts.candidatesThrow) throw opts.candidatesThrow
      return rows
    },
    async cached(c) {
      return opts.cached?.[c.id] ?? null
    },
    async applyTerminal(c, terminal, writeCache) {
      if (opts.stale?.includes(c.id)) return false
      applied.push({ id: c.id, terminal, writeCache })
      return true
    },
    async recordFailure(c, now) {
      if (opts.failureThrows) throw opts.failureThrows
      if (opts.failureStale?.includes(c.id)) return false
      failures.push({ id: c.id, now })
      return true
    },
  }
  return { store, applied, failures, asked }
}

function fakeClient(answer: (input: RoleClassifierInput, call: number) => RoleAiReply | Error) {
  const calls: RoleClassifierInput[] = []
  return {
    calls,
    client: {
      async classify(input: RoleClassifierInput): Promise<RoleAiReply> {
        calls.push(input)
        const r = answer(input, calls.length)
        if (r instanceof Error) throw r
        return r
      },
    },
  }
}

function fakeLog() {
  const lines: { level: string; line: unknown; stack?: string }[] = []
  return {
    lines,
    log: {
      log: (line: object) => lines.push({ level: 'log', line }),
      warn: (line: object) => lines.push({ level: 'warn', line }),
      error: (line: object, stack?: string) =>
        lines.push({ level: 'error', line, ...(stack === undefined ? {} : { stack }) }),
    },
  }
}

const ok = (roles: readonly TechnicalRole[], confidence: number): RoleAiReply => ({
  kind: 'ok',
  roles,
  confidence,
})

describe('role AI pass — constants', () => {
  it('bounds the pass and names its dirty reason', () => {
    expect(ROLE_AI_PASS_LIMIT).toBe(20)
    expect(ROLE_AI_MIN_CONFIDENCE).toBe(0.7)
    expect(ROLE_AI_CRON).toBe('*/10 * * * *')
    expect(ROLE_AI_REASON).toBe('ROLE_AI:rc.2')
  })

  it('caps attempts per key', () => {
    expect(ROLE_AI_MAX_ATTEMPTS).toBe(10)
  })

  it('ROLE_AI_BACKOFF doubles from 15 minutes and caps at 24 hours', () => {
    expect(ROLE_AI_BACKOFF(0)).toBe(15 * MIN)
    expect(ROLE_AI_BACKOFF(1)).toBe(30 * MIN)
    expect(ROLE_AI_BACKOFF(6)).toBe(960 * MIN)
    expect(ROLE_AI_BACKOFF(7)).toBe(1440 * MIN)
    expect(ROLE_AI_BACKOFF(40)).toBe(1440 * MIN)
  })
})

describe('decideRoleAi', () => {
  it('ok + confidence 0.7 with roles -> AI', () => {
    expect(decideRoleAi(ok(['BACKEND_ENGINEER', 'DEVOPS_ENGINEER'], 0.7))).toEqual({
      kind: 'terminal',
      terminal: { outcome: 'AI', roles: ['BACKEND_ENGINEER', 'DEVOPS_ENGINEER'], confidence: 0.7 },
    })
  })

  it('AI roles are written in the canonical order, not the model order', () => {
    expect(decideRoleAi(ok(['FRONTEND_ENGINEER', 'BACKEND_ENGINEER'], 0.9))).toMatchObject({
      terminal: { roles: ['BACKEND_ENGINEER', 'FRONTEND_ENGINEER'] },
    })
  })

  it('ok + confidence 0.69 -> UNCLEAR with no roles', () => {
    expect(decideRoleAi(ok(['BACKEND_ENGINEER'], 0.69))).toEqual({
      kind: 'terminal',
      terminal: { outcome: 'UNCLEAR', roles: [], confidence: 0.69 },
    })
  })

  it('ok + empty roles -> UNCLEAR, whatever the confidence', () => {
    expect(decideRoleAi(ok([], 0.99))).toEqual({
      kind: 'terminal',
      terminal: { outcome: 'UNCLEAR', roles: [], confidence: 0.99 },
    })
  })

  it('NOT_CONFIGURED stops without a failure', () => {
    expect(decideRoleAi({ kind: 'unavailable', reason: 'NOT_CONFIGURED' }).kind).toBe(
      'not-configured',
    )
  })

  it.each(['INVALID_OUTPUT', 'INVALID_INPUT'] as const)(
    '%s fails and the pass continues',
    (reason) => {
      expect(decideRoleAi({ kind: 'unavailable', reason })).toMatchObject({
        kind: 'failed',
        stop: false,
      })
    },
  )

  it.each(['PROVIDER_ERROR', 'TIMEOUT', 'RATE_LIMITED'] as const)(
    '%s fails and stops the pass (the circuit)',
    (reason) => {
      expect(decideRoleAi({ kind: 'unavailable', reason })).toMatchObject({
        kind: 'failed',
        stop: true,
      })
    },
  )
})

describe('runRoleAiLoop', () => {
  const run = (
    s: ReturnType<typeof fakeStore>,
    c: ReturnType<typeof fakeClient>,
    l: ReturnType<typeof fakeLog>,
  ) =>
    runRoleAiLoop({
      store: s.store,
      jev: c.client,
      log: l.log,
      now: NOW,
      limit: 7,
    })

  it('asks the store for candidates at the pass clock and limit', async () => {
    const s = fakeStore([])
    await run(
      s,
      fakeClient(() => ok([], 1)),
      fakeLog(),
    )
    expect(s.asked).toEqual([{ now: NOW, limit: 7 }])
  })

  it('classifies each candidate and writes the cache with the answer', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const c = fakeClient((_i, n) => (n === 1 ? ok(['BACKEND_ENGINEER'], 0.9) : ok([], 0.4)))
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 1,
      unclear: 1,
      failed: 0,
      stoppedBy: null,
    })
    expect(c.calls[0]).toEqual({
      title: `${TITLE}-1`,
      description: `${DESCRIPTION}-1`,
      categories: ['backend'],
    })
    expect(s.applied).toEqual([
      {
        id: candidate(1).id,
        terminal: { outcome: 'AI', roles: ['BACKEND_ENGINEER'], confidence: 0.9 },
        writeCache: true,
      },
      {
        id: candidate(2).id,
        terminal: { outcome: 'UNCLEAR', roles: [], confidence: 0.4 },
        writeCache: true,
      },
    ])
    expect(l.lines).toContainEqual({
      level: 'log',
      line: {
        event: 'ROLE_AI_PASS',
        candidates: 2,
        classified: 1,
        unclear: 1,
        failed: 0,
        stoppedBy: null,
        deferred: 0,
      },
    })
  })

  it('a terminal cache row is applied without a model call and without a cache write', async () => {
    const cachedAnswer: RoleAiTerminal = { outcome: 'AI', roles: ['QA_ENGINEER'], confidence: null }
    const s = fakeStore([candidate(1)], { cached: { [candidate(1).id]: cachedAnswer } })
    const c = fakeClient(() => ok([], 1))
    await expect(run(s, c, fakeLog())).resolves.toMatchObject({ classified: 1 })
    expect(c.calls).toHaveLength(0)
    expect(s.applied).toEqual([{ id: candidate(1).id, terminal: cachedAnswer, writeCache: false }])
  })

  it('a cached UNCLEAR counts as unclear', async () => {
    const cachedAnswer: RoleAiTerminal = { outcome: 'UNCLEAR', roles: [], confidence: null }
    const s = fakeStore([candidate(1)], { cached: { [candidate(1).id]: cachedAnswer } })
    await expect(
      run(
        s,
        fakeClient(() => ok([], 1)),
        fakeLog(),
      ),
    ).resolves.toMatchObject({
      classified: 0,
      unclear: 1,
    })
  })

  it('a row that moved on before the lock (stale) is not counted', async () => {
    const s = fakeStore([candidate(1), candidate(2)], { stale: [candidate(1).id] })
    const c = fakeClient(() => ok(['BACKEND_ENGINEER'], 0.9))
    await expect(run(s, c, fakeLog())).resolves.toEqual({
      classified: 1,
      unclear: 0,
      failed: 0,
      stoppedBy: null,
    })
  })

  it('a stale row behind a cached answer is not counted either', async () => {
    const cachedAnswer: RoleAiTerminal = { outcome: 'UNCLEAR', roles: [], confidence: null }
    const s = fakeStore([candidate(1)], {
      cached: { [candidate(1).id]: cachedAnswer },
      stale: [candidate(1).id],
    })
    await expect(
      run(
        s,
        fakeClient(() => ok([], 1)),
        fakeLog(),
      ),
    ).resolves.toMatchObject({
      unclear: 0,
    })
  })

  it('Jev NOT_CONFIGURED -> no writes, rows stay PENDING, one unconfigured warn per pass (AC3)', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const c = fakeClient(() => ({
      kind: 'unavailable',
      reason: 'NOT_CONFIGURED',
      transport: 'unset',
    }))
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 0,
      stoppedBy: 'NOT_CONFIGURED',
    })
    expect(c.calls).toHaveLength(1)
    expect(s.applied).toHaveLength(0)
    expect(s.failures).toHaveLength(0)
    expect(l.lines.filter((x) => x.level === 'warn')).toEqual([
      {
        level: 'warn',
        line: {
          event: 'role_ai_jev_unconfigured',
          provider: 'jev',
          keyRefused: false,
          outcome: 'DEFERRED',
        },
      },
    ])
    expect(l.lines).toContainEqual({
      level: 'log',
      line: {
        event: 'ROLE_AI_PASS',
        candidates: 2,
        classified: 0,
        unclear: 0,
        failed: 0,
        stoppedBy: 'NOT_CONFIGURED',
        deferred: 2,
      },
    })
  })

  it('a refused Jev key -> the same stop with no writes, and the warn says so', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const c = fakeClient(() => ({
      kind: 'unavailable',
      reason: 'NOT_CONFIGURED',
      keyRefused: true,
    }))
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 0,
      stoppedBy: 'NOT_CONFIGURED',
    })
    expect(c.calls).toHaveLength(1)
    expect(s.applied).toHaveLength(0)
    expect(s.failures).toHaveLength(0)
    expect(l.lines.filter((x) => x.level === 'warn')).toEqual([
      {
        level: 'warn',
        line: {
          event: 'role_ai_jev_unconfigured',
          provider: 'jev',
          keyRefused: true,
          outcome: 'DEFERRED',
        },
      },
    ])
  })

  it('no Jev classifier at all -> no call, no writes, the same single unconfigured warn (AC3)', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const l = fakeLog()
    await expect(
      runRoleAiLoop({ store: s.store, jev: undefined, log: l.log, now: NOW, limit: 7 }),
    ).resolves.toEqual({ classified: 0, unclear: 0, failed: 0, stoppedBy: 'NOT_CONFIGURED' })
    expect(s.applied).toHaveLength(0)
    expect(s.failures).toHaveLength(0)
    expect(l.lines.filter((x) => x.level === 'warn')).toHaveLength(1)
  })

  it('Jev PROVIDER_ERROR on item 1 -> no FAILED row, every row stays PENDING, one warn (AC1)', async () => {
    const s = fakeStore([candidate(1), candidate(2), candidate(3)])
    const c = fakeClient(() => ({
      kind: 'unavailable',
      reason: 'PROVIDER_ERROR',
      status: 503,
      transport: 'http',
    }))
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 0,
      stoppedBy: 'PROVIDER_ERROR',
    })
    // Jev is asked twice: item 1, then the canned probe (R6); it fails too, so the pass stops.
    expect(c.calls).toHaveLength(2)
    // No backoff row: an outage must not spend the per-key attempt cap (SR-L-1).
    expect(s.failures).toEqual([])
    expect(s.applied).toHaveLength(0)
    expect(l.lines.filter((x) => x.level === 'warn')).toEqual([
      {
        level: 'warn',
        line: {
          event: 'ROLE_AI_JEV_FAILED',
          opportunityId: candidate(1).id,
          provider: 'jev',
          reason: 'PROVIDER_ERROR:http',
          status: 503,
          outcome: 'DEFERRED',
        },
      },
    ])
    expect(l.lines).toContainEqual(
      expect.objectContaining({
        line: expect.objectContaining({ event: 'ROLE_AI_PASS', deferred: 3 }),
      }),
    )
  })

  it('Jev TIMEOUT defers the pass after the probe call, writing nothing', async () => {
    const s = fakeStore([candidate(1), candidate(2), candidate(3)])
    const c = fakeClient(() => ({ kind: 'unavailable', reason: 'TIMEOUT' }))
    await expect(run(s, c, fakeLog())).resolves.toMatchObject({ failed: 0, stoppedBy: 'TIMEOUT' })
    expect(c.calls).toHaveLength(2)
    expect(s.failures).toEqual([])
  })

  // R5: a rate limit is the provider's state, never one row's fault, so there is no probe.
  it('Jev RATE_LIMITED defers the pass at once, with no probe and no write', async () => {
    const s = fakeStore([candidate(1), candidate(2), candidate(3)])
    const c = fakeClient((_i, n) =>
      n === 1 ? { kind: 'unavailable', reason: 'RATE_LIMITED' } : ok(['DATA_ENGINEER'], 0.9),
    )
    await expect(run(s, c, fakeLog())).resolves.toMatchObject({
      failed: 0,
      classified: 0,
      stoppedBy: 'RATE_LIMITED',
    })
    expect(c.calls).toHaveLength(1)
    expect(s.failures).toEqual([])
  })

  it('INVALID_OUTPUT -> FAILED with backoff, the pass continues', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const c = fakeClient((_i, n) =>
      n === 1
        ? { kind: 'unavailable', reason: 'INVALID_OUTPUT', transport: 'reply' }
        : ok(['QA_ENGINEER'], 0.8),
    )
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 1,
      unclear: 0,
      failed: 1,
      stoppedBy: null,
    })
    expect(s.failures).toEqual([{ id: candidate(1).id, now: NOW }])
    expect(s.applied.map((a) => a.id)).toEqual([candidate(2).id])
    expect(l.lines).toContainEqual({
      level: 'warn',
      line: {
        event: 'ROLE_AI_FAILED',
        opportunityId: candidate(1).id,
        provider: 'jev',
        reason: 'INVALID_OUTPUT:reply',
        status: undefined,
      },
    })
  })

  it('the pass never throws: a rejection is logged, its failure recorded, and the pass continues', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const c = fakeClient((_, call) =>
      call === 1 ? new Error(`boom ${TITLE}-1 ${DESCRIPTION}-1`) : ok(['QA_ENGINEER'], 0.9),
    )
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 1,
      unclear: 0,
      failed: 1,
      stoppedBy: null,
    })
    expect(c.calls).toHaveLength(2)
    // The poison row gets its backoff: it cannot take the head of every pass.
    expect(s.failures).toEqual([{ id: candidate(1).id, now: NOW }])
    expect(l.lines).toContainEqual(
      expect.objectContaining({
        level: 'error',
        line: { event: 'ROLE_AI_ERROR', opportunityId: candidate(1).id, error: 'Error', db: '' },
      }),
    )
    expect(JSON.stringify(l.lines)).not.toContain(TITLE)
  })

  it('a throw whose failure cannot be recorded either stops the pass with ERROR, counting no failure', async () => {
    const s = fakeStore([candidate(1), candidate(2)], { failureThrows: new Error('db down') })
    const c = fakeClient(() => new Error('boom'))
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 0,
      stoppedBy: 'ERROR',
    })
    expect(c.calls).toHaveLength(1)
    expect(l.lines.filter((x) => x.level === 'error')).toHaveLength(2)
  })

  it('a throw on a row reclassified meanwhile counts no failure and the pass goes on', async () => {
    const s = fakeStore([candidate(1), candidate(2)], { failureStale: [candidate(1).id] })
    const c = fakeClient((_, call) => (call === 1 ? new Error('boom') : ok(['QA_ENGINEER'], 0.9)))
    const l = fakeLog()
    await expect(run(s, c, l)).resolves.toEqual({
      classified: 1,
      unclear: 0,
      failed: 0,
      stoppedBy: null,
    })
    expect(c.calls).toHaveLength(2)
    expect(s.applied.map((a) => a.id)).toEqual([candidate(2).id])
    expect(l.lines.filter((x) => x.level === 'error')).toHaveLength(1)
  })

  it(`${ROLE_AI_MAX_CONSECUTIVE_ERRORS} throws on reclassified rows in a row still stop with ERROR, counting no failure`, async () => {
    const rows = [1, 2, 3, 4].map((n) => candidate(n))
    const s = fakeStore(rows, { failureStale: rows.map((c) => c.id) })
    const c = fakeClient(() => new Error('boom'))
    await expect(run(s, c, fakeLog())).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 0,
      stoppedBy: 'ERROR',
    })
    expect(c.calls).toHaveLength(ROLE_AI_MAX_CONSECUTIVE_ERRORS)
  })

  it(`stops with ERROR after ${ROLE_AI_MAX_CONSECUTIVE_ERRORS} consecutive throws`, async () => {
    expect(ROLE_AI_MAX_CONSECUTIVE_ERRORS).toBe(3)
    const s = fakeStore([1, 2, 3, 4].map((n) => candidate(n)))
    const c = fakeClient(() => new Error('boom'))
    await expect(run(s, c, fakeLog())).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 3,
      stoppedBy: 'ERROR',
    })
    expect(c.calls).toHaveLength(3)
    expect(s.failures.map((f) => f.id)).toEqual([1, 2, 3].map((n) => candidate(n).id))
  })

  it('an answered row resets the consecutive-throw count', async () => {
    const s = fakeStore([1, 2, 3, 4, 5].map((n) => candidate(n)))
    const c = fakeClient((_, call) => (call === 3 ? ok(['QA_ENGINEER'], 0.9) : new Error('boom')))
    await expect(run(s, c, fakeLog())).resolves.toEqual({
      classified: 1,
      unclear: 0,
      failed: 4,
      stoppedBy: null,
    })
    expect(c.calls).toHaveLength(5)
  })

  it('a per-item failure on a row reclassified meanwhile is not counted and the pass continues', async () => {
    const s = fakeStore([candidate(1), candidate(2)], { failureStale: [candidate(1).id] })
    const c = fakeClient((_, call) =>
      call === 1 ? { kind: 'unavailable', reason: 'INVALID_OUTPUT' } : ok(['QA_ENGINEER'], 0.9),
    )
    await expect(run(s, c, fakeLog())).resolves.toEqual({
      classified: 1,
      unclear: 0,
      failed: 0,
      stoppedBy: null,
    })
  })

  it('a candidate query failure is logged, never thrown', async () => {
    const s = fakeStore([], { candidatesThrow: new Error(`query ${TITLE}`) })
    const l = fakeLog()
    await expect(
      run(
        s,
        fakeClient(() => ok([], 1)),
        l,
      ),
    ).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 0,
      stoppedBy: 'ERROR',
    })
    expect(l.lines).toContainEqual(
      expect.objectContaining({
        level: 'error',
        line: { event: 'ROLE_AI_ERROR', error: 'Error', db: '' },
      }),
    )
    expect(JSON.stringify(l.lines)).not.toContain(TITLE)
  })

  it('logs never contain the title or description', async () => {
    const s = fakeStore([candidate(1), candidate(2), candidate(3)])
    const c = fakeClient((_i, n) =>
      n === 1
        ? ok(['BACKEND_ENGINEER'], 0.9)
        : n === 2
          ? { kind: 'unavailable', reason: 'INVALID_OUTPUT' }
          : { kind: 'unavailable', reason: 'TIMEOUT', transport: 'timeout' },
    )
    const l = fakeLog()
    await run(s, c, l)
    expect(l.lines.length).toBeGreaterThan(2)
    const text = JSON.stringify(l.lines)
    expect(text).not.toContain(TITLE)
    expect(text).not.toContain(TITLE.toLowerCase())
    expect(text).not.toContain(DESCRIPTION)
  })
})

describe('runRoleAiLoop — Jev only (no hosted fallback)', () => {
  const run = (
    s: ReturnType<typeof fakeStore>,
    jev: ReturnType<typeof fakeClient>,
    l: ReturnType<typeof fakeLog>,
  ) => runRoleAiLoop({ store: s.store, jev: jev.client, log: l.log, now: NOW, limit: 7 })
  const down = (reason: Unavailable['reason']): RoleAiReply => ({ kind: 'unavailable', reason })
  const warns = (l: ReturnType<typeof fakeLog>) =>
    l.lines.filter((x) => x.level === 'warn').map((x) => x.line)
  const passLine = (l: ReturnType<typeof fakeLog>) =>
    l.lines.find((x) => (x.line as { event: string }).event === 'ROLE_AI_PASS')?.line

  it('Jev down (the probe fails too) -> Jev is not asked again this pass, and later cached answers are still applied', async () => {
    const cachedAnswer: RoleAiTerminal = { outcome: 'AI', roles: ['QA_ENGINEER'], confidence: 0.9 }
    const s = fakeStore([candidate(1), candidate(2), candidate(3)], {
      cached: { [candidate(3).id]: cachedAnswer },
    })
    const jev = fakeClient(() => down('TIMEOUT'))
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toEqual({
      classified: 1,
      unclear: 0,
      failed: 0,
      stoppedBy: 'TIMEOUT',
    })
    expect(jev.calls).toHaveLength(2)
    expect(s.applied).toEqual([{ id: candidate(3).id, terminal: cachedAnswer, writeCache: false }])
    expect(s.failures).toEqual([])
    expect(warns(l)).toHaveLength(1)
    expect(passLine(l)).toMatchObject({ deferred: 2 })
  })

  it.each(['INVALID_OUTPUT', 'INVALID_INPUT'] as const)(
    'Jev %s -> a FAILED row with backoff for that vacancy only; the next one asks Jev again',
    async (reason) => {
      const s = fakeStore([candidate(1), candidate(2)])
      const jev = fakeClient((_i, n) => (n === 1 ? down(reason) : ok(['DATA_ENGINEER'], 0.9)))
      const l = fakeLog()
      await expect(run(s, jev, l)).resolves.toEqual({
        classified: 1,
        unclear: 0,
        failed: 1,
        stoppedBy: null,
      })
      expect(jev.calls).toHaveLength(2)
      expect(s.failures).toEqual([{ id: candidate(1).id, now: NOW }])
      expect(s.applied.map((a) => a.terminal.roles)).toEqual([['DATA_ENGINEER']])
      expect(passLine(l)).toMatchObject({ deferred: 0 })
    },
  )

  // SR-M-1 (PR #1469): repeated per-row failures are treated as Jev being off for the pass.
  it(`${ROLE_AI_JEV_MAX_ITEM_FAILURES} per-row Jev failures turn Jev off: the rest stay PENDING unwritten`, async () => {
    expect(ROLE_AI_JEV_MAX_ITEM_FAILURES).toBe(3)
    const s = fakeStore([1, 2, 3, 4, 5].map((n) => candidate(n)))
    const jev = fakeClient(() => down('INVALID_OUTPUT'))
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toEqual({
      classified: 0,
      unclear: 0,
      failed: 3,
      stoppedBy: 'INVALID_OUTPUT',
    })
    expect(jev.calls).toHaveLength(3)
    expect(s.failures.map((f) => f.id)).toEqual([1, 2, 3].map((n) => candidate(n).id))
    expect(s.applied).toEqual([])
    expect(passLine(l)).toMatchObject({ deferred: 2 })
  })

  it('a per-row failure on a row reclassified meanwhile still counts toward turning Jev off', async () => {
    const rows = [1, 2, 3, 4].map((n) => candidate(n))
    const s = fakeStore(rows, { failureStale: rows.map((c) => c.id) })
    const jev = fakeClient(() => down('INVALID_INPUT'))
    await expect(run(s, jev, fakeLog())).resolves.toMatchObject({ failed: 0 })
    expect(jev.calls).toHaveLength(3)
  })

  // R1/R6 (PR #1537 review): a row whose own input makes Jev fail at the provider level is checked
  // with the canned probe ROLE_AI_JEV_PROBE, never with another row.
  const isProbe = (i: RoleClassifierInput) => i.title === ROLE_AI_JEV_PROBE.title
  const rowCalls = (j: ReturnType<typeof fakeClient>) => j.calls.filter((i) => !isProbe(i))

  it.each([
    ['P,H,H', 'PHH'],
    ['P,H,P', 'PHP'],
    ['H,H,P', 'HHP'],
    ['P,P,H', 'PPH'],
    ['P,H,H,H,H,P', 'PHHHHP'],
  ])('[%s]: every poison row is charged, every healthy row classified', async (_name, shape) => {
    const kinds = shape.split('')
    const rows = kinds.map((_k, n) => candidate(n + 1))
    const poison = new Set(rows.filter((_c, n) => kinds[n] === 'P').map((c) => c.title))
    const s = fakeStore(rows)
    const jev = fakeClient((i) =>
      poison.has(i.title) ? down('PROVIDER_ERROR') : ok(['DATA_ENGINEER'], 0.9),
    )
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toEqual({
      classified: kinds.length - poison.size,
      unclear: 0,
      failed: poison.size,
      stoppedBy: null,
    })
    expect(s.failures.map((f) => f.id)).toEqual(
      rows.filter((c) => poison.has(c.title)).map((c) => c.id),
    )
    expect(s.applied.map((a) => a.id)).toEqual(
      rows.filter((c) => !poison.has(c.title)).map((c) => c.id),
    )
    // Each row is asked once; one canned probe per poison row.
    expect(rowCalls(jev).map((i) => i.title)).toEqual(rows.map((c) => c.title))
    expect(jev.calls.filter(isProbe)).toHaveLength(poison.size)
    expect(passLine(l)).toMatchObject({ deferred: 0 })
  })

  it('TIMEOUT on one row with Jev up is poison too; the warn names that row', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const jev = fakeClient((i, n) => (n === 1 ? down('TIMEOUT') : ok(['QA_ENGINEER'], 0.9)))
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toMatchObject({ classified: 1, failed: 1 })
    expect(warns(l)).toEqual([
      {
        event: 'ROLE_AI_FAILED',
        opportunityId: candidate(1).id,
        provider: 'jev',
        reason: 'TIMEOUT',
      },
    ])
  })

  it('the canned probe carries no row data', async () => {
    const s = fakeStore([candidate(1)])
    const jev = fakeClient((_i, n) => (n === 1 ? down('PROVIDER_ERROR') : ok(['QA_ENGINEER'], 0.9)))
    await run(s, jev, fakeLog())
    expect(jev.calls).toHaveLength(2)
    const probe = jev.calls[1]
    expect(probe).toEqual(ROLE_AI_JEV_PROBE)
    const sent = JSON.stringify(probe)
    for (const marker of [TITLE, DESCRIPTION, candidate(1).id, 'sha-1']) {
      expect(sent).not.toContain(marker)
    }
  })

  it('an INVALID_OUTPUT reply to the probe is a 2xx answer: the row is poison', async () => {
    const s = fakeStore([candidate(1)])
    const jev = fakeClient((i) => (isProbe(i) ? down('INVALID_OUTPUT') : down('PROVIDER_ERROR')))
    await expect(run(s, jev, fakeLog())).resolves.toMatchObject({ failed: 1, stoppedBy: null })
  })

  it.each(['INVALID_INPUT', 'TIMEOUT', 'RATE_LIMITED', 'PROVIDER_ERROR'] as const)(
    'a probe answered %s proves nothing: outage, no write',
    async (reason) => {
      const s = fakeStore([candidate(1), candidate(2)])
      const jev = fakeClient((i) => (isProbe(i) ? down(reason) : down('PROVIDER_ERROR')))
      await expect(run(s, jev, fakeLog())).resolves.toMatchObject({
        failed: 0,
        stoppedBy: 'PROVIDER_ERROR',
      })
      expect(s.failures).toEqual([])
      expect(rowCalls(jev)).toHaveLength(1)
    },
  )

  it('a probe that throws proves nothing: outage, no write, one error line', async () => {
    const s = fakeStore([candidate(1), candidate(2)])
    const jev = fakeClient((i) => (isProbe(i) ? new Error('boom') : down('TIMEOUT')))
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toMatchObject({ failed: 0, stoppedBy: 'TIMEOUT' })
    expect(s.failures).toEqual([])
    expect(l.lines.filter((x) => x.level === 'error').map((x) => x.line)).toEqual([
      expect.not.objectContaining({ opportunityId: expect.anything() }),
    ])
  })

  it(`at most ${ROLE_AI_JEV_MAX_ITEM_FAILURES} probes per pass: each answered probe charges a row toward the trip`, async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => candidate(n))
    const s = fakeStore(rows)
    const jev = fakeClient((i) => (isProbe(i) ? ok(['QA_ENGINEER'], 0.9) : down('PROVIDER_ERROR')))
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toMatchObject({ failed: 3, stoppedBy: 'PROVIDER_ERROR' })
    expect(jev.calls.filter(isProbe)).toHaveLength(3)
    expect(rowCalls(jev)).toHaveLength(3)
    expect(passLine(l)).toMatchObject({ deferred: 2 })
  })

  // The probe is what proves Jev up: it must be a request the client sends, with fixed content.
  it('the canned probe is a fixed, sendable synthetic vacancy', () => {
    expect(ROLE_AI_JEV_PROBE).toEqual({
      title: 'Senior Backend Engineer (Node.js)',
      description:
        'We are hiring a senior backend engineer to design and run REST APIs in Node.js and ' +
        'TypeScript on PostgreSQL. You will own services end to end, write tests and review code.',
      categories: ['backend'],
    })
    // An empty title would make the Jev client refuse it locally (INVALID_INPUT), so the probe
    // could never prove Jev up.
    expect(classifyRolesRequest(ROLE_AI_JEV_PROBE)).not.toBeNull()
  })

  it('an outage that starts mid-pass writes zero failures', async () => {
    const rows = [1, 2, 3, 4].map((n) => candidate(n))
    const s = fakeStore(rows)
    // Row 1 is answered, then Jev goes down for everything, the probe included.
    const jev = fakeClient((_i, n) => (n === 1 ? ok(['QA_ENGINEER'], 0.9) : down('PROVIDER_ERROR')))
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toMatchObject({
      classified: 1,
      failed: 0,
      stoppedBy: 'PROVIDER_ERROR',
    })
    expect(s.failures).toEqual([])
    expect(jev.calls).toHaveLength(3)
    expect(passLine(l)).toMatchObject({ deferred: 3 })
  })

  // R4: the poison row's failure write is that row's own.
  it('a throw writing the poison row failure is attributed to the poison row', async () => {
    const s = fakeStore([candidate(1), candidate(2)], { failureThrows: new Error('db down') })
    const jev = fakeClient((i, n) => (n === 1 ? down('PROVIDER_ERROR') : ok(['QA_ENGINEER'], 0.9)))
    const l = fakeLog()
    await expect(run(s, jev, l)).resolves.toMatchObject({ stoppedBy: 'ERROR', failed: 0 })
    const errorIds = l.lines
      .filter((x) => x.level === 'error')
      .map((x) => (x.line as { opportunityId?: string }).opportunityId)
    // The failed write and its retry in the catch both name row 1.
    expect(errorIds).toEqual([candidate(1).id, candidate(1).id])
  })

  it('a long outage burns no per-row failure counters: N passes write zero failures', async () => {
    const s = fakeStore([1, 2, 3, 4].map((n) => candidate(n)))
    const jev = fakeClient(() => down('PROVIDER_ERROR'))
    for (let pass = 0; pass < 12; pass += 1) {
      await expect(run(s, jev, fakeLog())).resolves.toMatchObject({ failed: 0 })
    }
    expect(s.failures).toEqual([])
    expect(s.applied).toEqual([])
    // One row call plus one canned probe per pass.
    expect(rowCalls(jev)).toHaveLength(12)
    expect(jev.calls.filter(isProbe)).toHaveLength(12)
  })

  it('a Jev answer below the confidence gate is UNCLEAR, written with its cache row', async () => {
    const s = fakeStore([candidate(1)])
    const jev = fakeClient(() => ok(['BACKEND_ENGINEER'], 0.69))
    await expect(run(s, jev, fakeLog())).resolves.toMatchObject({ unclear: 1 })
    expect(s.applied).toEqual([
      {
        id: candidate(1).id,
        terminal: { outcome: 'UNCLEAR', roles: [], confidence: 0.69 },
        writeCache: true,
      },
    ])
  })
})

describe('logRoleAiError', () => {
  it('logs a pg error by its SQLSTATE with no leading space, and no opportunityId key when none is given', () => {
    const l = fakeLog()
    const err = Object.assign(new Error(`denied ${TITLE}`), {
      code: '42501',
      severity: 'ERROR',
    })
    logRoleAiError(l.log, err)
    const line = l.lines[0]?.line as Record<string, unknown>
    expect(Object.keys(line).sort()).toEqual(['db', 'error', 'event'])
    expect(line['db']).toMatch(/^\S/)
    expect(line['db']).toContain('42501')
    expect(JSON.stringify(l.lines)).not.toContain(TITLE)
  })
})
