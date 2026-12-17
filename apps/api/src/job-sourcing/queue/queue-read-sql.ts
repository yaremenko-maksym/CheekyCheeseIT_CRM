import { createHash } from 'node:crypto'
import type { JobQueueListQuery } from '@crm/shared'
import { type SQL, sql } from 'drizzle-orm'
import { MAX_SCORE } from '../funnel/rank'
import { MATCH_RULE_VERSION } from '../runtime/recompute-inputs'
import { retentionTombstone } from '../store/opportunity-purge'
import {
  type JobQueueScope,
  type JobQueueViewScope,
  type LiveSeniorVersion,
  possibleDuplicateJoin,
  scopedTeamRowPredicate,
  STUDIO_SCOPE,
  visibleOpportunityPredicate,
} from './queue-scope'

/**
 * r5 Task 6.2 — the SQL fragments of the queue reads. Every fragment expects the opportunity under
 * the alias `o`. CARD-FIELD AUTHORIZATION LIVES HERE, apart from row visibility: a visible row does
 * not license every field, so each count below is computed only from what the viewer's scope owns.
 *
 *   match-derived fields  only through `liveVersionRows`, whose rows are the scope's OWN seniors
 *                         (a TEAM scope's `versions` hold that team's seniors and nobody else), so a
 *                         foreign senior's match cannot reach a count, a keyword or the rank;
 *   workflow fields       only through `scopedTeamRowPredicate` (own team; STUDIO spans teams).
 */
const versionRows = (versions: readonly LiveSeniorVersion[]): SQL => {
  const json = JSON.stringify(
    versions.map((v) => ({ senior_id: v.seniorId, profile: v.profile, exclusion: v.exclusion })),
  )
  return sql`jsonb_to_recordset(${json}::jsonb) AS v(senior_id uuid, profile text, exclusion text)`
}

/** A match row that still describes the live roster: the same four comparisons as visibility. */
const liveMatch = sql`m.opportunity_id = o.id
       AND m.opportunity_revision = o.revision
       AND m.senior_profile_version = v.profile
       AND m.exclusion_version = v.exclusion
       AND m.rule_version = ${MATCH_RULE_VERSION}`

/** The live match rows of the scope's own seniors, `FROM` clause and condition. */
export const liveVersionRows = (versions: readonly LiveSeniorVersion[]): SQL =>
  sql`FROM job_opportunity_matches m
       JOIN ${versionRows(versions)} ON v.senior_id = m.senior_id
      WHERE ${liveMatch}`

/**
 * Backlog 426 — `o` is not a triage item: CLOSED / EXPIRED (no team would see the grant, as
 * `visibleOpportunityPredicate` hides it), EXCLUDED at its current revision, or a live LEAD of a
 * senior in `versions` (the STUDIO roster). The grant refuses it and the ADMIN card's
 * `triageGrantable` reads the same fragment, so the web never offers a grant the server refuses.
 * By design, an item not yet evaluated OPEN at its current revision is eligible: the grant takes
 * effect once it is evaluated OPEN.
 */
const triageIneligible = (versions: readonly LiveSeniorVersion[]): SQL =>
  sql`(o.availability IN ('CLOSED', 'EXPIRED')
       OR (o.evaluated_revision = o.revision AND o.evaluation_verdict = 'EXCLUDED') IS TRUE
       OR EXISTS (SELECT 1 ${liveVersionRows(versions)} AND m.outcome = 'LEAD'))`

/** The grant's eligibility read of one opportunity: `ineligible` (backlog 426). */
export const triageIneligibleRow = (versions: readonly LiveSeniorVersion[], id: string): SQL =>
  sql`SELECT ${triageIneligible(versions)} AS ineligible
        FROM job_opportunities o WHERE o.id = ${id}::uuid`

/** The ADMIN card's `triageGrantable`: no manual card (the grant's other refusal) and eligible. */
export const triageGrantableRow = (versions: readonly LiveSeniorVersion[], id: string): SQL =>
  sql`SELECT (o.manual_team_id IS NULL AND NOT ${triageIneligible(versions)}) AS grantable
        FROM job_opportunities o WHERE o.id = ${id}::uuid`

