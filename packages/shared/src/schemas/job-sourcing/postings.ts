import { z } from 'zod'
// The keyword caps are OWNED by the matcher (which is what builds a canonical
// keyword) and imported here rather than restated. Security review HIGH-1: the
// two numbers had drifted apart — the resume layer allowed 200 characters per
// skill while this contract allowed 100 — and the gap surfaced as a 400 on
// GET /suggestions for the first senior with a filled-in resume.
import { MAX_STACK_KEYWORD_CHARS, MAX_STACK_KEYWORDS } from '../../utils/stack-keywords'
import {
  jobExclusionKindSchema,
  jobExclusionOriginSchema,
  jobExclusionScopeSchema,
  jobSourceTypeSchema,
  jobSuggestionStatusSchema,
} from './enums'
import { DESCRIPTION_MD_MAX, externalHttpsUrlSchema } from './fields'

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

export const jobPostingSchema = z.object({
  id: z.string().uuid(),
  sourceType: jobSourceTypeSchema,
  /** Stable per-source identity — the canonical (query-stripped) posting URL. */
  externalId: z.string().max(2048),
  url: externalHttpsUrlSchema,
  title: z.string().max(500),
  companyName: z.string().max(255),
  /** Cities / "remote" as advertised by the source. */
  location: z.string().max(500).nullable(),
  /** Markdown WITHOUT raw HTML — see the module header. */
  // SECURITY: UNTRUSTED 3rd-party markdown. Bound caps DoS; must be sanitized (no raw HTML) on render in HR UI — future ingest phase.
  descriptionMd: z.string().max(DESCRIPTION_MD_MAX),
  publishedAt: z.string().datetime().nullable(),
  collectedAt: z.string().datetime(),
})

// ---------------------------------------------------------------------------
// Suggestion (posting × senior)
// ---------------------------------------------------------------------------

export const jobSuggestionSchema = z.object({
  id: z.string().uuid(),
  seniorId: z.string().uuid(),
  status: jobSuggestionStatusSchema,
  statusChangedAt: z.string().datetime().nullable(),
  statusChangedByName: z.string().nullable(),
  createdAt: z.string().datetime(),
  posting: jobPostingSchema,

  // --- stack match (task-vacancy-matching §2/§3) ----------------------------
  /**
   * Share of the senior's stack this posting mentions, `0..1`.
   *
   * `null` means NOT RANKED — the senior has no stack on file, so the queue
   * falls back to pure freshness. Deliberately distinct from `0` ("we compared
   * and it matches nothing"): the UI must be able to say "ранжирование
   * выключено, заполните резюме" instead of implying every vacancy is a bad fit.
   */
  matchScore: z.number().min(0).max(1).nullable(),
  /**
   * Canonical stack keywords the posting actually mentions — the WHY behind the
   * score. Shown as chips so a hidden vacancy is auditable rather than a mystery.
   */
  matchedKeywords: z.array(z.string().max(MAX_STACK_KEYWORD_CHARS)).max(MAX_STACK_KEYWORDS),
})

export const jobSuggestionListSchema = z.object({
  /** Above-threshold suggestions, best match first, then newest first. */
  items: z.array(jobSuggestionSchema),
  /**
   * Below-threshold suggestions. Carried in the SAME payload on purpose:
   * "скрытая вакансия — это нерассмотренная вакансия", so the UI collapses them
   * behind a counter it can expand instantly, and nothing is quietly dropped.
   */
  lowMatch: z.array(jobSuggestionSchema),
  /**
   * How many suggestions fell below the threshold. Its own field rather than
   * `lowMatch.length` because the array is page-capped and the COUNT is the
   * honest number the counter has to show.
   */
  lowMatchCount: z.number().int().nonnegative(),
  /** How many NEW suggestions are left for this senior after filtering. */
  total: z.number().int().nonnegative(),
  /** The threshold actually applied, echoed so the UI can explain the split. */
  threshold: z.number().min(0).max(1),
  /**
   * The senior's effective stack (canonical form). EMPTY means unranked — see
   * `matchScore`. Echoed so the UI can name what it matched on.
   */
  stackKeywords: z.array(z.string().max(MAX_STACK_KEYWORD_CHARS)).max(MAX_STACK_KEYWORDS),
})

