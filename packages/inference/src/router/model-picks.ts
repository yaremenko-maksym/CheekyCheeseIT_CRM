import { isValidProviderModelId } from '../internal/model-id'
import { MANAGED_LIST_TARGET } from './managed-models'
import { modelSizeB } from './router'
import {
  BUSY_DEAD_DAYS,
  BUSY_DEAD_REPROBE_DAYS,
  DAY_MS,
  PROMOTION_STREAK,
  type BusyDeadEntry,
  type BusyEntry,
  type ProbationEntry,
} from './state'

/**
 * The smallest OpenRouter model (billions of parameters, read from its id) the daily pick may add:
 * a 1.7B free model failed every real call with `INVALID_OUTPUT` (prod 2026-12-02). An id with no
 * size token stays allowed; a model already on the list is not removed by this floor.
 */
export const MIN_OPENROUTER_ADD_B = 10

export type ModelVerdict = 'alive' | 'dead' | 'transient' | 'unknown'

/** `undefined` is no status at all: a timeout or a network error, never `dead` (§3.4). */
export function classifyModelStatus(status: number | undefined): ModelVerdict {
  const code = status ?? 0
  if (code >= 200 && code < 300) return 'alive'
  if (code === 404) return 'dead'
  return code === 429 || code === 503 ? 'transient' : 'unknown'
}

/** A provider-reported number is untrusted: it can never widen what the route accepts (§3.4). */
export function effectiveContext(reported: number, routeWindow: number): number {
  return Math.min(reported, routeWindow)
}

/**
 * One probe day of a probation record (SR-M-9). A second probe on one day counts once, and a day
 * earlier than the record's (a clock gone back) earns nothing.
 */
export function nextProbation(
  record: ProbationEntry | undefined,
  model: string,
  verdict: 'alive' | 'transient' | 'unknown',
  today: string,
): ProbationEntry {
  if (verdict !== 'alive') {
    return { provider: 'gemini', model, aliveStreak: 0, lastProbeDay: today }
  }
  if (record !== undefined && record.lastProbeDay >= today) return record
  return {
    provider: 'gemini',
    model,
    aliveStreak: Math.min(PROMOTION_STREAK, (record?.aliveStreak ?? 0) + 1),
    lastProbeDay: today,
  }
}

/**
 * One probe day of a busy record: a 429 without a per-day quota id counts, once per day; any other
 * answer ends the run of consecutive days (no record). A no-probe day never reaches this.
 */
export function nextBusy(
  record: BusyEntry | undefined,
  model: string,
  busy429: boolean,
  today: string,
): BusyEntry | undefined {
  if (!busy429) return undefined
  if (record !== undefined && record.lastProbeDay >= today) return record
  return {
    provider: 'gemini',
    model,
    busyDays: Math.min(BUSY_DEAD_DAYS, (record?.busyDays ?? 0) + 1),
    lastProbeDay: today,
  }
}

export type ProbeAnswer = { model: string; verdict: ModelVerdict; busy429: boolean }

/**
 * Folds one run's probes into the Gemini records. Three busy days turn a verdict `dead` and stamp
 * it; a dead model loses both records; a pinned model needs no probation record. A held model's
 * re-probe clears the stamp only on an alive answer (back as probation, streak 0); any other answer
 * restamps it. `promotedNow` is the transition to a full streak, not its possession.
 */
