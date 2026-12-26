import { createHash } from 'node:crypto'
import {
  type JobExclusionDto,
  type JobQueueSkillOverlap,
  type JobSeniorityLevel,
  type JobSourceType,
  type SeniorSelectableRole,
  type SkillOverlap,
  type TechnicalRole,
  mergeSkills,
} from '@crm/shared'
import { type SQL, sql } from 'drizzle-orm'
import { type SeniorProjectRow, deriveProjectExclusions, manualExclusionDto } from '../filtering'
import { DETAIL_FETCH } from '../ownership/dirty-work.store'
import {
  type Availability,
  type CanonicalRevision,
  EVALUATE_RULE_VERSION,
  type Evaluated,
  type Excluded,
} from '../funnel/evaluate'
import { RULE_VERSION } from '../funnel/layer1'
import type { Layer1Input } from '../funnel/layer1'
import type { SeniorTechProfile } from '../funnel/tech-match'
import type { ObservedDate } from '../normalize/date-policy'
import type { SqlExecutor } from '../scheduling/host-state'
import type { OpportunityRoles, RoleStatus } from '../store/opportunity-roles'

/**
 * The recompute worker's database side (r5 Task 4.6 S4a): what `evaluate` needs, read from the
 * canonical store and the roster, and how its verdict is installed as `job_opportunity_matches`.
 * The orchestration (claim, failure classes, fencing, yield) is in `recompute-worker.ts`.
 *
 * NO DATE WINDOW. An opportunity is loaded by id whatever its age or claim state: active and
 * claimed opportunities are recomputed regardless of when they were first seen (plan Task 4.6).
 */

/** Matches carry the rule versions of both stages, so a layer-1 rule change also stales a row. */
export const MATCH_RULE_VERSION = `${EVALUATE_RULE_VERSION}+${RULE_VERSION}`

type Row = Record<string, unknown>

/**
 * A per-record failure the data itself causes: retrying cannot help. Defined here (the worker
 * re-exports it) so the install step can raise it without an import cycle.
 */
export class RecomputePoisonError extends Error {
  constructor(readonly code: string) {
    super(`recompute refused the record: ${code}`)
    this.name = 'RecomputePoisonError'
  }
}

/** A senior's input versions, as stored on each of their match rows. */
export interface SeniorVersions {
  readonly profile: string
  readonly exclusion: string
}

/**
 * The roster `evaluate` matches against, read inside the install transaction after the
 * opportunity lock (SR-M-1). `versions` is computed once per load, not per match row (CR-M-3).
 */
export interface RosterInputs {
  readonly rosterSeniorIds: readonly string[]
  readonly profiles: readonly SeniorTechProfile[]
  readonly exclusions: readonly JobExclusionDto[]
  readonly versions: ReadonlyMap<string, SeniorVersions>
}

/** One opportunity at its current revision, shaped for `evaluate`. */
/** SFS U10 (ADR 6a): a backing ON_DEMAND record awaiting its detail — the enqueue target. */
export interface OnDemandMissing {
  readonly recordId: string
  /** The record's current `observation_seq`: the DETAIL_FETCH row's `target_version`. */
  readonly version: number
}

