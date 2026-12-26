import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelRefreshDeps, ModelRefreshResult, RouterEvent } from '@crm/inference'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAIN_CHECK_INTERVAL_MS, DAILY_REFRESH_INTERVAL_MS, scheduleSelfHeal } from './self-heal'

const DONE: ModelRefreshResult = { ok: true, providers: [] }
const CONFIG = {
  policyVersion: 'p1',
  hostedBudgetMs: 5000,
  routes: [
    {
      provider: 'groq',
      apiKey: 'KEY-MARKER',
      models: ['openai/gpt-oss-20b'],
      contextTokens: 8192,
      structuredOutput: 'json_schema',
      minGapMs: 0,
      timeoutMs: 1000,
      maxAnswerTokens: 512,
      freeLimit: { requestsPerDay: 100 },
    },
  ],
}

const tmpListPath = () => join(mkdtempSync(join(tmpdir(), 'xw-heal-')), 'managed-models.json')

const attempt = (route: 'gemini' | 'groq', model: string, code = 'OK'): RouterEvent =>
  ({ type: 'ATTEMPT', route, model, code, inputChars: 1, latencyMs: 1 }) as RouterEvent

function world(config: unknown = CONFIG, throwing?: string, listPath = tmpListPath()) {
  const seen: { job: string; deps: ModelRefreshDeps }[] = []
  const job = (name: string) =>
    vi.fn((deps: ModelRefreshDeps) => {
      seen.push({ job: name, deps })
      return name === throwing ? Promise.reject(new Error('KEY-MARKER')) : Promise.resolve(DONE)
    })
  const jobs = { startup: job('startup'), daily: job('daily'), chain: job('chain') }
  const log = vi.fn()
  const heal = scheduleSelfHeal({
    config,
    state: {} as ModelRefreshDeps['state'],
    ownCap: {} as ModelRefreshDeps['ownCap'],
    managedModels: () => Promise.resolve([]),
    listPath,
    log,
    now: () => 0,
    jobs,
  })
  return { heal, jobs, seen, log }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('scheduleSelfHeal — the worker owns the §3.4 timers', () => {
  it('a day and a week', () => {
    expect(DAILY_REFRESH_INTERVAL_MS).toBe(86_400_000)
    expect(CHAIN_CHECK_INTERVAL_MS).toBe(7 * 86_400_000)
  })

  it('runs the start-up refresh at once with the state, own cap and the OK ledger', () => {
    const w = world()
    expect(w.jobs.startup).toHaveBeenCalledTimes(1)
    expect(w.jobs.daily).not.toHaveBeenCalled()
    expect(w.jobs.chain).not.toHaveBeenCalled()
    const deps = w.seen[0]!.deps
    expect(deps.config.policyVersion).toBe('p1')
    expect(typeof deps.hadOkCall).toBe('function')
    w.heal.stop()
  })

  it('runs the daily refresh each day and the chain check each week', async () => {
    const w = world()
    await vi.advanceTimersByTimeAsync(DAILY_REFRESH_INTERVAL_MS - 1)
    expect(w.jobs.daily).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(w.jobs.daily).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CHAIN_CHECK_INTERVAL_MS - DAILY_REFRESH_INTERVAL_MS)
    expect(w.jobs.daily).toHaveBeenCalledTimes(7)
    expect(w.jobs.chain).toHaveBeenCalledTimes(1)
    w.heal.stop()
  })

  it('hadOkCall is true only for an OK attempt since the last daily refresh', async () => {
    const w = world()
    const had = w.seen[0]!.deps.hadOkCall!
    w.heal.record(attempt('groq', 'openai/gpt-oss-20b'))
    w.heal.record(attempt('gemini', 'gemini-2.5-flash', 'BUSY'))
    w.heal.record({ type: 'CONFIG_REFUSED' })
    // Not an attempt, whatever it carries.
    w.heal.record({
      ...attempt('gemini', 'gemini-2.0-flash'),
      type: 'SKIP',
    } as unknown as RouterEvent)
    expect(had('groq', 'openai/gpt-oss-20b')).toBe(true)
    expect(had('gemini', 'openai/gpt-oss-20b')).toBe(false)
    expect(had('gemini', 'gemini-2.5-flash')).toBe(false)
    expect(had('gemini', 'gemini-2.0-flash')).toBe(false)
    await vi.advanceTimersByTimeAsync(DAILY_REFRESH_INTERVAL_MS)
    // The daily run saw the ledger, then it starts empty for the next day.
    expect(w.seen.find((s) => s.job === 'daily')!.deps.hadOkCall).toBe(had)
    expect(had('groq', 'openai/gpt-oss-20b')).toBe(false)
    w.heal.stop()
  })

  it('an OK call recorded while the daily run is in flight survives its clear (CR-M-2)', async () => {
    const w = world()
    let finish: (r: ModelRefreshResult) => void = () => undefined
    w.jobs.daily.mockImplementationOnce(() => new Promise((r) => (finish = r)))
    w.heal.record(attempt('groq', 'openai/gpt-oss-20b'))
    await vi.advanceTimersByTimeAsync(DAILY_REFRESH_INTERVAL_MS)
    w.heal.record(attempt('gemini', 'gemini-2.5-flash'))
    w.heal.record(attempt('groq', 'openai/gpt-oss-20b'))
    finish(DONE)
    await vi.advanceTimersByTimeAsync(0)
    const had = w.seen[0]!.deps.hadOkCall!
    expect(had('gemini', 'gemini-2.5-flash')).toBe(true)
    // Seen before the run and again during it: the later call is the one that counts.
    expect(had('groq', 'openai/gpt-oss-20b')).toBe(true)
    w.heal.stop()
  })

  it('a failed run before the clear keeps the ledger: no OK call is forgotten', async () => {
    const w = world()
    w.jobs.daily.mockImplementationOnce(() => Promise.reject(new Error('KEY-MARKER')))
    w.heal.record(attempt('groq', 'openai/gpt-oss-20b'))
    await vi.advanceTimersByTimeAsync(DAILY_REFRESH_INTERVAL_MS)
    expect(w.seen[0]!.deps.hadOkCall!('groq', 'openai/gpt-oss-20b')).toBe(true)
    expect(w.log).toHaveBeenCalledWith({
      event: 'REFRESH',
      type: 'MODEL_REFRESH_FAILED',
      job: 'daily',
    })
    expect(JSON.stringify(w.log.mock.calls)).not.toContain('KEY-MARKER')
    w.heal.stop()
  })

  it.each(['startup', 'chain'] as const)('a thrown %s run is one fixed line', async (job) => {
    const w = world(CONFIG, job)
    await vi.advanceTimersByTimeAsync(job === 'chain' ? CHAIN_CHECK_INTERVAL_MS : 0)
    expect(w.log).toHaveBeenCalledWith({ event: 'REFRESH', type: 'MODEL_REFRESH_FAILED', job })
    expect(JSON.stringify(w.log.mock.calls)).not.toContain('KEY-MARKER')
    w.heal.stop()
  })

  it('job events are logged as REFRESH lines', () => {
    const w = world()
    w.seen[0]!.deps.onEvent({ type: 'MODEL_REFRESH_FAILED', job: 'startup' })
    expect(w.log).toHaveBeenCalledWith({
      event: 'REFRESH',
      type: 'MODEL_REFRESH_FAILED',
      job: 'startup',
    })
    w.heal.stop()
  })

  it('the jobs pause on a real timer', async () => {
    const w = world()
    let done = false
    void w.seen[0]!.deps.sleep(1000).then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
    w.heal.stop()
  })

  it('the jobs write the managed list to the file the worker names', async () => {
    const listPath = tmpListPath()
    const w = world(CONFIG, undefined, listPath)
    expect(await w.seen[0]!.deps.writeManagedList('groq', ['openai/gpt-oss-120b'])).toBe(true)
    expect(JSON.parse(readFileSync(listPath, 'utf8'))).toMatchObject({
      providers: { groq: ['openai/gpt-oss-120b'] },
    })
    w.heal.stop()
  })

  it('a failed managed-list write is a STATE line', async () => {
    const parent = join(mkdtempSync(join(tmpdir(), 'xw-heal-')), 'not-a-dir')
    writeFileSync(parent, '')
    const w = world(CONFIG, undefined, join(parent, 'managed-models.json'))
    expect(await w.seen[0]!.deps.writeManagedList('groq', ['openai/gpt-oss-120b'])).toBe(false)
    expect(w.log).toHaveBeenCalledWith({
      event: 'STATE',
      type: 'STATE_WRITE_FAILED',
      store: 'managed-list',
    })
    w.heal.stop()
  })

  it('stop clears both timers', async () => {
    const w = world()
    w.heal.stop()
    await vi.advanceTimersByTimeAsync(CHAIN_CHECK_INTERVAL_MS)
    expect(w.jobs.daily).not.toHaveBeenCalled()
    expect(w.jobs.chain).not.toHaveBeenCalled()
  })

  it('a config the router refuses schedules nothing; the ledger still records', async () => {
    const w = world({ routes: [] })
    await vi.advanceTimersByTimeAsync(CHAIN_CHECK_INTERVAL_MS)
    expect(w.jobs.startup).not.toHaveBeenCalled()
    expect(w.jobs.daily).not.toHaveBeenCalled()
    expect(w.jobs.chain).not.toHaveBeenCalled()
    expect(() => w.heal.record(attempt('groq', 'm'))).not.toThrow()
    w.heal.stop()
  })
})

