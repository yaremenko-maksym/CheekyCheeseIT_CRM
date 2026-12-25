import { type SQL, sql } from 'drizzle-orm'
import { MATCH_RULE_VERSION, REPRESENTATIVE_EXPIRY_PASSED } from '../runtime/recompute-inputs'

/**
 * r5 Task 6.1 — queue visibility: WHO may see WHICH part of the `/job-queue`.
 *
 * Owner decisions (2026-10-18): submissions are per senior, teams are invisible to each other,
 * there is no global "taken" state. So a viewer always works inside exactly ONE scope:
 *
 *   STUDIO  an ADMIN without a `teamId` — the whole studio, triage included;
 *   TEAM    one team: an HR who is a CURRENT active member of it, or an ADMIN who named it;
 *   NONE    everything else that is allowed to ask (an HR with no active team, or one naming a
 *           team they do not belong to). NONE is indistinguishable from an empty queue: empty
 *           lists and counts, the same `JOB_OPPORTUNITY_NOT_FOUND` 404 on a detail or action.
 *
 * Every scope is resolved per request from the live roster (C-09: the team query lives in
 * job-sourcing, never imported from finance; `getActiveTeamPeers` is a merged union without team
 * ids and is not used for scope).
 *
 * A SCOPE IS PER REQUEST AND MUST NEVER BE CACHED (SR-L-2): the actor's membership, the team's
 * liveness and the seniors' live versions are checked only in `JobQueueScopeService.resolve`.
 * Keeping a scope across requests (a session, a memo, a Redis entry) would keep serving a team
 * the actor has left and versions that have since gone stale.
 */
export type JobQueueScope =
  | { readonly kind: 'STUDIO' }
  | {
      readonly kind: 'TEAM'
      readonly teamId: string
      /** The team's active, non-archived SENIOR-role members at resolve time, sorted by id. */
      readonly seniorIds: readonly string[]
      /**
       * Each of those seniors' LIVE input versions (`rosterVersions`), sorted by senior id. A
       * match row grants visibility only when its stored versions equal these (SR-M-2).
       */
      readonly versions: readonly LiveSeniorVersion[]
      /**
       * The LIVE `opportunityInputsVersion` (rule version + studio-wide keyword exclusions). A
       * grant shows an opportunity only while its recorded inputs version equals this or
       * `previousInputsVersion` (SR-M-1, CR-M-2).
       */
      readonly inputsVersion: string
      /**
       * `previousOpportunityInputsVersion` from the same load: a grant also shows a row stamped
       * under the previous record format, whose verdict a format bump does not change (CR-M-2).
       */
      readonly previousInputsVersion: string
    }
  | { readonly kind: 'NONE' }

/** One team's scope, the member of a `TEAMS` view. */
export type TeamScope = Extract<JobQueueScope, { kind: 'TEAM' }>

/**
 * task-hr-queue-all-teams — what a READ may run under. `TEAMS` is an HR with two or more live
 * teams who named none: the union (OR) of those teams' TEAM scopes, in the HR's team order. It is
 * never STUDIO (no suppressed items, no other team's rows), and it never reaches a write: writes
 * take `JobQueueScope` (`resolve`), so the compiler refuses a union wherever a row is written.
 */
export type JobQueueViewScope =
  JobQueueScope | { readonly kind: 'TEAMS'; readonly teams: readonly TeamScope[] }

export interface LiveSeniorVersion {
  readonly seniorId: string
  readonly profile: string
  readonly exclusion: string
}

export const STUDIO_SCOPE: JobQueueScope = { kind: 'STUDIO' }
export const NONE_SCOPE: JobQueueScope = { kind: 'NONE' }

/**
 * The roles that may use the queue at all. Every other role is a 403, not an empty scope.
 * Manager-role plan PR 3b: a MANAGER works like an HR, scoped to the live teams he manages
 * (`teams.manager_id`), never STUDIO.
 */
export const JOB_QUEUE_ROLES = ['ADMIN', 'HR', 'MANAGER'] as const
export type JobQueueRole = (typeof JOB_QUEUE_ROLES)[number]

