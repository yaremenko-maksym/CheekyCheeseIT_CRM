import { type JobSourceType, sortRoles, type TechnicalRole } from '@crm/shared'
import { dbErrorLogSuffix, strictErrorStack } from '../../database/pg-errors'
import type { MeterDb } from '../metering/account-meter.store'
import { unavailableOrigin, type Unavailable } from '../../resumes/verification/inference-clients'
import { ROLE_CLASSIFIER_VERSION } from '../funnel/role-classifier'
import { JEV_ROLE_PROVIDER } from './jev-role-classifier'
import { createRoleAiStore } from './role-ai.store'
import type { RoleAiReply, RoleClassifierInput } from './role-classifier.client'

/** Vacancies one pass sends to the model at most (a bounded pass: the backlog waits for the next). */
export const ROLE_AI_PASS_LIMIT = 20
/** An answer below this confidence, or with no role, is UNCLEAR. */
export const ROLE_AI_MIN_CONFIDENCE = 0.7
/** Every 10 minutes. */
export const ROLE_AI_CRON = '*/10 * * * *'
/** The dirty-work reason the pass enqueues: the MATCH consumer (no partition prefix) re-installs. */
export const ROLE_AI_REASON = `ROLE_AI:${ROLE_CLASSIFIER_VERSION}`

/**
 * Failed calls one key gets at most (SR-L-1): past it the row is no candidate and stays PENDING; a
 * classifier version bump gives it a new key. Ten attempts span about four days of backoff.
 */
export const ROLE_AI_MAX_ATTEMPTS = 10
/** Thrown candidates in a row that stop the pass: a broken store, not one poison row. */
export const ROLE_AI_MAX_CONSECUTIVE_ERRORS = 3
/** Per-row Jev failures (bad reply, bad input) in one pass that turn Jev off for it (SR-M-1, PR #1469). */
export const ROLE_AI_JEV_MAX_ITEM_FAILURES = 3

const BACKOFF_BASE_MS = 15 * 60_000
const BACKOFF_CAP_MS = 24 * 60 * 60_000

/** The wait after a failed call, in ms: 15 minutes doubled per earlier attempt, at most 24 hours. */
export const ROLE_AI_BACKOFF = (attempts: number): number =>
  Math.min(BACKOFF_BASE_MS * 2 ** attempts, BACKOFF_CAP_MS)

/** A PENDING vacancy with its full text (the store's candidate predicate guarantees it). */
export type RoleAiCandidate = {
  id: string
  title: string
  titleKey: string
  descriptionSha256: string | null
  description: string
  categories: readonly string[]
}

export type RoleAiTerminal = {
  outcome: 'AI' | 'UNCLEAR'
  roles: readonly TechnicalRole[]
  confidence: number | null
}

/** The pass's SQL, behind a port so the loop below is unit-tested (`role-ai.store.ts`). */
export type RoleAiStore = {
  candidates(now: Date, limit: number): Promise<readonly RoleAiCandidate[]>
  /** The terminal cache row for the candidate's key, or null. */
  cached(c: RoleAiCandidate): Promise<RoleAiTerminal | null>
  /** Writes the roles (and the cache row when `writeCache`) and enqueues; false when stale. */
  applyTerminal(c: RoleAiCandidate, t: RoleAiTerminal, writeCache: boolean): Promise<boolean>
  /**
   * A FAILED cache row with one more attempt and the next backoff. False when no FAILED row was
   * written: the row was reclassified meanwhile OR an answer already exists for the key.
   */
  recordFailure(c: RoleAiCandidate, now: Date): Promise<boolean>
}

export type RoleClassifier = { classify(input: RoleClassifierInput): Promise<RoleAiReply> }

/** Structured lines only: ids, codes and counts, never vacancy or model text. */
export type RoleAiLog = {
  log(line: object): void
  warn(line: object): void
  error(line: object, stack?: string): void
}

export type RoleAiPassResult = {
  classified: number
  unclear: number
  failed: number
  stoppedBy: string | null
}

export type RoleAiDecision =
  | { kind: 'terminal'; terminal: RoleAiTerminal }
  | { kind: 'not-configured' }
  | { kind: 'failed'; stop: boolean; reply: Unavailable }

/** Codes a next vacancy may answer differently: the pass continues past them. */
const PER_ITEM_FAILURES: ReadonlySet<string> = new Set(['INVALID_OUTPUT', 'INVALID_INPUT'])