/**
 * The scope's integer rank: `evaluate` persists a score per senior only (the TEAM and STUDIO
 * projections are dropped by `matchRows`), so it is derived here as the best senior's score only
 * (`eval.3`: the senior's score already carries their Jev fit; how many seniors match is not a
 * signal). No LEAD ranks 0, after every LEAD of comparable age. Only the scope's own seniors can
 * move it. Clamped to the range `rankScore` documents.
 */
export const rankSelect = (versions: readonly LiveSeniorVersion[]): SQL =>
  sql`SELECT LEAST(COALESCE(max((m.evidence->>'score')::int), 0), ${MAX_SCORE}::int)::int AS score
       ${liveVersionRows(versions)} AND m.outcome = 'LEAD'`

/** The dismissal that hides a row in THIS scope: STUDIO's own, not any team's "not for us". */
const ownDismissal = (scope: JobQueueViewScope): SQL =>
  sql`EXISTS (SELECT 1 FROM job_queue_dismissals d
               WHERE d.opportunity_id = o.id AND d.undone_at IS NULL
                 AND d.scope_kind = ${rowScopeKind(scope)}::job_queue_scope_kind
                 AND ${scopedTeamRowPredicate(scope, sql`d.team_id`)})`

/** One scope's own dismissal row (`scope_kind` + team); no scope, no row. */
const dismissalOf = (owner: JobQueueScope | null): SQL =>
  owner === null || owner.kind === 'NONE'
    ? sql`FALSE`
    : sql`dm.scope_kind = ${owner.kind}::job_queue_scope_kind
          AND dm.team_id IS NOT DISTINCT FROM ${owner.kind === 'TEAM' ? owner.teamId : null}::uuid`

/** The `scope_kind` a scope's own rows carry: a union's rows are its member teams' TEAM rows. */
const rowScopeKind = (scope: JobQueueViewScope): JobQueueScope['kind'] =>
  scope.kind === 'TEAMS' ? 'TEAM' : scope.kind

/**
 * The joins behind one queue row: `stats`, `sub`, `flags`, `src` and the derived `d`. `src` is a
 * LEFT lateral for one reason: a manual card (`o.manual_team_id`, r5 Phase 6) has no source record
 * and answers `primarySource: null`. `d` is joined on "has a source OR is manual", so a SOURCED
 * opportunity with no active source record is still not a row: it has nothing to link to.
 */
export const queueRowJoins = (
  scope: JobQueueViewScope,
  versions: readonly LiveSeniorVersion[],
): SQL => sql`
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE m.outcome = 'LEAD') AS matched,
           count(*) FILTER (WHERE m.outcome = 'EXCLUDED'
                              AND m.evidence->>'stage' = 'SCOPED_RESTRICTIONS') AS stop_listed,
           count(*) FILTER (WHERE m.outcome = 'TRIAGE') AS triaged
    ${liveVersionRows(versions)}) stats
  CROSS JOIN LATERAL (
    SELECT count(*) AS submitted FROM job_queue_assignments a
     WHERE a.opportunity_id = o.id AND a.state = 'TAKEN'
       AND ${scopedTeamRowPredicate(scope, sql`a.team_id`)}) sub
  CROSS JOIN LATERAL (
    SELECT ${ownDismissal(scope)} AS hidden,
           EXISTS (SELECT 1 FROM job_queue_actions qa
                    WHERE qa.opportunity_id = o.id AND qa.kind = 'OPENED'
                      AND ${scopedTeamRowPredicate(scope, sql`qa.team_id`)}) AS opened) flags
  LEFT JOIN LATERAL (
    SELECT s.source_record_id, r.source_type, r.source_url,
           count(*) OVER () AS total
      FROM job_opportunity_sources s
      JOIN job_source_records r ON r.id = s.source_record_id
     WHERE s.opportunity_id = o.id AND s.unlinked_at IS NULL AND r.source_url IS NOT NULL
     ORDER BY s.linked_at, s.source_record_id
     LIMIT 1) src ON TRUE
  JOIN LATERAL (
    SELECT CASE WHEN flags.hidden THEN 'HIDDEN'
                WHEN sub.submitted > 0 THEN 'SUBMITTED'
                ELSE 'NEW' END AS tab,
           CASE WHEN stats.matched > 0 THEN 'LEAD' ELSE 'TRIAGE' END AS eligibility,
           CASE WHEN flags.opened THEN 'OPENED' ELSE 'NOT_OPENED' END AS activity) d
    ON (src.source_record_id IS NOT NULL OR o.manual_team_id IS NOT NULL)`

