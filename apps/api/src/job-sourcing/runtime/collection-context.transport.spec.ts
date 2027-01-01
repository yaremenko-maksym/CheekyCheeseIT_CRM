import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourceRateLimitedError,
} from '../http/source-errors'
import type { ClaimedRun } from '../ownership/job-run-ledger'
import type { HostBan } from '../scheduling/host-state'
import {
  BAN_WRITE_ATTEMPTS,
  BAN_WRITE_BACKOFF_MS,
  type ContextDeps,
  type ContextInput,
  LATE_BAN_RETRY_MS,
  buildCollectionContext,
} from './collection-context'

/**
 * r5 Task 2.5 T6 — what the production context does with the statuses the transport now surfaces:
 * a non-refusal status is the ADAPTER's answer (AC 4), 401 / 451 ban like a 403 (AC 5), the typed
 * `Retry-After` reaches the ban, and a ban write that fails late is logged and retried (CR-M-6 /
 * SR-L-3). The transport, the ban writer and the logger are recording doubles.
 */
const RUN: ClaimedRun = {
  runId: '00000000-0000-4000-8000-0000000000aa',
  ownerToken: 'w:1',
  fencingEpoch: 3,
  sourceId: '00000000-0000-4000-8000-0000000000bb',
  cycleId: '00000000-0000-4000-8000-0000000000cc',
  attemptId: 'run-x',
  accountKey: '#source:00000000-0000-4000-8000-0000000000bb',
  sourceType: 'SMARTRECRUITERS_ATS',
  checkpoint: null,
}
const HOST = 'api.smartrecruiters.com'
const REQ = { url: `https://${HOST}/v1/companies/acme/postings/1` }

/** Every wait between the attempts of one ban write that keeps failing. */
const BACKOFF_MS = BAN_WRITE_BACKOFF_MS * 3

function world(over: {
  input?: Partial<ContextInput>
  deps?: Partial<ContextDeps>
  transport: ContextDeps['transport']
  noLogger?: boolean
}) {
  const bans: HostBan[] = []
  const logs: string[] = []
  const attempts = { count: 0 }
  let banFailures = 0
  let hold: Promise<void> | null = null
  const deps: ContextDeps = {
    transport: over.transport,
    recordBan: async (ban) => {
      attempts.count += 1
      if (hold !== null) await hold
      if (banFailures > 0) {
        banFailures -= 1
        throw new Error('connection terminated: password=hunter2')
      }
      bans.push(ban)
    },
    savePage: async () => undefined,
    monotonicNow: () => 0,
    now: () => new Date('2026-10-25T10:00:00Z'),
    logger: over.noLogger === true ? undefined : { error: (m: string) => logs.push(m) },
    ...over.deps,
  }
  const control = buildCollectionContext(deps, {
    run: RUN,
    hostKey: HOST,
    floorHours: 0,
    banScope: undefined,
    allowedHosts: [HOST],
    requestsPerRun: 100,
    meter: null,
    secrets: [],
    policyVersion: 1,
    deadline: new Date('2026-10-25T11:00:00Z'),
    leaseMs: 60_000,
    pageWriteTimeoutMs: 5_000,
    ...over.input,
  })
  return {
    ...control,
    bans,
    logs,
    attempts,
    failBans: (n: number) => {
      banFailures = n
    },
    /** Every ban write waits until the returned function is called. */
    holdBans: () => {
      let release: () => void = () => undefined
      hold = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    },
  }
}

const throwing = (error: unknown) => async () => {
  throw error
}

afterEach(() => vi.useRealTimers())

describe('a surfaced status is the adapter`s answer (AC 4)', () => {
  it.each([404, 410, 500, 503])(
    'HTTP %i reaches the adapter as a response with that status and no body',
    async (status) => {
      const w = world({ transport: throwing(new SourceHttpStatusError(HOST, status)) })
      await expect(w.ctx.fetchText(REQ)).resolves.toEqual({
        status,
        bodyText: '',
        headers: {},
        etag: null,
      })
      expect(w.state.closed).toBeNull()
      expect(w.bans).toEqual([])
      expect(w.ctx.signal.aborted).toBe(false)
    },
  )
})