const OR_BAD = 'particle-ai/particle-1:free'
const OR_SMALL = 'liquid/lfm-3-1.7b:free'
const HOUR = 60 * 60 * 1000
const orAttempt = (model: string, code: string): RouterEvent =>
  ({
    type: 'ATTEMPT',
    route: 'openrouter',
    model,
    code,
    inputChars: 1,
    latencyMs: 1,
  }) as RouterEvent
const retired = (route: 'openrouter' | 'groq', model: string): RouterEvent => ({
  type: 'RETIRED',
  route,
  model,
})

/** A world with a settable clock and a heal job that stays running until `finish()`. */
function healWorld(failHeal = false) {
  let nowMs = 0
  let finish: () => void = () => undefined
  const healCalls: { provider: string; deps: ModelRefreshDeps }[] = []
  const heal = vi.fn((deps: ModelRefreshDeps, provider: 'openrouter') => {
    healCalls.push({ provider, deps })
    if (failHeal) return Promise.reject(new Error('KEY-MARKER'))
    return new Promise<unknown>((r) => {
      finish = () => r(undefined)
    })
  })
  const seen: ModelRefreshDeps[] = []
  const job = vi.fn((deps: ModelRefreshDeps) => {
    seen.push(deps)
    return Promise.resolve(DONE)
  })
  const log = vi.fn()
  const self = scheduleSelfHeal({
    config: CONFIG,
    state: {} as ModelRefreshDeps['state'],
    ownCap: {} as ModelRefreshDeps['ownCap'],
    managedModels: () => Promise.resolve([]),
    listPath: tmpListPath(),
    log,
    now: () => nowMs,
    jobs: { startup: job, daily: job, chain: job, heal },
  })
  return {
    self,
    heal,
    healCalls,
    seen,
    log,
    finish: async () => {
      finish()
      await vi.advanceTimersByTimeAsync(0)
    },
    at: (ms: number) => {
      nowMs = ms
    },
  }
}

