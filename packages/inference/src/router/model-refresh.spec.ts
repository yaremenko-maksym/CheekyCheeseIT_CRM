import { describe, expect, it } from 'vitest'
import { cloudflareEntry, cloudflarePage } from './__test-helpers__/cloudflare-listing'
import {
  ALIVE,
  C1,
  C2,
  G1,
  G2,
  geminiListing,
  groqListing,
  limitedCap,
  managedDoc,
  NEW,
  NOON,
  noonOf,
  Q1,
  Q2,
  refreshWorld,
} from './__test-helpers__/refresh-world'
import {
  answer,
  CLOUDFLARE,
  CLOUDFLARE_ACCOUNT_ID,
  countingCap,
  GEMINI,
  GROQ,
  KEY_MARKER,
  type Reply,
} from './__test-helpers__/router-harness'
import { MANAGED_LIST_TARGET } from './managed-models'
import { runDailyModelRefresh, runProviderRefresh, runStartupModelRefresh } from './model-refresh'
import {
  EMPTY_ROUTE_STATE,
  isProviderBlocked,
  markAuth,
  markRetired,
  markSpent,
  MAX_MODEL_RECORDS,
  PROMOTION_STREAK,
  providerDay,
  setStaleModels,
} from './state'

const BIG = 1_000_000
const WITH_NEW = geminiListing([
  [G1, BIG],
  [G2, BIG],
  [NEW, BIG],
])
const GEMINI_ONLY = [GEMINI]
const GROQ_ONLY = [GROQ]
const DAYS = ['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08']

/** Runs the daily job once per listed day. */
async function runOn(w: ReturnType<typeof refreshWorld>, days: readonly string[]) {
  for (const day of days) {
    w.clock.ms = noonOf(day)
    await runDailyModelRefresh(w.deps)
  }
}
const streakOf = (w: ReturnType<typeof refreshWorld>, model: string) =>
  w.state.snapshot().probation?.find((r) => r.model === model)?.aliveStreak

describe('selection order (SR-H-1)', () => {
  it('appends a new large-context alive candidate below every existing entry', async () => {
    const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
    const r = await runDailyModelRefresh(w.deps)
    expect(r).toEqual({
      ok: true,
      providers: [
        { provider: 'gemini', outcome: 'done' },
        { provider: 'groq', outcome: 'skipped', reason: 'UNCONFIGURED' },
        { provider: 'cloudflare', outcome: 'skipped', reason: 'UNCONFIGURED' },
        { provider: 'openrouter', outcome: 'skipped', reason: 'UNCONFIGURED' },
      ],
    })
    expect(w.fileList('gemini')).toEqual([G1, G2, NEW])
    expect(w.chatModels()).toEqual([G1, G2, NEW])
    expect(w.ofType('MODEL_PROMOTED')).toEqual([])
    expect(w.ofType('MODEL_PROBED')).toEqual(
      [G1, G2, NEW].map((model) => ({
        type: 'MODEL_PROBED',
        provider: 'gemini',
        model,
        verdict: 'alive',
      })),
    )
  })

  it('a pinned model needs no probation record', async () => {
    const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
    await runDailyModelRefresh(w.deps)
    expect(w.state.snapshot().probation).toEqual([
      { provider: 'gemini', model: NEW, aliveStreak: 1, lastProbeDay: '2026-11-04' },
    ])
  })

  it('caps a reported context at the route window before ranking', async () => {
    const A = 'gemini-4.0-flash'
    const B = 'gemini-5.0-flash'
    const C = 'gemini-6.0-flash'
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      // All three tie once capped at 32 000: listing order holds, whatever B claims.
      listing: {
        gemini: geminiListing([
          [G1, BIG],
          [C, 32_000],
          [A, 64_000],
          [B, 10_000_000],
        ]),
      },
      managed: managedDoc({ gemini: [G1] }),
    })
    // The rotation of three candidates starts at the first one on this day.
    await runOn(w, [DAYS[2]!])
    expect(w.chatModels()).toEqual([G1, C, A, B])
    expect(w.fileList('gemini')).toEqual([G1, C, A, B])
  })

  it.each([8_000, 15_999, 16_000])(
    'a route window of %i takes every model that fills it',
    async (contextTokens) => {
      const w = refreshWorld({
        routes: [{ ...GEMINI, contextTokens }],
        listing: { gemini: WITH_NEW },
      })
      await runDailyModelRefresh(w.deps)
      expect(w.fileList('gemini')).toEqual([G1, G2, NEW])
    },
  )

  it('takes a candidate reported exactly at the route window and leaves one just under it', async () => {
    const UNDER = 'gemini-4.0-flash'
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      listing: {
        gemini: geminiListing([
          [G1, BIG],
          [UNDER, GEMINI.contextTokens - 1],
          [NEW, GEMINI.contextTokens],
        ]),
      },
      managed: managedDoc({ gemini: [G1] }),
    })
    await runDailyModelRefresh(w.deps)
    expect(w.chatModels()).toEqual([G1, NEW])
    expect(w.fileList('gemini')).toEqual([G1, NEW])
  })

  it('removes a current model reported under the route window', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      listing: {
        gemini: geminiListing([
          [G1, BIG],
          [G2, GEMINI.contextTokens - 1],
        ]),
      },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('gemini')).toEqual([G1])
  })

  it('never adds a candidate that reports no context, and keeps a current one that does not', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      listing: { gemini: geminiListing([[G1], [G2, BIG], [NEW]]) },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.chatModels()).toEqual([G1, G2])
    expect(w.fileList('gemini')).toEqual([G1, G2])
  })

  it('keeps a current model the listing does not mention while its probe is alive', async () => {
    const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: geminiListing([[G1, BIG]]) } })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('gemini')).toEqual([G1, G2])
  })

  it('keeps the list at its target', async () => {
    const extra = Array.from({ length: 4 }, (_, i) => `gemini-${i + 4}.0-flash`)
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      listing: { gemini: geminiListing([G1, G2, ...extra].map((id) => [id, BIG] as const)) },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('gemini')).toHaveLength(MANAGED_LIST_TARGET)
    expect(w.fileList('gemini')?.slice(0, 2)).toEqual([G1, G2])
  })
})