export interface LoadedOpportunity {
  readonly revision: number
  readonly canonical: CanonicalRevision
  /** Teams holding an unrevoked, unexpired triage grant for this opportunity. */
  readonly teamTriageGrants: readonly string[]
  /**
   * SFS U10: the description is absent because a backing ON_DEMAND record's detail is still expected
   * (not yet fetched, not FAILED). `evaluate` reads this so such a posting is never EXCLUDED on stack
   * grounds (AC7). False when no source is ON_DEMAND (`onDemandTypes` empty, the pre-U10 default).
   */
  readonly detailPending: boolean
  /** The backing ON_DEMAND records lacking a description and not FAILED: the DETAIL_FETCH targets. */
  readonly onDemandMissing: readonly OnDemandMissing[]
  /**
   * SFS U10 (ADR 6a step 4, #6 / AC4-TTL): backing ON_DEMAND records whose detail IS present but was
   * stored over `DETAIL_STALE_DAYS` ago — the staleness re-fetch targets. These do NOT make the
   * opportunity `detailPending` (it has a description and is evaluable; marking it pending would lift
   * it off stack exclusion for no reason). They are enqueued at the current `observation_seq`, which
   * the detail-write advanced past the original fetch's version, so the re-enqueue is NEW, not an
   * idempotency no-op. Empty when no source is ON_DEMAND.
   */
  readonly onDemandStale: readonly OnDemandMissing[]
  /**
   * The stored technical roles (senior roles PR 4). A NULL `role_status` (not yet backfilled) reads
   * as `PENDING`, so it fails closed; the recompute worker backfills before it loads.
   */
  readonly roles: OpportunityRoles
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

/**
 * A senior's canonical resume skills: `content.skills` plus every `facts.experience[].technologies`,
 * canonicalised, deduplicated and sorted. Parsed defensively (a non-array is empty); an empty
 * result is `null`, "no resume", so it never reads as "0 of n".
 */
export function resumeSkills(skills: unknown, experience: unknown): string[] | null {
  const technologies = Array.isArray(experience)
    ? experience.map((e) => strings((e as Row | null)?.['technologies']))
    : []
  // `mergeSkills` canonicalises and deduplicates (synonym spellings collapse to one name).
  const merged = mergeSkills(strings(skills), technologies).sort()
  return merged.length === 0 ? null : merged
}

/**
 * Seniors who can be matched: role SENIOR, not archived, an active member of a team (the legacy
 * `findEligibleSeniorIds` rule), with their technical roles, resume skills and teams; and every
 * exclusion that applies to any of them: studio-wide rows, their own rows, and the ones derived
 * from their projects. `senior_resumes.user_id` is UNIQUE, so the join adds at most one row per
 * senior, and `r.id` (its primary key) lets the grouped query read `r.content` / `r.facts`.
 */
export async function loadRoster(db: SqlExecutor): Promise<RosterInputs> {
  const { rows } = await db.execute(
    sql`SELECT u.id, u.technical_roles, array_agg(DISTINCT tm.team_id::text) AS team_ids,
               r.content -> 'skills' AS skills, r.facts -> 'experience' AS experience
          FROM users u JOIN team_members tm ON tm.user_id = u.id AND tm.left_at IS NULL
          LEFT JOIN senior_resumes r ON r.user_id = u.id
         WHERE u.role = 'SENIOR' AND u.archived_at IS NULL
         GROUP BY u.id, r.id ORDER BY u.id`,
  )
  const profiles: SeniorTechProfile[] = rows.map((r) => ({
    seniorId: String(r['id']),
    teamIds: strings(r['team_ids']).sort(),
    roles: strings(r['technical_roles']).sort() as SeniorSelectableRole[],
    skills: resumeSkills(r['skills'], r['experience']),
  }))
  const ids = profiles.map((p) => p.seniorId)
  // No early return on an empty roster (SR-M-2): studio-wide exclusions apply to the opportunity
  // itself, so its verdict must still see them when there is nobody to match.
  const roster = sql`(SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`
  const { rows: manual } = await db.execute(
    sql`SELECT ${MANUAL_EXCLUSION_COLUMNS} FROM job_exclusion_filters
         WHERE senior_id IS NULL OR senior_id IN ${roster} ORDER BY id`,
  )
  const { rows: owned } = await db.execute(
    sql`SELECT ${EXCLUSION_PROJECT_COLUMNS} FROM projects
         WHERE senior_id IN ${roster} ORDER BY id`,
  )
  const exclusions = toExclusions(manual, owned)
  return {
    rosterSeniorIds: ids,
    profiles,
    exclusions,
    versions: rosterVersions(profiles, exclusions),
  }
}

/**
 * One senior's own exclusions, without reading the roster: manual rows and the ones derived from
 * their projects, through the mapping `loadRoster` uses. Studio-wide rows are not included.
 */
export async function loadSeniorExclusions(
  db: SqlExecutor,
  seniorId: string,
): Promise<JobExclusionDto[]> {
  const { rows: manual } = await db.execute(
    sql`SELECT ${MANUAL_EXCLUSION_COLUMNS} FROM job_exclusion_filters
         WHERE senior_id = ${seniorId}::uuid`,
  )
  const { rows: owned } = await db.execute(
    sql`SELECT ${EXCLUSION_PROJECT_COLUMNS} FROM projects WHERE senior_id = ${seniorId}::uuid`,
  )
  return toExclusions(manual, owned)
}

/**
 * `loadSeniorExclusions` for a set of seniors in two queries (never a per-senior loop); each entry
 * carries its `seniorId`. Studio-wide rows are not included.
 */
export async function loadSeniorsExclusions(
  db: SqlExecutor,
  seniorIds: readonly string[],
): Promise<JobExclusionDto[]> {
  const ids = sql`(SELECT jsonb_array_elements_text(${JSON.stringify(seniorIds)}::jsonb)::uuid)`
  const { rows: manual } = await db.execute(
    sql`SELECT ${MANUAL_EXCLUSION_COLUMNS} FROM job_exclusion_filters
         WHERE senior_id IN ${ids} ORDER BY id`,
  )
  const { rows: owned } = await db.execute(
    sql`SELECT ${EXCLUSION_PROJECT_COLUMNS} FROM projects WHERE senior_id IN ${ids} ORDER BY id`,
  )
  return toExclusions(manual, owned)
}

const MANUAL_EXCLUSION_COLUMNS = sql.raw('id, senior_id, kind, value, normalized_value, created_at')
const EXCLUSION_PROJECT_COLUMNS = sql.raw('senior_id, name, company_name, archived_at')

function toExclusions(manual: readonly Row[], owned: readonly Row[]): JobExclusionDto[] {
  // One pass over the projects, grouped by senior: O(seniors + projects), not their product.
  const projectsOf = new Map<string, SeniorProjectRow[]>()
  for (const p of owned) {
    const seniorId = String(p['senior_id'])
    const row: SeniorProjectRow = {
      name: String(p['name']),
      companyName: String(p['company_name']),
      // Stryker disable next-line all: carried for the row type only; `deriveProjectExclusions` never reads it (archived projects still exclude).
      archivedAt: p['archived_at'] == null ? null : instant(p['archived_at']),
    }
    const list = projectsOf.get(seniorId)
    if (list === undefined) projectsOf.set(seniorId, [row])
    else list.push(row)
  }
  // Only seniors with projects derive anything; the query already limits them to the roster.
  const derived = [...projectsOf].flatMap(([id, rows]) => deriveProjectExclusions(id, rows))
  const stored = manual.map((r) =>
    manualExclusionDto({
      id: String(r['id']),
      seniorId: r['senior_id'] == null ? null : String(r['senior_id']),
      kind: r['kind'] as JobExclusionDto['kind'],
      value: String(r['value']),
      normalizedValue: String(r['normalized_value']),
      createdAt: instant(r['created_at']),
    }),
  )
  return [...stored, ...derived]
}

/** A timestamp as the driver returns it (a `Date`, or text when its parser is overridden). */
const instant = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)))

