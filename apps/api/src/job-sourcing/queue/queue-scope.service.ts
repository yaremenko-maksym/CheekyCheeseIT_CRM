import { ForbiddenException, HttpStatus, Injectable, Logger } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { sql } from 'drizzle-orm'
import { apiError } from '../../common/api-error'
import { isDeadlock } from '../../database/pg-errors'
import {
  loadRoster,
  opportunityInputsVersion,
  previousOpportunityInputsVersion,
} from '../runtime/recompute-inputs'
import type { SqlExecutor } from '../scheduling/host-state'
import { scopeTeamId, type WriteScope } from './queue-actions'
import { triagePolicyVersion } from './queue-read-sql'
import {
  actorTeamTie,
  canonicalUuid,
  isJobQueueRole,
  isTeamScopedRole,
  type JobQueueScope,
  type JobQueueViewScope,
  type LiveSeniorVersion,
  NONE_SCOPE,
  selectScopeTeam,
  scopedTeamRowPredicate,
  STUDIO_SCOPE,
  type TeamScope,
  visibleOpportunityPredicate,
} from './queue-scope'

type Roster = Awaited<ReturnType<typeof loadRoster>>

/**
 * r5 Task 6.1 — resolves the viewer's queue scope and answers "may this scope see this
 * opportunity". RBAC lives HERE, not only on the controller decorator (the #157/#158 lesson):
 * Task 6.4's controller calls `resolve` on every request, and Task 6.2 / 6.3 read through
 * `visibleOpportunityPredicate` / `assertVisible` for the same scope.
 *
 * A malformed id never reaches a `::uuid` cast: it is a plain miss (404 / NONE) decided before
 * any query, so it cannot surface as a 503.
 *
 * POLICY UNAVAILABLE: if the roster or visibility query fails, the answer is
 * `JOB_QUEUE_POLICY_UNAVAILABLE` (503) — never a default scope and never "visible" — and the
 * failure is logged as error classes and the SQLSTATE code only (`describeFailure`), never a
 * message: a query error's message carries the SQL and its parameters.
 *
 * THE EXECUTOR IS A REQUIRED PARAMETER: a write passes its transaction (r5 Task 6.3), so a scope and
 * a visibility answer are read inside the write they authorize; a forgotten argument cannot silently
 * read outside it.
 */
@Injectable()
export class JobQueueScopeService {
  private readonly logger = new Logger(JobQueueScopeService.name)

  async resolve(
    user: SessionUser,
    requestedTeamId: string | undefined,
    db: SqlExecutor,
  ): Promise<JobQueueScope> {
    if (!isJobQueueRole(user.role)) throw new ForbiddenException()
    if (requestedTeamId === undefined && user.role === 'ADMIN') return STUDIO_SCOPE
    const requested = requestedTeamId === undefined ? undefined : canonicalUuid(requestedTeamId)
    if (requested === null) return NONE_SCOPE
    return this.policy(async () => {
      const allowed =
        user.role === 'ADMIN'
          ? await this.liveTeamIds(db, requested as string)
          : await this.ownTeamIdsOf(db, user)
      const teamId = selectScopeTeam(requested, allowed)
      if (teamId === null) return NONE_SCOPE
      return teamScope(await loadRoster(db), teamId)
    })
  }

  /**
   * task-hr-queue-all-teams — the scope a READ (list, card, continuations, senior picker) runs
   * under. An HR with two or more live teams who named none reads the union of those teams
   * (`TEAMS`, in their team order); everyone else reads exactly what `resolve` answers. Writes never
   * call this: they resolve one team (`resolve` / `resolveWrite`).
   */
  async resolveView(
    user: SessionUser,
    requestedTeamId: string | undefined,
    db: SqlExecutor,
  ): Promise<JobQueueViewScope> {
    const teams = await this.hrTeams(user, requestedTeamId, db)
    if (teams === null) return this.resolve(user, requestedTeamId, db)
    return fewerThanTwo(teams) ?? { kind: 'TEAMS', teams }
  }

  /**
   * The one team a WRITE names. Unchanged from `resolve` unless the HR reads a union (two or more
   * live teams, none named): then `pick` chooses one of the HR's teams (`firstWhere`,
   * `dismissalOwner`), so every row written still carries one concrete team.
   */
  async resolveWrite(
    user: SessionUser,
    requestedTeamId: string | undefined,
    db: SqlExecutor,
    pick: (teams: readonly TeamScope[]) => Promise<TeamScope>,
  ): Promise<JobQueueScope> {
    const teams = await this.hrTeams(user, requestedTeamId, db)
    if (teams === null) return this.resolve(user, requestedTeamId, db)
    return fewerThanTwo(teams) ?? pick(teams)
  }