describe('promotion only after N consecutive alive days (SR-M-9)', () => {
  it('moves up on the day the streak fills, says so once, and stays', async () => {
    const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
    await runOn(w, DAYS.slice(0, PROMOTION_STREAK - 1))
    expect(w.fileList('gemini')).toEqual([G1, G2, NEW])
    expect(w.ofType('MODEL_PROMOTED')).toEqual([])
    await runOn(w, [DAYS[PROMOTION_STREAK - 1]!])
    expect(w.fileList('gemini')).toEqual([NEW, G1, G2])
    expect(w.ofType('MODEL_PROMOTED')).toEqual([
      { type: 'MODEL_PROMOTED', provider: 'gemini', model: NEW },
    ])
    await runOn(w, [DAYS[PROMOTION_STREAK]!])
    expect(w.fileList('gemini')).toEqual([NEW, G1, G2])
    expect(w.ofType('MODEL_PROMOTED')).toHaveLength(1)
  })

  it.each<[string, Reply]>([
    ['a transient 503', { status: 503, body: 'x' }],
    ['a transient 429', { status: 429, body: 'x' }],
    ['an unknown 500', { status: 500, body: 'x' }],
    ['no response at all', 'network'],
  ])('%s resets the streak without removing the model', async (_label, reply) => {
    const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
    await runOn(w, DAYS.slice(0, 2))
    expect(streakOf(w, NEW)).toBe(2)
    w.net.chat = (s) => (s.model === NEW ? reply : ALIVE)
    await runOn(w, [DAYS[2]!])
    expect(streakOf(w, NEW)).toBe(0)
    expect(w.fileList('gemini')).toEqual([G1, G2, NEW])
    w.net.chat = () => ALIVE
    await runOn(w, [DAYS[3]!])
    expect(streakOf(w, NEW)).toBe(1)
    expect(w.ofType('MODEL_PROMOTED')).toEqual([])
  })

  it('two probes on one day count once', async () => {
    const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
    await runOn(w, [DAYS[0]!, DAYS[0]!])
    expect(streakOf(w, NEW)).toBe(1)
  })

  const lastProbedYesterday = (model: string, aliveStreak = PROMOTION_STREAK - 1) => ({
    provider: 'gemini' as const,
    model,
    aliveStreak,
    lastProbeDay: '2026-11-03',
  })

  it('says nothing for a model that filled its streak but left the list', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      listing: {
        gemini: geminiListing([
          [G1, BIG],
          [NEW, GEMINI.contextTokens - 1],
        ]),
      },
      managed: managedDoc({ gemini: [G1, NEW] }),
      state: { ...EMPTY_ROUTE_STATE, probation: [lastProbedYesterday(NEW)] },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.chatModels()).toEqual([G1, NEW])
    expect(w.fileList('gemini')).toEqual([G1])
    expect(w.ofType('MODEL_PROMOTED')).toEqual([])
  })

  it('a sweep stopped by AUTH keeps the record of an entry the pick would have pushed out', async () => {
    const [a, b, c, d, e, promoted, last] = [
      'gemini-4.0-flash',
      'gemini-5.0-flash',
      'gemini-6.0-flash',
      'gemini-7.0-flash',
      'gemini-8.0-flash',
      'gemini-9.0-flash',
      'gemini-10.0-flash',
    ] as const
    const current = [a, b, c, d, e]
    const record = lastProbedYesterday(e, 1)
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      // `e` is no longer listed, so only the unchanged list vouches for its record.
      listing: {
        gemini: geminiListing([a, b, c, d, promoted, last].map((id) => [id, BIG])),
      },
      managed: managedDoc({ gemini: current }),
      state: { ...EMPTY_ROUTE_STATE, probation: [record, lastProbedYesterday(promoted)] },
      hadOkCall: (_p, m) => (current as string[]).includes(m),
      chat: (s) => (s.model === last ? { status: 401, body: 'x' } : ALIVE),
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(w.chatModels()).toEqual([promoted, last])
    expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'failed', reason: 'AUTH' })
    expect(w.state.snapshot().probation).toContainEqual(record)
    expect(w.fileList('gemini')).toEqual(current)
  })

  describe('a no-probe day leaves the streak where it was', () => {
    const before = {
      ...EMPTY_ROUTE_STATE,
      probation: [
        { provider: 'gemini' as const, model: NEW, aliveStreak: 2, lastProbeDay: '2026-11-03' },
      ],
    }
    const managed = managedDoc({ gemini: [G1, G2, NEW] })
    const start = { routes: GEMINI_ONLY, listing: { gemini: WITH_NEW }, managed, state: before }

    it.each([
      [null, 'CAP'],
      ['WRITE_FAILED', 'STATE'],
    ] as const)(
      'the cap refuses (%s) before the listing: no request at all, reason %s',
      async (refusal, reason) => {
        const w = refreshWorld({ ...start, cap: limitedCap(0, refusal) })
        const r = await runDailyModelRefresh(w.deps)
        expect(w.sent).toEqual([])
        expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'skipped', reason })
        expect(w.state.snapshot().probation).toEqual(before.probation)
        expect(w.fileText()).toBe(managed)
      },
    )

    it.each([
      [null, 'CAP'],
      ['WRITE_FAILED', 'STATE'],
    ] as const)(
      'the cap refuses (%s) the probe: the listing is all that goes out, reason %s',
      async (refusal, reason) => {
        const w = refreshWorld({ ...start, cap: limitedCap(1, refusal) })
        const r = await runDailyModelRefresh(w.deps)
        expect(w.chats()).toEqual([])
        expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'skipped', reason })
        expect(w.state.snapshot().probation).toEqual(before.probation)
        expect(w.fileText()).toBe(managed)
      },
    )

    it('the provider is not configured', async () => {
      const w = refreshWorld({ ...start, routes: GROQ_ONLY })
      await runDailyModelRefresh(w.deps)
      expect(w.state.snapshot().probation).toEqual(before.probation)
    })

    it('an OK call since the last refresh spares the model its probe', async () => {
      const w = refreshWorld({ ...start, hadOkCall: (_p, model) => model === NEW })
      await runDailyModelRefresh(w.deps)
      expect(w.chatModels()).toEqual([G1, G2])
      expect(w.state.snapshot().probation).toEqual(before.probation)
    })

    it('a model spent today gets no probe', async () => {
      const spent = markSpent('gemini', NEW, providerDay('gemini', NOON))(before)
      const w = refreshWorld({ ...start, state: spent })
      await runDailyModelRefresh(w.deps)
      expect(w.chatModels()).toEqual([G1, G2])
      expect(w.state.snapshot().probation).toEqual(before.probation)
      expect(w.fileList('gemini')).toEqual([G1, G2, NEW])
    })

    it('a model spent another day is probed', async () => {
      const spent = markSpent('gemini', NEW, providerDay('gemini', NOON - 86_400_000))(before)
      const w = refreshWorld({ ...start, state: spent })
      await runDailyModelRefresh(w.deps)
      expect(w.chatModels()).toEqual([G1, G2, NEW])
    })

    it('an OK call of the other provider spares nothing here', async () => {
      const w = refreshWorld({ ...start, hadOkCall: (p) => p === 'groq' })
      await runDailyModelRefresh(w.deps)
      expect(w.chatModels()).toEqual([G1, G2, NEW])
    })

    it('days the job did not run are a gap: the next alive day continues the streak', async () => {
      const gap = {
        ...EMPTY_ROUTE_STATE,
        probation: [
          { provider: 'gemini' as const, model: NEW, aliveStreak: 1, lastProbeDay: '2026-11-01' },
        ],
      }
      const w = refreshWorld({ ...start, state: gap })
      await runDailyModelRefresh(w.deps)
      expect(w.state.snapshot().probation).toEqual([
        { provider: 'gemini', model: NEW, aliveStreak: 2, lastProbeDay: '2026-11-04' },
      ])
      expect(w.ofType('MODEL_PROMOTED')).toEqual([])
    })
  })

  it('a sweep the cap cut short keeps the probe days already made and the file', async () => {
    const SECOND = 'gemini-4.0-flash'
    const managed = managedDoc({ gemini: [G1] })
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      cap: limitedCap(3),
      managed,
      listing: {
        gemini: geminiListing([
          [G1, BIG],
          [NEW, BIG],
          [SECOND, BIG],
        ]),
      },
    })
    // The rotation of two candidates starts at the first one on this day.
    w.clock.ms = noonOf(DAYS[1]!)
    const r = await runDailyModelRefresh(w.deps)
    expect(w.chatModels()).toEqual([G1, NEW])
    expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'skipped', reason: 'CAP' })
    expect(streakOf(w, NEW)).toBe(1)
    expect(w.fileText()).toBe(managed)
  })

  describe('a promotion counts only once the list moved (CR-M-1)', () => {
    const FILLING = DAYS.slice(0, PROMOTION_STREAK - 1)
    const FILL_DAY = DAYS[PROMOTION_STREAK - 1]!
    const RETRY_DAY = DAYS[PROMOTION_STREAK]!
    const LATER = 'gemini-4.0-flash'
    const onProbation = {
      ...EMPTY_ROUTE_STATE,
      probation: [
        {
          provider: 'gemini' as const,
          model: NEW,
          aliveStreak: PROMOTION_STREAK - 1,
          lastProbeDay: '2026-11-03',
        },
      ],
    }
    const withLater = geminiListing([
      [G1, BIG],
      [G2, BIG],
      [NEW, BIG],
      [LATER, BIG],
    ])
    const managed = managedDoc({ gemini: [G1, G2, NEW] })

    it('a failed write on the filling day is reported, and the next alive day retries it', async () => {
      const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
      await runOn(w, FILLING)
      const onDisk = w.fileText()
      w.fs.failAt = 'rename'
      w.clock.ms = noonOf(FILL_DAY)
      const r = await runDailyModelRefresh(w.deps)
      expect(r.ok).toBe(false)
      expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'failed', reason: 'WRITE' })
      expect(w.storeEvents).toContainEqual({ type: 'STATE_WRITE_FAILED', store: 'managed-list' })
      expect(w.ofType('MODEL_REFRESH_FAILED')).toEqual([
        { type: 'MODEL_REFRESH_FAILED', job: 'daily' },
      ])
      expect(w.state.snapshot().failedJobs).toEqual(['daily'])
      expect(w.ofType('MODEL_PROMOTED')).toEqual([])
      expect(w.fileText()).toBe(onDisk)
      expect(streakOf(w, NEW)).toBe(PROMOTION_STREAK - 1)

      w.fs.failAt = undefined
      await runOn(w, [RETRY_DAY])
      expect(w.fileList('gemini')).toEqual([NEW, G1, G2])
      expect(w.ofType('MODEL_PROMOTED')).toEqual([
        { type: 'MODEL_PROMOTED', provider: 'gemini', model: NEW },
      ])
      expect(streakOf(w, NEW)).toBe(PROMOTION_STREAK)
      expect(w.state.snapshot().failedJobs).toEqual([])
    })

    it('a re-run on the failed day earns nothing: the retry waits for the next probe day', async () => {
      const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
      await runOn(w, FILLING)
      w.fs.failAt = 'rename'
      await runOn(w, [FILL_DAY])
      w.fs.failAt = undefined
      await runOn(w, [FILL_DAY])
      expect(w.fileList('gemini')).toEqual([G1, G2, NEW])
      expect(w.ofType('MODEL_PROMOTED')).toEqual([])
    })

    it('a full list still takes the candidate whose filling day failed to write', async () => {
      const [x, y, z] = ['gemini-5.0-flash', 'gemini-6.0-flash', 'gemini-7.0-flash'] as const
      const full = [G1, G2, x, y, z]
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        listing: { gemini: geminiListing([...full, NEW].map((id) => [id, BIG])) },
        managed: managedDoc({ gemini: full }),
        state: {
          ...EMPTY_ROUTE_STATE,
          probation: [x, y, z].map((model) => ({
            provider: 'gemini' as const,
            model,
            aliveStreak: PROMOTION_STREAK,
            lastProbeDay: '2026-11-03',
          })),
        },
      })
      await runOn(w, FILLING)
      expect(w.fileList('gemini')).toEqual(full)
      w.fs.failAt = 'rename'
      await runOn(w, [FILL_DAY])
      w.fs.failAt = undefined
      await runOn(w, [RETRY_DAY])
      expect(w.fileList('gemini')).toEqual([NEW, G1, G2, x, y])
      expect(w.ofType('MODEL_PROMOTED')).toEqual([
        { type: 'MODEL_PROMOTED', provider: 'gemini', model: NEW },
      ])
    })

    it('a run the cap stopped after the filling probe holds the promotion back', async () => {
      const cap = limitedCap(4)
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        cap,
        managed,
        state: onProbation,
        listing: { gemini: withLater },
      })
      const r = await runDailyModelRefresh(w.deps)
      expect(w.chatModels()).toEqual([G1, G2, NEW])
      expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'skipped', reason: 'CAP' })
      expect(streakOf(w, NEW)).toBe(PROMOTION_STREAK - 1)
      expect(w.ofType('MODEL_PROMOTED')).toEqual([])
      expect(w.fileText()).toBe(managed)

      cap.reserve = countingCap().reserve
      w.clock.ms = NOON + 86_400_000
      await runDailyModelRefresh(w.deps)
      expect(w.fileList('gemini')?.[0]).toBe(NEW)
      expect(w.ofType('MODEL_PROMOTED')).toHaveLength(1)
    })

    it('a run AUTH stopped after the filling probe holds the promotion back', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        managed,
        state: onProbation,
        listing: { gemini: withLater },
        chat: (s) => (s.model === LATER ? { status: 401, body: 'x' } : ALIVE),
      })
      const r = await runDailyModelRefresh(w.deps)
      expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'failed', reason: 'AUTH' })
      expect(streakOf(w, NEW)).toBe(PROMOTION_STREAK - 1)
      expect(w.ofType('MODEL_PROMOTED')).toEqual([])
      expect(w.fileText()).toBe(managed)

      w.net.chat = () => ALIVE
      w.clock.ms = NOON + 86_400_000
      await runDailyModelRefresh(w.deps)
      expect(w.fileList('gemini')?.[0]).toBe(NEW)
      expect(w.ofType('MODEL_PROMOTED')).toHaveLength(1)
    })

    /** Lets every state write through but the `nth` (1-based), which the store refuses. */
    const refusingUpdate = (w: ReturnType<typeof refreshWorld>, nth: number) => {
      let n = 0
      return {
        ...w.deps,
        state: {
          snapshot: w.state.snapshot,
          update: async (change: Parameters<typeof w.state.update>[0]) => {
            n += 1
            return n === nth ? false : w.state.update(change)
          },
        },
      }
    }

    it('a refused record write reports the provider failed, never done', async () => {
      const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
      const r = await runDailyModelRefresh(refusingUpdate(w, 1))
      expect(r.ok).toBe(false)
      expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'failed', reason: 'WRITE' })
      expect(w.state.snapshot().failedJobs).toEqual(['daily'])
      expect(w.ofType('MODEL_REFRESH_FAILED')).toHaveLength(1)
    })

    it('a refused clearing of the retirements reports the provider failed, never done', async () => {
      const retired = markRetired('gemini', G2, NOON)(EMPTY_ROUTE_STATE)
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        listing: { gemini: WITH_NEW },
        state: retired,
      })
      const r = await runDailyModelRefresh(refusingUpdate(w, 2))
      expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'failed', reason: 'WRITE' })
      expect(w.state.snapshot().providers).toEqual(retired.providers)
    })

    it('a refused clearing on Groq, which keeps no records, reports the provider failed', async () => {
      const w = refreshWorld({ routes: GROQ_ONLY })
      const r = await runDailyModelRefresh(refusingUpdate(w, 1))
      expect(r.providers[1]).toEqual({ provider: 'groq', outcome: 'failed', reason: 'WRITE' })
    })

    it('a refused record write after a moved list still says the list moved', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        managed,
        state: onProbation,
        listing: { gemini: WITH_NEW },
      })
      await runDailyModelRefresh(refusingUpdate(w, 1))
      expect(w.fileList('gemini')).toEqual([NEW, G1, G2])
      expect(w.ofType('MODEL_PROMOTED')).toHaveLength(1)
    })

    it('a promotion the pick left out of the list announces nothing', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        managed,
        state: onProbation,
        listing: {
          gemini: geminiListing([
            [G1, BIG],
            [G2, BIG],
            [NEW, GEMINI.contextTokens - 1],
          ]),
        },
      })
      await runDailyModelRefresh(w.deps)
      expect(w.fileList('gemini')).toEqual([G1, G2])
      expect(w.ofType('MODEL_PROMOTED')).toEqual([])
    })
  })
})

