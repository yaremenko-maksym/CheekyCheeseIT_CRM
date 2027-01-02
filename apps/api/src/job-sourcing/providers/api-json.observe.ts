/** One fetched page: its items validated, counted and turned into observations. */

import { canonicalNativeId } from '../normalize/identity-key'
import {
  buildSourceObservation,
  type RawObservationFields,
  type SourceObservation,
} from '../normalize/observation'
import { validateObservation } from '../store/record-payload'
import {
  type CollectionContext,
  type CollectionCounts,
  type CollectionErrorCode,
  type SourceConfigFields,
} from './reporting-provider'
import type { PageTarget, PageLimits, PagedSourceSpec } from './api-json.types'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Two items with DIFFERENT provider-issued ids that produced the SAME identity key. That is not a
 * data problem to quarantine and not a ratio to threshold — it means the adapter's identity
 * mapping is wrong, and every record it ever wrote under that key is suspect (AC5).
 *
 * Deliberately NOT a 50 %-duplicate heuristic: a provider legitimately returning the same posting
 * on two pages is normal, and a threshold would both miss a two-record collapse and fire on a
 * healthy overlap.
 */
export class AdapterIdentityCollisionError extends Error {
  constructor(
    readonly identityKey: string,
    readonly firstNativeId: string,
    readonly secondNativeId: string,
  ) {
    super(
      `adapter invariant: native ids ${firstNativeId} and ${secondNativeId} collapsed to one identity key`,
    )
    this.name = 'AdapterIdentityCollisionError'
  }
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

/**
 * One page's dispositions, before the attempt knows whether the page survived.
 *
 * `discarded` is deliberately ABSENT rather than present-and-zero: a page cannot discard itself,
 * only the attempt can discard a page, so the field has no meaning at this scale. A
 * `discarded: 0` that `observePage` never writes would be arithmetic no test could observe.
 */
export type PageCounts = Omit<CollectionCounts, 'discarded'>

const emptyPageCounts = (): PageCounts => ({
  raw: 0,
  normalized: 0,
  invalid: 0,
  quarantined: 0,
})

/** The cause an identity collision carries when `entryQuarantine` turns it into a per-entry quarantine. */
export const IDENTITY_COLLISION_CAUSE = 'IDENTITY_COLLISION'

/**
 * A discriminated union rather than one record with a nullable `failure`. With the flat shape, the
 * failure returns had to carry `observations: []` and `nextCursor: null` — fields the caller never
 * reads on that branch, so no test could tell what they held. A shape that cannot express the
 * contradiction needs no defending.
 */
type PageResult =
  | {
      ok: true
      observations: SourceObservation[]
      nextCursor: string | null
      counts: PageCounts
      /** Items the store gate refused on this page (a subset of `counts.invalid`). */
      storeRefused: number
      /** Backlog 298: entries quarantined by `entryQuarantine` on this page, by cause. */
      entryCauses: Map<string, number>
    }
  // `counts` is on BOTH arms because the caller reads it on both: a failed page's items were
  // still received, and the attempt still has to account for them. That is the opposite of the
  // `observations: []` / `nextCursor: null` padding this union replaced, which no caller read.
  | { ok: false; failure: { code: CollectionErrorCode; message: string }; counts: PageCounts }

/**
 * The longest stretch of page items between two turns of the event loop. A warm `skipItem` title
 * classification costs up to ~10 ms (Node 22, a 500-char `інженер` + emoji title), so a stretch
 * ends within ~30 ms. A page that finishes inside the budget never yields, so an ordinary small
 * page runs exactly as before.
 */
export const OBSERVE_TURN_BUDGET_MS = 20

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve))

/**
 * Validate and observe one page's items.
 *
 * It RETURNS this page's counts rather than adding them to the attempt's, which is the whole of
 * the CR-M-5 fix: whether a page's observations count as kept depends on what happens AFTER this
 * function returns (the page still has to persist), so this function is not the one that can
 * decide. It mutates only the cross-page identity map, which is genuinely attempt-scoped.
 */