describe('scheduleSelfHeal — heal on error (OpenRouter)', () => {
  it('a RETIRED event triggers one OpenRouter refresh that excludes the model', () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    expect(w.heal).toHaveBeenCalledTimes(1)
    expect(w.healCalls[0]!.provider).toBe('openrouter')
    const deps = w.healCalls[0]!.deps
    expect(deps.excluded?.('openrouter', OR_BAD)).toBe(true)
    expect(deps.excluded?.('openrouter', OR_SMALL)).toBe(false)
    expect(deps.excluded?.('groq', OR_BAD)).toBe(false)
    expect(w.log).toHaveBeenCalledWith({
      event: 'REFRESH',
      type: 'MODEL_EXCLUDED',
      provider: 'openrouter',
      model: OR_BAD,
      reason: 'RETIRED',
    })
    w.self.stop()
  })

  it('three INVALID_OUTPUT attempts in a row trigger it; two do not', async () => {
    const w = healWorld()
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    expect(w.heal).not.toHaveBeenCalled()
    expect(w.seen[0]!.excluded?.('openrouter', OR_SMALL)).toBe(false)
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    expect(w.heal).toHaveBeenCalledTimes(1)
    expect(w.healCalls[0]!.deps.excluded?.('openrouter', OR_SMALL)).toBe(true)
    expect(w.log).toHaveBeenCalledWith({
      event: 'REFRESH',
      type: 'MODEL_EXCLUDED',
      provider: 'openrouter',
      model: OR_SMALL,
      reason: 'INVALID_OUTPUT',
    })
    // The run restarts after a trigger: one more invalid answer, past the debounce, is not three.
    await w.finish()
    w.at(HOUR)
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    expect(w.heal).toHaveBeenCalledTimes(1)
    w.self.stop()
  })

  it('an OK in between resets the run; other codes and other models do not count', () => {
    const w = healWorld()
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    w.self.record(orAttempt(OR_SMALL, 'OK'))
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    w.self.record(orAttempt(OR_SMALL, 'BUSY'))
    w.self.record(orAttempt(OR_BAD, 'INVALID_OUTPUT'))
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    expect(w.heal).not.toHaveBeenCalled()
    w.self.record(orAttempt(OR_SMALL, 'INVALID_OUTPUT'))
    expect(w.heal).toHaveBeenCalledTimes(1)
    w.self.stop()
  })

  it('a model is logged as excluded once', () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    w.self.record(retired('openrouter', OR_BAD))
    const excludedLogs = w.log.mock.calls.filter(
      ([line]) => (line as { type?: string }).type === 'MODEL_EXCLUDED',
    )
    expect(excludedLogs).toHaveLength(1)
    w.self.stop()
  })

  it('debounce: a second trigger while running, or within the hour, starts no refresh', async () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    w.self.record(retired('openrouter', 'other/model-70b:free'))
    expect(w.heal).toHaveBeenCalledTimes(1)
    await w.finish()
    w.at(HOUR - 1)
    w.self.record(retired('openrouter', 'third/model-70b:free'))
    expect(w.heal).toHaveBeenCalledTimes(1)
    // A model seen broken during the debounce still leaves the next refresh.
    w.at(HOUR)
    w.self.record(retired('openrouter', 'fourth/model-70b:free'))
    expect(w.heal).toHaveBeenCalledTimes(2)
    const deps = w.healCalls[1]!.deps
    expect(deps.excluded?.('openrouter', 'third/model-70b:free')).toBe(true)
    expect(deps.excluded?.('openrouter', OR_BAD)).toBe(true)
    w.self.stop()
  })

  it('a trigger inside the hour defers one refresh to its end, without a new trigger', async () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    await w.finish()
    w.at(HOUR - 10)
    w.self.record(retired('openrouter', 'other/model-70b:free'))
    w.self.record(retired('openrouter', 'third/model-70b:free'))
    await vi.advanceTimersByTimeAsync(9)
    expect(w.heal).toHaveBeenCalledTimes(1)
    w.at(HOUR)
    await vi.advanceTimersByTimeAsync(1)
    expect(w.heal).toHaveBeenCalledTimes(2)
    expect(w.healCalls[1]!.deps.excluded?.('openrouter', 'third/model-70b:free')).toBe(true)
    await w.finish()
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(w.heal).toHaveBeenCalledTimes(2)
    w.self.stop()
  })

  it('a trigger during a run defers one refresh; stop cancels a deferred one', async () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    w.self.record(retired('openrouter', 'other/model-70b:free'))
    await w.finish()
    w.at(HOUR)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(w.heal).toHaveBeenCalledTimes(2)
    await w.finish()
    w.at(HOUR + 1)
    w.self.record(retired('openrouter', 'third/model-70b:free'))
    w.self.stop()
    w.at(3 * HOUR)
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(w.heal).toHaveBeenCalledTimes(2)
  })

  it('after stop, neither a finishing run nor a late trigger starts a heal (CR-M-1)', async () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    w.at(HOUR)
    w.self.record(retired('openrouter', 'other/model-70b:free'))
    w.self.stop()
    await w.finish()
    w.self.record(retired('openrouter', 'third/model-70b:free'))
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(w.heal).toHaveBeenCalledTimes(1)
  })

  it('a run that ends with no trigger behind it schedules nothing, even past the hour', async () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    await vi.advanceTimersByTimeAsync(0)
    w.at(2 * HOUR)
    await w.finish()
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(w.heal).toHaveBeenCalledTimes(1)
    w.self.stop()
  })

  it('a running refresh blocks a trigger at the hour; it heals as soon as that run ends', async () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    w.at(HOUR)
    w.self.record(retired('openrouter', 'other/model-70b:free'))
    // No 0 ms retry while the run lasts (it would spin): the backstop timer waits a full window.
    await vi.advanceTimersByTimeAsync(HOUR - 1)
    expect(w.heal).toHaveBeenCalledTimes(1)
    await w.finish()
    expect(w.heal).toHaveBeenCalledTimes(2)
    expect(w.healCalls[1]!.deps.excluded?.('openrouter', 'other/model-70b:free')).toBe(true)
    w.self.record(retired('openrouter', 'third/model-70b:free'))
    expect(w.heal).toHaveBeenCalledTimes(2)
    await w.finish()
    await vi.advanceTimersByTimeAsync(1)
    expect(w.heal).toHaveBeenCalledTimes(2)
    w.self.stop()
  })

  it('other providers are ignored: no refresh, no exclusion', () => {
    const w = healWorld()
    w.self.record(retired('groq', 'openai/gpt-oss-20b'))
    w.self.record({ type: 'PROVIDER_DISABLED', route: 'openrouter', code: 'AUTH' })
    for (let i = 0; i < 3; i++) {
      w.self.record(attempt('groq', 'openai/gpt-oss-20b', 'INVALID_OUTPUT'))
    }
    expect(w.heal).not.toHaveBeenCalled()
    expect(w.seen[0]!.excluded?.('groq', 'openai/gpt-oss-20b')).toBe(false)
    w.self.stop()
  })

  it('the daily job gets the same exclusion, so it cannot re-add the model', async () => {
    const w = healWorld()
    w.self.record(retired('openrouter', OR_BAD))
    await vi.advanceTimersByTimeAsync(DAILY_REFRESH_INTERVAL_MS)
    expect(w.seen.at(-1)!.excluded?.('openrouter', OR_BAD)).toBe(true)
    w.self.stop()
  })

  it('a failed heal refresh logs without the error and frees the provider', async () => {
    const w = healWorld(true)
    w.self.record(retired('openrouter', OR_BAD))
    await vi.advanceTimersByTimeAsync(0)
    expect(w.log).toHaveBeenCalledWith({
      event: 'REFRESH',
      type: 'MODEL_REFRESH_FAILED',
      job: 'heal',
    })
    expect(JSON.stringify(w.log.mock.calls)).not.toContain('KEY-MARKER')
    w.at(HOUR)
    w.self.record(retired('openrouter', 'other/model-70b:free'))
    expect(w.heal).toHaveBeenCalledTimes(2)
    w.self.stop()
  })
})