describe('Groq additions', () => {
  it('adds the largest-context family model, never probing or promoting it', async () => {
    const w = refreshWorld({
      routes: [{ ...GROQ, models: [Q2] }],
      listing: {
        groq: groqListing([
          [Q2, 131_072],
          [Q1, 262_144],
        ]),
      },
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.ok).toBe(true)
    expect(w.fileList('groq')).toEqual([Q2, Q1])
    expect(w.chats()).toEqual([])
    expect(w.ofType('MODEL_PROMOTED')).toEqual([])
    expect(w.state.snapshot().probation).toBeUndefined()
  })

  it('removes a current model the listing marks inactive', async () => {
    const w = refreshWorld({
      routes: GROQ_ONLY,
      listing: {
        groq: groqListing([
          [Q1, 131_072, false],
          [Q2, 131_072],
        ]),
      },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('groq')).toEqual([Q2])
  })

  it('refreshes the list at the 8 000 window of the deploy, without a model smaller than it', async () => {
    const w = refreshWorld({
      routes: [{ ...GROQ, contextTokens: 8_000 }],
      listing: {
        groq: groqListing([
          [Q1, 7_999],
          [Q2, 8_000],
        ]),
      },
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers[1]).toEqual({ provider: 'groq', outcome: 'done' })
    expect(w.fileList('groq')).toEqual([Q2])
  })

  it('still fails when no listed model fills the route window', async () => {
    const managed = managedDoc({ groq: [Q1, Q2] })
    const w = refreshWorld({
      routes: [{ ...GROQ, contextTokens: 8_000 }],
      managed,
      listing: {
        groq: groqListing([
          [Q1, 7_999],
          [Q2, 4_096],
        ]),
      },
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers[1]).toEqual({
      provider: 'groq',
      outcome: 'failed',
      reason: 'NOTHING_SURVIVED',
    })
    expect(w.fileText()).toBe(managed)
  })
})

describe('Cloudflare self-heal (amendment 2026-11-17): listing only, no probes', () => {
  const GEMMA = '@cf/google/gemma-4-26b-a4b-it'
  const CF_ONLY = [CLOUDFLARE]

  it('reads the account search with the key in the header and writes the list, sending no chat', async () => {
    const w = refreshWorld({
      routes: CF_ONLY,
      listing: {
        cloudflare: cloudflarePage([
          cloudflareEntry(C1),
          cloudflareEntry(C2),
          cloudflareEntry(GEMMA, { context: '256000' }),
        ]),
      },
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers.find((p) => p.provider === 'cloudflare')).toEqual({
      provider: 'cloudflare',
      outcome: 'done',
    })
    expect(w.fileList('cloudflare')).toEqual([C1, C2, GEMMA])
    expect(w.chats()).toEqual([])
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0]!.url).toContain(`/accounts/${CLOUDFLARE_ACCOUNT_ID}/ai/models/search?`)
    expect(w.sent[0]!.headers).toEqual({ Authorization: `Bearer ${KEY_MARKER}` })
  })

  it('drops a current model the catalogue gives a planned deprecation date', async () => {
    const w = refreshWorld({
      routes: CF_ONLY,
      listing: {
        cloudflare: cloudflarePage([
          cloudflareEntry(C1, { deprecation: '2026-12-01' }),
          cloudflareEntry(C2),
        ]),
      },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('cloudflare')).toEqual([C2])
  })

  it('never adds a model priced above the ceiling', async () => {
    const w = refreshWorld({
      routes: CF_ONLY,
      listing: {
        cloudflare: cloudflarePage([
          cloudflareEntry(C1),
          cloudflareEntry(C2),
          cloudflareEntry(GEMMA, { context: '256000', price: [0.4, 0.3] }),
        ]),
      },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('cloudflare')).toEqual([C1, C2])
  })

  it('an empty catalogue never wipes the list', async () => {
    const w = refreshWorld({
      routes: CF_ONLY,
      listing: { cloudflare: cloudflarePage([]) },
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers.find((p) => p.provider === 'cloudflare')).toEqual({
      provider: 'cloudflare',
      outcome: 'failed',
      reason: 'NOTHING_SURVIVED',
    })
    expect(w.fileText()).toBeUndefined()
  })

  it('neither the account id nor the key reaches an event or the report', async () => {
    const w = refreshWorld({
      routes: CF_ONLY,
      listing: { cloudflare: { status: 403, body: CLOUDFLARE_ACCOUNT_ID } },
    })
    const r = await runDailyModelRefresh(w.deps)
    const seen = JSON.stringify({ r, events: w.events, store: w.storeEvents })
    expect(seen).not.toContain(CLOUDFLARE_ACCOUNT_ID)
    expect(seen).not.toContain(KEY_MARKER)
  })
})

describe('what a probe proves', () => {
  it.each<[string, Reply]>([
    ['a 404 naming the model', { status: 404, body: `{"error":{"message":"${G2} not found"}}` }],
    ['a bare 404', { status: 404, body: 'x' }],
    ['a 2xx served by a successor', answer({ ok: true }, { model: 'gemini-2.6-flash' })],
  ])('%s removes the model', async (_label, reply) => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      chat: (s) => (s.model === G2 ? reply : ALIVE),
    })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('gemini')).toEqual([G1])
    expect(w.ofType('MODEL_PROBED')[1]).toEqual({
      type: 'MODEL_PROBED',
      provider: 'gemini',
      model: G2,
      verdict: 'dead',
    })
  })

  it('a dead model loses its probation record', async () => {
    const w = refreshWorld({ routes: GEMINI_ONLY, listing: { gemini: WITH_NEW } })
    await runOn(w, [DAYS[0]!])
    w.net.chat = (s) => (s.model === NEW ? { status: 404, body: 'x' } : ALIVE)
    await runOn(w, [DAYS[1]!])
    expect(w.fileList('gemini')).toEqual([G1, G2])
    // It was listed, so a zero streak marks its one next-day retry; the second 404 drops that too.
    expect(w.state.snapshot().probation).toEqual([
      { provider: 'gemini', model: NEW, aliveStreak: 0, lastProbeDay: DAYS[1] },
    ])
    await runOn(w, [DAYS[2]!])
    expect(w.state.snapshot().probation).toEqual([])
  })

  const busy: Reply = { status: 429, body: '{"error":{"code":429}}' }

  it('three consecutive busy days remove a model; two do not', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      chat: (s) => (s.model === G2 ? busy : ALIVE),
    })
    await runOn(w, DAYS.slice(0, 2))
    expect(w.fileList('gemini')).toEqual([G1, G2])
    expect(w.state.snapshot().busy?.[0]?.busyDays).toBe(2)
    await runOn(w, [DAYS[2]!])
    expect(w.fileList('gemini')).toEqual([G1])
    expect(w.state.snapshot().busy).toEqual([])
    expect(w.state.snapshot().busyDead).toEqual([
      { provider: 'gemini', model: G2, day: '2026-11-06' },
    ])
  })

  describe('a busy-dead verdict persists (CR-H-1)', () => {
    /** Consecutive UTC days from 2026-11-04. */
    const daysFrom = (start: number, count: number): string[] =>
      Array.from({ length: count }, (_, i) =>
        new Date(Date.UTC(2026, 10, 4 + start + i)).toISOString().slice(0, 10),
      )
    /** Runs one day at a time and collects the file's list after each. */
    const listsOver = async (w: ReturnType<typeof refreshWorld>, days: readonly string[]) => {
      const lists: string[][] = []
      for (const day of days) {
        await runOn(w, [day])
        lists.push(w.fileList('gemini') as string[])
      }
      return lists
    }

    it('a model busy every day leaves once and does not flap back, past day 10', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        chat: (s) => (s.model === G2 ? busy : ALIVE),
      })
      const lists = await listsOver(w, daysFrom(0, 12))
      expect(lists.slice(0, 2)).toEqual([
        [G1, G2],
        [G1, G2],
      ])
      for (const list of lists.slice(2)) expect(list).toEqual([G1])
      expect(await w.deps.managedModels('gemini', GEMINI.models)).toEqual([G1])
    })

    it('a held model is not probed inside the 7 days, and is on day 7', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        chat: (s) => (s.model === G2 ? busy : ALIVE),
      })
      await runOn(w, daysFrom(0, 3))
      const before = w.chatModels().filter((m) => m === G2).length
      await runOn(w, daysFrom(3, 6))
      expect(w.chatModels().filter((m) => m === G2)).toHaveLength(before)
      await runOn(w, daysFrom(9, 1))
      expect(w.chatModels().filter((m) => m === G2)).toHaveLength(before + 1)
    })

    // Served only when the file is missing or invalid: there the pinned fallback wins over the hold.
    it('a pinned fallback that names a held model neither probes it nor writes it to the list', async () => {
      const [day] = daysFrom(0, 1) as [string]
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        state: { ...EMPTY_ROUTE_STATE, busyDead: [{ provider: 'gemini', model: G1, day }] },
      })
      await runOn(w, [day])
      expect(w.chatModels()).not.toContain(G1)
      expect(w.fileList('gemini')).toEqual([G2])
    })

    it('a re-probe still busy restamps the verdict: the next one is 7 days on', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        chat: (s) => (s.model === G2 ? busy : ALIVE),
      })
      await runOn(w, daysFrom(0, 10))
      const before = w.chatModels().filter((m) => m === G2).length
      expect(w.state.snapshot().busyDead).toEqual([
        { provider: 'gemini', model: G2, day: daysFrom(9, 1)[0] },
      ])
      expect(w.fileList('gemini')).toEqual([G1])
      await runOn(w, daysFrom(10, 6))
      expect(w.chatModels().filter((m) => m === G2)).toHaveLength(before)
      await runOn(w, daysFrom(16, 1))
      expect(w.chatModels().filter((m) => m === G2)).toHaveLength(before + 1)
    })

    it('a held candidate recovers on a non-busy alive re-probe, below the existing entries', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        listing: { gemini: WITH_NEW },
        chat: (s) => (s.model === NEW ? busy : ALIVE),
      })
      await runOn(w, daysFrom(0, 3))
      expect(w.fileList('gemini')).toEqual([G1, G2])
      expect(w.state.snapshot().busyDead?.map((r) => r.model)).toEqual([NEW])
      w.net.chat = () => ALIVE
      await runOn(w, daysFrom(3, 6))
      expect(w.fileList('gemini')).toEqual([G1, G2])
      await runOn(w, daysFrom(9, 1))
      expect(w.fileList('gemini')).toEqual([G1, G2, NEW])
      expect(w.state.snapshot().busyDead).toEqual([])
      expect(w.state.snapshot().probation).toEqual([
        { provider: 'gemini', model: NEW, aliveStreak: 0, lastProbeDay: daysFrom(9, 1)[0] },
      ])
    })

    it('a held pinned model recovers, and its next alive day leaves no probation record', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        chat: (s) => (s.model === G2 ? busy : ALIVE),
      })
      await runOn(w, daysFrom(0, 3))
      w.net.chat = () => ALIVE
      await runOn(w, daysFrom(3, 8))
      expect(w.fileList('gemini')).toEqual([G1, G2])
      expect(w.state.snapshot().busyDead).toEqual([])
      expect(w.state.snapshot().probation).toEqual([])
    })

    it('a held candidate gives its slot to the next eligible one on a full list', async () => {
      const full = ['gemini-5.0-flash', 'gemini-6.0-flash', 'gemini-7.0-flash', G1, G2]
      const held = 'gemini-9.0-pro'
      const listed = geminiListing([
        ...full.map((id): [string, number] => [id, BIG]),
        [held, BIG],
        [NEW, BIG],
      ])
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        listing: { gemini: listed },
        managed: managedDoc({ gemini: full }),
        state: {
          ...EMPTY_ROUTE_STATE,
          busy: [{ provider: 'gemini', model: held, busyDays: 2, lastProbeDay: '2026-11-03' }],
        },
        chat: (s) => (s.model === held ? busy : ALIVE),
      })
      // Two days apart: the rotation of two candidates starts at `held` on both.
      await runOn(w, daysFrom(1, 1))
      expect(w.state.snapshot().busyDead?.map((r) => r.model)).toEqual([held])
      const before = w.chatModels().length
      await runOn(w, daysFrom(3, 1))
      expect(w.chatModels().slice(before)).toEqual([G1, G2, ...full.slice(0, 3), NEW])
    })

    it('a held re-probe waits behind every other candidate', async () => {
      const full = ['gemini-5.0-flash', 'gemini-6.0-flash', 'gemini-7.0-flash', G1, G2]
      const held = 'gemini-9.0-pro'
      const listed = geminiListing([
        ...full.map((id): [string, number] => [id, BIG]),
        [held, BIG],
        [NEW, BIG],
      ])
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        listing: { gemini: listed },
        managed: managedDoc({ gemini: full }),
        state: {
          ...EMPTY_ROUTE_STATE,
          busyDead: [{ provider: 'gemini', model: held, day: '2026-10-01' }],
        },
      })
      await runOn(w, [DAYS[0]!])
      // The reader serves pinned ids first, so this is the probe order of `full`.
      expect(w.chatModels()).toEqual([G1, G2, ...full.slice(0, 3), NEW])
      expect(w.state.snapshot().busyDead?.map((r) => r.day)).toEqual(['2026-10-01'])
    })

    it('a delisted model loses its verdict', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        listing: { gemini: WITH_NEW },
        state: {
          ...EMPTY_ROUTE_STATE,
          busyDead: [{ provider: 'gemini', model: 'gemini-9.0-pro', day: DAYS[0]! }],
        },
      })
      await runOn(w, [DAYS[0]!])
      expect(w.state.snapshot().busyDead).toEqual([])
    })

    it('a verdict reached on a run the cap stopped still persists', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        chat: (s) => (s.model === G1 ? busy : ALIVE),
        // One unit for the listing, one for G1's probe; the next probe is refused.
        cap: limitedCap(2),
        state: {
          ...EMPTY_ROUTE_STATE,
          busy: [{ provider: 'gemini', model: G1, busyDays: 2, lastProbeDay: '2026-11-03' }],
        },
      })
      await runOn(w, [DAYS[0]!])
      expect(w.chatModels()).toEqual([G1])
      expect(w.state.snapshot().busyDead?.map((r) => r.model)).toEqual([G1])
    })
  })

  it('an answer other than a busy 429 ends the run of busy days', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      chat: (s) => (s.model === G2 ? busy : ALIVE),
    })
    await runOn(w, DAYS.slice(0, 2))
    w.net.chat = () => ALIVE
    await runOn(w, [DAYS[2]!])
    expect(w.state.snapshot().busy).toEqual([])
    w.net.chat = (s) => (s.model === G2 ? busy : ALIVE)
    await runOn(w, DAYS.slice(3, 5))
    expect(w.fileList('gemini')).toEqual([G1, G2])
  })

  it.each<[string, Reply]>([
    ['503', { status: 503, body: 'x' }],
    [
      'a per-day 429',
      {
        status: 429,
        body: JSON.stringify({
          error: {
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                violations: [{ quotaId: 'GenerateRequestsPerDay' }],
              },
            ],
          },
        }),
      },
    ],
  ])('three days of %s are not the three-day rule', async (_label, reply) => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      chat: (s) => (s.model === G2 ? reply : ALIVE),
    })
    await runOn(w, DAYS.slice(0, 3))
    expect(w.fileList('gemini')).toEqual([G1, G2])
    expect(w.state.snapshot().busy).toEqual([])
  })

  it('keeps records of listed or kept models and forgets the rest', async () => {
    const GONE = 'gemini-9.0-flash'
    const LISTED = 'gemini-8.0-flash'
    const record = (model: string) => ({
      provider: 'gemini' as const,
      model,
      aliveStreak: 1,
      lastProbeDay: '2026-11-01',
    })
    const busyRecord = (model: string) => ({
      provider: 'gemini' as const,
      model,
      busyDays: 1,
      lastProbeDay: '2026-11-01',
    })
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      state: {
        ...EMPTY_ROUTE_STATE,
        probation: [record(GONE), record(LISTED)],
        busy: [busyRecord(GONE), busyRecord(LISTED)],
      },
      hadOkCall: () => true,
      listing: {
        gemini: geminiListing([
          [G1, BIG],
          [LISTED, 100],
        ]),
      },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.state.snapshot().probation).toEqual([record(LISTED)])
    expect(w.state.snapshot().busy).toEqual([busyRecord(LISTED)])
  })

  it('at the record cap, the records of list entries outlive those of mere candidates', async () => {
    const id = (n: number) => `gemini-${n}.0-flash`
    const [a, b, c, f] = [4, 5, 6, 3].map(id) as [string, string, string, string]
    // With the list's three and `f`, one record more than the cap.
    const offList = Array.from({ length: MAX_MODEL_RECORDS - 3 }, (_, i) => id(i + 7))
    const record = (model: string) => ({
      provider: 'gemini' as const,
      model,
      aliveStreak: 1,
      lastProbeDay: '2026-11-01',
    })
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: [G1, G2, a, b, c] }),
      state: { ...EMPTY_ROUTE_STATE, probation: [a, b, c, ...offList].map(record) },
      // Only `f` is probed, so it lands behind every older record.
      hadOkCall: (_p, m) => m !== f,
      listing: { gemini: geminiListing([G1, G2, a, b, c, ...offList, f].map((m) => [m, BIG])) },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('gemini')).toEqual([G1, G2, a, b, c])
    expect(w.state.snapshot().probation?.map((r) => r.model)).toEqual([
      ...offList.slice(1),
      f,
      a,
      b,
      c,
    ])
  })
})