export function applyProbeDay(args: {
  answers: readonly ProbeAnswer[]
  pinned: readonly string[]
  probation: readonly ProbationEntry[] | undefined
  busy: readonly BusyEntry[] | undefined
  held: readonly BusyDeadEntry[] | undefined
  today: string
}): {
  probation: ProbationEntry[]
  busy: BusyEntry[]
  held: BusyDeadEntry[]
  verdicts: Map<string, ModelVerdict>
  promotedNow: Set<string>
} {
  let probation = [...(args.probation ?? [])]
  let busy = [...(args.busy ?? [])]
  let held = [...(args.held ?? [])]
  const verdicts = new Map<string, ModelVerdict>()
  const promotedNow = new Set<string>()
  const stamp = (model: string): BusyDeadEntry => ({
    provider: 'gemini',
    model,
    day: args.today,
  })
  for (const { model, verdict, busy429 } of args.answers) {
    if (held.some((r) => r.model === model)) {
      held = held.filter((r) => r.model !== model)
      // The record that marked a next-day retry: whatever this answer is, the retry is spent.
      probation = probation.filter((r) => r.model !== model)
      if (verdict === 'alive') {
        verdicts.set(model, 'alive')
        // A pinned model keeps it for one probe day only: it says that a retry was just used.
        probation = [
          ...probation,
          { provider: 'gemini', model, aliveStreak: 0, lastProbeDay: args.today },
        ]
      } else {
        verdicts.set(model, 'dead')
        held = [...held, stamp(model)]
      }
      continue
    }
    const others = busy.filter((r) => r.model !== model)
    const nowBusy = nextBusy(
      busy.find((r) => r.model === model),
      model,
      busy429,
      args.today,
    )
    const final = nowBusy?.busyDays === BUSY_DEAD_DAYS ? 'dead' : verdict
    busy = nowBusy === undefined || final === 'dead' ? others : [...others, nowBusy]
    verdicts.set(model, final)
    if (nowBusy?.busyDays === BUSY_DEAD_DAYS) held = [...held, stamp(model)]
    const before = probation.find((r) => r.model === model)
    const rest = probation.filter((r) => r.model !== model)
    if (final === 'dead' || args.pinned.includes(model)) {
      probation = rest
    } else {
      const wasFull = before?.aliveStreak === PROMOTION_STREAK
      const after = nextProbation(before, model, final, args.today)
      probation = [...rest, after]
      if (after.aliveStreak === PROMOTION_STREAK && !wasFull) promotedNow.add(model)
    }
  }
  return { probation, busy, held, verdicts, promotedNow }
}

/**
 * A promotion counts once the list moved. A run that did not write it keeps the streak one alive
 * day short with the day still stamped, so the next probe day is the transition again (CR-M-1).
 */
export function withheldPromotions(
  probation: readonly ProbationEntry[],
  promotedNow: ReadonlySet<string>,
): ProbationEntry[] {
  return probation.map((r) =>
    promotedNow.has(r.model) ? { ...r, aliveStreak: PROMOTION_STREAK - 1 } : r,
  )
}

/**
 * Stamps every model that answered anything but alive and is not in `list`, and drops its probation
 * record (a non-busy answer already ended any busy run): it rests like a held model, so it cannot
 * keep its probe slot from the next candidate (CR2-M-1). A busy 429 is left to its own three-day
 * count, already bounded. `list` is what the file serves after this run: an entry that answered 404
 * and left the list while another survived rests too, and a transient or unknown one stays on the
 * list unstamped. When nothing survives the caller passes the unchanged list, so no served entry is
 * stamped and a proof probe stays possible (CR3-M-1).
 *
 * An entry of `before` that a dead answer took off the list gets one next-day retry: its stamp is
 * dated so that it falls due tomorrow, and a zero-streak probation record marks it as a retry. An
 * entry that started the run with a zero streak has not been alive since its last retry or failure,
 * so it gets no second one and cannot keep the spare probe slot from the candidates.
 *
 * `pinnedOnly`: the list file could not be read, so `before` is the pinned list and a listed model
 * was probed as a candidate. A passing failure then holds nothing, only a dead answer does.
 */