/** JSON dates back to `ObservedDate`: an OK date gets its instant back as a `Date`. */
function reviveDates(v: unknown): ObservedDate[] {
  if (!Array.isArray(v)) return []
  return v.map((d: Row) =>
    d['status'] === 'OK'
      ? ({ ...d, value: new Date(String(d['value'])) } as ObservedDate)
      : ({ ...d, value: null } as ObservedDate),
  )
}

/**
 * The representative revision: the one the canonical title was taken from, else the latest
 * revision of the lowest-id active member. It supplies what the canonical row does not keep
 * (remote, employment type, seniority hint, dates, evidence, source type).
 */
const REPRESENTATIVE = sql`
  SELECT v.normalized, v.evidence, r.source_type, r.source_url
    FROM (SELECT 0 AS prio, CASE WHEN jsonb_typeof(o.field_revisions->'title') = 'string'
                                 THEN (o.field_revisions->>'title')::uuid END AS revision_id,
                 NULL::uuid AS record_id
          UNION ALL
          SELECT 1, r2.latest_revision_id, r2.id
            FROM job_opportunity_sources s JOIN job_source_records r2 ON r2.id = s.source_record_id
           WHERE s.opportunity_id = o.id AND s.unlinked_at IS NULL) c
    JOIN job_source_record_revisions v ON v.id = c.revision_id
    JOIN job_source_records r ON r.id = v.source_record_id
   ORDER BY c.prio, c.record_id
   LIMIT 1`

/**
 * Backlog 350 (licensed edit from the queue leaf: the grant branch and the sweep share it): the
 * representative revision carries an `EXPIRY` date with status `OK` that is not after now, the same
 * dates and rule `classifyFreshness` rejects on. Correlates with an outer `o` (`job_opportunities`)
 * and binds no parameter. shortcut: a value that is not a `toISOString` instant is ignored, never
 * cast; widen the pattern if another writer appears.
 */
export const REPRESENTATIVE_EXPIRY_PASSED = sql`EXISTS (
  SELECT 1 FROM (${REPRESENTATIVE}) rep,
         jsonb_array_elements(CASE WHEN jsonb_typeof(rep.normalized->'dates') = 'array'
                                   THEN rep.normalized->'dates' ELSE '[]'::jsonb END) d
   WHERE d->>'semantics' = 'EXPIRY' AND d->>'status' = 'OK'
     AND CASE WHEN d->>'value' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
              THEN (d->>'value')::timestamptz <= clock_timestamp() ELSE false END)`

/**
 * U10 (ADR 6a): the backing ON_DEMAND records whose current revision has no description and whose
 * current-version DETAIL_FETCH row has NOT settled — the enqueue targets, and the reason the
 * opportunity is `detailPending`. A row at the current version is settled once it is DONE, DEFERRED
 * or FAILED (CR-M-3 / SPEC-M-3): a successful fetch that carried a description writes a new revision
 * (so `description_sha256 IS NULL` is already false), but a 404 GONE or an empty-description detail
 * leaves no description, yet must STOP being detail-pending — otherwise the opportunity would be
 * perpetually lifted off stack exclusion and never resolved. A PENDING/CLAIMED row (fetch not yet
 * settled) still counts. Empty expression when no type is ON_DEMAND (the pre-U10 default), so the
 * query costs nothing until a source is flipped.
 */
