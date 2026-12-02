import {
  createManagedListWriter,
  routerConfigSchema,
  runDailyModelRefresh,
  runModelChainCheck,
  runProviderRefresh,
  runStartupModelRefresh,
  type ModelRefreshDeps,
  type ModelRefreshResult,
  type RouterEvent,
} from '@crm/inference'
import type { WorkerLogLine } from './server'

export const DAILY_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000
export const CHAIN_CHECK_INTERVAL_MS = 7 * DAILY_REFRESH_INTERVAL_MS
/** Consecutive `INVALID_OUTPUT` answers of one OpenRouter model, with no `OK` between, that heal. */
export const HEAL_INVALID_STREAK = 3
/** At most one heal refresh per provider in this window. */
export const HEAL_MIN_GAP_MS = 60 * 60 * 1000

type Job = (deps: ModelRefreshDeps) => Promise<ModelRefreshResult>
type HealJob = (deps: ModelRefreshDeps, provider: 'openrouter') => Promise<unknown>

export type SelfHealOptions = Omit<
  ModelRefreshDeps,
  'config' | 'onEvent' | 'sleep' | 'hadOkCall' | 'fetchImpl' | 'writeManagedList' | 'excluded'
> & {
  config: unknown
  /** The managed-list file; the self-heal jobs are its only writer (ADR §3.2). */
  listPath: string
  log: (line: WorkerLogLine) => void
  /** The 5.4c-2b jobs; a test passes fakes. */
  jobs?: { startup: Job; daily: Job; chain: Job; heal?: HealJob }
}

/**
 * The self-heal timers of ADR §3.4, inside the extraction worker (main has no scheduler): the
 * start-up refresh at once, the daily refresh each day, the chain check each week. `record` feeds
 * the router's events in, so a hosted model with an `OK` call since the last daily run is not
 * probed. A config the router refuses schedules nothing: that router sends nothing either.
 *
 * Heal on error (OpenRouter only): a `RETIRED` model, or one answering `INVALID_OUTPUT`
 * `HEAL_INVALID_STREAK` times in a row, is excluded from every later refresh and starts an
 * OpenRouter-only listing refresh at once, at most one per `HEAL_MIN_GAP_MS`, never two at a time.
 */
export function scheduleSelfHeal(opts: SelfHealOptions): {
  record(e: RouterEvent): void
  stop(): void
} {
  // Each OK call's sequence number, so a clear removes only what a run saw.
  const okCalls = new Map<string, number>()
  let seq = 0
  const key = (p: string, model: string): string => `${p}\n${model}`
  const invalidRuns = new Map<string, number>()
  // shortcut: the exclusions live in this process only and a restart forgets them (the next daily
  // listing may re-add such a model); upgrade = persist them in the route state.
  const excluded = new Set<string>()
  let onBroken: (model: string, reason: 'RETIRED' | 'INVALID_OUTPUT') => void = () => undefined
  const record = (e: RouterEvent): void => {
    if (e.type === 'ATTEMPT' && e.code === 'OK') {
      okCalls.set(key(e.route, e.model), ++seq)
    }
    // Stryker disable next-line ConditionalExpression: no other event carries both an OpenRouter route and an `INVALID_OUTPUT`/`OK` code, so the checks below already ignore it; the line narrows the type
    if (e.type !== 'ATTEMPT' && e.type !== 'RETIRED') return
    if (e.route !== 'openrouter') return
    const k = key(e.route, e.model)
    if (e.type === 'RETIRED') return onBroken(e.model, 'RETIRED')
    if (e.code === 'OK') invalidRuns.delete(k)
    if (e.code !== 'INVALID_OUTPUT') return
    const run = (invalidRuns.get(k) ?? 0) + 1
    invalidRuns.set(k, run)
    if (run < HEAL_INVALID_STREAK) return
    invalidRuns.delete(k)
    onBroken(e.model, 'INVALID_OUTPUT')
  }
  const config = routerConfigSchema.safeParse(opts.config)
  if (!config.success) return { record, stop: () => undefined }

  const jobs = opts.jobs ?? {
    startup: runStartupModelRefresh,
    daily: runDailyModelRefresh,
    chain: runModelChainCheck,
  }
  const heal: HealJob = jobs.heal ?? runProviderRefresh
  const deps: ModelRefreshDeps = {
    config: config.data,
    state: opts.state,
    ownCap: opts.ownCap,
    managedModels: opts.managedModels,
    writeManagedList: createManagedListWriter({
      path: opts.listPath,
      onEvent: (e) => opts.log({ event: 'STATE', ...e }),
    }),
    // Provider names, model ids, verdicts and codes only (the jobs' own contract).
    onEvent: (e) => opts.log({ event: 'REFRESH', ...e }),
    now: opts.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    hadOkCall: (p, model) => okCalls.has(key(p, model)),
    excluded: (p, model) => excluded.has(key(p, model)),
  }
  // No error text: it could carry a config value.
  const failedLog = (job: string) => () =>
    opts.log({ event: 'REFRESH', type: 'MODEL_REFRESH_FAILED', job })
  const run = (job: 'startup' | 'daily' | 'chain', after?: () => void): void => {
    jobs[job](deps).then(after, failedLog(job))
  }

  let healing = false
  let lastHealAt = Number.NEGATIVE_INFINITY
  onBroken = (model, reason) => {
    const k = key('openrouter', model)
    if (!excluded.has(k)) {
      excluded.add(k)
      opts.log({ event: 'REFRESH', type: 'MODEL_EXCLUDED', provider: 'openrouter', model, reason })
    }
    const nowMs = opts.now()
    if (healing || nowMs - lastHealAt < HEAL_MIN_GAP_MS) return
    healing = true
    lastHealAt = nowMs
    const done = (): void => {
      healing = false
    }
    heal(deps, 'openrouter').then(done, () => {
      done()
      failedLog('heal')()
    })
  }

  run('startup')
  // The ledger covers one day: after a daily run finishes, the calls it saw go; later ones stay.
  const daily = setInterval(() => {
    const seen = seq
    run('daily', () => {
      for (const [k, s] of okCalls) if (s <= seen) okCalls.delete(k)
    })
  }, DAILY_REFRESH_INTERVAL_MS)
  const chain = setInterval(() => run('chain'), CHAIN_CHECK_INTERVAL_MS)
  daily.unref()
  chain.unref()
  return {
    record,
    stop: () => {
      clearInterval(daily)
      clearInterval(chain)
    },
  }
}