export async function observePage<TConfig extends SourceConfigFields, TEnvelope, TItem>(
  spec: PagedSourceSpec<TConfig, TEnvelope, TItem>,
  config: TConfig,
  ctx: CollectionContext,
  envelope: TEnvelope,
  at: PageTarget,
  nativeIdByIdentityKey: Map<string, string>,
  presence: { quarantined: string[]; notOpen: number },
  addSample: (page: number, reason: string, raw: unknown) => void,
  limits: PageLimits,
): Promise<PageResult> {
  const counts: PageCounts = emptyPageCounts()
  let pageItems: readonly unknown[]
  try {
    pageItems = spec.extractItems(envelope, config)
  } catch (error) {
    return {
      ok: false,
      counts,
      failure: {
        code: 'PARSE_DRIFT',
        message: error instanceof Error ? error.message : 'the items could not be extracted',
      },
    }
  }

  if (pageItems.length > limits.maxItemsPerPage) {
    // More items than the cap: drift (the provider ignored the page size we asked for) or a board
    // over an unpaged source's cap. Treated as a failure rather than silently truncated, so we never
    // report a coverage we did not have. Counted on the raw items, before `skipItem` drops any.
    return {
      ok: false,
      counts,
      failure: {
        code: 'PAYLOAD_TOO_LARGE',
        message: `page carried ${pageItems.length} items, over the ${limits.maxItemsPerPage} cap`,
      },
    }
  }

  // A collision empties every earlier slot of its key (`null`) instead of shifting the array; the
  // slots are filtered once at the end of the page. The map holds all the slots of each identity key.
  const observations: (SourceObservation | null)[] = []
  const slotsByKey = new Map<string, number[]>()
  let storeRefused = 0
  let turnStart = performance.now()
  // Backlog 298 (only with `spec.entryQuarantine`): per-entry quarantines by cause, the identity
  // keys a collision poisoned on this page, and the first collision's message for the refusal.
  const quarantine = spec.entryQuarantine
  const entryCauses = new Map<string, number>()
  const poisonedKeys = new Set<string>()
  let collisionMessage: string | null = null
  const quarantineEntry = (cause: string, item: unknown): void => {
    counts.quarantined += 1
    entryCauses.set(cause, (entryCauses.get(cause) ?? 0) + 1)
    addSample(at.page, `QUARANTINED: ${cause}`, item)
  }

  for (const item of pageItems) {
    // One page is up to 5,000 items and one synchronous pass over them blocked the event loop for
    // ~22 s on Node 22 (PR #1500 SR-H-2, round 4). Giving the loop a turn once the budget is spent
    // bounds every stretch instead.
    if (performance.now() - turnStart >= OBSERVE_TURN_BUDGET_MS) {
      await yieldToLoop()
      // The run can be cancelled while the loop has its turn; a cancelled run persists nothing of this page.
      if (ctx.signal.aborted) {
        return {
          ok: false,
          counts,
          failure: { code: 'CANCELLED', message: 'the run was cancelled during this page' },
        }
      }
      turnStart = performance.now()
    }
    if (spec.skipItem?.(item, config)) continue

    counts.raw += 1

    const validated = spec.itemSchema.safeParse(item)
    if (!validated.success) {
      counts.invalid += 1
      // Stryker disable next-line OptionalChaining: as above — a failed Zod result always has an
      // issue, so the optional chain is unreachable; the fallback's absence IS asserted.
      addSample(at.page, `ITEM_SCHEMA: ${validated.error.issues[0]?.message ?? 'invalid'}`, item)
      continue
    }

    let entryCause: string | null
    try {
      entryCause = quarantine?.causeOf(validated.data, envelope) ?? null
    } catch (error) {
      // A throwing hook is ONE item we could not judge, as an extractor exception is below.
      counts.invalid += 1
      addSample(
        at.page,
        `QUARANTINE_THREW: ${error instanceof Error ? error.message : 'causeOf threw'}`,
        item,
      )
      continue
    }
    if (entryCause !== null) {
      quarantineEntry(entryCause, item)
      continue
    }

    let raw: RawObservationFields
    try {
      raw = {
        ...spec.mapItem(validated.data, config),
        provider: spec.type,
        adapterVersion: spec.adapterVersion,
      }
    } catch (error) {
      // An extractor exception is ONE bad item, not a bad page.
      counts.invalid += 1
      addSample(
        at.page,
        `MAPPER_THREW: ${error instanceof Error ? error.message : 'mapItem threw'}`,
        item,
      )
      continue
    }

    const result = buildSourceObservation(raw, { now: ctx.now() })
    if (!result.ok) {
      counts.quarantined += 1
      if (result.reason === 'NOT_AN_OPEN_VACANCY') presence.notOpen += 1
      else if (result.identityKey !== undefined) presence.quarantined.push(result.identityKey)
      addSample(at.page, `QUARANTINED: ${result.reason}`, item)
      continue
    }
    // The store re-checks every observation and refuses the WHOLE page on the first bad one, which
    // failed a run as PERSISTENCE for one record (ARBEITNOW, 2026-11-16). Asked here first, the same
    // check makes such a record ONE invalid item, skipped, as an extractor exception is above.
    try {
      validateObservation(result.observation)
    } catch (error) {
      // Only the store's per-record display-limit refusal (a RangeError) is this item's fault. Any
      // other throw is not a bad record, so it propagates instead of being skipped as invalid.
      if (!(error instanceof RangeError)) throw error
      counts.invalid += 1
      storeRefused += 1
      addSample(at.page, `OBSERVATION_INVALID: ${error.message}`, item)
      continue
    }

    const { identityKey, nativeId: keyedOn } = result.observation.identity
    // No `?? raw.nativeId` fallback: the spec field is required, so there is nothing to fall back
    // from, and the fallback was the defect (SPEC-M-1). An adapter that returns `null` here has
    // said so deliberately. Asked for EVERY item, before the gate below, because "report the
    // provider's id for this item" is the spec's contract and must not become conditional on how
    // identity happened to resolve (`is asked for every item, with the validated item and the
    // config` is the test that pins it).
    const issued = spec.nativeIdOf(validated.data, config)

    // WHETHER IDENTITY USED A NATIVE ID IS IDENTITY'S OWN ANSWER, NOT A SECOND NORMALISER'S
    // (SR-M-1). `identity.nativeId` is `null` exactly when identity fell back to the URL.
    //
    // The gate used to be `canonicalNativeId(issued) !== null`, which asked "is there a usable id"
    // with a function that answers it DIFFERENTLY from the one identity asks: identity's
    // `normalizeNativeId` is `canonicalNativeId` PLUS three refusals (empty, over
    // `MAX_NATIVE_ID_CHARS`, any C0/DEL character). Measured, the two disagreed on four inputs —
    // `"ab\tcd"`, `"ef\u0001gh"`, `"x".repeat(300)`, `"   "` — where the loop believed in an id
    // identity had declined, and only the length condition was reasoned about or covered. Two
    // functions that must agree is the defect; reading the one that decided is the fix, and a
    // FIFTH refusal added to the identity seam now moves those ids to the right branch by itself.
    if (keyedOn === null) {
      // IDENTITY COULD NOT TELL THESE POSTINGS APART, so the adapter's own id is the only evidence
      // left that they ARE different postings — which is the whole of what AC5 detects. Spelled
      // through `canonicalNativeId` so two spellings of one id are not read as a collapse (SR-M-3),
      // and an id that canonicalises to empty is NO id: an absent id cannot disagree with anything.
      //
      // DELIBERATELY NOT `identity.nativeId` ON BOTH SIDES, which is what the review prescribed.
      // Measured: `identityKey` CONTAINS `nativeId` on the NATIVE_ID branch, so equal keys imply
      // equal ids there and the comparison can never fire; on this branch both sides are `null`.
      // The guard becomes unreachable in every configuration — applied literally, both AC5
      // collapse-refusal tests flipped FAILED -> SUCCEEDED and every mutant of it would survive.
      const canonical = issued === null ? '' : canonicalNativeId(issued)
      // The suppression that used to sit here claimed this guard was unobservable. It is not, and
      // the difference is a false ADAPTER_INVARIANT: with the guard removed, an item whose provider
      // id is unknown records `''` against its identity key, and the NEXT item on that same key —
      // with a good id — compares `'' !== 'that id'` and is reported as a collapse. A success
      // becomes FAILED. `records a null native id without inventing a collision` kills it (CR-M-2).
      // No `quarantine !== undefined` here: a key is only poisoned inside the quarantine branch below.
      if (poisonedKeys.has(identityKey)) {
        quarantineEntry(IDENTITY_COLLISION_CAUSE, item)
        continue
      }
      if (canonical !== '') {
        const seen = nativeIdByIdentityKey.get(identityKey)
        if (seen !== undefined && seen !== canonical && quarantine !== undefined) {
          // Backlog 298: the colliding ENTRIES are quarantined, not the page. Every earlier
          // entry on this key leaves the page's observations too (when it is on this page); later
          // entries on the key are quarantined by `poisonedKeys` above.
          collisionMessage ??= new AdapterIdentityCollisionError(identityKey, seen, canonical)
            .message
          poisonedKeys.add(identityKey)
          for (const slot of slotsByKey.get(identityKey) ?? []) {
            observations[slot] = null
            counts.normalized -= 1
            counts.quarantined += 1
            entryCauses.set(
              IDENTITY_COLLISION_CAUSE,
              (entryCauses.get(IDENTITY_COLLISION_CAUSE) ?? 0) + 1,
            )
          }
          quarantineEntry(IDENTITY_COLLISION_CAUSE, item)
          continue
        }
        if (seen !== undefined && seen !== canonical) {
          // The offending item was already counted in `raw`, so it needs a disposition or the
          // balance invariant refuses the whole batch — and an adapter invariant failure would then
          // surface as an unhandled throw instead of the FAILED batch the ACs ask for. It is
          // `invalid`: we could not observe it as a distinct record.
          counts.invalid += 1
          return {
            ok: false,
            counts,
            failure: {
              code: 'ADAPTER_INVARIANT',
              message: new AdapterIdentityCollisionError(identityKey, seen, canonical).message,
            },
          }
        }
        nativeIdByIdentityKey.set(identityKey, canonical)
      }
    }

    // No de-duplication here on purpose. The store HAS a `duplicates` disposition and the
    // collector owns it; a provider that silently dropped a repeat would make its own `raw` count
    // unaccountable and hide a real re-listing from the collector.
    counts.normalized += 1
    const slots = slotsByKey.get(identityKey)
    if (slots === undefined) slotsByKey.set(identityKey, [observations.length])
    else slots.push(observations.length)
    observations.push(result.observation)
  }

  let nextCursor: string | null
  try {
    nextCursor = spec.nextCursor(envelope, at)
  } catch (error) {
    return {
      ok: false,
      counts,
      failure: {
        code: 'PARSE_DRIFT',
        message: error instanceof Error ? error.message : 'the next cursor could not be read',
      },
    }
  }

  // Stryker disable next-line ConditionalExpression,EqualityOperator: with raw 0 no entry was quarantined, and 0 / 0 is NaN, which is never over the ratio.
  if (quarantine !== undefined && counts.raw > 0) {
    let entryQuarantined = 0
    for (const n of entryCauses.values()) entryQuarantined += n
    if (entryQuarantined / counts.raw > quarantine.maxRatio) {
      return {
        ok: false,
        counts,
        failure:
          collisionMessage === null
            ? {
                code: 'PARSE_DRIFT',
                message: `${entryQuarantined} of ${counts.raw} entries quarantined, over the ${quarantine.maxRatio} ratio`,
              }
            : {
                code: 'ADAPTER_INVARIANT',
                message: `${collisionMessage}; ${entryQuarantined} of ${counts.raw} entries quarantined, over the ${quarantine.maxRatio} ratio`,
              },
      }
    }
  }

  return {
    ok: true,
    observations: observations.filter((o) => o !== null),
    nextCursor,
    counts,
    storeRefused,
    entryCauses,
  }
}