/**
 * Per LEAD senior, only the `TECH_MATCH` / `ROLE_MATCH` reasons and the `skillOverlap` that
 * `matchFacts` reads, never the whole evidence blob.
 * `strict` + silent mirrors `matchFacts`: a non-array `reasons` yields no reason, not an error. A
 * select-list subquery, not a `queueRowJoins` lateral, so the tab counts never compute it and a
 * page computes it only for the rows it returns.
 */
const matchedEvidence = (versions: readonly LiveSeniorVersion[]): SQL =>
  sql`(SELECT jsonb_agg(jsonb_build_object('reasons', jsonb_path_query_array(m.evidence,
            'strict $.reasons[*] ? (@.code == "TECH_MATCH" || @.code == "ROLE_MATCH")', '{}', true),
            'skillOverlap', m.evidence -> 'skillOverlap'))
       ${liveVersionRows(versions)} AND m.outcome = 'LEAD') AS matched_evidence`

/** The columns of one queue row, for `queueRowJoins`. No description: lists never carry one.
 *  The evaluation pair is here (not only on the card) so a list item can derive `excluded` (backlog 414). */
export const queueRowColumns = (versions: readonly LiveSeniorVersion[]): SQL => sql`
  o.id, o.revision, o.title, o.employer_name, o.location, o.availability, o.published_at,
  o.first_seen_at, src.source_record_id, src.source_type, src.source_url, src.total AS source_total,
  o.application_url, o.field_revisions->'employerName'->>'reason' AS employer_disclosure_reason,
  o.seniority, stats.matched, stats.stop_listed, ${matchedEvidence(versions)},
  sub.submitted, flags.opened, flags.hidden, d.eligibility,
  o.salary_min, o.salary_max, o.salary_currency, o.salary_period,
  (o.evaluated_revision = o.revision) IS TRUE AS evaluated_current, o.evaluation_verdict`

/** One opportunity's row, with the description and "changed since this scope's list was built". */
export const cardRow = (
  scope: JobQueueViewScope,
  versions: readonly LiveSeniorVersion[],
  id: string,
  /** Whose dismissal the card carries: the scope's own; for a union, the team `undo` would name. */
  dismissalOwner: JobQueueScope | null = scope.kind === 'TEAMS' ? null : scope,
): SQL =>
  sql`SELECT ${queueRowColumns(versions)}, b.text AS description,
             (listed.opportunity_revision IS NOT NULL
              AND listed.opportunity_revision < o.revision) AS newer_than_list,
             o.last_observed_at, o.stack_keywords, o.manual_team_id,
             stats.triaged, o.employer_verified,
             (SELECT rv.normalized->>'employmentType' FROM job_source_records sr
                JOIN job_source_record_revisions rv ON rv.id = sr.latest_revision_id
               WHERE sr.id = src.source_record_id) AS employment_type,
             dis.version AS dismissal_version
        FROM job_opportunities o
        ${queueRowJoins(scope, versions)}
        LEFT JOIN job_text_blobs b ON b.sha256 = o.description_sha256
        LEFT JOIN LATERAL (
          SELECT dm.version FROM job_queue_dismissals dm
           WHERE dm.opportunity_id = o.id AND ${dismissalOf(dismissalOwner)}
           LIMIT 1
        ) dis ON TRUE
        LEFT JOIN LATERAL (
          SELECT min(e.opportunity_revision) AS opportunity_revision
            FROM job_queue_generations g
            JOIN job_queue_generation_entries e ON e.generation_id = g.id
           WHERE e.opportunity_id = o.id AND g.status = 'PUBLISHED'
             AND g.scope_kind = ${rowScopeKind(scope)}::job_queue_scope_kind
             AND ${scopedTeamRowPredicate(scope, sql`g.team_id`)}) listed ON TRUE
       WHERE o.id = ${id}::uuid
         AND ${visibleOpportunityPredicate(scope, sql`o.id`)}`