describe('401 and 451 ban exactly as a 403 does (AC 5)', () => {
  it.each([401, 403, 451])('HTTP %i on a HOST-scoped type records the host ban', async (status) => {
    const w = world({ transport: throwing(new SourceBlockedError(HOST, status)) })
    await expect(w.ctx.fetchText(REQ)).rejects.toBeInstanceOf(SourceBlockedError)
    expect(w.bans).toEqual([
      {
        hostKey: HOST,
        reason: `HTTP_${status}`,
        sourceId: RUN.sourceId,
        retryAfter: null,
        floorHours: 0,
      },
    ])
    expect(w.state).toMatchObject({ closed: 'BANNED', banCode: 'ACCESS_POLICY' })
  })

  it('a 451 bans the host even on a SOURCE-scoped type; a 401 there bans nothing', async () => {
    const legal = world({
      input: { banScope: 'SOURCE' },
      transport: throwing(new SourceBlockedError(HOST, 451)),
    })
    await expect(legal.ctx.fetchText(REQ)).rejects.toThrow()
    expect(legal.bans).toHaveLength(1)
    const auth = world({
      input: { banScope: 'SOURCE' },
      transport: throwing(new SourceBlockedError(HOST, 401)),
    })
    await expect(auth.ctx.fetchText(REQ)).rejects.toThrow()
    expect(auth.bans).toEqual([])
    expect(auth.state.closed).toBe('BANNED')
  })

  it.each([200, 503])(
    'a challenge served as HTTP %i bans the host as a 403 does (second-opinion)',
    async (status) => {
      const w = world({
        transport: throwing(new SourceBlockedError(HOST, status, null, 'CHALLENGE')),
      })
      await expect(w.ctx.fetchText(REQ)).rejects.toBeInstanceOf(SourceBlockedError)
      expect(w.bans).toEqual([
        {
          hostKey: HOST,
          reason: 'ANTI_BOT_CHALLENGE',
          sourceId: RUN.sourceId,
          retryAfter: null,
          floorHours: 0,
        },
      ])
      expect(w.state).toMatchObject({ closed: 'BANNED', banCode: 'ACCESS_POLICY' })
    },
  )

  it('a challenge on a SOURCE-scoped type bans nothing at the host, as a 403 there does', async () => {
    const w = world({
      input: { banScope: 'SOURCE' },
      transport: throwing(new SourceBlockedError(HOST, 200, null, 'CHALLENGE')),
    })
    await expect(w.ctx.fetchText(REQ)).rejects.toThrow()
    expect(w.bans).toEqual([])
    expect(w.state).toMatchObject({ closed: 'BANNED', banCode: 'ACCESS_POLICY' })
  })

  it('the typed Retry-After of a 429 and of a 403 reaches the ban', async () => {
    const limited = world({ transport: throwing(new SourceRateLimitedError(HOST, '259200')) })
    await expect(limited.ctx.fetchText(REQ)).rejects.toThrow()
    expect(limited.bans[0]).toMatchObject({ reason: 'HTTP_429', retryAfter: '259200' })
    const date = 'Wed, 28 Oct 2026 10:00:00 GMT'
    const blocked = world({ transport: throwing(new SourceBlockedError(HOST, 403, date)) })
    await expect(blocked.ctx.fetchText(REQ)).rejects.toThrow()
    expect(blocked.bans[0]).toMatchObject({ reason: 'HTTP_403', retryAfter: date })
  })
})

