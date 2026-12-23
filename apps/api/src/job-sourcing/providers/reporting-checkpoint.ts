/** Where a source stopped and whether the next run may go on from there. */

import { z } from 'zod'

// ---------------------------------------------------------------------------
// Checkpoints
// ---------------------------------------------------------------------------

/**
 * Where an attempt got to, and under WHICH versions it got there. The three version fields are
 * the whole point: a checkpoint belongs to the config, adapter and policy that produced it
 * (`jobCollectionAttemptSchema` makes the same statement about `configVersion`), and resuming a
 * cursor minted under a different config would silently skip whatever the config change added.
 */
/** The ceiling of the store's `intColumnPositiveSchema` — a PostgreSQL `integer` column. */
export const PG_INT_MAX = 2_147_483_647

/**
 * A cursor longer than this is not a cursor, it is a payload someone put in the wrong field.
 *
 * IT BOUNDS BOTH DIRECTIONS NOW. It was enforced only on the way IN, by `decideCheckpoint`
 * parsing a stored row — and the way OUT built a `ValidatedCheckpoint` as a bare object literal,
 * which satisfies the type by assertion and parses nothing. Measured at `e654b50ff`: a provider
 * returning a 1 MiB cursor had exactly 1 048 576 characters persisted, ten pages of which is
 * ~10 MiB of checkpoint per attempt — and the row would then be refused on the way back in,
 * making the source restart forever with no report saying why (SR-M-2).
 *
 * The page loop (`collectPages`) therefore parses the position it is about to store, and a cursor this schema
 * refuses is treated as an unusable cursor: the page lands, the position stored is `RESTART`, and
 * the attempt ends reporting the drift.
 */
export const MAX_CURSOR_CHARS = 2048

/**
 * WHERE THE NEXT ATTEMPT STARTS — and nothing else. One question, three answers, no two of which
 * share a representation.
 *
 * The shape this replaces was `{ cursor: string | null; page: number }`, where `cursor: null` had
 * to mean BOTH "this provider paginates by number, so resume at `page + 1`" AND "the inventory ran
 * out". A cursor API loading the second one read it as the first and started again from page one
 * (CR-M-6), and `nextCursor() === null` meaning "exhausted" contradicted the field's own doc
 * comment. Prose cannot resolve that; the type can, so the type does.
 *
 * `RESTART` deliberately merges "exhausted" with "the trail cannot be picked up again": for the
 * only question this type answers they are the same answer. WHY the trail ended is carried by the
 * outcome and the request reports, where the difference is actually actionable.
 */
export type ResumePosition =
  /**
   * The trail continues. The next attempt resumes at `page + 1` by handing `cursor` back to the
   * provider. A cursor only reaches this shape after the adapter has successfully BUILT a request
   * from it — see `api-json.collect-pages.ts`, where an unusable cursor becomes a `RESTART` instead of
   * being stored and replayed into the same rejection forever.
   *
   * A page-numbered provider is not a separate variant: its "cursor" is the page token it returns
   * (`String(page + 1)`, an `after=` value, whatever it uses), and `pageRequest` reads it from
   * `at.cursor`. A third `PAGE` variant was drafted and dropped — nothing in the spec seam can
   * produce it, since the only way to say "there is more" is to return a non-null cursor, and an
   * unreachable variant is a case every `switch` must handle and no test can reach.
   */
  | { kind: 'CURSOR'; page: number; cursor: string }
  /**
   * Discovery starts over from the beginning next time. Either the provider's inventory was
   * exhausted at `page`, or the trail cannot be resumed. Nothing is replayed.
   *
   * These two are ONE variant on purpose: for the only question this type answers — where does the
   * next attempt start — they have the same answer. WHY the trail ended is carried by the outcome
   * and the request reports, where the difference is actually actionable.
   */
  | { kind: 'RESTART'; page: number }

/**
 * Where an attempt got to, and under WHICH versions it got there. The three version fields are
 * the whole point: a checkpoint belongs to the config, adapter and policy that produced it
 * (`jobCollectionAttemptSchema` makes the same statement about `configVersion`), and resuming a
 * cursor minted under a different config would silently skip whatever the config change added.
 */
export interface ValidatedCheckpoint {
  configVersion: number
  policyVersion: number
  adapterVersion: string
  position: ResumePosition
  completedAt: Date
}

/**
 * THE SCHEMA THAT MAKES THE NAME TRUE.
 *
 * `ValidatedCheckpoint` used to be a bare interface whose name asserted a guarantee nothing
 * provided: the value came back from a store port typed `Promise<ValidatedCheckpoint | null>`, and
 * a row written by an older build, a hand-edited row, or a JSON round-trip satisfied the type by
 * assertion alone. Measured on the unparsed shape: `page: NaN` made the page cap vanish entirely
 * (`NaN > maxPages` is false) and the loop ran until the fake provider ran out — unbounded, not
 * merely large; `page: '7'` resumed at `'7' + 1 === '71'` and fetched nothing.
 *
 * So the boundary parses. `page` is bounded by the same PostgreSQL `integer` ceiling the store's
 * column has, because a checkpoint that cannot be persisted is not a checkpoint.
 */