/** An answer as the terminal: AI with at least one role at the confidence gate, else UNCLEAR. */
function roleAiTerminal(reply: Extract<RoleAiReply, { kind: 'ok' }>): RoleAiTerminal {
  const ai = reply.roles.length > 0 && reply.confidence >= ROLE_AI_MIN_CONFIDENCE
  return {
    outcome: ai ? 'AI' : 'UNCLEAR',
    roles: ai ? sortRoles(reply.roles) : [],
    confidence: reply.confidence,
  }
}

export function decideRoleAi(reply: RoleAiReply): RoleAiDecision {
  if (reply.kind === 'ok') return { kind: 'terminal', terminal: roleAiTerminal(reply) }
  if (reply.reason === 'NOT_CONFIGURED') return { kind: 'not-configured' }
  // Any other code is the provider's state (error, timeout, rate limit): the circuit opens.
  return { kind: 'failed', stop: !PER_ITEM_FAILURES.has(reply.reason), reply }
}

/** A thrown error by its name and the value-free db fragment: a message may quote a parameter. */
export function logRoleAiError(log: RoleAiLog, err: unknown, opportunityId?: string): void {
  log.error(
    {
      event: 'ROLE_AI_ERROR',
      ...(opportunityId === undefined ? {} : { opportunityId }),
      error: err instanceof Error ? err.name : typeof err,
      db: dbErrorLogSuffix(err).trim(),
    },
    strictErrorStack(err),
  )
}

/** What a missing classifier answers: the same as Jev without `JEV_API_KEY`. */
const JEV_ABSENT: RoleAiReply = { kind: 'unavailable', reason: 'NOT_CONFIGURED' }

/**
 * One bounded pass, Jev only (jev-first.md; the hosted fallback was removed 2026-11-29). Each
 * candidate is answered from the cache or by one Jev call made OUTSIDE any transaction; the store
 * then re-checks the row under its lock. A Jev provider state (not configured, down, slow,
 * rate-limited) turns Jev off for the rest of the pass with one warn line and NO write: the rows stay
 * PENDING for the next pass, and an outage spends no per-key attempt (SR-L-1). A PROVIDER_ERROR or
 * TIMEOUT is first checked with a probe: Jev is asked about the last unasked row of the batch. If Jev
 * answers that probe (a 2xx reply), the first row alone fails (poison) and gets a FAILED backoff
 * instead (R1, R3, R5). A rate limit is never charged to a row. A per-row failure
 * (bad reply, bad input) writes FAILED with backoff; ROLE_AI_JEV_MAX_ITEM_FAILURES of them turn Jev
 * off too (SR-M-1). Cached answers are applied while Jev is off. A thrown candidate gets a FAILED
 * backoff and the pass goes on, until the failure cannot be written or several throw in a row.
 * Never throws.
 */