describe('never wipe (SR-M-6)', () => {
  const managed = managedDoc({ gemini: [G1, G2], groq: [Q1, Q2] })
  const failures: [string, Reply][] = [
    ['a 500', { status: 500, body: 'x' }],
    ['a 401', { status: 401, body: 'x' }],
    ['a dropped connection', 'network'],
    ['a garbage body', { status: 200, body: 'nope' }],
  ]

  it.each(failures)(
    'a listing failing with %s leaves the file byte-identical',
    async (_l, reply) => {
      const w = refreshWorld({ managed, listing: { gemini: reply, groq: reply } })
      const r = await runDailyModelRefresh(w.deps)
      expect(w.fileText()).toBe(managed)
      expect(w.chats()).toEqual([])
      expect(r.ok).toBe(false)
    },
  )

  it.each(failures)('a failed listing with %s creates no file either', async (_l, reply) => {
    const w = refreshWorld({ listing: { gemini: reply, groq: reply } })
    await runDailyModelRefresh(w.deps)
    expect(w.fileText()).toBeUndefined()
  })

  it('reads a 401 as AUTH and any other listing failure as LISTING', async () => {
    const w = refreshWorld({
      listing: { gemini: { status: 401, body: 'x' }, groq: { status: 500, body: 'x' } },
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers).toEqual([
      { provider: 'gemini', outcome: 'failed', reason: 'AUTH' },
      { provider: 'groq', outcome: 'failed', reason: 'LISTING' },
      { provider: 'cloudflare', outcome: 'skipped', reason: 'UNCONFIGURED' },
      { provider: 'openrouter', outcome: 'skipped', reason: 'UNCONFIGURED' },
    ])
  })

  it('AUTH on a probe stops the sweep and leaves the file byte-identical', async () => {
    const w = refreshWorld({
      managed,
      routes: GEMINI_ONLY,
      chat: (s) => (s.model === G1 ? ALIVE : { status: 401, body: 'x' }),
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(w.chatModels()).toEqual([G1, G2])
    expect(w.fileText()).toBe(managed)
    expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'failed', reason: 'AUTH' })
    expect(w.ofType('MODEL_PROBED')).toHaveLength(1)
  })

  it('every model dead: nothing survives and the file stays byte-identical', async () => {
    const w = refreshWorld({
      managed,
      routes: GEMINI_ONLY,
      chat: () => ({ status: 404, body: 'x' }),
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers[0]).toEqual({
      provider: 'gemini',
      outcome: 'failed',
      reason: 'NOTHING_SURVIVED',
    })
    expect(w.fileText()).toBe(managed)
  })

  it('an empty Groq listing: nothing survives and the file stays byte-identical', async () => {
    const w = refreshWorld({ managed, routes: GROQ_ONLY, listing: { groq: groqListing([]) } })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers[1]).toEqual({
      provider: 'groq',
      outcome: 'failed',
      reason: 'NOTHING_SURVIVED',
    })
    expect(w.fileText()).toBe(managed)
  })

  it('a failed write is reported and the previous file stays', async () => {
    const w = refreshWorld({ managed, routes: GROQ_ONLY })
    w.fs.failAt = 'rename'
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers[1]).toEqual({ provider: 'groq', outcome: 'failed', reason: 'WRITE' })
    expect(w.fileText()).toBe(managed)
  })

  it('an invalid file reads as the pinned fallback and a refresh replaces it', async () => {
    const w = refreshWorld({ managed: '{', routes: GROQ_ONLY })
    await runDailyModelRefresh(w.deps)
    expect(w.fileList('groq')).toEqual([Q1, Q2])
  })
})

