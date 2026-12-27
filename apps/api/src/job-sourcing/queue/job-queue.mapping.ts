import { Logger } from '@nestjs/common'
import {
  canonicalSkill,
  JOB_QUEUE_ROW_KEYWORDS_MAX,
  type JobQueueListItemDto,
  type JobQueueNoMatchReason,
  type JobQueueSalary,
  jobQueueSeniorsContinuationSchema,
  type JobQueueSkillOverlap,
  jobQueueSkillOverlapSchema,
  jobQueueSourcesContinuationSchema,
  type JobSourceType,
  MAX_STACK_KEYWORD_CHARS,
} from '@crm/shared'
import { z } from 'zod'
import { type JobQueueViewScope } from './queue-scope'

/** How the queue's rows become the card and list answers. No query and no scope decision is here. */

export type Row = Record<string, unknown>
export type SeniorsPage = z.infer<typeof jobQueueSeniorsContinuationSchema>
export type SourcesPage = z.infer<typeof jobQueueSourcesContinuationSchema>

export const iso = (v: unknown): string =>
  (v instanceof Date ? v : new Date(String(v))).toISOString()
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v))
export const clipped = (v: unknown, max: number): string | null =>
  v == null ? null : String(v).slice(0, max)

/** `numeric(12,2)` arrives as text from the driver. */
const amountOrNull = (v: unknown): number | null => (v == null ? null : Number(v))

/** `count(*)` arrives as text from the driver. */
export const count = (v: unknown): number => Number(v)

export function toListItem(r: Row): JobQueueListItemDto {
  return {
    opportunityId: String(r['id']),
    revision: Number(r['revision']),
    title: String(r['title']).slice(0, 500),
    companyName: clipped(r['employer_name'], 255),
    // Only this one reason is exposed: every other `field_revisions` reason is an internal
    // resolution detail, and the HR UI must not read "the sources disagreed" as "undisclosed".
    ...(r['employer_disclosure_reason'] === 'WITHHELD_AT_SOURCE'
      ? { employerDisclosure: 'WITHHELD_AT_SOURCE' as const }
      : {}),
    location: clipped(r['location'], 500),
    // A manual card (r5 Phase 6) is the only row without a source record.
    primarySource:
      r['source_record_id'] == null
        ? null
        : {
            sourceRecordId: String(r['source_record_id']),
            sourceType: r['source_type'] as JobSourceType,
            url: String(r['source_url']),
          },
    applicationUrl: r['application_url'] == null ? null : String(r['application_url']),
    alsoSeenOnCount: Math.max(count(r['source_total']) - 1, 0),
    availability: r['availability'] as JobQueueListItemDto['availability'],
    eligibility: r['eligibility'] as JobQueueListItemDto['eligibility'],
    seniority: r['seniority'] as JobQueueListItemDto['seniority'],
    matchedKeywords: rowKeywords(r['matched_evidence']),
    matchedSeniorCount: count(r['matched']),
    submittedSeniorCount: count(r['submitted']),
    stopListedSeniorCount: count(r['stop_listed']),
    openedByTeam: r['opened'] === true,
    hidden: r['hidden'] === true,
    publishedAt: isoOrNull(r['published_at']),
    firstSeenAt: iso(r['first_seen_at']),
    // Backlog 414: only the EXCLUDED answer is read here; the list row lacks the columns the later
    // `noMatchReason` branches read, and EXCLUDED is decided before any of them.
    ...(noMatchReason(r) === 'EXCLUDED' ? { excluded: true as const } : {}),
    // A salary without its currency is no salary (the CHECKs keep the four columns together).
    ...(r['salary_currency'] == null
      ? {}
      : {
          salary: {
            min: amountOrNull(r['salary_min']),
            max: amountOrNull(r['salary_max']),
            currency: String(r['salary_currency']),
            period: r['salary_period'] as JobQueueSalary['period'],
          },
        }),
  }
}

/** Malformed stored evidence is a writer/schema disagreement, not a request error: a log, not a 500. */
const evidenceLogger = new Logger('JobQueueEvidence')