describe('a ban write that fails is never lost silently (CR-M-6 / SR-L-3)', () => {
  it('the last failed attempt is logged with our own sentence: host key and reason, no exception text', async () => {
    const w = world({ transport: throwing(new SourceRateLimitedError(HOST)) })
    w.failBans(BAN_WRITE_ATTEMPTS)
    await expect(w.ctx.fetchText(REQ)).rejects.toThrow()
    expect(w.state.unrecordedBan).toMatchObject({ reason: 'HTTP_429' })
    expect(w.logs).toEqual([
      `host ${HOST}: ban HTTP_429 could not be recorded after ${BAN_WRITE_ATTEMPTS} attempts`,
    ])
    expect(w.logs.join(' ')).not.toContain('hunter2')
  })

  it('drain waits for a ban write still retrying, so the worker reads its final state', async () => {
    const w = world({ transport: throwing(new SourceRateLimitedError(HOST)) })
    w.failBans(BAN_WRITE_ATTEMPTS)
    const release = w.holdBans()
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    // the write has started and is held: the refusal is in progress
    await new Promise((r) => setTimeout(r, 0))
    expect(w.state.unrecordedBan).toBeNull()
    let drained = false
    const draining = w.drain(60_000).then(() => {
      drained = true
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(drained).toBe(false)
    release()
    await draining
    expect(w.state.unrecordedBan).toMatchObject({ reason: 'HTTP_429' })
    await pending
  })

  it('CR-M-1: drain gives up after its bound on a write that never settles, and flags that ban', async () => {
    const w = world({ transport: throwing(new SourceRateLimitedError(HOST, '7200')) })
    w.holdBans() // never released: the write hangs
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 0))
    const started = performance.now()
    await w.drain(50)
    const waited = performance.now() - started
    expect(waited).toBeGreaterThanOrEqual(40)
    expect(waited).toBeLessThan(1_000)
    expect(w.state.unrecordedBan).toEqual({
      hostKey: HOST,
      reason: 'HTTP_429',
      sourceId: RUN.sourceId,
      retryAfter: '7200',
      floorHours: 0,
    })
    void pending
  })

  it('CR-M-1: a drain that gives up flags the write still hanging, not one that already landed', async () => {
    const refusals: ((e: unknown) => void)[] = []
    const w = world({
      transport: () =>
        new Promise<string>((_resolve, reject) => {
          refusals.push(reject)
        }),
    })
    // two requests on the wire at once (unmetered: no permits needed)
    const a = w.ctx.fetchText(REQ).catch(() => undefined)
    const b = w.ctx.fetchText(REQ).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 0))
    refusals[0]!(new SourceBlockedError(HOST, 403))
    await new Promise((r) => setTimeout(r, 0))
    expect(w.bans).toHaveLength(1) // the 403's ban landed
    w.holdBans() // the next write hangs
    refusals[1]!(new SourceRateLimitedError(HOST))
    await new Promise((r) => setTimeout(r, 0))
    await w.drain(50)
    expect(w.state.unrecordedBan).toMatchObject({ reason: 'HTTP_429' })
    void a
    void b
  })

  it('CR-M-1: drain with nothing in flight returns at once and flags nothing', async () => {
    const w = world({ transport: async () => 'ok' })
    await w.ctx.fetchText(REQ)
    const started = performance.now()
    await w.drain(5_000)
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(w.state.unrecordedBan).toBeNull()
  })

  it('a LATE refusal whose ban write fails after drain is logged, then retried later until the host is paused', async () => {
    vi.useFakeTimers()
    let refuse: (e: unknown) => void = () => undefined
    const w = world({
      transport: () =>
        new Promise<string>((_resolve, reject) => {
          refuse = reject
        }),
    })
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    w.close('DEADLINE')
    await pending
    await w.drain(60_000)
    w.failBans(BAN_WRITE_ATTEMPTS)
    refuse(new SourceRateLimitedError(HOST, '7200'))
    await vi.advanceTimersByTimeAsync(BACKOFF_MS)
    expect(w.bans).toEqual([])
    expect(w.logs).toHaveLength(1)
    expect(w.logs[0]).toContain(`host ${HOST}: ban HTTP_429`)
    // nothing more until the late retry is due
    await vi.advanceTimersByTimeAsync(LATE_BAN_RETRY_MS - 1)
    expect(w.bans).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(w.bans).toEqual([
      {
        hostKey: HOST,
        reason: 'HTTP_429',
        sourceId: RUN.sourceId,
        retryAfter: '7200',
        floorHours: 0,
      },
    ])
    // a retry that succeeded says nothing more, and is not retried again
    await vi.advanceTimersByTimeAsync(10 * LATE_BAN_RETRY_MS)
    expect(w.logs).toHaveLength(1)
    expect(w.bans).toHaveLength(1)
  })

  it('a LATE refusal whose ban write succeeds is written once, and never scheduled again', async () => {
    vi.useFakeTimers()
    let refuse: (e: unknown) => void = () => undefined
    const w = world({
      transport: () =>
        new Promise<string>((_resolve, reject) => {
          refuse = reject
        }),
    })
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    w.close('DEADLINE')
    await pending
    await w.drain(60_000)
    refuse(new SourceRateLimitedError(HOST))
    await vi.advanceTimersByTimeAsync(10 * LATE_BAN_RETRY_MS)
    expect(w.attempts.count).toBe(1)
    expect(w.bans).toHaveLength(1)
    expect(w.logs).toEqual([])
  })

  it('without a logger, a late ban that stays unrecorded fails quietly (no unhandled rejection)', async () => {
    vi.useFakeTimers()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      let refuse: (e: unknown) => void = () => undefined
      const w = world({
        noLogger: true,
        transport: () =>
          new Promise<string>((_resolve, reject) => {
            refuse = reject
          }),
      })
      const pending = w.ctx.fetchText(REQ).catch(() => undefined)
      w.close('DEADLINE')
      await pending
      await w.drain(60_000)
      w.failBans(2 * BAN_WRITE_ATTEMPTS)
      refuse(new SourceBlockedError(HOST, 451))
      await vi.advanceTimersByTimeAsync(LATE_BAN_RETRY_MS + 2 * BACKOFF_MS)
      vi.useRealTimers()
      await new Promise((r) => setTimeout(r, 10))
      expect(w.attempts.count).toBe(2 * BAN_WRITE_ATTEMPTS)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('a late retry that fails as well says so, once, and stops', async () => {
    vi.useFakeTimers()
    let refuse: (e: unknown) => void = () => undefined
    const w = world({
      transport: () =>
        new Promise<string>((_resolve, reject) => {
          refuse = reject
        }),
    })
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    w.close('DEADLINE')
    await pending
    await w.drain(60_000)
    w.failBans(2 * BAN_WRITE_ATTEMPTS)
    refuse(new SourceBlockedError(HOST, 451))
    await vi.advanceTimersByTimeAsync(LATE_BAN_RETRY_MS + 2 * BACKOFF_MS)
    expect(w.bans).toEqual([])
    expect(w.logs).toEqual([
      `host ${HOST}: ban HTTP_451 could not be recorded after ${BAN_WRITE_ATTEMPTS} attempts`,
      `host ${HOST}: ban HTTP_451 could not be recorded after ${BAN_WRITE_ATTEMPTS} attempts`,
      `host ${HOST}: ban HTTP_451 for run ${RUN.runId} remains unrecorded after its late retry`,
    ])
    await vi.advanceTimersByTimeAsync(10 * LATE_BAN_RETRY_MS)
    expect(w.logs).toHaveLength(3)
    expect(w.state.unrecordedBan).toBeNull() // the worker has already read it
  })

  it('a ban that fails BEFORE drain is left to the worker (flagged), not retried by the context', async () => {
    vi.useFakeTimers()
    const w = world({ transport: throwing(new SourceBlockedError(HOST, 403)) })
    w.failBans(BAN_WRITE_ATTEMPTS)
    const refused = w.ctx.fetchText(REQ).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(BACKOFF_MS)
    expect(await refused).toBeInstanceOf(Error)
    await w.drain(60_000)
    await vi.advanceTimersByTimeAsync(10 * LATE_BAN_RETRY_MS)
    expect(w.bans).toEqual([])
    expect(w.state.unrecordedBan).not.toBeNull()
  })

  it('the attempts are spread out, so a database back within a second still gets the ban', async () => {
    vi.useFakeTimers()
    const w = world({ transport: throwing(new SourceRateLimitedError(HOST)) })
    w.failBans(BAN_WRITE_ATTEMPTS - 1)
    const refused = w.ctx.fetchText(REQ).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(BAN_WRITE_BACKOFF_MS - 1)
    expect(w.attempts.count).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(w.attempts.count).toBe(2)
    // the second wait is twice the first
    await vi.advanceTimersByTimeAsync(2 * BAN_WRITE_BACKOFF_MS - 1)
    expect(w.attempts.count).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(await refused).toBeInstanceOf(Error)
    expect(w.bans).toHaveLength(1)
    expect(w.state.unrecordedBan).toBeNull()
  })

  it('a waiting late retry can be run at once (shutdown), and its timer does not write again', async () => {
    vi.useFakeTimers()
    let refuse: (e: unknown) => void = () => undefined
    const lateBans = new Set<() => Promise<void>>()
    const w = world({
      deps: { lateBans },
      transport: () =>
        new Promise<string>((_resolve, reject) => {
          refuse = reject
        }),
    })
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    w.close('DEADLINE')
    await pending
    await w.drain(60_000)
    w.failBans(BAN_WRITE_ATTEMPTS)
    refuse(new SourceRateLimitedError(HOST))
    await vi.advanceTimersByTimeAsync(BACKOFF_MS)
    expect(lateBans.size).toBe(1)
    await Promise.all([...lateBans].map((retry) => retry()))
    expect(w.bans).toHaveLength(1)
    expect(lateBans.size).toBe(0)
    await vi.advanceTimersByTimeAsync(10 * LATE_BAN_RETRY_MS)
    expect(w.attempts.count).toBe(BAN_WRITE_ATTEMPTS + 1)
  })

  it('a ban stays with the owner while its late retry writes, and leaves once written', async () => {
    vi.useFakeTimers()
    let refuse: (e: unknown) => void = () => undefined
    const lateBans = new Set<() => Promise<void>>()
    const w = world({
      deps: { lateBans },
      transport: () =>
        new Promise<string>((_resolve, reject) => {
          refuse = reject
        }),
    })
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    w.close('DEADLINE')
    await pending
    await w.drain(60_000)
    w.failBans(BAN_WRITE_ATTEMPTS + 1)
    refuse(new SourceRateLimitedError(HOST))
    await vi.advanceTimersByTimeAsync(0)
    expect(lateBans.size).toBe(1) // the first attempts run
    await vi.advanceTimersByTimeAsync(BACKOFF_MS + LATE_BAN_RETRY_MS)
    expect(w.attempts.count).toBe(BAN_WRITE_ATTEMPTS + 1)
    expect(lateBans.size).toBe(1) // the timer fired, its first attempt failed
    const ended = Promise.all([...lateBans].map((finish) => finish()))
    await vi.advanceTimersByTimeAsync(BAN_WRITE_BACKOFF_MS)
    await ended
    expect(w.bans).toHaveLength(1)
    expect(lateBans.size).toBe(0)
  })

  it('a shutdown during the first attempts retries at once, without the wait of a late retry', async () => {
    vi.useFakeTimers()
    let refuse: (e: unknown) => void = () => undefined
    const lateBans = new Set<() => Promise<void>>()
    const w = world({
      deps: { lateBans },
      transport: () =>
        new Promise<string>((_resolve, reject) => {
          refuse = reject
        }),
    })
    const pending = w.ctx.fetchText(REQ).catch(() => undefined)
    w.close('DEADLINE')
    await pending
    await w.drain(60_000)
    w.failBans(BAN_WRITE_ATTEMPTS)
    refuse(new SourceRateLimitedError(HOST))
    await vi.advanceTimersByTimeAsync(0)
    const ended = Promise.all([...lateBans].map((finish) => finish()))
    await vi.advanceTimersByTimeAsync(BACKOFF_MS)
    expect(w.bans).toHaveLength(1)
    expect(w.attempts.count).toBe(BAN_WRITE_ATTEMPTS + 1)
    expect(lateBans.size).toBe(0)
    await ended
  })

  it('a ban written during its run leaves the owner nothing to finish', async () => {
    const lateBans = new Set<() => Promise<void>>()
    const w = world({
      deps: { lateBans },
      transport: () => Promise.reject(new SourceRateLimitedError(HOST)),
    })
    await w.ctx.fetchText(REQ).catch(() => undefined)
    await vi.waitFor(() => expect(lateBans.size).toBe(0))
    expect(w.bans).toHaveLength(1)
  })
})

describe('the lease counts from before the claim', () => {
  it.each([
    ['still inside it', 59_999, null],
    ['past it', 60_000, 'FENCED'],
  ])('a claim answer that took so long that the lease is %s', async (_name, elapsed, closed) => {
    const w = world({
      input: { claimedAt: 0 },
      deps: { monotonicNow: () => elapsed },
      transport: async () => 'ok',
    })
    const fetched = await w.ctx.fetchText(REQ).then(
      () => 'read',
      () => 'refused',
    )
    expect([fetched, w.state.closed]).toEqual([closed === null ? 'read' : 'refused', closed])
  })
})