  /**
   * The first team, in the HR's team order, that `accepts`; when none does, the first team, so the
   * write's own checks answer their usual 404 rather than a new refusal.
   */
  async firstWhere(
    teams: readonly TeamScope[],
    accepts: (team: TeamScope) => Promise<boolean>,
  ): Promise<TeamScope> {
    for (const team of teams) if (await accepts(team)) return team
    return firstTeam(teams)
  }

  /**
   * The team whose dismissal a union shows and `dismiss` / `undo` write: the first team holding a
   * live dismissal of the opportunity, else the first team that sees it. The card reads the version
   * of this same team, so an undo from the union never meets another team's row.
   */
  async dismissalOwner(
    teams: readonly TeamScope[],
    opportunityId: string,
    db: SqlExecutor,
  ): Promise<TeamScope> {
    const canonical = canonicalUuid(opportunityId)
    if (canonical !== null) {
      const { rows } = await this.policy(() =>
        db.execute(
          sql`SELECT d.team_id FROM job_queue_dismissals d
               WHERE d.opportunity_id = ${canonical}::uuid AND d.scope_kind = 'TEAM'
                 AND d.undone_at IS NULL
                 AND ${scopedTeamRowPredicate({ kind: 'TEAMS', teams }, sql`d.team_id`)}`,
        ),
      )
      const owner = firstHolding(teams, rows)
      if (owner !== undefined) return owner
    }
    return this.firstWhere(teams, (team) => this.isVisible(team, opportunityId, db))
  }

  /** Does this opportunity pass `visibleOpportunityPredicate` in `scope`? A malformed id: no. */
  async isVisible(
    scope: JobQueueViewScope,
    opportunityId: string,
    db: SqlExecutor,
  ): Promise<boolean> {
    const canonical = canonicalUuid(opportunityId)
    if (scope.kind === 'NONE' || canonical === null) return false
    const rows = await this.policy(async () => {
      const id = sql`${canonical}::uuid`
      const result = await db.execute(
        sql`SELECT 1 AS visible FROM job_opportunities o
             WHERE o.id = ${id} AND ${visibleOpportunityPredicate(scope, id)}`,
      )
      return result.rows
    })
    return rows.length > 0
  }

  /**
   * An HR who named no team: their live teams as TEAM scopes, read once (none, one, or a union);
   * anyone else: null, and `resolve` answers.
   */
  private async hrTeams(
    user: SessionUser,
    requestedTeamId: string | undefined,
    db: SqlExecutor,
  ): Promise<TeamScope[] | null> {
    // an ADMIN or a role outside the queue answers null: `resolve` then answers (STUDIO / 403)
    if (!isTeamScopedRole(user.role) || requestedTeamId !== undefined) return null
    return this.policy(async () => {
      const teamIds = await this.ownTeamIdsOf(db, user)
      if (teamIds.length === 0) return []
      const roster = await loadRoster(db)
      return teamIds.map((teamId) => teamScope(roster, teamId))
    })
  }

  /**
   * 404 `JOB_OPPORTUNITY_NOT_FOUND` unless the opportunity exists AND is visible in `scope` —
   * one answer for "does not exist", "not yours" and "not an id", so a viewer cannot probe
   * another team's queue. NONE and a malformed id answer without a query.
   */
  async assertVisible(
    scope: JobQueueViewScope,
    opportunityId: string,
    db: SqlExecutor,
  ): Promise<void> {
    if (!(await this.isVisible(scope, opportunityId, db))) throw notFound()
  }

  /**
   * The actor as the database has them NOW, and the scope's team: same role, not archived, the team
   * live and not archived, still a member (an HR) or still its manager (a MANAGER, `actorTeamTie`).
   * All `FOR SHARE` in the write's `tx`, so none of it can change under the write. Every miss is the
   * one 404. Shared by the queue's writes and the tailored-resume writes (#1621 SR-H-1).
   */
  async lockActor(tx: SqlExecutor, user: SessionUser, scope: WriteScope): Promise<void> {
    const actor = await this.policy(() =>
      tx.execute(
        sql`SELECT id FROM users
             WHERE id = ${user.id}::uuid AND role = ${user.role} AND archived_at IS NULL
               FOR SHARE`,
      ),
    )
    if (actor.rows.length === 0) throw notFound()
    if (scope.kind === 'TEAM' && !(await this.lockLiveTeam(tx, scope.teamId))) throw notFound()
    if (user.role === 'ADMIN') return
    const tie = await this.policy(() => tx.execute(actorTeamTie(user, scopeTeamId(scope))))
    if (tie.rows.length === 0) throw notFound()
  }