export function onDemandMissingExpr(onDemandTypes: readonly JobSourceType[]): SQL {
  if (onDemandTypes.length === 0) return sql`'[]'::jsonb`
  const types = sql.join(
    onDemandTypes.map((t) => sql`${t}::job_source_type`),
    sql`, `,
  )
  return sql`COALESCE((
    SELECT jsonb_agg(jsonb_build_object('recordId', r.id, 'version', h.observation_seq) ORDER BY r.id)
      FROM job_opportunity_sources s
      JOIN job_source_records r ON r.id = s.source_record_id
      JOIN job_source_record_heads h ON h.source_record_id = r.id
      JOIN job_source_record_revisions v ON v.id = h.latest_revision_id
     WHERE s.opportunity_id = o.id AND s.unlinked_at IS NULL
       AND r.source_type IN (${types})
       AND v.description_sha256 IS NULL
       AND NOT EXISTS (SELECT 1 FROM job_dirty_work d
                        WHERE d.entity_kind = 'SOURCE_RECORD' AND d.entity_id = r.id
                          AND d.reason = ${DETAIL_FETCH} AND d.target_version = h.observation_seq
                          AND d.status IN ('DONE', 'DEFERRED', 'FAILED'))), '[]'::jsonb)`
}

/**
 * U10 (ADR 6a step 4, #6 / AC4-TTL): the TTL after which a cached ON_DEMAND detail is re-fetched
 * even when the list has not changed. The spec's 14 days (source-fetch-strategy.md §6a step 4 + the
 * TTL note). A plain constant, not an env knob: the value is a product rule, not an operational dial.
 */
export const DETAIL_STALE_DAYS = 14

/**
 * U10 (ADR 6a step 4): the backing ON_DEMAND records whose CURRENT revision HAS a description but was
 * stored (its `received_at`) over `DETAIL_STALE_DAYS` ago — the staleness re-fetch targets. Shape
 * mirrors `onDemandMissingExpr`: the SAME current-version settled/in-flight guard (so a version with
 * an in-flight or already-settled DETAIL_FETCH is not re-surfaced), but keyed on a PRESENT-but-aged
 * latest revision rather than a missing one. The detail-write advances `observation_seq` past the
 * fetch that carried the description, so the aged latest revision's `observation_seq` carries NO
 * DETAIL_FETCH row yet — the re-enqueue at it is new, and idempotent against a second pass.
 * Separate from `onDemandMissingExpr` on purpose: a stale-but-present opportunity is still evaluable,
 * so it must NOT become `detailPending` (that lifts it off stack exclusion). Empty when no type is
 * ON_DEMAND, so the query costs nothing until a source is flipped.
 *
 * KNOWN LIMITATION (CR-M-3 / SPEC-M-2, deferred to U10 flip-on #10). The guard suppresses a version
 * that has ANY DETAIL_FETCH row, so the TTL fires at most once per frozen `observation_seq`: an
 * IDENTICAL detail re-fetch does not advance the seq, so the settled DETAIL_FETCH at that seq blocks
 * a re-enqueue (the unique key is `ON CONFLICT DO NOTHING`), and `received_at` is first-stored, not a
 * refresh clock. A correct recurrence needs a dedicated detail-freshness anchor independent of
 * `received_at` (which feeds `chooseCanonical`'s cross-member tiebreak, `compareClaims`) AND a
 * re-enqueue path the frozen-version idempotency does not swallow — a new column / staged DDL, so it
 * lands with the ON_DEMAND switch (#10), where this machinery first becomes live (it is inert until
 * a source is flipped). Changing only the status filter here would re-surface the row every recompute
 * into a swallowed enqueue, no recurrence — so the guard is left as-is until the anchor exists.
 */
function onDemandStaleExpr(onDemandTypes: readonly JobSourceType[]): SQL {
  if (onDemandTypes.length === 0) return sql`'[]'::jsonb`
  const types = sql.join(
    onDemandTypes.map((t) => sql`${t}::job_source_type`),
    sql`, `,
  )
  return sql`COALESCE((
    SELECT jsonb_agg(jsonb_build_object('recordId', r.id, 'version', h.observation_seq) ORDER BY r.id)
      FROM job_opportunity_sources s
      JOIN job_source_records r ON r.id = s.source_record_id
      JOIN job_source_record_heads h ON h.source_record_id = r.id
      JOIN job_source_record_revisions v ON v.id = h.latest_revision_id
     WHERE s.opportunity_id = o.id AND s.unlinked_at IS NULL
       AND r.source_type IN (${types})
       AND v.description_sha256 IS NOT NULL
       AND v.received_at < clock_timestamp() - make_interval(days => ${DETAIL_STALE_DAYS})
       AND NOT EXISTS (SELECT 1 FROM job_dirty_work d
                        WHERE d.entity_kind = 'SOURCE_RECORD' AND d.entity_id = r.id
                          AND d.reason = ${DETAIL_FETCH} AND d.target_version = h.observation_seq)), '[]'::jsonb)`
}

function parseOnDemandMissing(value: unknown): OnDemandMissing[] {
  if (!Array.isArray(value)) return []
  return value.map((r) => ({
    recordId: String((r as Row)['recordId']),
    version: Number((r as Row)['version']),
  }))
}

