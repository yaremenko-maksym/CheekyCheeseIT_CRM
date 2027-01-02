/** Reads and ranks one senior's suggestion queue. `JobSourcingService` authorizes the caller first. */

import { and, desc, eq, inArray } from 'drizzle-orm'
import {
  type JobExclusionDto,
  type JobSuggestionDto,
  type JobSuggestionListDto,
  stackMatchScore,
} from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { type JobPosting, jobPostings, jobSuggestions, users } from '../database/schema'
import { findMatchingExclusion } from './filtering'

/** Page size for a senior's queue — the modal shows one at a time. */
export const SUGGESTIONS_PAGE_SIZE = 20

/**
 * How many of the freshest suggestions are RANKED on one request.
 *
 * Security review MED-3. Scoring reads the whole description, and the queue is
 * unbounded: the feed adds ~25 postings a day and retention keeps them 90 days,
 * so a senior who never triages accumulates a couple of thousand NEW rows.
 *
 * MEASURED end to end against a real Postgres, 2250 NEW suggestions × 20 KB of
 * description, median of five runs on the same data and the same machine —
 * before and after are the SAME code path with only this window changed:
 *
 *     ranking every visible row (the previous behaviour)   3217 ms
 *     ranking the freshest 200 (this window)                306 ms
 *
 * Three seconds is not a slow endpoint — it is the single-threaded event loop
 * blocked for three seconds, i.e. the whole API unavailable to every other
 * request, because one senior opened a modal.
 *
 * The window bounds the WORK, not the queue: `total` stays exact (it is computed
 * from a cheap projection that never touches `description_md`), the page cap
 * already limited what is displayed, and the senior works down the queue as
 * before. The trade-off is honest and bounded: a vacancy older than the freshest
 * 200 visible ones is not ranked on this request, so a superb match from two
 * months ago waits its turn instead of jumping the queue.
 *
 * The exact fix — canonical match tokens computed ONCE at ingest and stored on
 * the posting — is the right long-term answer and is noted in the PR as
 * follow-up; it needs a column, a backfill and prod DDL, which is more than this
 * change should carry.
 */
export const SUGGESTION_RANKING_WINDOW = 200

type SuggestionRow = {
  id: string
  seniorId: string
  status: 'NEW' | 'APPLIED' | 'REJECTED'
  statusChangedAt: Date | null
  createdAt: Date
  statusChangedByName: string | null
  posting: JobPosting
}

export function mapSuggestion(
  row: SuggestionRow,
  match: { score: number | null; matched: string[] } = { score: null, matched: [] },
): JobSuggestionDto {
  return {
    id: row.id,
    seniorId: row.seniorId,
    status: row.status,
    statusChangedAt: row.statusChangedAt?.toISOString() ?? null,
    statusChangedByName: row.statusChangedByName,
    createdAt: row.createdAt.toISOString(),
    matchScore: match.score,
    matchedKeywords: match.matched,
    posting: {
      id: row.posting.id,
      sourceType: row.posting.sourceType,
      externalId: row.posting.externalId,
      url: row.posting.url,
      title: row.posting.title,
      companyName: row.posting.companyName,
      location: row.posting.location,
      descriptionMd: row.posting.descriptionMd,
      publishedAt: row.posting.publishedAt?.toISOString() ?? null,
      collectedAt: row.posting.collectedAt.toISOString(),
    },
  }
}

/**
 * One senior's NEW queue, ranked and split at the threshold; `JobSourcingService.listSuggestions`
 * states the rules and has already authorized the caller.
 */