export function isJobQueueRole(role: string): role is JobQueueRole {
  return (JOB_QUEUE_ROLES as readonly string[]).includes(role)
}

/** A queue role that works inside its own teams (TEAM, a TEAMS union or NONE), never STUDIO. */
export function isTeamScopedRole(role: string): boolean {
  return role === 'HR' || role === 'MANAGER'
}

/**
 * The row that ties a team-scoped writer to the write's team, `FOR SHARE` so it cannot change under
 * the write: an HR's active membership; a MANAGER's own team (`teams.manager_id`, manager-role plan
 * PR 3b — a membership row of his grants nothing). No row: the write answers 404.
 */
export function actorTeamTie(actor: { id: string; role: string }, teamId: string | null): SQL {
  if (actor.role === 'MANAGER')
    return sql`SELECT id FROM teams
                WHERE id = ${teamId}::uuid AND manager_id = ${actor.id}::uuid
                  FOR SHARE`
  return sql`SELECT id FROM team_members
              WHERE team_id = ${teamId}::uuid AND user_id = ${actor.id}::uuid
                AND left_at IS NULL
                FOR SHARE`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The canonical (lowercase) form of a UUID, or `null` when it is not one. Checked BEFORE any
 * `::uuid` cast, so a malformed id is a plain miss (404 / NONE) rather than a Postgres 22P02 that
 * the fail-closed wrapper would turn into a 503.
 */
export function canonicalUuid(value: string): string | null {
  return UUID.test(value) ? value.toLowerCase() : null
}

/**
 * The team a TEAM-or-NONE scope resolves to. `allowedTeamIds` is what the actor may scope to, in
 * stable order and in the database's canonical lowercase form (an HR: their active teams; an
 * ADMIN: the one team they named, if it is live). No requested team = the first allowed one. A
 * requested team outside the allowed list is `null` (the NONE scope) — never a fallback to
 * another team, never an error that would confirm the team exists. The requested id is compared
 * case-insensitively, so an uppercase spelling of a valid UUID is the same team.
 */
export function selectScopeTeam(
  requestedTeamId: string | undefined,
  allowedTeamIds: readonly string[],
): string | null {
  const teamId = requestedTeamId?.toLowerCase() ?? allowedTeamIds[0]
  return allowedTeamIds.find((allowed) => allowed === teamId) ?? null
}

/** A team of either type (SENIOR or DROP) is a queue scope while it is not archived. */
const liveTeam = (alias: string, teamId: string) =>
  sql`EXISTS (SELECT 1 FROM teams ${sql.raw(alias)}
               WHERE ${sql.raw(alias)}.id = ${teamId}::uuid
                 AND ${sql.raw(alias)}.archived_at IS NULL)`

/**
 * The SQL predicate "the opportunity whose id is `opportunityId` is visible in `scope`" — the one
 * place list, card and action reads take their visibility from (Task 6.2 / 6.3).
 *
 * TEAM — the team itself must be live (not archived; SENIOR or DROP type), re-checked here in EVERY
 * branch, and then one of:
 *   LEAD   a LEAD match at the opportunity's CURRENT revision, whose `senior_profile_version`,
 *          `exclusion_version` and `rule_version` equal the senior's LIVE versions (passed in from
 *          `resolve`; a senior with no live version row grants nothing), for a senior who is
 *          right now an active, non-archived SENIOR member of the team; or
 *   GRANT  an unrevoked, unexpired explicit triage grant for the team, on an opportunity that is
 *          not CLOSED / EXPIRED and was evaluated OPEN at its CURRENT revision against the LIVE
 *          inputs (SR-M-1 / SR-M-2, owner decisions 2026-11-04). `evaluated_revision`,
 *          `evaluation_verdict` and `evaluated_inputs_version` are written by `installMatches`
 *          with the match rows, including when there are no rows. A revision bump, a studio-wide
 *          keyword exclusion change or a rule deploy hides the item at once, until its recompute
 *          at the new inputs; NULL (never evaluated) hides it: this fails closed. A record-format
 *          bump alone does not hide it: the inputs version of the previous format, at the same
 *          live rule and keywords, is accepted too (CR-M-2). The verdict is
 *          opportunity-level (`opportunityVerdict`): a per-senior stop-list is
 *          `SCOPED_RESTRICTIONS` and does not hide the opportunity from the team, owner A1g. The
 *          grant itself is revision-independent: the schema states no revision rule for it. An OPEN
 *          verdict is also checked live against the posting's expiry (backlog 350): once the
 *          representative revision's `EXPIRY` date passes, the grant shows nothing (fails closed)
 *          until the reconciliation sweep re-evaluates it.
 *   SUBSCRIPTION  an unrevoked, unexpired standing triage subscription of the team
 *          (`job_team_triage_subscriptions`, r5 Task 6.4c) whose `role_family` equals the
 *          opportunity's persisted layer-1 `role_family` (NULL — never evaluated or UNKNOWN —
 *          never matches) and whose `source_types`, when not empty, contain the type of an ACTIVE
 *          linked source record (ACTIVE = the link's `unlinked_at IS NULL` only: the contract keys
 *          on the live link, and source or record activity upstream is deliberately not part of
 *          it); on an opportunity whose employer is VERIFIED (an unverifiable item
 *          reaches a team only through an explicit grant, r5 Task 1.2 SR-L-2) and that passes the
 *          grant branch's availability, OPEN-at-current-revision-and-live-inputs and expiry rule. The
 *          role family is written with that evaluation record, so it is the current revision's.
 *   MANUAL a card an HR / ADMIN created by hand for this team (`manual_team_id`, r5 Phase 6),
 *          while the team is live. A manual card is its team's ONLY: the three branches above never
 *          show it to anyone else, even if it is later evaluated or granted.
 * A TRIAGE / unknown-stack verdict alone grants nothing (data quality, not a grant). No branch
 * shows an opportunity an ADMIN has SUPPRESSED (`notSuppressed`, r5 Task 6.4).
 *
 * STUDIO: every opportunity (ADMIN studio triage), a suppressed one included, so an ADMIN still
 * opens it by id. NONE: nothing.
 */
export function visibleOpportunityPredicate(scope: JobQueueViewScope, opportunityId: SQL): SQL {
  if (scope.kind === 'STUDIO') return sql`TRUE`
  if (scope.kind === 'NONE') return sql`FALSE`
  if (scope.kind === 'TEAMS')
    return anyTeam(scope, (team) => visibleOpportunityPredicate(team, opportunityId))
  const versions = JSON.stringify(
    scope.versions.map((v) => ({
      senior_id: v.seniorId,
      profile: v.profile,
      exclusion: v.exclusion,
    })),
  )
  return sql`((((EXISTS (SELECT 1 FROM job_opportunity_matches m
                        JOIN job_opportunities mo ON mo.id = m.opportunity_id
                        JOIN users u ON u.id = m.senior_id
                        JOIN team_members tm ON tm.user_id = u.id
                        JOIN jsonb_to_recordset(${versions}::jsonb)
                             AS v(senior_id uuid, profile text, exclusion text)
                          ON v.senior_id = m.senior_id
                       WHERE m.opportunity_id = ${opportunityId}
                         AND m.outcome = 'LEAD'
                         AND m.opportunity_revision = mo.revision
                         AND m.senior_profile_version = v.profile
                         AND m.exclusion_version = v.exclusion
                         AND m.rule_version = ${MATCH_RULE_VERSION}
                         AND u.role = 'SENIOR' AND u.archived_at IS NULL
                         AND tm.team_id = ${scope.teamId}::uuid AND tm.left_at IS NULL
                         AND ${liveTeam('lt', scope.teamId)})
           OR EXISTS (SELECT 1 FROM job_opportunity_team_triage g
                        JOIN job_opportunities gop ON gop.id = g.opportunity_id
                       WHERE g.opportunity_id = ${opportunityId}
                         AND g.team_id = ${scope.teamId}::uuid
                         AND g.revoked_at IS NULL
                         AND g.expires_at > clock_timestamp()
                         AND gop.availability NOT IN ('CLOSED', 'EXPIRED')
                         AND gop.evaluated_revision = gop.revision
                         AND gop.evaluation_verdict = 'OPEN'
                         AND gop.evaluated_inputs_version IN (${scope.inputsVersion}, ${scope.previousInputsVersion})
                         AND NOT EXISTS (SELECT 1 FROM job_opportunities o
                                          WHERE o.id = gop.id AND ${REPRESENTATIVE_EXPIRY_PASSED})
                         AND ${liveTeam('gt', scope.teamId)})
           OR EXISTS (SELECT 1 FROM job_opportunities sop
                        JOIN job_team_triage_subscriptions s ON s.role_family = sop.role_family
                       WHERE sop.id = ${opportunityId}
                         AND s.team_id = ${scope.teamId}::uuid
                         AND s.revoked_at IS NULL
                         AND s.expires_at > clock_timestamp()
                         AND (cardinality(s.source_types) = 0
                              OR EXISTS (SELECT 1 FROM job_opportunity_sources sl
                                           JOIN job_source_records sr ON sr.id = sl.source_record_id
                                          WHERE sl.opportunity_id = sop.id
                                            AND sl.unlinked_at IS NULL
                                            AND sr.source_type = ANY (s.source_types)))
                         AND sop.employer_verified = true
                         AND sop.availability NOT IN ('CLOSED', 'EXPIRED')
                         AND sop.evaluated_revision = sop.revision
                         AND sop.evaluation_verdict = 'OPEN'
                         AND sop.evaluated_inputs_version IN (${scope.inputsVersion}, ${scope.previousInputsVersion})
                         AND NOT EXISTS (SELECT 1 FROM job_opportunities o
                                          WHERE o.id = sop.id AND ${REPRESENTATIVE_EXPIRY_PASSED})
                         AND ${liveTeam('st', scope.teamId)}))
             AND NOT EXISTS (SELECT 1 FROM job_opportunities mn
                              WHERE mn.id = ${opportunityId}
                                AND mn.manual_team_id IS NOT NULL))
           OR EXISTS (SELECT 1 FROM job_opportunities mc
                       WHERE mc.id = ${opportunityId}
                         AND mc.manual_team_id = ${scope.teamId}::uuid
                         AND ${liveTeam('mt', scope.teamId)}))
           AND ${notSuppressed(opportunityId)})`
}

/**
 * r5 Task 6.4 — an ADMIN's SUPPRESSED action row takes the opportunity down for every TEAM scope:
 * list, card, continuations, duplicates, publish and every write that checks visibility. The action
 * row is the whole record (no entity holds suppression state), and the log is append-only, so a
 * suppression stays until the action retention purges its row; there is no un-suppress. Binds no
 * parameter, so it leaves the numbering of the predicate it is appended to unchanged.
 */
const notSuppressed = (opportunityId: SQL): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM job_queue_actions sup
                   WHERE sup.opportunity_id = ${opportunityId} AND sup.kind = 'SUPPRESSED')`

/**
 * May the opportunity appear as a row of a LIST (Task 6.2)? TEAM: exactly when it is visible.
 * STUDIO: everything except an opportunity whose latest evaluation at its CURRENT revision excluded
 * it for everyone («EXCLUDED is never listed») and one an ADMIN has SUPPRESSED (a takedown is not
 * listed either, r5 Task 6.4); an ADMIN still opens both by id, and one not yet evaluated at this
 * revision stays listed, as triage. Lives here so the verdict columns are read
 * in this file only. NONE: nothing.
 */
export function listableOpportunityPredicate(scope: JobQueueViewScope, opportunityId: SQL): SQL {
  if (scope.kind !== 'STUDIO') return visibleOpportunityPredicate(scope, opportunityId)
  // Senior roles PR 4: only a vacancy with known IT roles is listed, even before its first
  // evaluation; PENDING / UNCLEAR / NON_IT / OUT_OF_SCOPE and a not-yet-backfilled NULL fail
  // closed. A manual card is never match-evaluated and a person placed it: its role status does not
  // hide it.
  return sql`(NOT EXISTS (SELECT 1 FROM job_opportunities xo
                          WHERE xo.id = ${opportunityId}
                            AND xo.evaluated_revision = xo.revision
                            AND xo.evaluation_verdict = 'EXCLUDED')
             AND EXISTS (SELECT 1 FROM job_opportunities ro
                          WHERE ro.id = ${opportunityId}
                            AND (ro.role_status IN ('RULE', 'AI') OR ro.manual_team_id IS NOT NULL))
             AND ${notSuppressed(opportunityId)})`
}

/**
 * The SQL predicate for a TEAM-carrying row of the queue store (assignments, dismissals,
 * actions, generations): an HR reads only their team's rows, an ADMIN in STUDIO may span teams,
 * an ADMIN who named a team reads that team's, NONE reads nothing. Pass the row's `team_id` (or
 * `subject_team_id`) column expression.
 */
export function scopedTeamRowPredicate(scope: JobQueueViewScope, teamIdColumn: SQL): SQL {
  if (scope.kind === 'STUDIO') return sql`TRUE`
  if (scope.kind === 'NONE') return sql`FALSE`
  if (scope.kind === 'TEAMS')
    return anyTeam(scope, (team) => scopedTeamRowPredicate(team, teamIdColumn))
  return sql`${teamIdColumn} = ${scope.teamId}::uuid`
}

/** The OR of one predicate over a union's member teams; a union always has two or more. */
const anyTeam = (
  scope: Extract<JobQueueViewScope, { kind: 'TEAMS' }>,
  each: (team: TeamScope) => SQL,
): SQL => sql`(${sql.join(scope.teams.map(each), sql` OR `)})`

/**
 * The possible-duplicate set as a join condition between two `job_opportunities` aliases: the
 * copy is the target itself, or shares the resolver's candidate key (employer key + title key,
 * `idx_job_opportunities_candidate_key`), which an unknown employer does not have. No relation
 * stores "possible duplicate", so every reader of the set uses this one definition. The aliases
 * are SQL identifiers written by the caller, never input.
 */
export function possibleDuplicateJoin(targetAlias: string, copyAlias: string): SQL {
  const t = sql.raw(targetAlias)
  const d = sql.raw(copyAlias)
  return sql`(${d}.id = ${t}.id
              OR (${t}.employer_key IS NOT NULL AND ${d}.employer_key = ${t}.employer_key
                  AND ${d}.title_key = ${t}.title_key))`
}

export interface GenerationHead {
  readonly scopeKind: 'TEAM' | 'STUDIO'
  readonly teamId: string | null
  readonly status: 'BUILDING' | 'PUBLISHED' | 'INVALIDATED'
  readonly expiresAt: Date
}

/**
 * May this published generation be served to this scope? A STUDIO generation only to the STUDIO
 * scope (an ADMIN), a TEAM generation only to that same team's scope; only PUBLISHED; and an
 * expired one (`expires_at <= now`) never — even while it is still its scope's published row
 * (SR-L-3), the caller answers refresh-required.
 */
export function isGenerationServable(
  scope: JobQueueScope,
  generation: GenerationHead,
  now: Date,
): boolean {
  if (generation.status !== 'PUBLISHED') return false
  if (generation.expiresAt.getTime() <= now.getTime()) return false
  if (scope.kind === 'STUDIO') return generation.scopeKind === 'STUDIO'
  // Stryker disable next-line ConditionalExpression,StringLiteral: equivalent — a NONE scope has no teamId, so the TEAM comparison below is already false for it; the line narrows the type and states the rule
  if (scope.kind === 'NONE') return false
  return generation.scopeKind === 'TEAM' && generation.teamId === scope.teamId
}