/**
 * U10 (ADR 6a, "Want"): the backing ON_DEMAND records to (re-)fetch a detail for — those still
 * MISSING one (AC7) followed by those whose cached detail has aged past the TTL (AC4-TTL). The
 * dirty-work unique key `(entity, version, reason)` dedups, so a record in both sets enqueues once.
 * The one place the two sets are merged, so `openOpportunity` and any other caller stay in step.
 */
export function detailFetchTargets(
  loaded: Pick<LoadedOpportunity, 'onDemandMissing' | 'onDemandStale'>,
): readonly OnDemandMissing[] {
  return [...loaded.onDemandMissing, ...loaded.onDemandStale]
}

/** The opportunity at its current revision, or null when it does not exist. */
export async function loadOpportunity(
  db: SqlExecutor,
  opportunityId: string,
  onDemandTypes: readonly JobSourceType[] = [],
): Promise<LoadedOpportunity | null> {
  const { rows } = await db.execute(
    sql`SELECT o.id, o.revision, o.title, o.employer_name, o.location, o.stack_keywords,
               o.application_url, o.availability, o.first_seen_at, b.text AS description,
               o.technical_roles, o.role_status, o.role_classifier_version,
               rep.normalized, rep.evidence, rep.source_type, rep.source_url,
               ${onDemandMissingExpr(onDemandTypes)} AS on_demand_missing,
               ${onDemandStaleExpr(onDemandTypes)} AS on_demand_stale,
               ARRAY(SELECT t.team_id::text FROM job_opportunity_team_triage t
                      WHERE t.opportunity_id = o.id AND t.revoked_at IS NULL
                        AND t.expires_at > clock_timestamp() ORDER BY t.team_id) AS grants
          FROM job_opportunities o
          LEFT JOIN job_text_blobs b ON b.sha256 = o.description_sha256
          LEFT JOIN LATERAL (${REPRESENTATIVE}) rep ON true
         WHERE o.id = ${opportunityId}::uuid`,
  )
  const o = rows[0]
  if (o === undefined) return null
  const n = (o['normalized'] ?? {}) as Row
  const dates = reviveDates(n['dates'])
  const published = dates.find((d) => d.semantics === 'PUBLISHED' && d.status === 'OK')
  const evidence = (o['evidence'] as Row | null)?.['fields']
  const fields: Layer1Input = {
    title: String(o['title']),
    location: (o['location'] as string | null) ?? null,
    descriptionMd: (o['description'] as string | null) ?? '',
    remote: (n['remote'] ?? null) as Exclude<Layer1Input['remote'], undefined>,
    employmentType: (n['employmentType'] ?? null) as Exclude<
      Layer1Input['employmentType'],
      undefined
    >,
    seniorityHint: (n['seniorityHint'] ?? null) as Exclude<Layer1Input['seniorityHint'], undefined>,
    tags: strings(o['stack_keywords']),
    dates,
    ...(Array.isArray(evidence)
      ? { evidence: evidence as NonNullable<Layer1Input['evidence']> }
      : {}),
  }
  const revision = Number(o['revision'])
  const onDemandMissing = parseOnDemandMissing(o['on_demand_missing'])
  const onDemandStale = parseOnDemandMissing(o['on_demand_stale'])
  return {
    revision,
    teamTriageGrants: strings(o['grants']),
    detailPending: onDemandMissing.length > 0,
    onDemandMissing,
    onDemandStale,
    roles: {
      status: ((o['role_status'] as RoleStatus | null) ?? 'PENDING') as RoleStatus,
      roles: strings(o['technical_roles']) as TechnicalRole[],
      classifierVersion: String(o['role_classifier_version'] ?? ''),
    },
    canonical: {
      opportunityId,
      revisionId: String(revision),
      companyName: (o['employer_name'] as string | null) ?? '',
      url: (o['application_url'] as string | null) ?? (o['source_url'] as string | null) ?? '',
      sourceType: (o['source_type'] as string | null) ?? '',
      fields,
      availability: String(o['availability']) as Availability,
      firstSeenAt: instant(o['first_seen_at']),
      // shortcut: every opportunity is NORMAL; INITIAL_SWEEP arrives with the initial-sweep task.
      firstSeenKind: 'NORMAL',
      trustedPublishedAt: published?.status === 'OK' ? published.value : null,
    },
  }
}

export type MatchOutcome = 'LEAD' | 'TRIAGE' | 'EXCLUDED'

export interface MatchRow {
  readonly seniorId: string
  readonly outcome: MatchOutcome
  readonly evidence: Record<string, unknown>
}

const SENIOR = 'SENIOR:'

/**
 * The overlap in the card DTO's own type (`jobQueueCardSeniorSchema.skillOverlap`), JSON-safe.
 * CR-L-2: the shared type, not a copy of it, so a schema change fails to compile here.
 */
