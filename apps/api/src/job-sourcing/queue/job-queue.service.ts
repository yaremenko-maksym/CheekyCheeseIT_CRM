import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  DESCRIPTION_MD_MAX,
  type JobQueueCardResponseDto,
  jobQueueCardResponseSchema,
  type JobQueueListQuery,
  type JobQueueListResponseDto,
  jobQueueListResponseSchema,
  type JobQueueScopeQuery,
  JOB_QUEUE_SENIOR_OPTIONS_MAX,
  type JobQueueSeniorOptionsResponseDto,
  jobQueueSeniorsContinuationSchema,
  jobQueueSourcesContinuationSchema,
  MAX_STACK_KEYWORD_CHARS,
  MAX_STACK_KEYWORDS,
  type SessionUser,
  type SourcingNotice,
  type TechnicalRole,
} from '@crm/shared'
import { sql, type SQL } from 'drizzle-orm'
import { apiError } from '../../common/api-error'
import type { Env } from '../../config/env'
import { DatabaseService } from '../../database/database.service'
import { engagementFormOf } from '../funnel/layer1'
import { readSourcingNotice } from '../sourcing-notice'
import type { SqlExecutor } from '../scheduling/host-state'
import {
  assertCursorCurrent,
  parseCursor,
  refreshRequired,
  requestSignature,
  signCursor,
} from './queue-cursor'
import {
  currentGeneration,
  GENERATION_POLICY,
  type GenerationRow,
  generationById,
  publishedGeneration,
} from './queue-generation'
import {
  cardRow,
  duplicateRows,
  filterIdentity,
  listFilters,
  policySignature,
  queueRowColumns,
  queueRowJoins,
  scopeTeamIds,
  seniorOptionRows,
  seniorRows,
  seniorTotal,
  sourceRows,
  sourceTotal,
  triageGrantableRow,
  uuidMatch,
} from './queue-read-sql'
import {
  canonicalUuid,
  isGenerationServable,
  type JobQueueScope,
  type JobQueueViewScope,
  listableOpportunityPredicate,
  type LiveSeniorVersion,
  STUDIO_SCOPE,
} from './queue-scope'
import { JobQueueScopeService } from './queue-scope.service'
import {
  iso,
  clipped,
  count,
  toListItem,
  noMatchReason,
  toSenior,
  toSource,
} from './job-queue.mapping'
import type { Row, SeniorsPage, SourcesPage } from './job-queue.mapping'

export {
  toListItem,
  matchFacts,
  skillOverlapOf,
  relevancePercentOf,
  matchEvidence,
  noMatchReason,
  toSubmission,
  toAvailability,
} from './job-queue.mapping'

/** Wire bounds (`jobQueueCardResponseSchema`): the previews are this long, then continue. */
export const SENIOR_PREVIEW_MAX = 200
export const SOURCE_PREVIEW_MAX = 20
const DUPLICATE_PREVIEW_MAX = 5

/** A fresh object per call: a shared one could be mutated by one caller and leak to the next. */
const emptyList = (sourcingNotice: SourcingNotice): JobQueueListResponseDto => ({
  items: [],
  nextCursor: null,
  counts: { NEW: 0, SUBMITTED: 0, HIDDEN: 0 },
  generation: null,
  sourcingNotice,
})

/**
 * r5 Task 6.2 — the queue's list and card. Every public method resolves the scope for THIS request
 * (never cached, SR-L-2), so RBAC holds here and not only on the Task 6.4 controller decorator.
 * Visibility comes only from `queue-scope.ts`; `queue-read-sql.ts` documents how each field is scoped.
 *
 * Counts deliberately differ from a full recount: they are the entries of the served generation that
 * are STILL authorized, in their CURRENT workflow state (so a submission or a revoked grant shows at
 * once), and an opportunity that first appeared after the generation counts only from the next one,
 * just as it pages only from then. They are not narrowed by filters.
 */