/**
 * The scope's own seniors matched on the opportunity. EXCLUDED and no-match stay out alike, so who
 * stop-listed it cannot be derived from this list. A manual card has no match row at all, so its
 * rows are the scope's own seniors with a live (TAKEN) submission to it, without evidence.
 */
const matchedSeniors = (scope: JobQueueViewScope, versions: readonly LiveSeniorVersion[]): SQL =>
  sql`FROM job_opportunities o
       CROSS JOIN LATERAL (
         SELECT m.senior_id, m.evidence ${liveVersionRows(versions)}
            AND m.outcome IN ('LEAD', 'TRIAGE')
         UNION ALL
         SELECT ta.senior_id, NULL::jsonb FROM job_queue_assignments ta
           JOIN ${versionRows(versions)} ON v.senior_id = ta.senior_id
          WHERE o.manual_team_id IS NOT NULL AND ta.opportunity_id = o.id
            AND ta.state = 'TAKEN' AND ${scopedTeamRowPredicate(scope, sql`ta.team_id`)}) ms`

export const seniorTotal = (
  scope: JobQueueViewScope,
  versions: readonly LiveSeniorVersion[],
  id: string,
): SQL => sql`SELECT count(*) AS total ${matchedSeniors(scope, versions)} WHERE o.id = ${id}::uuid`

/**
 * ADMIN team heading (Task 7.3b, design §5.6): the senior's first live membership, in the picker's
 * order (`seniorOptionRows`). Joined for the STUDIO scope ONLY: a TEAM scope never reads another
 * team's name for a shared senior. Prefer the SENIOR team's name for display when a senior belongs
 * to both a SENIOR and a DROP team (a display preference only, not a scope gate).
 */
const studioSeniorTeam = sql`
  LEFT JOIN LATERAL (
    SELECT t.id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id
     WHERE tm.user_id = ms.senior_id AND tm.left_at IS NULL
     ORDER BY t.archived_at IS NOT NULL, t.type <> 'SENIOR', t.name, t.id
     LIMIT 1) st ON TRUE`

/**
 * The card's seniors. The own-scope join selects a submission's columns only when the row is the
 * scope's, so a foreign row's id, timestamps, version and actor never leave the database; for a
 * shared senior a foreign LIVE row becomes one boolean. `IS NOT TRUE` because a row with no team
 * (an ADMIN's STUDIO submission) compares NULL against a team. The availability is the senior's
 * own field (§5.2), read only for a senior the scope already sees, so it adds no visibility.
 */
export const seniorRows = (
  scope: JobQueueViewScope,
  versions: readonly LiveSeniorVersion[],
  id: string,
  after: string | undefined,
  limit: number,
): SQL =>
  sql`SELECT ms.senior_id, o.id AS opportunity_id, ms.evidence, u.display_name,
             sa.status AS availability_status, sa.available_from::text AS available_from,
             a.id AS submission_id, a.state AS submission_state, a.taken_at, a.released_at,
             a.version AS submission_version, by_user.display_name AS submitted_by_name,
             EXISTS (SELECT 1 FROM job_queue_assignments f
                      WHERE f.opportunity_id = o.id AND f.senior_id = ms.senior_id
                        AND f.state = 'TAKEN'
                        AND (${scopedTeamRowPredicate(scope, sql`f.team_id`)}) IS NOT TRUE
                    ) AS submitted_elsewhere${scope.kind === 'STUDIO' ? sql`, st.id AS team_id, st.name AS team_name` : sql``}
       ${matchedSeniors(scope, versions)}
        JOIN users u ON u.id = ms.senior_id
        ${scope.kind === 'STUDIO' ? studioSeniorTeam : sql``}
        LEFT JOIN job_queue_assignments a
          ON a.opportunity_id = o.id AND a.senior_id = ms.senior_id
         AND ${scopedTeamRowPredicate(scope, sql`a.team_id`)}
        LEFT JOIN users by_user ON by_user.id = a.assignee_id
        LEFT JOIN senior_availability sa ON sa.user_id = ms.senior_id
       WHERE o.id = ${id}::uuid
         AND ${after === undefined ? sql`TRUE` : sql`ms.senior_id > ${after}::uuid`}
       ORDER BY ms.senior_id
       LIMIT ${limit}`