function overlapEvidence(o: SkillOverlap | 'NO_RESUME' | null): JobQueueSkillOverlap | null {
  if (o === null) return null
  if (o === 'NO_RESUME') return { kind: 'NO_RESUME' }
  return { kind: 'OVERLAP', matched: [...o.matched], total: o.total }
}

/**
 * Per-senior rows of a verdict. LEAD: a senior scope that matched. EXCLUDED: a senior removed by
 * an exclusion, or — for an opportunity-level exclusion (closed, layer-1 reject, global
 * exclusion) — every roster senior. A role mismatch is one of those EXCLUDED entries (senior roles
 * PR 4, stage CLASSIFICATION); a matchable senior who simply produced no projection is no row. An
 * EXCLUDED entry is never overwritten by a projection (SR-L-1).
 *
 * NOT PERSISTED IN S4a (SPEC-M-1): the STUDIO and TEAM projections — including a TEAM-scope
 * TRIAGE from a triage grant — are deliberately dropped here; this table is per senior. The
 * queue reader task (and S5's invalidation) must derive them from the verdict on read; until
 * then nothing serves them.
 */
export function matchRows(result: Evaluated | Excluded, roster: RosterInputs): MatchRow[] {
  const rows = new Map<string, MatchRow>()
  for (const e of result.audit.excluded) {
    const evidence = { stage: e.stage, reasons: e.reasons }
    if (e.subject.startsWith(SENIOR)) {
      const seniorId = e.subject.slice(SENIOR.length)
      rows.set(seniorId, { seniorId, outcome: 'EXCLUDED', evidence })
    } else {
      for (const seniorId of roster.rosterSeniorIds)
        rows.set(seniorId, { seniorId, outcome: 'EXCLUDED', evidence })
    }
  }
  if (result.kind === 'EVALUATED') {
    for (const p of result.projections) {
      if (!p.scope.startsWith(SENIOR)) continue
      const seniorId = p.scope.slice(SENIOR.length)
      if (rows.get(seniorId)?.outcome === 'EXCLUDED') continue
      rows.set(seniorId, {
        seniorId,
        outcome: p.status,
        evidence: {
          score: p.score,
          reasons: p.reasons,
          rankWarnings: p.rankWarnings,
          // A senior scope holds that senior only, so the overlap is their own (never another's).
          skillOverlap: overlapEvidence(p.tech.seniors[0]?.skillOverlap ?? null),
          // eval.3: the senior's own current-key Jev fit, or null while ungraded.
          fit: p.fit,
        },
      })
    }
  }
  return [...rows.keys()].sort().map((id) => rows.get(id) as MatchRow)
}

export type OpportunityVerdict = 'OPEN' | 'EXCLUDED'

/**
 * The opportunity-level result of a verdict (SR-M-2): EXCLUDED only by a non-senior audit entry, the
 * same test `matchRows` applies, i.e. `evaluate`'s OPPORTUNITY-subject CLASSIFICATION and
 * GLOBAL_RESTRICTIONS stages. Every senior being stop-listed is NOT one (`kind` is EXCLUDED then, but
 * the opportunity stays OPEN for a team, owner A1g), and neither stage reads the roster, so the
 * result is the same with an empty one.
 */
export function opportunityVerdict(result: Evaluated | Excluded): OpportunityVerdict {
  return result.audit.excluded.some((e) => !e.subject.startsWith(SENIOR)) ? 'EXCLUDED' : 'OPEN'
}

/**
 * The role family the evaluation record persists (`job_opportunities.role_family`), from layer 1.
 * UNKNOWN is stored as NULL: an unclassified role is no family, and the triage-subscription branch
 * of queue visibility never matches NULL (fails closed).
 */
export function opportunityRoleFamily(result: Evaluated | Excluded): string | null {
  const family = result.kind === 'EVALUATED' ? result.layer1.roleFamily.value : result.roleFamily
  return family === 'UNKNOWN' ? null : family
}

/**
 * The seniority the evaluation record persists (backlog 383), from layer 1. The column knows only
 * the levels the studio hires for; INTERN, JUNIOR and EXECUTIVE are rejected by layer 1 and are
 * stored as UNKNOWN, which shows no badge.
 */
export function opportunitySeniority(result: Evaluated | Excluded): JobSeniorityLevel {
  const level = result.kind === 'EVALUATED' ? result.layer1.seniority.value : result.seniority
  return level === 'MIDDLE' || level === 'SENIOR' || level === 'LEAD' ? level : 'UNKNOWN'
}