describe('per-provider reset (SR-M-5)', () => {
  const bothRetired = markRetired(
    'groq',
    Q1,
    NOON,
  )(markRetired('gemini', G1, NOON)(EMPTY_ROUTE_STATE))
  const retiredProviders = (w: ReturnType<typeof refreshWorld>) =>
    w.state.snapshot().retired.map((e) => e.provider)

  it('Gemini failing does not stop Groq clearing its own retirements', async () => {
    const w = refreshWorld({
      state: bothRetired,
      listing: { gemini: { status: 500, body: 'x' } },
    })
    const r = await runDailyModelRefresh(w.deps)
    expect(retiredProviders(w)).toEqual(['gemini'])
    expect(r.ok).toBe(false)
  })

  it('Groq failing leaves its retirements and Gemini clears its own', async () => {
    const w = refreshWorld({
      state: bothRetired,
      listing: { groq: { status: 500, body: 'x' } },
    })
    await runDailyModelRefresh(w.deps)
    expect(retiredProviders(w)).toEqual(['groq'])
  })

  it('an exception in one provider stops neither the next nor the report', async () => {
    const w = refreshWorld({ state: bothRetired })
    const read = w.deps.managedModels
    w.deps.managedModels = async (p, fallback) => {
      if (p === 'gemini') throw new Error('boom')
      return read(p, fallback)
    }
    const r = await runDailyModelRefresh(w.deps)
    expect(r).toEqual({
      ok: false,
      providers: [
        { provider: 'gemini', outcome: 'failed', reason: 'INTERNAL' },
        { provider: 'groq', outcome: 'done' },
        { provider: 'cloudflare', outcome: 'skipped', reason: 'UNCONFIGURED' },
        { provider: 'openrouter', outcome: 'skipped', reason: 'UNCONFIGURED' },
      ],
    })
    expect(retiredProviders(w)).toEqual(['gemini'])
  })

  it('an unconfigured provider is skipped, not failed', async () => {
    const w = refreshWorld({ routes: GROQ_ONLY })
    const r = await runDailyModelRefresh(w.deps)
    expect(r.ok).toBe(true)
    expect(w.ofType('MODEL_REFRESH_FAILED')).toEqual([])
    expect(w.state.snapshot().failedJobs).toEqual([])
  })

  it('a key that reached the job empty is skipped with no request', async () => {
    const w = refreshWorld()
    w.deps.config = {
      ...w.deps.config,
      routes: w.deps.config.routes.map((r) => (r.provider === 'gemini' ? { ...r, apiKey: '' } : r)),
    }
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers[0]).toEqual({
      provider: 'gemini',
      outcome: 'skipped',
      reason: 'UNCONFIGURED',
    })
    expect(w.sent.map((s) => s.host)).toEqual(['api.groq.com'])
  })

  it('reports each provider and the failed job, and records it durably', async () => {
    const w = refreshWorld({ listing: { gemini: { status: 500, body: 'x' } } })
    await runDailyModelRefresh(w.deps)
    expect(w.ofType('MODEL_REFRESH_PROVIDER')).toEqual([
      {
        type: 'MODEL_REFRESH_PROVIDER',
        job: 'daily',
        provider: 'gemini',
        outcome: 'failed',
        reason: 'LISTING',
      },
      { type: 'MODEL_REFRESH_PROVIDER', job: 'daily', provider: 'groq', outcome: 'done' },
      {
        type: 'MODEL_REFRESH_PROVIDER',
        job: 'daily',
        provider: 'cloudflare',
        outcome: 'skipped',
        reason: 'UNCONFIGURED',
      },
      {
        type: 'MODEL_REFRESH_PROVIDER',
        job: 'daily',
        provider: 'openrouter',
        outcome: 'skipped',
        reason: 'UNCONFIGURED',
      },
    ])
    expect(w.ofType('MODEL_REFRESH_FAILED')).toEqual([
      { type: 'MODEL_REFRESH_FAILED', job: 'daily' },
    ])
    expect(w.state.snapshot().failedJobs).toEqual(['daily'])
  })

  it('a clean run clears the durable failure', async () => {
    const w = refreshWorld({ listing: { gemini: { status: 500, body: 'x' } } })
    await runDailyModelRefresh(w.deps)
    w.net.listing.gemini = WITH_NEW
    const r = await runDailyModelRefresh(w.deps)
    expect(r.ok).toBe(true)
    expect(w.state.snapshot().failedJobs).toEqual([])
    expect(w.ofType('MODEL_REFRESH_FAILED')).toHaveLength(1)
  })

  it('MODEL_LIST_STALE clears when a refresh removes every entry it named', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      state: setStaleModels('gemini', [G2])(EMPTY_ROUTE_STATE),
      chat: (s) => (s.model === G2 ? { status: 404, body: 'x' } : ALIVE),
    })
    await runDailyModelRefresh(w.deps)
    expect(w.state.snapshot().modelListStale).toEqual([])
  })

  it('a stale entry the refresh kept still warns, and the other provider is untouched', async () => {
    const stale = setStaleModels('groq', [Q1])(
      setStaleModels('gemini', [G1, G2])(EMPTY_ROUTE_STATE),
    )
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      state: stale,
      chat: (s) => (s.model === G2 ? { status: 404, body: 'x' } : ALIVE),
    })
    await runDailyModelRefresh(w.deps)
    expect(w.state.snapshot().modelListStale).toEqual([
      { provider: 'groq', model: Q1 },
      { provider: 'gemini', model: G1 },
    ])
  })

  it('a failed refresh leaves the stale warning', async () => {
    const stale = setStaleModels('gemini', [G1])(EMPTY_ROUTE_STATE)
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      state: stale,
      listing: { gemini: { status: 500, body: 'x' } },
    })
    await runDailyModelRefresh(w.deps)
    expect(w.state.snapshot().modelListStale).toEqual(stale.modelListStale)
  })
})