const activeSources = (id: string): SQL =>
  sql`FROM job_opportunity_sources s
       JOIN job_source_records r ON r.id = s.source_record_id
      WHERE s.opportunity_id = ${id}::uuid AND s.unlinked_at IS NULL AND r.source_url IS NOT NULL`

export const sourceTotal = (id: string): SQL => sql`SELECT count(*) AS total ${activeSources(id)}`

/** Keyed on the record id, not `linked_at`: a JS Date cursor would lose the microseconds. */
export const sourceRows = (id: string, after: string | undefined, limit: number): SQL =>
  sql`SELECT s.source_record_id, r.source_type, r.source_url, s.linked_at
       ${activeSources(id)}
         AND ${after === undefined ? sql`TRUE` : sql`s.source_record_id > ${after}::uuid`}
       ORDER BY s.source_record_id
       LIMIT ${limit}`

/**
 * The possible-duplicate set (`possibleDuplicateJoin`, the one definition Task 6.3 shares), minus the
 * opportunity itself. `total` counts visible ones only. `submitted_senior_names` (Task 7.3b, §5.8)
 * are the seniors of THIS scope's live submissions on the duplicate, each once (a STUDIO view may
 * see one senior submitted by two teams): another team's never count for a TEAM scope. A
 * retention tombstone is never listed (`retentionTombstone`).
 */
export const duplicateRows = (scope: JobQueueViewScope, id: string, limit: number): SQL =>
  sql`SELECT dup.id, dup.title, dup.employer_name, count(*) OVER () AS total,
             (SELECT coalesce(jsonb_agg(su.display_name ORDER BY su.display_name, su.id), '[]'::jsonb)
                FROM users su
               WHERE su.id IN (SELECT da.senior_id FROM job_queue_assignments da
                                WHERE da.opportunity_id = dup.id AND da.state = 'TAKEN'
                                  AND ${scopedTeamRowPredicate(scope, sql`da.team_id`)})) AS submitted_senior_names
        FROM job_opportunities o
        JOIN job_opportunities dup ON ${possibleDuplicateJoin('o', 'dup')} AND dup.id <> o.id
       WHERE o.id = ${id}::uuid
         AND ${visibleOpportunityPredicate(scope, sql`dup.id`)}
         -- A copy vacancy retention removed is no card to open (it still guards a submission).
         AND NOT ${retentionTombstone(sql`dup`)}
       ORDER BY dup.id
       LIMIT ${limit}`

const textIn = (expression: SQL, values: readonly string[]): SQL =>
  sql`${expression} IN (SELECT jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`

/**
 * `column IN (the ids)` with the ids as ONE bound jsonb parameter, cast to uuid on the parameter
 * side so the column's own uuid index serves the lookup. Every caller passes canonical uuids: the
 * shared list schema validates `seniorIds`, and the scope's senior ids are read from `users.id`.
 */
const uuidIn = (column: SQL, ids: readonly string[]): SQL =>
  sql`${column} IN (SELECT x::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) x)`

/**
 * `column` is one of `ids`: `=` for one id, so the single-scope SQL (pinned by MP-13's plans) keeps
 * its text, and `uuidIn` for a union's several. `ids` is never empty: a scope reads one or more.
 */
export const uuidMatch = (column: SQL, ids: readonly string[]): SQL =>
  ids.length === 1 ? sql`${column} = ${ids[0]}::uuid` : uuidIn(column, ids)