export async function runRoleAiLoop(p: {
  store: RoleAiStore
  /** The only model the pass asks; undefined reads as NOT_CONFIGURED. */
  jev: RoleClassifier | undefined
  log: RoleAiLog
  now: Date
  limit: number
}): Promise<RoleAiPassResult> {
  const r: RoleAiPassResult = { classified: 0, unclear: 0, failed: 0, stoppedBy: null }
  let candidates: readonly RoleAiCandidate[]
  try {
    candidates = await p.store.candidates(p.now, p.limit)
  } catch (err: unknown) {
    logRoleAiError(p.log, err)
    return { ...r, stoppedBy: 'ERROR' }
  }
  const count = (t: RoleAiTerminal) => {
    if (t.outcome === 'AI') r.classified += 1
    else r.unclear += 1
  }
  let jevOff = false
  let jevItemFailures = 0
  let deferred = 0
  let thrownInRow = 0
  const ask = async (c: RoleAiCandidate) =>
    decideRoleAi(
      p.jev === undefined
        ? JEV_ABSENT
        : await p.jev.classify({
            title: c.title,
            description: c.description,
            categories: c.categories,
          }),
    )
  const failRow = async (c: RoleAiCandidate, reply: Unavailable) => {
    // A per-row failure: this row's backoff. A row reclassified meanwhile is not counted.
    if (await p.store.recordFailure(c, p.now)) {
      r.failed += 1
      p.log.warn({
        event: 'ROLE_AI_FAILED',
        opportunityId: c.id,
        ...unavailableOrigin(JEV_ROLE_PROVIDER, reply),
      })
    }
    if (++jevItemFailures < ROLE_AI_JEV_MAX_ITEM_FAILURES) return
    jevOff = true
    r.stoppedBy = reply.reason
  }
  // Probes are taken from the tail of the batch, each row at most once, so two adjacent poison rows
  // (or twins of one input) cannot read as an outage (R3). The answer is kept for the row's own turn.
  const probed = new Map<string, RoleAiDecision>()
  let tail = candidates.length
  // With no unasked row left, the last probe stands in. An outage that starts after it costs at most
  // ROLE_AI_JEV_MAX_ITEM_FAILURES backoff rows before the trip; a pass that starts in one costs none.
  let lastProof = false
  // True only when Jev returned a 2xx reply for another row (R5): a well-formed answer, or one the
  // client could not read (INVALID_OUTPUT). A local INVALID_INPUT refusal never reached Jev.
  const jevAnswersAnother = async (i: number): Promise<boolean> => {
    while (--tail > i) {
      const t = candidates[tail] as RoleAiCandidate
      try {
        if ((await p.store.cached(t)) !== null) continue
        const d = await ask(t)
        probed.set(t.id, d)
        lastProof =
          d.kind === 'terminal' || (d.kind === 'failed' && d.reply.reason === 'INVALID_OUTPUT')
        return lastProof
      } catch (err: unknown) {
        // A thrown probe proves nothing; the row gets its own turn later.
        logRoleAiError(p.log, err, t.id)
        lastProof = false
        return false
      }
    }
    return lastProof
  }
  for (const [i, c] of candidates.entries()) {
    try {
      const cached = await p.store.cached(c)
      if (cached !== null) {
        if (await p.store.applyTerminal(c, cached, false)) count(cached)
        thrownInRow = 0
        continue
      }
      const early = probed.get(c.id)
      // A probe answer already paid for is still applied while Jev is off; anything else waits.
      if (jevOff && early?.kind !== 'terminal') {
        deferred += 1
        continue
      }
      const d = early ?? (await ask(c))
      thrownInRow = 0
      if (d.kind === 'terminal') {
        if (await p.store.applyTerminal(c, d.terminal, true)) count(d.terminal)
        continue
      }
      if (d.kind === 'failed' && !d.stop) {
        await failRow(c, d.reply)
        continue
      }
      if (d.kind === 'failed') {
        const poisonable = d.reply.reason === 'PROVIDER_ERROR' || d.reply.reason === 'TIMEOUT'
        if (poisonable && (await jevAnswersAnother(i))) {
          // Jev answers other rows, so this row alone fails: it was poison. It is this row's own
          // write, inside this row's try (R4).
          await failRow(c, d.reply)
          continue
        }
        // A real outage (or a rate limit): this row and the rest wait, unwritten.
        jevOff = true
        deferred += 1
        r.stoppedBy ??= d.reply.reason
        p.log.warn({
          event: 'ROLE_AI_JEV_FAILED',
          opportunityId: c.id,
          ...unavailableOrigin(JEV_ROLE_PROVIDER, d.reply),
          outcome: 'DEFERRED',
        })
        continue
      }
      jevOff = true
      deferred += 1
      r.stoppedBy = 'NOT_CONFIGURED'
      p.log.warn({
        event: 'role_ai_jev_unconfigured',
        provider: JEV_ROLE_PROVIDER,
        outcome: 'DEFERRED',
      })
    } catch (err: unknown) {
      logRoleAiError(p.log, err, c.id)
      thrownInRow += 1
      // The poison row gets its backoff, so it cannot take the head of every pass (CR-M-3).
      const written = await recordThrown(p, c)
      if (written === true) r.failed += 1
      if (written === undefined || thrownInRow >= ROLE_AI_MAX_CONSECUTIVE_ERRORS) {
        r.stoppedBy = 'ERROR'
        break
      }
    }
  }
  p.log.log({ event: 'ROLE_AI_PASS', candidates: candidates.length, ...r, deferred })
  return r
}

/**
 * The failure of a thrown candidate: true (a FAILED row was written), false (the row or key moved on,
 * so nothing was written), or undefined (the store is down: the write itself threw).
 */
async function recordThrown(
  p: { store: RoleAiStore; log: RoleAiLog; now: Date },
  c: RoleAiCandidate,
): Promise<boolean | undefined> {
  try {
    return await p.store.recordFailure(c, p.now)
  } catch (err: unknown) {
    logRoleAiError(p.log, err, c.id)
    return undefined
  }
}

/** The production pass: the loop over the Postgres store. */
export function runRoleAiPass(deps: {
  db: MeterDb
  jev: RoleClassifier | undefined
  log: RoleAiLog
  now: () => Date
  onDemandTypes: readonly JobSourceType[]
  limit?: number
}): Promise<RoleAiPassResult> {
  return runRoleAiLoop({
    store: createRoleAiStore(deps.db, deps.onDemandTypes),
    jev: deps.jev,
    log: deps.log,
    now: deps.now(),
    limit: deps.limit ?? ROLE_AI_PASS_LIMIT,
  })
}