@Injectable()
export class JobQueueService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(JobQueueScopeService) private readonly scopes: JobQueueScopeService,
    @Optional() @Inject(ConfigService) private readonly config?: ConfigService<Env, true>,
  ) {}

  /** Optional only for the module-wiring specs, as in the crons: with no key, no cursor is issued or honoured. */
  private get secret(): string {
    const secret = this.config?.get('SESSION_SECRET', { infer: true })
    if (!secret) throw apiError('JOB_QUEUE_POLICY_UNAVAILABLE', HttpStatus.SERVICE_UNAVAILABLE)
    return secret
  }

  async list(user: SessionUser, query: JobQueueListQuery): Promise<JobQueueListResponseDto> {
    const scope = await this.scopes.resolveView(user, query.teamId, this.database.db)
    // Checked before any data SQL, and answered the same for a NONE scope.
    const cursor = query.cursor === undefined ? null : parseCursor(query.cursor, 'L', this.secret)
    // The notice is global state with no team data in it (H.8), so a NONE scope carries it too.
    if (scope.kind === 'NONE') return emptyList(await readSourcingNotice(this.database.db))
    const versions = await this.scopes.liveVersions(scope, this.database.db)
    const policy = policySignature(scope, versions)
    const now = new Date()
    // A union pages its member teams' own generations: their ids are part of the signature, so a
    // cursor dies with any one of them (a member republished, expired or purged).
    const unionGenerations =
      scope.kind === 'TEAMS' ? await this.memberGenerations(scope.teams, cursor === null, now) : []
    const signature = requestSignature([
      user.id,
      policy,
      ...unionGenerations,
      ...filterIdentity(query),
    ])
    if (cursor !== null) assertCursorCurrent(cursor, signature, now)

    // Publishing writes, so it stays outside the read snapshot below.
    const generationIds =
      scope.kind === 'TEAMS'
        ? unionGenerations
        : [
            cursor?.g ??
              (
                await this.scopes.policy(() =>
                  currentGeneration(this.database, scope, versions, policy, now),
                )
              ).id,
          ]
    const members = scope.kind === 'TEAMS' ? scope.teams : [scope]
    // One snapshot: a publish that commits between these statements purges the generation for the
    // next request, never halfway through this one (a 200 with an empty page and zero counts).
    const read = await this.scopes.policy(() =>
      this.database.db.transaction(
        (tx) => readPage(tx, scope, versions, members, generationIds, query, cursor?.k ?? -1, now),
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      ),
    )
    // A generation superseded, expired or purged since it was chosen, or never this scope's.
    if (read === null) throw refreshRequired()

    const { generation, tally, rows } = read
    const page = rows.slice(0, query.limit)
    const sourcingNotice = await readSourcingNotice(this.database.db)
    return jobQueueListResponseSchema.parse({
      sourcingNotice,
      items: page.map(toListItem),
      counts: {
        NEW: count(tally['new']),
        SUBMITTED: count(tally['submitted']),
        HIDDEN: count(tally['hidden']),
      },
      generation: {
        ruleVersion: generation.ruleVersion,
        evaluatedAt: generation.evaluatedAt.toISOString(),
        capped: tally['capped'] === true,
      },
      nextCursor:
        rows.length > query.limit
          ? signCursor(
              {
                t: 'L',
                g: generation.id,
                k: Number((page[page.length - 1] as Row)['order_key']),
                s: signature,
                e: Math.floor(generation.expiresAt.getTime() / 1000),
              },
              this.secret,
            )
          : null,
    })
  }

  /**
   * A union's member generations, one per team in its order: published on the spot for a first
   * page; for a cursor page only looked up, never published — a member without its servable
   * generation is refresh-required, as a single team's cursor is.
   */
  private async memberGenerations(
    teams: readonly JobQueueScope[],
    publish: boolean,
    now: Date,
  ): Promise<string[]> {
    const ids: string[] = []
    for (const team of teams) {
      const versions = await this.scopes.liveVersions(team, this.database.db)
      const policy = policySignature(team, versions)
      const generation = await this.scopes.policy(() =>
        publish
          ? currentGeneration(this.database, team, versions, policy, now)
          : publishedGeneration(this.database.db, team, policy, now),
      )
      if (generation === null) throw refreshRequired()
      ids.push(generation.id)
    }
    return ids
  }

  /**
   * ADMIN only, in any view scope (SPEC-H-1): what the «Призначити команді…» grant needs. The grant
   * always runs under STUDIO, so both are read for the STUDIO roster even when the ADMIN views one
   * team: the studio-wide policy version it must send back (backlog 425), and whether the grant
   * would accept the item, by the grant's own eligibility fragment (CR-M-1).
   */
  private async triageGrant(
    scope: JobQueueViewScope,
    versions: readonly LiveSeniorVersion[],
    id: string,
    manual: boolean,
  ): Promise<{ triagePolicyVersion: number; triageGrantable: boolean }> {
    const db = this.database.db
    const studio =
      scope.kind === 'STUDIO' ? versions : await this.scopes.liveVersions(STUDIO_SCOPE, db)
    // a manual card is never grantable (the grant's first refusal): its eligibility is not read
    const grantable =
      !manual &&
      (await this.scopes.policy(() => db.execute(triageGrantableRow(studio, id)))).rows[0]?.[
        'grantable'
      ] === true
    return {
      triagePolicyVersion: await this.scopes.triagePolicyVersion(studio, db),
      triageGrantable: grantable,
    }
  }

  /** The latest canonical facts of one visible opportunity. A miss of any kind is the same 404. */
  async card(
    user: SessionUser,
    opportunityId: string,
    query: Pick<JobQueueScopeQuery, 'teamId'> = {},
  ): Promise<JobQueueCardResponseDto> {
    const scope = await this.scopes.resolveView(user, query.teamId, this.database.db)
    await this.scopes.assertVisible(scope, opportunityId, this.database.db)
    const id = canonicalUuid(opportunityId) as string
    const versions = await this.scopes.liveVersions(scope, this.database.db)
    const signature = continuationSignature(user, scope, versions, id)
    // A union carries the dismissal of the one team `dismiss` / `undo` would name.
    const owner =
      scope.kind === 'TEAMS'
        ? await this.scopes.dismissalOwner(scope.teams, id, this.database.db)
        : scope
    const facts = await this.scopes.policy(async () => {
      const { rows } = await this.database.db.execute(cardRow(scope, versions, id, owner))
      const row = rows[0]
      if (row === undefined) return null
      return {
        row,
        seniors: await this.seniorsPage(scope, versions, id, signature, undefined),
        sources: await this.sourcesPage(id, signature, undefined),
        possibleDuplicates: await this.duplicates(scope, id),
      }
    })
    // Visible a moment ago, or without any active source link: the same answer as a miss.
    if (facts === null) throw notFound()
    const { row, ...parts } = facts
    const triage =
      user.role === 'ADMIN'
        ? await this.triageGrant(scope, versions, id, row['manual_team_id'] != null)
        : {}
    return jobQueueCardResponseSchema.parse({
      ...triage,
      ...toListItem(row),
      descriptionMd: String(row['description'] ?? '').slice(0, DESCRIPTION_MD_MAX),
      newerThanList: row['newer_than_list'] === true,
      ...parts,
      lastSeenAt: iso(row['last_observed_at']),
      // each token once: the card keys its chips by the keyword
      stackKeywords: [
        ...new Set(
          (Array.isArray(row['stack_keywords']) ? row['stack_keywords'] : []).map((k) =>
            String(k).slice(0, MAX_STACK_KEYWORD_CHARS),
          ),
        ),
      ].slice(0, MAX_STACK_KEYWORDS),
      noMatchReason: noMatchReason(row),
      // `->>` yields text or NULL; the function owns the null case
      engagementForm: engagementFormOf(row['employment_type'] as string | null),
      dismissal:
        // A NONE scope never gets this far: `resolve` / `assertVisible` refuse it first.
        row['dismissal_version'] == null || owner.kind === 'NONE'
          ? null
          : { scope: owner.kind, version: Number(row['dismissal_version']) },
    })
  }

  /** GET `/job-queue/seniors`: the list filter's picker, only the seniors of the viewer's own scope. */
  async seniorOptions(
    user: SessionUser,
    query: Pick<JobQueueScopeQuery, 'teamId'>,
  ): Promise<JobQueueSeniorOptionsResponseDto> {
    const scope = await this.scopes.resolveView(user, query.teamId, this.database.db)
    const versions = await this.scopes.liveVersions(scope, this.database.db)
    if (versions.length === 0) return { items: [] }
    const { rows } = await this.scopes.policy(() =>
      this.database.db.execute(
        seniorOptionRows(
          versions.map((v) => v.seniorId),
          scope.kind === 'TEAM' ? [scope.teamId] : scopeTeamIds(scope),
          JOB_QUEUE_SENIOR_OPTIONS_MAX,
        ),
      ),
    )
    return {
      items: (rows as Row[]).map((row) => ({
        id: String(row['id']),
        name: String(row['display_name']).slice(0, 255),
        teamId: row['team_id'] === null ? null : String(row['team_id']),
        teamName: row['team_name'] === null ? null : String(row['team_name']).slice(0, 255),
        // a `text[]` the `ck_users_technical_roles_known` check keeps to the closed list
        technicalRoles: row['technical_roles'] as TechnicalRole[],
      })),
    }
  }

  /** GET `/job-queue/:id/seniors`: the viewer's own matched seniors beyond the card's preview. */
  async seniors(
    user: SessionUser,
    opportunityId: string,
    query: JobQueueScopeQuery,
  ): Promise<SeniorsPage> {
    const c = await this.continuation(user, opportunityId, query, 'SEN')
    return jobQueueSeniorsContinuationSchema.parse(
      await this.scopes.policy(() =>
        this.seniorsPage(c.scope, c.versions, c.id, c.signature, c.after),
      ),
    )
  }

  /** GET `/job-queue/:id/sources`: the opportunity's active source links beyond the preview. */
  async sources(
    user: SessionUser,
    opportunityId: string,
    query: JobQueueScopeQuery,
  ): Promise<SourcesPage> {
    const c = await this.continuation(user, opportunityId, query, 'SRC')
    return jobQueueSourcesContinuationSchema.parse(
      await this.scopes.policy(() => this.sourcesPage(c.id, c.signature, c.after)),
    )
  }

  /** Role, then cursor integrity, then visibility, then the cursor's fit: refusals stay in that order. */
  private async continuation(
    user: SessionUser,
    opportunityId: string,
    query: JobQueueScopeQuery,
    kind: 'SRC' | 'SEN',
  ) {
    const scope = await this.scopes.resolveView(user, query.teamId, this.database.db)
    const cursor = query.cursor === undefined ? null : parseCursor(query.cursor, kind, this.secret)
    await this.scopes.assertVisible(scope, opportunityId, this.database.db)
    const id = canonicalUuid(opportunityId) as string
    const versions = await this.scopes.liveVersions(scope, this.database.db)
    const signature = continuationSignature(user, scope, versions, id)
    if (cursor !== null) assertCursorCurrent(cursor, signature, new Date())
    return { scope, id, versions, signature, after: cursor?.k }
  }

  private continuationCursor(kind: 'SRC' | 'SEN', id: string, key: string, signature: string) {
    const e = Math.floor((Date.now() + GENERATION_POLICY.ttlMs) / 1000)
    return signCursor({ t: kind, g: id, k: key, s: signature, e }, this.secret)
  }

  private async seniorsPage(
    scope: JobQueueViewScope,
    versions: readonly LiveSeniorVersion[],
    id: string,
    signature: string,
    after: string | undefined,
  ): Promise<SeniorsPage> {
    const { rows } = await this.database.db.execute(
      seniorRows(scope, versions, id, after, SENIOR_PREVIEW_MAX + 1),
    )
    const total = await this.database.db.execute(seniorTotal(scope, versions, id))
    const page = rows.slice(0, SENIOR_PREVIEW_MAX)
    return {
      items: page.map(toSenior(scope, id)),
      totalCount: count((total.rows[0] as Row)['total']),
      nextCursor:
        rows.length > SENIOR_PREVIEW_MAX
          ? this.continuationCursor(
              'SEN',
              id,
              String((page[page.length - 1] as Row)['senior_id']),
              signature,
            )
          : null,
    }
  }

  private async sourcesPage(
    id: string,
    signature: string,
    after: string | undefined,
  ): Promise<SourcesPage> {
    const { rows } = await this.database.db.execute(sourceRows(id, after, SOURCE_PREVIEW_MAX + 1))
    const total = await this.database.db.execute(sourceTotal(id))
    const page = rows.slice(0, SOURCE_PREVIEW_MAX)
    return {
      items: page.map(toSource),
      totalCount: count((total.rows[0] as Row)['total']),
      nextCursor:
        rows.length > SOURCE_PREVIEW_MAX
          ? this.continuationCursor(
              'SRC',
              id,
              String((page[page.length - 1] as Row)['source_record_id']),
              signature,
            )
          : null,
    }
  }

  /** Only duplicates THIS scope may see, in the total as well: a foreign copy is no copy. */
  private async duplicates(scope: JobQueueViewScope, id: string) {
    const { rows } = await this.database.db.execute(duplicateRows(scope, id, DUPLICATE_PREVIEW_MAX))
    const first = rows[0]
    if (first === undefined) return null
    return {
      items: rows.map((r) => ({
        opportunityId: String(r['id']),
        title: String(r['title']).slice(0, 500),
        companyName: clipped(r['employer_name'], 255),
        submittedSeniorNames: (Array.isArray(r['submitted_senior_names'])
          ? r['submitted_senior_names']
          : []
        )
          .slice(0, 200)
          .map((n) => String(n).slice(0, 255)),
      })),
      totalCount: count(first['total']),
    }
  }
}