/** STUDIO: no team filter; else the senior's membership in the scope's own team(s). */
const teamFilter = (teamIds: readonly string[] | null): SQL =>
  teamIds === null ? sql`` : sql`AND ${uuidMatch(sql`tm.team_id`, teamIds)}`

/**
 * The list filter's picker: id, display name, technical roles and one team (id and name, from the same
 * membership row), of seniors the scope already resolved. A TEAM scope names its own team; a union (`TEAMS`) the senior's first membership among
 * the union's teams, so no other team's name is read; STUDIO names the senior's first live membership,
 * preferring a live SENIOR team for display (a display preference only, not a scope gate),
 * alphabetically. The scope lists only seniors with a live
 * membership, so a null team appears only when a membership ends between scope resolution and this
 * query; the row is kept rather than dropped. Ordered by team name, team-less last, then team id (so
 * two same-named teams stay apart), then name.
 */
export const seniorOptionRows = (
  seniorIds: readonly string[],
  teamIds: readonly string[] | null,
  limit: number,
): SQL =>
  sql`SELECT u.id, u.display_name, u.technical_roles, t.id AS team_id, t.name AS team_name
        FROM users u
        LEFT JOIN LATERAL (
          SELECT t.id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id
           WHERE tm.user_id = u.id AND tm.left_at IS NULL
                 ${teamFilter(teamIds)}
           ORDER BY t.archived_at IS NOT NULL, t.type <> 'SENIOR', t.name, t.id
           LIMIT 1) t ON TRUE
       WHERE ${uuidIn(sql`u.id`, seniorIds)}
       ORDER BY t.name NULLS LAST, t.id, u.display_name, u.id
       LIMIT ${limit}`