  /** A live team (SENIOR or DROP), locked `FOR SHARE` so an archival cannot commit under the write. */
  async lockLiveTeam(tx: SqlExecutor, teamId: string): Promise<boolean> {
    const team = await this.policy(() =>
      tx.execute(
        sql`SELECT id FROM teams
             WHERE id = ${teamId}::uuid AND archived_at IS NULL
               FOR SHARE`,
      ),
    )
    return team.rows.length > 0
  }

  /**
   * The teams an HR or a MANAGER may scope to. A MANAGER's are the live teams he manages
   * (`teams.manager_id`, manager-role plan PR 3b); a team row of his own grants nothing
   * (design §5: `TEAMMATE_ROLES` excludes MANAGER).
   */
  private ownTeamIdsOf(db: SqlExecutor, user: SessionUser): Promise<string[]> {
    return user.role === 'MANAGER'
      ? this.managedTeamIdsOf(db, user.id)
      : this.activeTeamIdsOf(db, user.id)
  }

  /** A MANAGER's live teams (either type), in the same stable order as an HR's. */
  private async managedTeamIdsOf(db: SqlExecutor, managerId: string): Promise<string[]> {
    const { rows } = await db.execute(
      sql`SELECT t.id FROM teams t
           WHERE t.manager_id = ${managerId}::uuid AND t.archived_at IS NULL
           ORDER BY t.created_at, t.id`,
    )
    return rows.map((r) => String(r['id']))
  }

  /** An HR's active teams: membership not left, team not archived (either type), stable order. */
  private async activeTeamIdsOf(db: SqlExecutor, userId: string): Promise<string[]> {
    const { rows } = await db.execute(
      sql`SELECT t.id, t.created_at FROM team_members tm
            JOIN teams t ON t.id = tm.team_id
           WHERE tm.user_id = ${userId}::uuid AND tm.left_at IS NULL
             AND t.archived_at IS NULL
           GROUP BY t.id, t.created_at
           ORDER BY t.created_at, t.id`,
    )
    return rows.map((r) => String(r['id']))
  }

  /** The team an ADMIN named, if it is live (not archived, either type); else nothing. */
  private async liveTeamIds(db: SqlExecutor, teamId: string): Promise<string[]> {
    const { rows } = await db.execute(
      sql`SELECT t.id FROM teams t
           WHERE t.id = ${teamId}::uuid AND t.archived_at IS NULL`,
    )
    return rows.map((r) => String(r['id']))
  }

  /**
   * The live input versions a read in `scope` compares match rows against: a TEAM scope's own (from
   * its `resolve`, no query); STUDIO's are every roster senior's, read here because `resolve` needs
   * no roster for an ADMIN. Never crosses a request, as the scope itself does not.
   */
  async liveVersions(
    scope: JobQueueViewScope,
    db: SqlExecutor,
  ): Promise<readonly LiveSeniorVersion[]> {
    if (scope.kind === 'TEAM') return scope.versions
    if (scope.kind === 'NONE') return []
    if (scope.kind === 'TEAMS') return unionVersions(scope.teams)
    const roster = await this.policy(() => loadRoster(db))
    return [...roster.versions].map(([seniorId, v]) => ({
      seniorId,
      profile: v.profile,
      exclusion: v.exclusion,
    }))
  }

  /**
   * Backlog 425 — the studio-wide triage policy version (`triagePolicyVersion`) for `versions`, the
   * STUDIO scope's `liveVersions` read through the same executor. The membership part is one
   * aggregate: every active member of every live team (SENIOR or DROP), in a stable order.
   */
  async triagePolicyVersion(
    versions: readonly LiveSeniorVersion[],
    db: SqlExecutor,
  ): Promise<number> {
    const { rows } = await this.policy(() =>
      db.execute(
        sql`SELECT md5(COALESCE(string_agg(tm.team_id::text || ':' || tm.user_id::text, ','
                                           ORDER BY tm.team_id, tm.user_id), '')) AS digest
              FROM team_members tm JOIN teams t ON t.id = tm.team_id
             WHERE tm.left_at IS NULL AND t.archived_at IS NULL`,
      ),
    )
    // An aggregate always answers one row; a missing digest is not a version, so fail closed.
    const digest = rows[0]?.['digest']
    if (typeof digest !== 'string')
      throw apiError('JOB_QUEUE_POLICY_UNAVAILABLE', HttpStatus.SERVICE_UNAVAILABLE)
    return triagePolicyVersion(versions, digest)
  }