/**
 * The keywords of a senior's own `TECH_MATCH` reason (`keyword:STRENGTH`). A match is approximate
 * unless it holds a CORE keyword: a TRIAGE row has none, an OPTIONAL-only one is a weak signal.
 */
export function matchFacts(evidence: unknown): { keywords: string[]; approximate: boolean } {
  // Senior roles PR 4: a role match is exact, and its keywords are the senior's overlapping SKILLS
  // only — `[]` with no resume, a malformed overlap or no overlapping skill (plan 4.5 / 5.4).
  // A matched role is NOT a keyword: `rowKeywords` feeds this into the list row's and the card's
  // `matchedKeywords`, where a role id would render as the vacancy's stack (CR-M-1 / SPEC-M-2).
  // The roles stay in `matchEvidence`, which is the senior evidence block CR-L-1 asked for.
  if (hasReason(evidence, 'ROLE_MATCH')) {
    const overlap = skillOverlapOf(evidence)
    // No cap of its own: `skillOverlapOf` parses, and `jobQueueSkillOverlapSchema` bounds `matched`
    // at 200 already, so an over-long overlap is malformed (`[]`) rather than quietly truncated.
    const matched = overlap?.kind === 'OVERLAP' ? overlap.matched : []
    return { keywords: [...matched], approximate: false }
  }
  const items = techMatchItems(evidence)
  return {
    // No `:STRENGTH` suffix: the whole string is the keyword.
    keywords: items
      .map((k) => (k.includes(':') ? k.slice(0, k.lastIndexOf(':')) : k))
      // `":CORE"` names no keyword: it would render as an empty chip.
      .filter((k) => k !== '')
      .slice(0, 200),
    approximate: !items.some((k) => k.endsWith(':CORE')),
  }
}

function hasReason(evidence: unknown, code: string): boolean {
  const reasons = (evidence as { reasons?: unknown } | null)?.reasons
  return Array.isArray(reasons) && reasons.some((r: { code?: unknown }) => r?.code === code)
}

/**
 * The senior's own overlap from a LEAD row's evidence; anything malformed is `null`.
 * With `opportunityId` a value that is PRESENT but does not parse is reported once (CR-L-2):
 * nothing else would notice a writer and this schema disagreeing. Only the event, the opportunity
 * and the failing paths are logged — never the stored evidence. A read that does not name the
 * opportunity stays quiet, so one malformed row is one line, not one per reader of it.
 */
export function skillOverlapOf(
  evidence: unknown,
  opportunityId?: string,
): JobQueueSkillOverlap | null {
  const raw = (evidence as { skillOverlap?: unknown } | null)?.skillOverlap
  if (raw === undefined || raw === null) return null
  const parsed = jobQueueSkillOverlapSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  if (opportunityId !== undefined)
    evidenceLogger.warn(
      `job-queue.skill-overlap-malformed opportunityId=${opportunityId} issues=${parsed.error.issues
        .map((i) => (i.path.length === 0 ? '(root)' : i.path.join('.')))
        .join(',')}`,
    )
  return null
}

const fitSchema = z.number().min(0).max(1)

/**
 * The senior's own Jev fit as a card percent, `round(100·fit)` (eval.3 LEAD evidence). Absent
 * (pre-eval.3 evidence, a manual card's NULL evidence) or `null` (ungraded) is `null`, never `0`.
 * A PRESENT value that does not parse is `null` and logged (event and opportunity only, never the value).
 */
export function relevancePercentOf(evidence: unknown, opportunityId: string): number | null {
  const raw = (evidence as { fit?: unknown } | null)?.fit
  if (raw === undefined || raw === null) return null
  const parsed = fitSchema.safeParse(raw)
  if (parsed.success) return Math.round(100 * parsed.data)
  evidenceLogger.warn(`job-queue.relevance-fit-malformed opportunityId=${opportunityId}`)
  return null
}