describe('own-cap units (§5.1)', () => {
  it.each<[string, Reply, number]>([
    ['a dropped connection releases', 'network', 1],
    ['a 401 releases', { status: 401, body: 'x' }, 1],
    ['a 500 commits', { status: 500, body: 'x' }, 0],
    ['a good listing commits', groqListing([[Q1, 131_072]]), 0],
  ])('a listing: %s', async (_label, reply, released) => {
    const cap = countingCap()
    const w = refreshWorld({ cap, routes: GROQ_ONLY, listing: { groq: reply } })
    await runDailyModelRefresh(w.deps)
    expect(cap.reserved).toEqual(['groq'])
    expect(cap.released).toHaveLength(released)
    expect(cap.limits).toEqual([{ requestsPerDay: 1000 }])
  })

  it.each<[string, Reply, number, number]>([
    ['an alive answer commits and adds its tokens', ALIVE, 0, 10],
    [
      'a re-route commits and adds its tokens',
      answer({ ok: true }, { model: 'gemini-2.6-flash' }),
      0,
      10,
    ],
    ['a dropped connection releases', 'network', 1, 0],
    ['a 401 releases', { status: 401, body: 'x' }, 1, 0],
    [
      'a 404 naming the model releases',
      { status: 404, body: `{"error":{"message":"${G1}"}}` },
      1,
      0,
    ],
    ['a 429 commits', { status: 429, body: 'x' }, 0, 0],
    [
      'an answer without a usage block commits and adds nothing',
      {
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        }),
      },
      0,
      0,
    ],
  ])('a probe: %s', async (_label, reply, released, tokens) => {
    const cap = countingCap()
    const w = refreshWorld({
      cap,
      routes: [{ ...GEMINI, models: [G1] }],
      listing: { gemini: geminiListing([[G1, BIG]]) },
      chat: () => reply,
    })
    await runDailyModelRefresh(w.deps)
    expect(cap.reserved).toEqual(['gemini', 'gemini'])
    expect(cap.released).toHaveLength(released)
    expect(cap.tokens).toBe(tokens)
  })
})

describe('the key', () => {
  it('goes to the provider in the headers only', async () => {
    const w = refreshWorld()
    await runDailyModelRefresh(w.deps)
    for (const s of w.sent) {
      expect(s.url).not.toContain(KEY_MARKER)
      expect(JSON.stringify(s.body)).not.toContain(KEY_MARKER)
    }
  })
})

describe('a candidate that never answers alive gives up its probe slot (CR2-M-1)', () => {
  const [a, b, c, d, e] = [4, 5, 6, 7, 8].map((n) => `gemini-${n}.0-flash`) as [
    string,
    string,
    string,
    string,
    string,
  ]
  const FIVE = [a, b, c, d, e]
  const [X, Y, HEALTHY] = ['gemini-1.1-flash', 'gemini-1.2-flash', 'gemini-1.3-flash'] as [
    string,
    string,
    string,
  ]
  // From a day the rotation of two and of three candidates starts at the first one: a blocker.
  const THIRTY = Array.from({ length: 30 }, (_, i) =>
    new Date(Date.UTC(2026, 10, 9 + i)).toISOString().slice(0, 10),
  )
  const FIRST_DAY = THIRTY[0] as string
  /** One rest of seven UTC days per probe over thirty days, plus the first. */
  const MAX_BLOCKER_PROBES = 5
  const DEAD: Reply = { status: 404, body: '{}' }
  const PER_DAY: Reply = {
    status: 429,
    body: JSON.stringify({
      error: {
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerDay' }],
          },
        ],
      },
    }),
  }
  const world = (
    list: readonly string[],
    blockers: readonly string[],
    reply: Reply,
    state: Partial<typeof EMPTY_ROUTE_STATE> = {},
  ) =>
    refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: list }),
      state: { ...EMPTY_ROUTE_STATE, ...state },
      listing: {
        gemini: geminiListing([...list, ...blockers, HEALTHY].map((id) => [id, BIG])),
      },
      chat: (s) => (blockers.includes(s.model) ? reply : ALIVE),
    })
  const probesOf = (w: ReturnType<typeof refreshWorld>, model: string) =>
    w.chatModels().filter((m) => m === model).length

  it('two dead ids ahead on a short list: the healthy id joins next day, thirty days hold no waste', async () => {
    const w = world([a, b, c, d], [X, Y], DEAD)
    await runOn(w, [FIRST_DAY])
    expect(w.fileList('gemini')).toEqual([a, b, c, d])
    await runOn(w, THIRTY.slice(1, 2))
    expect(w.fileList('gemini')).toEqual([a, b, c, d, HEALTHY])
    await runOn(w, THIRTY.slice(2))
    expect(w.fileList('gemini')).toEqual([HEALTHY, a, b, c, d])
    expect(probesOf(w, X)).toBeLessThanOrEqual(MAX_BLOCKER_PROBES)
    expect(probesOf(w, Y)).toBeLessThanOrEqual(MAX_BLOCKER_PROBES)
  })

  it.each<[string, Reply]>([
    ['404', DEAD],
    ['400', { status: 400, body: '{}' }],
    ['500', { status: 500, body: '{}' }],
    ['503', { status: 503, body: '{}' }],
    ['per-day 429', PER_DAY],
  ])(
    'a %s blocker ahead on a full list: the healthy id promotes on schedule',
    async (_l, reply) => {
      const w = world(FIVE, [X], reply)
      await runOn(w, THIRTY.slice(0, PROMOTION_STREAK + 1))
      expect(w.fileList('gemini')?.[0]).toBe(HEALTHY)
      await runOn(w, THIRTY.slice(PROMOTION_STREAK + 1))
      expect(w.fileList('gemini')).toContain(HEALTHY)
      expect(w.fileList('gemini')).not.toContain(X)
      expect(probesOf(w, X)).toBeGreaterThanOrEqual(1)
      expect(probesOf(w, X)).toBeLessThanOrEqual(MAX_BLOCKER_PROBES)
    },
  )

  it('a dead id still listed leaves the list and does not retake its slot daily', async () => {
    const w = world([a, b, c, d, X], [X], DEAD)
    await runOn(w, THIRTY)
    expect(w.fileList('gemini')).toEqual([a, b, c, d, HEALTHY])
    // A listed entry gets one next-day retry on top of the weekly re-probes.
    expect(probesOf(w, X)).toBeLessThanOrEqual(MAX_BLOCKER_PROBES + 1)
  })

  it('a rested id that later answers alive comes back through probation', async () => {
    let dead = true
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: FIVE }),
      listing: { gemini: geminiListing([...FIVE, X].map((id) => [id, BIG])) },
      chat: (s) => (s.model === X && dead ? DEAD : ALIVE),
    })
    await runOn(w, THIRTY.slice(0, 1))
    expect(w.state.snapshot().busyDead?.map((r) => r.model)).toEqual([X])
    dead = false
    await runOn(w, THIRTY.slice(1, 8))
    expect(w.state.snapshot().busyDead).toEqual([])
    expect(streakOf(w, X)).toBe(0)
  })

  it('stamps a rested id, drops its records, and keeps every other stamp', async () => {
    const day = FIRST_DAY
    const other = { provider: 'gemini' as const, model: Y, day }
    const w = world(
      FIVE,
      [X, Y],
      { status: 503, body: '{}' },
      {
        probation: [{ provider: 'gemini', model: X, aliveStreak: 2, lastProbeDay: '2026-11-01' }],
        busy: [{ provider: 'gemini', model: X, busyDays: 2, lastProbeDay: '2026-11-01' }],
        busyDead: [other],
      },
    )
    await runOn(w, [day])
    const s = w.state.snapshot()
    expect(s.busyDead).toEqual([other, { provider: 'gemini', model: X, day }])
    expect(s.probation?.map((r) => r.model)).not.toContain(X)
    expect(s.busy?.map((r) => r.model)).not.toContain(X)
  })

  it('a held id re-probed to no avail keeps exactly one stamp', async () => {
    const day = FIRST_DAY
    const w = world([a, b, c, d], [X], DEAD, {
      busyDead: [{ provider: 'gemini', model: X, day: '2026-10-01' }],
    })
    await runOn(w, [day])
    expect(probesOf(w, X)).toBe(1)
    expect(w.state.snapshot().busyDead).toEqual([{ provider: 'gemini', model: X, day }])
  })

  it('a non-alive candidate that fits a short list joins it and rests nowhere', async () => {
    const w = world([a, b], [X], { status: 503, body: '{}' })
    await runOn(w, [FIRST_DAY])
    expect(w.fileList('gemini')).toContain(X)
    expect(w.state.snapshot().busyDead ?? []).toEqual([])
  })

  it('a busy candidate keeps its three-day count, not a rest', async () => {
    const w = world(FIVE, [X], { status: 429, body: '{"error":{"code":429}}' })
    await runOn(w, [FIRST_DAY])
    expect(w.state.snapshot().busyDead ?? []).toEqual([])
    expect(w.state.snapshot().busy?.map((r) => r.model)).toContain(X)
  })
})