  /**
   * Runs a policy read; a failure is `JOB_QUEUE_POLICY_UNAVAILABLE`, never a default answer. A
   * deadlock is not an answer about the policy: it passes through, for the writer's one rerun.
   */
  async policy<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err: unknown) {
      if (isDeadlock(err)) throw err
      this.logger.error(`queue policy evaluation failed: ${describeFailure(err)}`)
      throw apiError('JOB_QUEUE_POLICY_UNAVAILABLE', HttpStatus.SERVICE_UNAVAILABLE)
    }
  }
}

/**
 * A team's TEAM scope from one roster load: the team's matchable seniors (active, non-archived
 * SENIOR, in the team) with their LIVE input versions, from the same `loadRoster` /
 * `rosterVersions` the recompute worker stamps match rows with — so a row is visible only while it
 * still describes the live roster (SR-M-2) — and the live opportunity inputs version from the same
 * load, with its previous-record-format twin, for the grant and subscription branches (SR-M-1,
 * CR-M-2).
 */
function teamScope(roster: Roster, teamId: string): TeamScope {
  const inTeam = new Set(
    roster.profiles.filter((p) => p.teamIds.includes(teamId)).map((p) => p.seniorId),
  )
  // `versions` follows the roster order (by senior id); a senior without a row grants nothing.
  const versions = [...roster.versions]
    .filter(([seniorId]) => inTeam.has(seniorId))
    .map(([seniorId, v]) => ({ seniorId, profile: v.profile, exclusion: v.exclusion }))
  return {
    kind: 'TEAM',
    teamId,
    seniorIds: versions.map((v) => v.seniorId),
    versions,
    inputsVersion: opportunityInputsVersion(roster.exclusions),
    previousInputsVersion: previousOpportunityInputsVersion(roster.exclusions),
  }
}

/** The member teams' seniors, each once (a senior may sit in two of them), sorted by senior id. */
function unionVersions(teams: readonly TeamScope[]): LiveSeniorVersion[] {
  const bySenior = new Map(teams.flatMap((t) => t.versions.map((v) => [v.seniorId, v] as const)))
  return [...bySenior.keys()].sort().map((id) => bySenior.get(id) as LiveSeniorVersion)
}

/** An HR's own scope when they have no live team (NONE) or one (that TEAM); null for a union. */
function fewerThanTwo(teams: readonly TeamScope[]): JobQueueScope | null {
  const [first, second] = teams
  if (first === undefined) return NONE_SCOPE
  return second === undefined ? first : null
}

/** A union's first team. A union has two or more, so an empty list is a caller's bug, not a 404. */
export function firstTeam(teams: readonly TeamScope[]): TeamScope {
  const [first] = teams
  if (first === undefined) throw new Error('a union of HR teams is never empty')
  return first
}

/** The first team, in the union's order, whose id a query answered in `team_id`; none: undefined. */
export function firstHolding(
  teams: readonly TeamScope[],
  rows: readonly Record<string, unknown>[],
): TeamScope | undefined {
  const held = new Set(rows.map((r) => String(r['team_id'])))
  return teams.find((t) => held.has(t.teamId))
}

/**
 * The error's class and SQLSTATE/errno-shaped `code` (a raw pg `DatabaseError` carries it on itself,
 * SR-L-5), plus its cause's class and `code` when present (drizzle's wrapper) — NEVER a message
 * (SR-L-3): drizzle's `DrizzleQueryError` message is `Failed query: <sql>\nparams: <params>`, and
 * those params are team, senior and user ids and version hashes.
 */
export function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return typeof err
  const cause: unknown = err.cause
  const parts = [err.constructor.name]
  const own = sqlState(err)
  if (own !== null) parts.push(`code ${own}`)
  if (cause instanceof Error) parts.push(`cause ${cause.constructor.name}`)
  const inner = sqlState(cause)
  if (inner !== null) parts.push(`cause code ${inner}`)
  return parts.join(', ')
}

/** A SQLSTATE or an errno name (`ECONNRESET`), never free text that could carry data (SR-L-6). */
const SQLSTATE_OR_ERRNO = /^[0-9A-Z_]{1,32}$/

const sqlState = (value: unknown): string | null => {
  const code = (value as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' && SQLSTATE_OR_ERRNO.test(code) ? code : null
}

const notFound = () => apiError('JOB_OPPORTUNITY_NOT_FOUND', HttpStatus.NOT_FOUND)