/** The raw `keyword:STRENGTH` items of a senior's own `TECH_MATCH` reasons. */
function techMatchItems(evidence: unknown): string[] {
  const reasons = (evidence as { reasons?: unknown } | null)?.reasons
  return Array.isArray(reasons)
    ? reasons
        .filter((r: { code?: unknown }) => r?.code === 'TECH_MATCH')
        .flatMap((r: { evidence?: unknown }) => (Array.isArray(r.evidence) ? r.evidence : []))
        .map(String)
    : []
}

const ROLE_ITEM = /^ROLE:(.+?)(:WIDENED)?$/

/**
 * The matched roles of a senior's own `ROLE_MATCH` reason (`ROLE:<ROLE>`, `ROLE:<ROLE>:WIDENED` —
 * `evaluate.ts` `projectScope`). An item in any other shape names no role, so it is left out.
 */
function roleItems(evidence: unknown): Array<{ role: string; widened: boolean }> {
  const reasons = (evidence as { reasons?: unknown } | null)?.reasons
  if (!Array.isArray(reasons)) return []
  return reasons
    .filter((r: { code?: unknown }) => r?.code === 'ROLE_MATCH')
    .flatMap((r: { evidence?: unknown }) => (Array.isArray(r.evidence) ? r.evidence : []))
    .map(String)
    .flatMap((item) => {
      const m = ROLE_ITEM.exec(item)
      return m === null
        ? []
        : [
            {
              role: (m[1] as string).slice(0, MAX_STACK_KEYWORD_CHARS),
              widened: m[2] !== undefined,
            },
          ]
    })
}

const EVIDENCE_ITEM = /^(.+):(CORE|OPTIONAL)$/

/**
 * «Чому збіг» (Task 7.3b, design §5.2): each matched keyword with its weight in the vacancy stack.
 * An item without a known strength says nothing about why it matched, so it is left out.
 */
export function matchEvidence(
  evidence: unknown,
): Array<{ keyword: string; strength: 'CORE' | 'OPTIONAL'; kind?: 'ROLE' }> {
  // Senior roles PR 4: a matched role is the reason the senior is here at all, so it comes first.
  // A widened match covers the vacancy's role through its family only — a weaker signal, OPTIONAL.
  // `kind: 'ROLE'` marks `keyword` as a `TechnicalRole` id, so the web renders it through the
  // `technical-role.*` catalog instead of verbatim (CR-M-1 / SPEC-M-2); a skill item omits it.
  const roles = roleItems(evidence).map((r) => ({
    keyword: r.role,
    strength: r.widened ? ('OPTIONAL' as const) : ('CORE' as const),
    kind: 'ROLE' as const,
  }))
  return [
    ...roles,
    ...techMatchItems(evidence).flatMap((item) => {
      const m = EVIDENCE_ITEM.exec(item)
      return m === null
        ? []
        : [
            {
              keyword: (m[1] as string).slice(0, MAX_STACK_KEYWORD_CHARS),
              strength: m[2] as 'CORE' | 'OPTIONAL',
            },
          ]
    }),
  ].slice(0, 200)
}

/**
 * Why a card has no matched senior (Task 7.3b, design §5.4–5.5, SPEC-H-1, CR2-M-1), first that
 * holds: a stop-list; the funnel excluded the vacancy at its current revision (EXCLUDED); an own
 * senior's live TRIAGE row (the stack could not be judged); a manual card (never evaluated, a
 * person placed it: nobody matching is a zero match); an unverified employer or no evaluation at
 * the current revision (TRIAGE); else an OPEN verdict with no own senior's LEAD, TRIAGE or
 * stop-list row (the own seniors' other EXCLUDED rows do exist): NO_MATCH.
 */
export function noMatchReason(r: Row): JobQueueNoMatchReason | null {
  if (count(r['matched']) > 0) return null
  if (count(r['stop_listed']) > 0) return 'STOP_LISTED'
  const current = r['evaluated_current'] === true
  if (current && r['evaluation_verdict'] === 'EXCLUDED') return 'EXCLUDED'
  if (count(r['triaged']) > 0) return 'TRIAGE'
  if (r['manual_team_id'] != null) return 'NO_MATCH'
  const open = current && r['evaluation_verdict'] === 'OPEN'
  return r['employer_verified'] === true && open ? 'NO_MATCH' : 'TRIAGE'
}