describe('the record cap leaves a candidate its streak (CR2-M-2)', () => {
  it('five non-pinned list entries with records: a healthy candidate promotes at the streak', async () => {
    const five = [4, 5, 6, 7, 8].map((n) => `gemini-${n}.0-flash`)
    const days = Array.from({ length: 30 }, (_, i) =>
      new Date(Date.UTC(2026, 10, 4 + i)).toISOString().slice(0, 10),
    )
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: five }),
      state: {
        ...EMPTY_ROUTE_STATE,
        probation: five.map((model) => ({
          provider: 'gemini' as const,
          model,
          aliveStreak: PROMOTION_STREAK,
          lastProbeDay: '2026-11-01',
        })),
      },
      listing: { gemini: geminiListing([...five, NEW].map((id) => [id, BIG])) },
    })
    await runOn(w, days.slice(0, PROMOTION_STREAK - 1))
    expect(streakOf(w, NEW)).toBe(PROMOTION_STREAK - 1)
    expect(w.fileList('gemini')).not.toContain(NEW)
    await runOn(w, days.slice(PROMOTION_STREAK - 1, 30))
    expect(w.fileList('gemini')).toContain(NEW)
    expect(streakOf(w, NEW)).toBe(PROMOTION_STREAK)
    expect(w.ofType('MODEL_PROMOTED').map((e) => e.model)).toEqual([NEW])
  })
})

describe('a list that nothing could replace is not rested (CR3-M-1)', () => {
  const NOT_FOUND: Reply = { status: 404, body: '{}' }
  const DAY_0 = '2026-11-04'
  const DAY_1 = '2026-11-05'
  const allDownOnDay0 = () => {
    let down = true
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: [G1, G2] }),
      chat: () => (down ? NOT_FOUND : ALIVE),
    })
    return { w, recover: () => (down = false) }
  }

  it('every entry answers 404: both are probed the next day and the job recovers', async () => {
    const { w, recover } = allDownOnDay0()
    await runOn(w, [DAY_0])
    expect(w.fileList('gemini')).toEqual([G1, G2])
    expect(w.state.snapshot().busyDead ?? []).toEqual([])
    expect(w.state.snapshot().failedJobs).toEqual(['daily'])
    recover()
    await runOn(w, [DAY_1])
    expect(w.chatModels().slice(2)).toEqual([G1, G2])
    expect(w.fileList('gemini')).toEqual([G1, G2])
    expect(w.state.snapshot().failedJobs).toEqual([])
  })

  it('every entry answers 404: AUTH still clears by the proof probe once the key works', async () => {
    const { w, recover } = allDownOnDay0()
    await runOn(w, [DAY_0])
    await w.state.update(markAuth('gemini'))
    expect(isProviderBlocked(w.state.snapshot(), 'gemini', DAY_1)).toBe(true)
    recover()
    w.clock.ms = noonOf(DAY_1)
    await runStartupModelRefresh({ ...w.deps, hadOkCall: () => true })
    expect(w.chatModels().slice(2)).toEqual([G1])
    expect(isProviderBlocked(w.state.snapshot(), 'gemini', DAY_1)).toBe(false)
  })

  it('the last entry to answer 404 stays probed although an earlier one rests', async () => {
    let g1Down = false
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: [G1, G2] }),
      chat: (s) => (s.model === G2 || g1Down ? NOT_FOUND : ALIVE),
    })
    await runOn(w, [DAY_0])
    expect(w.fileList('gemini')).toEqual([G1])
    g1Down = true
    await runOn(w, [DAY_1])
    expect(w.state.snapshot().busyDead?.map((r) => r.model)).toEqual([G2])
    expect(w.fileList('gemini')).toEqual([G1])
  })

  it('a candidate that answers 404 beside a downed list still rests', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: [G1, G2] }),
      listing: { gemini: WITH_NEW },
      chat: () => NOT_FOUND,
    })
    await runOn(w, [DAY_0])
    expect(w.state.snapshot().busyDead?.map((r) => r.model)).toEqual([NEW])
  })
})

describe('the head of the list stays put once every id is placed (SPEC3-M-1)', () => {
  const [a, b, c, d, e, X, Y] = [4, 5, 6, 7, 8, 3, 9].map((n) => `gemini-${n}.0-flash`) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ]
  const FIVE = [a, b, c, d, e]
  // The rotation of the two new ids starts at X on the day both promote.
  const THIRTY = Array.from({ length: 30 }, (_, i) =>
    new Date(Date.UTC(2026, 10, 5 + i)).toISOString().slice(0, 10),
  )
  const fullRecord = (model: string) => ({
    provider: 'gemini' as const,
    model,
    aliveStreak: PROMOTION_STREAK,
    lastProbeDay: '2026-11-01',
  })

  it('two new ids, all healthy, thirty days: exactly two promotions, then a stable head', async () => {
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: FIVE }),
      state: { ...EMPTY_ROUTE_STATE, probation: FIVE.map(fullRecord) },
      listing: { gemini: geminiListing([...FIVE, X, Y].map((id) => [id, BIG])) },
    })
    // The head had a real call today, so six probes cover the other four entries and two new ids:
    // the ADR's bound here is one promotion for each new id, once, and none for an evicted entry.
    const deps = {
      ...w.deps,
      hadOkCall: (_p: string, m: string) => m === w.fileList('gemini')?.[0],
    }
    const lists: (readonly string[] | undefined)[] = []
    for (const day of THIRTY) {
      w.clock.ms = noonOf(day)
      await runDailyModelRefresh(deps)
      lists.push(w.fileList('gemini'))
    }
    expect(w.ofType('MODEL_PROMOTED').map((e) => e.model)).toEqual([X, Y])
    const changes = lists.flatMap((l, i) =>
      i > 0 && l?.join() !== lists[i - 1]?.join() ? [i] : [],
    )
    expect(changes).toEqual([PROMOTION_STREAK - 1])
    expect(w.fileList('gemini')).toEqual([X, Y, a, b, c])
  })
})