/**
 * The CURSOR arm on its own, exported because the collection loop parses exactly this on the way
 * out — it knows it is storing a cursor position — and a parse through the whole union returns the
 * union, which would force the caller either to cast or to handle a `RESTART` branch no input can
 * reach. The union below is composed FROM this, so there is one declaration of the cursor bound
 * and no copy to drift.
 */
export const cursorPositionSchema: z.ZodType<Extract<ResumePosition, { kind: 'CURSOR' }>> =
  z.object({
    kind: z.literal('CURSOR'),
    page: z.number().int().positive().max(PG_INT_MAX),
    cursor: z.string().min(1).max(MAX_CURSOR_CHARS),
  })

export const restartPositionSchema: z.ZodType<Extract<ResumePosition, { kind: 'RESTART' }>> =
  z.object({
    kind: z.literal('RESTART'),
    page: z.number().int().positive().max(PG_INT_MAX),
  })

export const resumePositionSchema: z.ZodType<ResumePosition> = z.union([
  cursorPositionSchema,
  restartPositionSchema,
])

export const validatedCheckpointSchema: z.ZodType<ValidatedCheckpoint> = z.object({
  configVersion: z.number().int().positive().max(PG_INT_MAX),
  policyVersion: z.number().int().positive().max(PG_INT_MAX),
  adapterVersion: z.string().min(1),
  position: resumePositionSchema,
  completedAt: z.coerce.date(),
})

/**
 * A checkpoint that can actually be resumed from. The narrowing is in the TYPE rather than left to
 * the caller: `decideCheckpoint` turns a `RESTART` position into `FRESH`, so a `RESUME` always
 * carries a cursor, and the loop reads `position.cursor` without re-checking a condition the
 * decision already settled.
 */
export type ResumableCheckpoint = ValidatedCheckpoint & {
  position: Extract<ResumePosition, { kind: 'CURSOR' }>
}

export type CheckpointDecision =
  | { kind: 'FRESH' }
  | { kind: 'RESUME'; from: ResumableCheckpoint }
  | {
      kind: 'RESTART_WITH_OVERLAP'
      /** `null` when the stored value did not parse: there is no checkpoint to report. */
      discarded: ValidatedCheckpoint | null
      mismatch: CheckpointMismatch
    }

export type CheckpointMismatch =
  'CONFIG_VERSION' | 'POLICY_VERSION' | 'ADAPTER_VERSION' | 'UNPARSABLE'

/**
 * Decide what a stored checkpoint is worth. A mismatch on ANY of the three versions discards the
 * cursor and restarts bounded discovery; the caller widens its window by the spec's overlap, so
 * the restart re-reads the boundary rather than trusting that nothing moved across it (AC4).
 *
 * Takes `unknown`, not `ValidatedCheckpoint | null`: the parameter type WAS the bug. A value that
 * fails the schema is treated exactly like a version mismatch — restart with overlap — because
 * both mean the same thing operationally ("we cannot trust where we were, so re-read the
 * boundary") and because refusing the attempt outright would make one bad row a permanent outage.
 *
 * Versions are checked in declaration order so the reported mismatch is deterministic: a test that
 * asserts `'CONFIG_VERSION'` for a checkpoint whose config AND adapter both moved is asserting a
 * fact, not an object-key order.
 */
export function decideCheckpoint(
  stored: unknown,
  current: { configVersion: number; policyVersion: number; adapterVersion: string },
): CheckpointDecision {
  if (stored === null || stored === undefined) return { kind: 'FRESH' }

  const parsed = validatedCheckpointSchema.safeParse(stored)
  if (!parsed.success) {
    return { kind: 'RESTART_WITH_OVERLAP', discarded: null, mismatch: 'UNPARSABLE' }
  }
  const checkpoint = parsed.data

  const mismatch: Exclude<CheckpointMismatch, 'UNPARSABLE'> | null =
    checkpoint.configVersion !== current.configVersion
      ? 'CONFIG_VERSION'
      : checkpoint.policyVersion !== current.policyVersion
        ? 'POLICY_VERSION'
        : checkpoint.adapterVersion !== current.adapterVersion
          ? 'ADAPTER_VERSION'
          : null
  if (mismatch !== null) {
    return { kind: 'RESTART_WITH_OVERLAP', discarded: checkpoint, mismatch }
  }
  // An exhausted or unresumable trail is not a resume instruction, whatever its versions say: a
  // `RESTART` position means discovery begins again, which is the one thing the old
  // `cursor: null` shape could not say without also meaning "page one of a cursor API". This is
  // also what keeps a capped attempt from freezing a source: it advances until the inventory runs
  // out, stores `RESTART`, and the attempt after that reads page one again.
  const position = checkpoint.position
  if (position.kind === 'RESTART') return { kind: 'FRESH' }
  return { kind: 'RESUME', from: { ...checkpoint, position } }
}