/** `%`, `_` and `\` from a viewer's search are literal characters, not patterns. */
export const likePattern = (search: string): string =>
  `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/**
 * The list's WHERE conditions beyond visibility: the tab and the filters, each a predicate over the
 * retained entries of the generation (no per-filter generation). Availability and eligibility read
 * the current row; `seniorIds` is an OR, and joining `versions` drops an id outside the scope.
 * Filtering by a senior hides their stop-listed opportunities, as the owner decided (r5 §4): an
 * EXCLUDED row is no match.
 */
export function listFilters(
  query: JobQueueListQuery,
  versions: readonly LiveSeniorVersion[],
): SQL[] {
  const filters: SQL[] = [sql`d.tab = ${query.tab}`]
  if (query.search !== undefined) {
    const pattern = likePattern(query.search)
    filters.push(sql`(o.title ILIKE ${pattern} OR o.employer_name ILIKE ${pattern})`)
  }
  if (query.source !== undefined) {
    filters.push(sql`EXISTS (SELECT 1 FROM job_opportunity_sources fs
                               JOIN job_source_records fr ON fr.id = fs.source_record_id
                              WHERE fs.opportunity_id = o.id AND fs.unlinked_at IS NULL
                                AND fr.source_url IS NOT NULL
                                AND ${textIn(sql`fr.source_type::text`, query.source)})`)
  }
  if (query.eligibility !== undefined) filters.push(textIn(sql`d.eligibility`, query.eligibility))
  if (query.availability !== undefined) {
    filters.push(textIn(sql`o.availability::text`, query.availability))
  }
  if (query.activity !== undefined) filters.push(textIn(sql`d.activity`, query.activity))
  if (query.seniorIds !== undefined) {
    filters.push(sql`EXISTS (SELECT 1 ${liveVersionRows(versions)}
                               AND ${uuidIn(sql`m.senior_id`, query.seniorIds)}
                               AND m.outcome IN ('LEAD', 'TRIAGE'))`)
  }
  // Salary (sources-17): one choice narrows, both choices are no condition. A monthly minimum always
  // comes with its currency (the schema refuses it alone): amounts in two currencies do not compare.
  if (query.salary?.length === 1) {
    filters.push(
      query.salary[0] === 'STATED'
        ? sql`o.salary_currency IS NOT NULL`
        : sql`o.salary_currency IS NULL`,
    )
  }
  if (query.salaryCurrency !== undefined) {
    filters.push(sql`o.salary_currency = ${query.salaryCurrency}`)
  }
  if (query.salaryMinMonthly !== undefined) {
    filters.push(sql`o.salary_monthly_top >= ${query.salaryMinMonthly}`)
  }
  return filters
}

/**
 * The filter part of a cursor's signature: list order must not matter (the schema fixes spelling).
 * The salary part (sources-17) is appended only when a salary filter is set, so a cursor issued
 * without one keeps the signature it had before the filter existed.
 */
export const filterIdentity = (query: JobQueueListQuery): readonly unknown[] => {
  const identity: unknown[] = [
    query.tab,
    query.search ?? null,
    [...(query.source ?? [])].sort(),
    [...(query.eligibility ?? [])].sort(),
    [...(query.availability ?? [])].sort(),
    [...(query.activity ?? [])].sort(),
    [...(query.seniorIds ?? [])].sort(),
  ]
  const salaryFiltered =
    query.salary !== undefined ||
    query.salaryCurrency !== undefined ||
    query.salaryMinMonthly !== undefined
  if (salaryFiltered) {
    identity.push([
      [...(query.salary ?? [])].sort(),
      query.salaryCurrency ?? null,
      query.salaryMinMonthly ?? null,
    ])
  }
  // Only a non-default sort joins the identity, so a relevance cursor keeps its signature.
  if (query.sort !== 'relevance') identity.push({ sort: query.sort })
  return identity
}

/**
 * The digest of a scope's policy inputs (stored on the generation, part of every cursor signature):
 * any change to the team, the rule version or a senior's live versions makes the generation and its
 * cursors stale. `versions` come sorted by senior id, from `loadRoster`.
 *
 * Backlog 352a: a TEAM / TEAMS scope also binds its live opportunity inputs version (rule version +
 * studio-wide keyword exclusions), which the triage-grant branch keys on, so a studio keyword change
 * makes the served order stale (a page-2 cursor answers 409) instead of lasting until expiry. STUDIO
 * keeps its exact digest: `triagePolicyVersion` folds it, and a change there would stale every live
 * grant on deploy.
 */
export function policySignature(
  scope: JobQueueViewScope,
  versions: readonly LiveSeniorVersion[],
): string {
  const team = scope.kind === 'TEAM' ? scope.teamId : scopeTeamIds(scope)
  const inputs =
    scope.kind === 'TEAM'
      ? [scope.inputsVersion]
      : scope.kind === 'TEAMS'
        ? scope.teams.map((t) => t.inputsVersion)
        : []
  return createHash('sha256')
    .update(JSON.stringify([scope.kind, team, MATCH_RULE_VERSION, versions, ...inputs]))
    .digest('hex')
}

/** A union's member team ids, in its order (a cursor of one team set never pages another); else null. */
export const scopeTeamIds = (scope: JobQueueViewScope): string[] | null =>
  scope.kind === 'TEAMS' ? scope.teams.map((t) => t.teamId) : null

/**
 * Backlog 425 — the triage policy version a team-triage grant is checked against: a positive 31-bit
 * fold (the `policy_version` int column) of the STUDIO policy signature (every roster senior's
 * profile, team ids included, and exclusion versions) and of the active membership of every live
 * team, SENIOR or DROP (`membershipDigest`, HR members included). A membership, senior-profile or exclusion
 * write changes it; it is derived on read, never stored, so no write path has to bump a counter.
 * shortcut: a fold can collide (2^-31 per change), letting one stale grant through; the grant is
 * still shown only through `visibleOpportunityPredicate`'s live checks. Store a counter if that matters.
 */
export function triagePolicyVersion(
  versions: readonly LiveSeniorVersion[],
  membershipDigest: string,
): number {
  const hex = createHash('sha256')
    .update(JSON.stringify([policySignature(STUDIO_SCOPE, versions), membershipDigest]))
    .digest('hex')
  return (Number.parseInt(hex.slice(0, 8), 16) % 0x7fffffff) + 1
}