/** The union over the scope's LEAD seniors, never attributed. Sorted: the cap keeps a stable set. */
function rowKeywords(evidence: unknown): string[] {
  if (!Array.isArray(evidence)) return []
  const keywords = evidence.flatMap((e) =>
    matchFacts(e).keywords.map((k) => k.slice(0, MAX_STACK_KEYWORD_CHARS)),
  )
  // One keyword per skill: a role match says `Node.js` where a stack match says `nodejs`, and the
  // screen shows both as «Node.js». The code-unit sort first keeps the same one on every read.
  const bySkill = new Map<string, string>()
  for (const keyword of keywords.sort()) {
    const skill = canonicalSkill(keyword).toLowerCase()
    if (!bySkill.has(skill)) bySkill.set(skill, keyword)
  }
  // Case-insensitive, so `aws` is not dropped after every capitalised keyword at the cap (UX-LOW-1).
  return [...bySkill.values()]
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
    .slice(0, JOB_QUEUE_ROW_KEYWORDS_MAX)
}

/**
 * The card's `submission`, from the SQL that never selects a foreign row's columns (`seniorRows`):
 * own row in full; another team's LIVE submission of this shared senior is the bare marker (owner A3
 * option (a)); a cancelled foreign one is indistinguishable from none.
 */
export function toSubmission(r: Row): SeniorsPage['items'][number]['submission'] {
  if (r['submission_id'] != null) {
    return {
      id: String(r['submission_id']),
      opportunityId: String(r['opportunity_id']),
      seniorId: String(r['senior_id']),
      state: r['submission_state'] as 'TAKEN' | 'RELEASED',
      submittedAt: iso(r['taken_at']),
      cancelledAt: isoOrNull(r['released_at']),
      version: Number(r['submission_version']),
      submittedByName: clipped(r['submitted_by_name'], 255),
    }
  }
  return r['submitted_elsewhere'] === true ? { submittedElsewhere: true } : null
}

/** «Вільно з {d}» / «Зайнято» (§5.2); no row is `null`. The CHECK pairs FREE with its day. */
export function toAvailability(r: Row): SeniorsPage['items'][number]['availability'] {
  if (r['availability_status'] === 'BUSY') return { status: 'BUSY' }
  if (r['availability_status'] === 'FREE' && typeof r['available_from'] === 'string')
    return { status: 'FREE', availableFrom: r['available_from'] }
  return null
}

/** The ADMIN team heading is read for the STUDIO scope only; a TEAM scope never carries the key. */
export const toSenior =
  (scope: JobQueueViewScope, opportunityId: string) =>
  (r: Row): SeniorsPage['items'][number] => {
    const facts = matchFacts(r['evidence'])
    return {
      seniorId: String(r['senior_id']),
      displayName: String(r['display_name']).slice(0, 255),
      availability: toAvailability(r),
      // a match row's evidence is NOT NULL: NULL is a manual card's TAKEN-only senior, no match at all
      matchApproximate: r['evidence'] !== null && facts.approximate,
      matchedKeywords: facts.keywords,
      matchEvidence: matchEvidence(r['evidence']),
      skillOverlap: skillOverlapOf(r['evidence'], opportunityId),
      relevancePercent: relevancePercentOf(r['evidence'], opportunityId),
      submission: toSubmission(r),
      ...(scope.kind === 'STUDIO'
        ? {
            team:
              r['team_id'] == null
                ? null
                : { teamId: String(r['team_id']), teamName: String(r['team_name']).slice(0, 255) },
          }
        : {}),
    }
  }

export const toSource = (r: Row): SourcesPage['items'][number] => ({
  sourceRecordId: String(r['source_record_id']),
  sourceType: r['source_type'] as SourcesPage['items'][number]['sourceType'],
  url: String(r['source_url']),
  linkedAt: iso(r['linked_at']),
})