/**
 * The record-format part of `opportunityInputsVersion`'s default rule version. Bumping it makes
 * every stored `evaluated_inputs_version` stale at once, so the reconciliation sweep
 * re-evaluates every OPEN / UNKNOWN opportunity under a fresh `RECONCILE:EVAL:` lineage and
 * `installMatches` rewrites the whole record: this is how a new record column is backfilled.
 * `rf.1`: the record gained `role_family` (r5 Task 6.4c).
 * `rf.2`: the recompute backfills the opportunity's technical roles (senior roles PR 2).
 * `rf.3`: match rows are by technical role and LEAD evidence carries `skillOverlap` (senior roles
 * PR 4). `MATCH_RULE_VERSION` moved to `eval.2` with it, so the previous inputs version is under
 * the new rule too: a row stamped under `eval.1` matches neither and stays hidden until re-evaluated.
 */
export const EVALUATION_RECORD_VERSION = 'rf.3'

/**
 * The record format `EVALUATION_RECORD_VERSION` replaced; advance it with every bump. A format bump
 * leaves the verdict unchanged, so a queue grant keeps showing a row still stamped under it until
 * the sweep re-evaluates the row (review CR-M-2: the sweep takes hours on a large backlog).
 */
// Advance PREVIOUS on every format bump; a bump that changes the verdict must also bump MATCH_RULE_VERSION.
export const PREVIOUS_EVALUATION_RECORD_VERSION = 'rf.2'

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)

/**
 * The version of what the opportunity-level verdict reads besides the revision (SR-M-1, owner
 * decision 2026-11-04): the rule versions of CLASSIFICATION and GLOBAL_RESTRICTIONS, and the
 * values of the studio-wide KEYWORD exclusions, the only ones that stage matches (it reads
 * `value`; global COMPANY entries are unused, A1g). Order-insensitive. Nothing per senior:
 * SCOPED_RESTRICTIONS never decides the verdict (`opportunityVerdict`).
 * `ruleVersion` is a parameter only so a test can model a rule deploy. Its default also carries
 * `EVALUATION_RECORD_VERSION`, so a record-format change re-evaluates everything once.
 * Fits are per opportunity and reach recompute through the RELEVANCE dirty reason, not this digest.
 */
export function opportunityInputsVersion(
  exclusions: readonly JobExclusionDto[],
  ruleVersion: string = `${MATCH_RULE_VERSION}+${EVALUATION_RECORD_VERSION}`,
): string {
  const keywords = exclusions
    .filter((e) => e.scope === 'GLOBAL' && e.kind === 'KEYWORD')
    .map((e) => e.value)
    .sort()
  return digest([ruleVersion, keywords])
}

/**
 * `opportunityInputsVersion` under `PREVIOUS_EVALUATION_RECORD_VERSION`: the same live keyword
 * exclusions, so a keyword change still hides a row; only the record-format bump is forgiven.
 */
export function previousOpportunityInputsVersion(exclusions: readonly JobExclusionDto[]): string {
  return opportunityInputsVersion(
    exclusions,
    `${MATCH_RULE_VERSION}+${PREVIOUS_EVALUATION_RECORD_VERSION}`,
  )
}

/**
 * A senior's profile version: the roles, teams and canonical resume skills the verdict rests on
 * (senior roles correction 6). The queue read side compares the same value (`rosterVersions`).
 */
export function profileVersion(p: SeniorTechProfile): string {
  return digest([[...p.roles].sort(), [...p.teamIds].sort(), digest([...(p.skills ?? [])].sort())])
}

const exclusionKey = (e: JobExclusionDto) =>
  JSON.stringify([e.scope, e.kind, e.normalizedValue, e.id])

/** The digest of a senior's entries: studio-wide keys sorted, then the senior's own sorted. */
const exclusionDigest = (studioSorted: readonly string[], ownSorted: readonly string[]) =>
  digest([...studioSorted, ...ownSorted])

/**
 * An exclusion version: the digest of a senior's applicable entries, order-insensitive.
 * Studio-wide entries (no senior) come first, each part sorted. A key starts with its scope and
 * `"GLOBAL"` sorts before `"SENIOR"`, so for consistent rows this is the digest of the whole set
 * sorted; splitting by senior makes that an identity by construction, not by data.
 */
export function exclusionVersion(applicable: readonly JobExclusionDto[]): string {
  const keys = (studioWide: boolean) =>
    applicable
      .filter((e) => (e.seniorId === null) === studioWide)
      .map(exclusionKey)
      .sort()
  return exclusionDigest(keys(true), keys(false))
}

/**
 * Every roster senior's versions, equal to `exclusionVersion` of the studio-wide entries plus the
 * senior's own (CR-M-3, CR-M-5). Each exclusion is serialised once and grouped once; the
 * studio-wide list is sorted once and reused for every senior.
 *
 * BOUND: O(E log E + S * G) for E exclusions, S seniors and G studio-wide entries. Not
 * O(S + E): every senior's digest covers the studio-wide list, so its G keys are hashed once per
 * senior; folding in a pre-digested studio part instead would change every stored value.
 * Studio-wide entries are a short manual list, so S * G stays small.
 */