/**
 * Status transitions a client may request. `NEW` is deliberately absent: it is
 * the collector's starting state, and letting a client roll a decision back to
 * NEW would re-surface a posting the senior already rejected (AC4).
 */
export const updateJobSuggestionStatusSchema = z.object({
  status: z.enum(['APPLIED', 'REJECTED']),
})

/**
 * SFS U10 (ADR 6a, step 2 "Want"): the result of HR/SENIOR/ADMIN opening an opportunity. Opening
 * enqueues one `DETAIL_FETCH` per backing ON_DEMAND record whose detail is still missing — a
 * database write only, never an external call, de-duplicated by the dirty-work unique key (fetch
 * once). `detailEnqueued` counts the rows this call inserted; `detailPending` is whether the
 * opportunity still awaits any detail (so the view shows the degrade state until the pass runs).
 */
export const openJobOpportunityResultSchema = z.object({
  opportunityId: z.string().uuid(),
  detailEnqueued: z.number().int().nonnegative(),
  detailPending: z.boolean(),
})

// ---------------------------------------------------------------------------
// Exclusion filters
// ---------------------------------------------------------------------------

export const jobExclusionSchema = z.object({
  /** `null` for PROJECT-derived entries — they have no row to address. */
  id: z.string().uuid().nullable(),
  scope: jobExclusionScopeSchema,
  seniorId: z.string().uuid().nullable(),
  kind: jobExclusionKindSchema,
  value: z.string().max(200),
  /** Canonical form (`normalizeCompanyName`) — what matching actually uses. */
  normalizedValue: z.string().max(200),
  origin: jobExclusionOriginSchema,
  /** Human-readable provenance for derived entries, e.g. a project name. */
  sourceLabel: z.string().max(255).nullable(),
  createdAt: z.string().datetime().nullable(),
})

export const jobExclusionListSchema = z.object({
  items: z.array(jobExclusionSchema),
})

export const createJobExclusionSchema = z.object({
  scope: jobExclusionScopeSchema,
  /** Required for `SENIOR` scope, ignored for `GLOBAL` (validated server-side). */
  seniorId: z.string().uuid().nullable().optional(),
  kind: jobExclusionKindSchema,
  value: z.string().trim().min(2).max(200),
})

// ---------------------------------------------------------------------------
// Collection run (cron + ADMIN-triggered)
// ---------------------------------------------------------------------------

export const jobCollectionResultSchema = z.object({
  sourceType: jobSourceTypeSchema,
  /** Entries the feed returned. */
  fetched: z.number().int().nonnegative(),
  /** Postings inserted (new fingerprints). */
  created: z.number().int().nonnegative(),
  /** Entries whose fingerprint was already known — the dedupe path (AC1). */
  duplicates: z.number().int().nonnegative(),
  /** Entries dropped because they could not be parsed into a posting. */
  invalid: z.number().int().nonnegative(),
  /** Postings folded into an existing cross-source twin (`also_seen_on`). */
  merged: z.number().int().nonnegative().default(0),
  /** Postings dropped by the relevance funnel (remote / seniority / stack / exclusions). */
  filtered: z.number().int().nonnegative().default(0),
  /** NEW suggestion rows created across all eligible seniors. */
  suggestionsCreated: z.number().int().nonnegative(),
})

/**
 * One source that could not be collected. Reported ALONGSIDE the successful
 * results rather than only logged: `POST /job-sourcing/collect` used to answer
 * `200 []` when a source was broken, which is byte-for-byte what a quiet day
 * looks like — the admin who pressed the button had no way to tell "nothing new
 * today" from "the feed changed shape and we have been blind for a week".
 */
export const jobCollectionFailureSchema = z.object({
  sourceType: jobSourceTypeSchema,
  message: z.string().max(1000),
  /**
   * True when the source refused because its request budget is spent, rather
   * than because the feed broke. A budget stop is a NORMAL, expected state that
   * resolves itself when the window rolls over; a broken feed is not. The UI
   * must not dress the first up as an incident, nor the second down as routine.
   */
  budgetExhausted: z.boolean(),
})