describe('every candidate gets a probe slot over time (backlog 355)', () => {
  const ids = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => `gemini-${from + i}.0-flash`)
  const FIVE = ids(100, 5)
  const HEALTHY = 'gemini-1.3-flash'
  const BUSY: Reply = { status: 429, body: '{"error":{"code":429}}' }
  const NOT_FOUND: Reply = { status: 404, body: '{}' }
  const daysOf = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      new Date(Date.UTC(2026, 10, 4 + i)).toISOString().slice(0, 10),
    )
  const world = (
    candidates: readonly string[],
    chat: (model: string) => Reply = () => ALIVE,
    list: readonly string[] = FIVE,
  ) =>
    refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: list }),
      // Entries the self-heal placed: their streaks are full, so none counts as a new promotion.
      state: {
        ...EMPTY_ROUTE_STATE,
        probation: list.map((model) => ({
          provider: 'gemini' as const,
          model,
          aliveStreak: PROMOTION_STREAK,
          lastProbeDay: '2026-11-01',
        })),
      },
      listing: { gemini: geminiListing([...list, ...candidates].map((id) => [id, BIG])) },
      chat: (s) => chat(s.model),
    })
  type World = ReturnType<typeof refreshWorld>
  /** The models probed on each day. */
  const probesByDay = async (w: World, days: readonly string[]) => {
    const out: string[][] = []
    for (const day of days) {
      const before = w.chatModels().length
      await runOn(w, [day])
      out.push(w.chatModels().slice(before))
    }
    return out
  }
  const promotedIn = (w: World) => w.ofType('MODEL_PROMOTED').map((e) => e.model)
  const unprobed = (w: World) => w.ofType('MODEL_CANDIDATES_UNPROBED')

  it('sixty always-busy ids ahead of a healthy one, 150 days: the healthy one is promoted', async () => {
    const blockers = ids(10, 60)
    const w = world([...blockers, HEALTHY], (m) => (blockers.includes(m) ? BUSY : ALIVE))
    const byDay = await probesByDay(w, daysOf(150))
    // One spare slot a day over 61 candidates, so its turn comes within 61 days.
    expect(byDay.slice(0, 61).flat()).toContain(HEALTHY)
    expect(promotedIn(w)).toEqual([HEALTHY])
    expect(w.fileList('gemini')).toContain(HEALTHY)
    for (const probed of byDay) expect(probed.length).toBeLessThanOrEqual(6)
  })

  it('five listed and two new ids, thirty days: both new ids promote, once each', async () => {
    const two = ids(10, 2)
    const w = world(two)
    await runOn(w, daysOf(30))
    expect(promotedIn(w).sort()).toEqual(two)
    expect(w.fileList('gemini')?.slice(0, 2).sort()).toEqual(two)
  })

  it('a started streak keeps its slot until it is full', async () => {
    const w = world(ids(10, 7))
    const spare = (await probesByDay(w, daysOf(PROMOTION_STREAK))).map((probed) => probed.at(-1))
    expect(new Set(spare).size).toBe(1)
    expect(w.fileList('gemini')?.[0]).toBe(spare[0])
  })

  it('fifteen new healthy ids: each promotes once, an evicted one never again', async () => {
    const candidates = ids(10, 15)
    const w = world(candidates)
    await runOn(w, daysOf(150))
    const promoted = promotedIn(w)
    expect(new Set(promoted).size).toBe(promoted.length)
    expect(promoted).toEqual(expect.arrayContaining(candidates))
  })

  it('a daily run reports how many eligible candidates it never probed', async () => {
    const w = world(ids(10, 4))
    await runOn(w, daysOf(1))
    expect(unprobed(w)).toEqual([
      { type: 'MODEL_CANDIDATES_UNPROBED', provider: 'gemini', count: 3 },
    ])
  })

  it('a stopped daily run counts the candidates only, not the listed models it left out', async () => {
    const w = world(ids(10, 2), () => ({ status: 401, body: 'x' }))
    await runOn(w, daysOf(1))
    expect(w.chatModels()).toHaveLength(1)
    expect(unprobed(w)).toEqual([
      { type: 'MODEL_CANDIDATES_UNPROBED', provider: 'gemini', count: 2 },
    ])
  })

  it('says nothing when every eligible candidate was probed', async () => {
    const all = world(ids(10, 1))
    await runOn(all, daysOf(1))
    expect(unprobed(all)).toEqual([])
    const [called, rest] = ids(10, 2) as [string, string]
    const w = world([called, rest])
    w.deps.hadOkCall = (_p, m) => m === called
    await runOn(w, daysOf(1))
    expect(unprobed(w)).toEqual([])
  })

  it('a heal, a start-up refresh and a listing-only provider report nothing unprobed', async () => {
    const w = refreshWorld({
      routes: [GEMINI, GROQ],
      managed: managedDoc({ gemini: [G1, G2], groq: [Q1] }),
      listing: { gemini: WITH_NEW },
      state: markAuth('gemini')(EMPTY_ROUTE_STATE),
    })
    await runProviderRefresh(w.deps, 'gemini')
    await runStartupModelRefresh(w.deps)
    expect(w.chatModels()).toEqual([G1])
    await runDailyModelRefresh(w.deps)
    expect(unprobed(w)).toEqual([])
  })

  describe('one next-day retry after a single 404 on a listed entry', () => {
    const X = 'gemini-1.1-flash'
    const NINE = daysOf(9)
    const THREE = FIVE.slice(0, 3)
    /** `X` answers 404 on the first `downDays` days, then alive. */
    const downFor = (downDays: number, list: readonly string[], more: readonly string[] = []) => {
      const w: World = world(
        more,
        (m) =>
          m === X && w.clock.ms < noonOf(NINE[0]!) + downDays * 86_400_000 ? NOT_FOUND : ALIVE,
        list,
      )
      return w
    }

    it('alive the next day: it is back on the list', async () => {
      const w = downFor(1, [...THREE, X])
      await runOn(w, NINE.slice(0, 1))
      expect(w.fileList('gemini')).toEqual(THREE)
      expect(w.state.snapshot().busyDead?.map((r) => r.model)).toEqual([X])
      await runOn(w, NINE.slice(1, 2))
      expect(w.fileList('gemini')).toEqual([...THREE, X])
      expect(w.state.snapshot().busyDead).toEqual([])
    })

    it('a second 404 in a row holds it for seven days', async () => {
      const w = downFor(9, [...THREE, X])
      const byDay = await probesByDay(w, NINE)
      expect(byDay.flatMap((probed, i) => (probed.includes(X) ? [i] : []))).toEqual([0, 1, 8])
      expect(w.state.snapshot().busyDead).toEqual([{ provider: 'gemini', model: X, day: NINE[8] }])
    })

    it('a busy retry holds it for seven days too, with no priority left', async () => {
      const w = downFor(1, [...THREE, X])
      await runOn(w, NINE.slice(0, 1))
      w.net.chat = (s) => (s.model === X ? BUSY : ALIVE)
      await runOn(w, NINE.slice(1, 2))
      const s = w.state.snapshot()
      expect(s.busyDead).toEqual([{ provider: 'gemini', model: X, day: NINE[1] }])
      expect(s.probation?.map((r) => r.model)).not.toContain(X)
    })

    it('goes ahead of the waiting candidates, which fill the rest of the day', async () => {
      const w = downFor(1, [...FIVE.slice(0, 4), X], ids(10, 8))
      const [, next] = await probesByDay(w, NINE.slice(0, 2))
      expect(next).toContain(X)
      expect(next).toHaveLength(6)
    })

    it('goes ahead of a started streak', async () => {
      const [S1, S2] = ids(10, 2) as [string, string]
      const list = FIVE.slice(0, 4)
      const record = (model: string, aliveStreak: number) => ({
        provider: 'gemini' as const,
        model,
        aliveStreak,
        lastProbeDay: '2026-11-03',
      })
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        managed: managedDoc({ gemini: list }),
        listing: { gemini: geminiListing([S1, S2, X, ...list].map((id) => [id, BIG])) },
        state: {
          ...EMPTY_ROUTE_STATE,
          probation: [record(S1, 1), record(S2, 1), record(X, 0)],
          busyDead: [{ provider: 'gemini', model: X, day: '2026-10-28' }],
        },
      })
      // Four listed models leave two of the six slots.
      const [day] = await probesByDay(w, NINE.slice(0, 1))
      expect(day).toHaveLength(6)
      expect(day?.[4]).toBe(X)
    })

    it('a pinned entry comes back, and its next alive day leaves no probation record', async () => {
      const w = refreshWorld({
        routes: GEMINI_ONLY,
        chat: (s) => (s.model === G2 ? NOT_FOUND : ALIVE),
      })
      await runOn(w, NINE.slice(0, 1))
      expect(w.fileList('gemini')).toEqual([G1])
      w.net.chat = () => ALIVE
      await runOn(w, NINE.slice(1, 2))
      expect(w.fileList('gemini')).toEqual([G1, G2])
      await runOn(w, NINE.slice(2, 3))
      expect(w.state.snapshot().probation).toEqual([])
    })

    it('two entries that fail on alternate days do not keep the spare slot from the candidates', async () => {
      const Y = 'gemini-1.2-flash'
      const waiting = ids(10, 4)
      const w: World = world(
        waiting,
        (m) => {
          const odd = Math.round((w.clock.ms - noonOf(NINE[0]!)) / 86_400_000) % 2 === 1
          return (m === X && !odd) || (m === Y && odd) ? NOT_FOUND : ALIVE
        },
        [...THREE, X, Y],
      )
      const byDay = await probesByDay(w, daysOf(30))
      expect(waiting.filter((m) => !byDay.flat().includes(m))).toEqual([])
    })
  })

  it('a listed model that fails for a moment while the list file is unreadable is not held', async () => {
    const [LISTED, ...others] = ids(10, 4) as [string, ...string[]]
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: 'not json',
      listing: { gemini: geminiListing([G1, G2, LISTED, ...others].map((id) => [id, BIG])) },
      chat: (s) => (s.model === LISTED ? { status: 503, body: '{}' } : ALIVE),
    })
    await runOn(w, daysOf(1))
    expect(w.chatModels()).toContain(LISTED)
    expect(w.fileList('gemini')).not.toContain(LISTED)
    expect(w.state.snapshot().busyDead).toEqual([])
  })
})

describe('held entries and a failing disk at the edges (backlog 356)', () => {
  const held = (model: string, day: string) => ({ provider: 'gemini' as const, model, day })

  it('every listed id held: the start-up refresh probes nothing, fails closed and keeps AUTH', async () => {
    const managed = managedDoc({ gemini: [G1, G2] })
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed,
      state: markAuth('gemini')({
        ...EMPTY_ROUTE_STATE,
        busyDead: [held(G1, DAYS[0]!), held(G2, DAYS[0]!)],
      }),
    })
    const r = await runStartupModelRefresh(w.deps)
    expect(r.providers[0]).toEqual({
      provider: 'gemini',
      outcome: 'failed',
      reason: 'NOTHING_SURVIVED',
    })
    expect(w.chats()).toEqual([])
    expect(w.fileText()).toBe(managed)
    expect(isProviderBlocked(w.state.snapshot(), 'gemini', DAYS[0]!)).toBe(true)
  })

  it('a held id listed without a context comes due; a too small or never held one does not', async () => {
    const [SMALL, FRESH] = ['gemini-1.1-flash', 'gemini-1.2-flash'] as [string, string]
    const w = refreshWorld({
      routes: GEMINI_ONLY,
      managed: managedDoc({ gemini: [G1] }),
      listing: {
        gemini: geminiListing([[G1, BIG], [G2], [SMALL, GEMINI.contextTokens - 1], [FRESH]]),
      },
      state: {
        ...EMPTY_ROUTE_STATE,
        busyDead: [held(G2, '2026-10-01'), held(SMALL, '2026-10-01')],
      },
    })
    await runOn(w, [DAYS[0]!])
    expect(w.chatModels()).toEqual([G1, G2])
    expect(w.fileList('gemini')).toEqual([G1, G2])
  })

  it('an unreadable list file: the refresh reports WRITE and the other list survives', async () => {
    const managed = managedDoc({ gemini: [G1], groq: [Q2] })
    const w = refreshWorld({ routes: GEMINI_ONLY, managed })
    w.fs.openError = 'EIO'
    const r = await runDailyModelRefresh(w.deps)
    expect(r.providers[0]).toEqual({ provider: 'gemini', outcome: 'failed', reason: 'WRITE' })
    expect(w.fileText()).toBe(managed)
  })
})