export function rosterVersions(
  profiles: readonly SeniorTechProfile[],
  exclusions: readonly JobExclusionDto[],
): Map<string, SeniorVersions> {
  const studio: string[] = []
  const own = new Map<string, string[]>()
  for (const e of exclusions) {
    const key = exclusionKey(e)
    if (e.seniorId === null) {
      studio.push(key)
      continue
    }
    const list = own.get(e.seniorId)
    if (list === undefined) own.set(e.seniorId, [key])
    else list.push(key)
  }
  studio.sort()
  return new Map(
    profiles.map((p) => [
      p.seniorId,
      {
        profile: profileVersion(p),
        exclusion: exclusionDigest(studio, [...(own.get(p.seniorId) ?? [])].sort()),
      },
    ]),
  )
}

/**
 * Replace the opportunity's matches with the verdict for `revision`, inside the caller's
 * transaction (which holds the opportunity and has checked `revision` is current), and record on
 * the opportunity that `revision` was evaluated, against which inputs (`opportunityInputsVersion`
 * of this roster's exclusions, SR-M-1), with what opportunity-level result and with which layer-1
 * role family (`opportunityRoleFamily`, read by the subscription branch) and seniority
 * (`opportunitySeniority`, the badge). That record
 * is written even when there are no rows (a plain mismatch, an empty roster): it is what the queue's
 * grant branch reads (SR-M-2). Neither the upsert nor the delete ever touches a NEWER revision, and
 * the record is written only for the opportunity's current revision: under the caller's row lock
 * the two are equal, so a stale call records nothing, even onto a NULL record.
 *
 * STALENESS (SR-M-2): since S5 a senior's stack / role / archive / team change, an exclusion and a
 * project client change enqueue a recompute of every opportunity in the write's own transaction
 * (`dirty-producers.ts`, `roster-fanout.ts`), so a row converges once the queue drains. Between the
 * write and the drain a row can still describe the old roster, and a write made outside the hooked
 * services is caught only by the reconciliation sweep, so a reader MUST still compare
 * `senior_profile_version` / `exclusion_version` with the live hashes (`rosterVersions`).
 */
export async function installMatches(
  tx: SqlExecutor,
  opportunityId: string,
  revision: number,
  result: Evaluated | Excluded,
  roster: RosterInputs,
): Promise<number> {
  const rows = matchRows(result, roster).map((r) => {
    const v = roster.versions.get(r.seniorId)
    // A verdict senior the roster does not know cannot be versioned (SR-L-3): refuse the record
    // as poison rather than fail with a TypeError that would be retried as an infra error.
    if (v === undefined) throw new RecomputePoisonError('VERDICT_SENIOR_NOT_IN_ROSTER')
    return {
      senior_id: r.seniorId,
      outcome: r.outcome,
      evidence: r.evidence,
      profile_version: v.profile,
      exclusion_version: v.exclusion,
    }
  })
  const json = JSON.stringify(rows)
  await tx.execute(
    sql`DELETE FROM job_opportunity_matches
         WHERE opportunity_id = ${opportunityId}::uuid AND opportunity_revision <= ${revision}
           AND senior_id NOT IN (SELECT (x->>'senior_id')::uuid FROM jsonb_array_elements(${json}::jsonb) x)`,
  )
  await tx.execute(
    sql`UPDATE job_opportunities
           SET evaluated_revision = ${revision},
               evaluation_verdict = ${opportunityVerdict(result)}::job_opportunity_verdict,
               evaluated_inputs_version = ${opportunityInputsVersion(roster.exclusions)},
               role_family = ${opportunityRoleFamily(result)},
               seniority = ${opportunitySeniority(result)}::job_seniority
         WHERE id = ${opportunityId}::uuid AND revision = ${revision}`,
  )
  if (rows.length === 0) return 0
  const upsert: SQL = sql`
    INSERT INTO job_opportunity_matches
      (opportunity_id, senior_id, opportunity_revision, senior_profile_version, exclusion_version,
       rule_version, outcome, evidence, evaluated_at)
    SELECT ${opportunityId}::uuid, x.senior_id, ${revision}, x.profile_version, x.exclusion_version,
           ${MATCH_RULE_VERSION}, x.outcome::job_opportunity_match_outcome, x.evidence,
           ${result.evaluatedAt}::timestamptz
      FROM jsonb_to_recordset(${json}::jsonb)
        AS x(senior_id uuid, outcome text, evidence jsonb, profile_version text, exclusion_version text)
    ON CONFLICT (opportunity_id, senior_id) DO UPDATE
       SET opportunity_revision = EXCLUDED.opportunity_revision,
           senior_profile_version = EXCLUDED.senior_profile_version,
           exclusion_version = EXCLUDED.exclusion_version, rule_version = EXCLUDED.rule_version,
           outcome = EXCLUDED.outcome, evidence = EXCLUDED.evidence, evaluated_at = EXCLUDED.evaluated_at
     WHERE job_opportunity_matches.opportunity_revision <= EXCLUDED.opportunity_revision`
  await tx.execute(upsert)
  return rows.length
}