export async function readRankedQueue(
  db: DatabaseService,
  seniorId: string,
  exclusions: JobExclusionDto[],
  stackKeywords: string[],
  threshold: number,
): Promise<JobSuggestionListDto> {
  // PASS 1 — the cheap projection (MED-3).
  //
  // Everything the EXCLUSION rules and the honest `total` need, and nothing
  // else. `description_md` is deliberately absent: it is the big column (up to
  // ~20 KB a row) and pulling it for a couple of thousand rows to then discard
  // all but twenty is both the transfer cost and the scoring cost this pass
  // exists to avoid.
  const candidates = await db.db
    .select({
      id: jobSuggestions.id,
      companyName: jobPostings.companyName,
      title: jobPostings.title,
      url: jobPostings.url,
      sourceType: jobPostings.sourceType,
    })
    .from(jobSuggestions)
    .innerJoin(jobPostings, eq(jobSuggestions.postingId, jobPostings.id))
    .where(and(eq(jobSuggestions.seniorId, seniorId), eq(jobSuggestions.status, 'NEW')))
    // Freshness order is still the base ordering — it decides ties within the
    // same score, and it is the WHOLE ordering when there is no stack.
    .orderBy(desc(jobPostings.publishedAt), desc(jobPostings.collectedAt))

  const visible = candidates.filter((row) => findMatchingExclusion(row, exclusions) === null)
  // Exact, because pass 1 saw every row.
  const total = visible.length

  // Stryker disable next-line ConditionalExpression,BlockStatement: loadSuggestionRows([]) sends no query, so without this return the answer and the queries are the same; the `true` mutant is silenced too, but the readRankedQueue tests catch it
  if (visible.length === 0) {
    return { items: [], lowMatch: [], lowMatchCount: 0, total, threshold, stackKeywords }
  }

  // PASS 2 — full rows, for the bounded set we might actually show.
  // Unranked queues need only one page; ranked queues need the window.
  const wanted = stackKeywords.length === 0 ? SUGGESTIONS_PAGE_SIZE : SUGGESTION_RANKING_WINDOW
  const rows = await loadSuggestionRows(
    db,
    seniorId,
    visible.slice(0, wanted).map((r) => r.id),
  )

  if (stackKeywords.length === 0) {
    return {
      items: rows.slice(0, SUGGESTIONS_PAGE_SIZE).map((row) => mapSuggestion(row)),
      lowMatch: [],
      lowMatchCount: 0,
      total,
      threshold,
      stackKeywords: [],
    }
  }

  const scored = rows.map((row) => {
    const match = stackMatchScore(
      { title: row.posting.title, body: row.posting.descriptionMd },
      stackKeywords,
    )
    return { row, score: match.score, matched: match.matched }
  })

  // Sort by score, keeping the freshness order inside a score band. `sort` is
  // stable in every engine we run on (ES2019+), so the ORDER BY above survives
  // as the tiebreak instead of being re-derived here.
  const ranked = [...scored].sort((a, b) => b.score - a.score)

  const above = ranked.filter((entry) => entry.score >= threshold)
  const below = ranked.filter((entry) => entry.score < threshold)

  const toDto = (entry: (typeof ranked)[number]) =>
    mapSuggestion(entry.row, { score: entry.score, matched: entry.matched })

  return {
    items: above.slice(0, SUGGESTIONS_PAGE_SIZE).map(toDto),
    lowMatch: below.slice(0, SUGGESTIONS_PAGE_SIZE).map(toDto),
    // The COUNT is the full number of DEMOTED suggestions, not the page — the
    // counter must not under-report what the threshold collapsed just because
    // the array is capped. Suggestions beyond the ranking window are not
    // counted here because they were not judged at all; they remain in `total`,
    // which the dialog shows as "Remaining: N", so nothing disappears silently.
    lowMatchCount: below.length,
    total,
    threshold,
    stackKeywords,
  }
}

/**
 * Full suggestion rows (description included) for an explicit id list. Scoped by itself to the
 * senior's NEW suggestions (backlog #40), so the query does not rest on the caller's filtering; a
 * suggestion answered between the two passes drops out here instead of flashing once.
 */
export async function loadSuggestionRows(
  db: DatabaseService,
  seniorId: string,
  ids: string[],
): Promise<SuggestionRow[]> {
  if (ids.length === 0) return []
  const rows = await db.db
    .select({
      id: jobSuggestions.id,
      seniorId: jobSuggestions.seniorId,
      status: jobSuggestions.status,
      statusChangedAt: jobSuggestions.statusChangedAt,
      createdAt: jobSuggestions.createdAt,
      statusChangedByName: users.displayName,
      posting: jobPostings,
    })
    .from(jobSuggestions)
    .innerJoin(jobPostings, eq(jobSuggestions.postingId, jobPostings.id))
    .leftJoin(users, eq(jobSuggestions.statusChangedBy, users.id))
    .where(
      and(
        inArray(jobSuggestions.id, ids),
        eq(jobSuggestions.seniorId, seniorId),
        eq(jobSuggestions.status, 'NEW'),
      ),
    )
    .orderBy(desc(jobPostings.publishedAt), desc(jobPostings.collectedAt))
  return rows
}