/**
 * Lookup, counts and page of one list request: run in ONE snapshot. Null: a generation is not
 * servable to its scope. `members[i]` owns `generationIds[i]`: the scope itself, or each team of a
 * union. A union's order is `row_number()` over the RAW entries of its member generations (best
 * member rank, then first seen, then id), computed before any predicate, tab or filter, so it is
 * as immutable as the entries are and a dismissal between pages moves no key.
 */
async function readPage(
  tx: SqlExecutor,
  scope: JobQueueViewScope,
  versions: readonly LiveSeniorVersion[],
  members: readonly JobQueueScope[],
  generationIds: readonly string[],
  query: JobQueueListQuery,
  after: number,
  now: Date,
) {
  const generations: GenerationRow[] = []
  for (const [i, generationId] of generationIds.entries()) {
    const generation = await generationById(tx, generationId)
    if (generation === null || !isGenerationServable(members[i] as JobQueueScope, generation, now))
      return null
    generations.push(generation)
  }
  const ids = generations.map((g) => g.id)
  const single = ids.length === 1
  const frameOf = (entries: SQL, own: boolean) => sql`FROM ${entries}
                    JOIN job_opportunities o ON o.id = e.opportunity_id
                    ${queueRowJoins(scope, versions)}
                   WHERE ${own ? uuidMatch(sql`e.generation_id`, ids) : sql`TRUE`}
                     AND ${listableOpportunityPredicate(scope, sql`o.id`)}`
  // Counts do not depend on the order, so they never number it: the raw entries, or a union's
  // distinct opportunities. `unkeyed`: a generation published before `published_order_key` existed.
  const counts = await tx.execute(
    sql`SELECT count(*) FILTER (WHERE d.tab = 'NEW') AS new,
               count(*) FILTER (WHERE d.tab = 'SUBMITTED') AS submitted,
               count(*) FILTER (WHERE d.tab = 'HIDDEN') AS hidden,
               EXISTS (SELECT 1 FROM job_queue_generation_entries top
                        WHERE ${uuidMatch(sql`top.generation_id`, ids)}
                          AND top.order_key = ${GENERATION_POLICY.maxEntries - 1}) AS capped,
               EXISTS (SELECT 1 FROM job_queue_generation_entries nk
                        WHERE ${uuidMatch(sql`nk.generation_id`, ids)}
                          AND nk.published_order_key IS NULL) AS unkeyed
        ${
          single
            ? frameOf(sql`job_queue_generation_entries e`, true)
            : frameOf(
                sql`(SELECT DISTINCT ue.opportunity_id
                       FROM job_queue_generation_entries ue
                      WHERE ${uuidMatch(sql`ue.generation_id`, ids)}) e`,
                false,
              )
        }`,
  )
  const tally = counts.rows[0] as Row
  // One generation pages a stored, indexed key: `order_key` (relevance) or `published_order_key`.
  // A union, or a published read of an unkeyed generation, numbers its order over the snapshotted
  // entries, so it cannot move under a cursor either.
  const stored = single && (query.sort === 'relevance' || tally['unkeyed'] !== true)
  const key = stored && query.sort === 'published' ? sql`e.published_order_key` : sql`e.order_key`
  const order =
    query.sort === 'published'
      ? sql`max(ue.published_at) DESC NULLS LAST, max(ue.first_seen_at) DESC, ue.opportunity_id DESC`
      : sql`max(ue.rank_score) DESC, max(ue.first_seen_at) DESC, ue.opportunity_id DESC`
  const frame = stored
    ? frameOf(sql`job_queue_generation_entries e`, true)
    : frameOf(
        sql`(SELECT ue.opportunity_id, (row_number() OVER (ORDER BY ${order}) - 1)::int AS order_key
               FROM job_queue_generation_entries ue
              WHERE ${uuidMatch(sql`ue.generation_id`, ids)}
              GROUP BY ue.opportunity_id) e`,
        false,
      )
  // The union answers as its earliest member: the oldest evaluation, the first expiry.
  const generation = generations.reduce((a, b) => ({
    ...a,
    evaluatedAt: new Date(Math.min(a.evaluatedAt.getTime(), b.evaluatedAt.getTime())),
    expiresAt: new Date(Math.min(a.expiresAt.getTime(), b.expiresAt.getTime())),
  }))
  // No senior of the scope left in the filter: empty, not an error that would confirm who exists.
  const wanted = query.seniorIds
  if (wanted !== undefined && !versions.some((v) => wanted.includes(v.seniorId))) {
    return { generation, tally, rows: [] as Row[] }
  }
  const { rows } = await tx.execute(
    sql`SELECT ${queueRowColumns(versions)}, ${key} AS order_key
        ${frame}
           AND ${key} > ${after}
           AND ${sql.join(listFilters(query, versions), sql` AND `)}
         ORDER BY ${key}
         LIMIT ${query.limit + 1}`,
  )
  return { generation, tally, rows: rows as Row[] }
}

const continuationSignature = (
  user: SessionUser,
  scope: JobQueueViewScope,
  versions: readonly LiveSeniorVersion[],
  opportunityId: string,
): string => requestSignature([user.id, policySignature(scope, versions), opportunityId])

const notFound = () => apiError('JOB_OPPORTUNITY_NOT_FOUND', HttpStatus.NOT_FOUND)