export function restNonAlive(args: {
  answers: readonly ProbeAnswer[]
  /** The list this run started from. */
  before: readonly string[]
  list: readonly string[]
  held: readonly BusyDeadEntry[]
  probation: readonly ProbationEntry[]
  /** The probation records this run started from. */
  probationBefore: readonly ProbationEntry[] | undefined
  pinnedOnly: boolean
  today: string
}): { held: BusyDeadEntry[]; probation: ProbationEntry[] } {
  const resting = new Set(
    args.answers
      .filter((a) => a.verdict !== 'alive' && !a.busy429 && !args.list.includes(a.model))
      .filter((a) => a.verdict === 'dead' || !args.pinnedOnly)
      .map((a) => a.model),
  )
  const failedBefore = new Set(
    args.probationBefore?.filter((r) => r.aliveStreak === 0).map((r) => r.model),
  )
  const retried = args.answers
    .filter((a) => a.verdict === 'dead' && resting.has(a.model) && args.before.includes(a.model))
    .filter((a) => !failedBefore.has(a.model))
    .map((a) => a.model)
  const dueTomorrow = new Date(Date.parse(args.today) - (BUSY_DEAD_REPROBE_DAYS - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10)
  return {
    held: [
      ...args.held.filter((r) => !resting.has(r.model)),
      ...[...resting].map((model): BusyDeadEntry => ({
        provider: 'gemini',
        model,
        day: retried.includes(model) ? dueTomorrow : args.today,
      })),
    ],
    probation: [
      ...args.probation.filter((r) => !resting.has(r.model)),
      ...retried.map((model): ProbationEntry => ({
        provider: 'gemini',
        model,
        aliveStreak: 0,
        lastProbeDay: args.today,
      })),
    ],
  }
}

export type ModelFacts = {
  /** `undefined`: not probed in this run. */
  verdict?: ModelVerdict | undefined
  /** Effective context; `undefined` when this listing did not report the model. */
  context?: number | undefined
}

const STATUS_RANK: Record<ModelVerdict, number> = { alive: 0, transient: 1, unknown: 2, dead: 3 }

/**
 * VCF's `pickLiveModels` with the CRM order (SR-H-1). Dead and too-small models go; existing
 * entries keep their order; probed new candidates go to the tail, by status then context. Only a
 * model just promoted moves above older ones. An unprobed candidate is not added. `minContext` is
 * the route's window: the router fits a prompt to that window, so a smaller model could not hold it.
 */
export function pickLiveModels(args: {
  current: readonly string[]
  candidates: readonly string[]
  facts: ReadonlyMap<string, ModelFacts>
  promotedNow: ReadonlySet<string>
  minContext: number
}): string[] {
  const { current, candidates, facts, promotedNow, minContext } = args
  const usable = (id: string): boolean => {
    const f = facts.get(id)
    return f?.verdict !== 'dead' && (f?.context ?? Number.POSITIVE_INFINITY) >= minContext
  }
  const currentIds = new Set(current)
  const fresh = candidates
    .filter((id) => !currentIds.has(id) && usable(id) && facts.get(id)?.verdict !== undefined)
    .sort((a, b) => {
      const fa = facts.get(a)!
      const fb = facts.get(b)!
      const byStatus = STATUS_RANK[fa.verdict!] - STATUS_RANK[fb.verdict!]
      return byStatus !== 0 ? byStatus : (fb.context ?? 0) - (fa.context ?? 0)
    })
  const all = [...current.filter(usable), ...fresh]
  return [
    ...all.filter((id) => promotedNow.has(id)),
    ...all.filter((id) => !promotedNow.has(id)),
  ].slice(0, MANAGED_LIST_TARGET)
}

export type ListedEntry = { id: string; context?: number | undefined; active?: boolean | undefined }

/**
 * VCF's `pickGroqModels` with the CRM restriction (SR-H-1), for every listing-only provider (Groq,
 * Cloudflare and OpenRouter): current ids still listed and active, plus at most one addition, the largest-context
 * chat model inside the provider's checked-in family. These additions are never chat-probed, so the
 * family pattern (and, for Cloudflare, the listing's deprecation and price filter) vouches for them. A current id with
 * no reported context stays; an addition must report one. A model smaller than the route's window
 * goes: the router fits a prompt to that window, not to the model's.
 */
export function pickListedModels(args: {
  provider: 'groq' | 'cloudflare' | 'openrouter'
  current: readonly string[]
  listing: readonly ListedEntry[]
  routeWindow: number
}): string[] {
  const { current, listing, routeWindow } = args
  const fits = (m: ListedEntry): boolean =>
    m.active === true && (m.context ?? Number.POSITIVE_INFINITY) >= routeWindow
  const live = listing.filter(fits)
  const liveIds = new Set(live.map((m) => m.id))
  const currentIds = new Set(current)
  const kept = current.filter((id) => liveIds.has(id))
  const [addition] = live
    .filter(
      (m) =>
        m.context !== undefined &&
        !currentIds.has(m.id) &&
        isValidProviderModelId(args.provider, m.id) &&
        !(
          args.provider === 'openrouter' &&
          (modelSizeB(m.id) ?? MIN_OPENROUTER_ADD_B) < MIN_OPENROUTER_ADD_B
        ),
    )
    .sort((a, b) => b.context! - a.context!)
  return [...kept, ...(addition === undefined ? [] : [addition.id])].slice(0, MANAGED_LIST_TARGET)
}
