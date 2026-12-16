import { createHash, randomUUID } from 'node:crypto'
import { ForbiddenException, HttpException } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import {
  type JobQueueCardResponseDto,
  type JobQueueListQuery,
  jobQueueCardResponseSchema,
  jobQueueListQuerySchema,
  jobQueueListResponseSchema,
  type SessionUser,
} from '@crm/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Env } from '../../config/env'
import {
  type CrmAppSession,
  openCrmAppSession,
} from '../../database/__test-helpers__/crm-app-session'
import { hasDatabaseUrl } from '../../test/require-real-db'
import {
  loadRoster,
  MATCH_RULE_VERSION,
  opportunityInputsVersion,
  type SeniorVersions,
} from '../runtime/recompute-inputs'
import { findPgError } from '../../database/pg-errors'
import { purgeOpportunity } from '../store/opportunity-purge'
import { JobQueueService } from './job-queue.service'
import { JobQueueActionsService } from './queue-actions.service'
import { parseCursor, signCursor } from './queue-cursor'
import { invalidateGenerationsForNewJobs, purgeExpiredGenerations } from './queue-generation'
import { JobQueueScopeService } from './queue-scope.service'

/**
 * r5 Task 6.2 — list and card against a real Postgres, as the API role (`crm_app`). A mocked E2E
 * cannot prove a backend scope. FOREIGN ROWS ARE THE POINT: team B's matches, submissions,
 * dismissals, clicks and a much higher score sit on the same opportunities team A reads, and each
 * case asserts they are absent from the RAW JSON, counts included, not merely unparsed.
 *
 * STUDIO cases stay on one page, filtered by this run's TAG: a STUDIO generation spans the database.
 */
const TAG = `qsvc${randomUUID().slice(0, 8)}`
const SECRET = 'integration-secret-integration-secret'
const config = { get: () => SECRET } as unknown as ConfigService<Env, true>

const ids: Record<string, string> = {}
const id = (key: string) => ids[key] as string
const asUser = (key: string, role: SessionUser['role']): SessionUser =>
  ({ id: id(key), role, email: `${key}@example.test` }) as SessionUser
const q = (over: Record<string, unknown> = {}): JobQueueListQuery =>
  jobQueueListQuerySchema.parse({ search: TAG, limit: 50, ...over })

let session: CrmAppSession
let service: JobQueueService
let live: ReadonlyMap<string, SeniorVersions>
let seq = 0

const sqlq = (text: string, params: unknown[] = []) => session.admin.query(text, params)

async function mkUser(key: string, role: SessionUser['role']) {
  const { rows } = await sqlq(
    `INSERT INTO users (email, display_name, role, tech_stack) VALUES ($1, $2, $3, $4) RETURNING id`,
    [`${TAG}-${key}@example.test`, `${TAG} name ${key}`, role, ['Go']],
  )
  ids[key] = rows[0].id as string
}
async function mkTeam(key: string) {
  const { rows } = await sqlq(`INSERT INTO teams (name, type) VALUES ($1, 'SENIOR') RETURNING id`, [
    `${TAG}-${key}`,
  ])
  ids[key] = rows[0].id as string
}
const join = (team: string, member: string) =>
  sqlq(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [id(team), id(member)])

interface OppOpts {
  revision?: number
  firstSeen?: string
  employerKey?: string
  description?: string
}
async function mkOpp(key: string, o: OppOpts = {}) {
  let sha: string | null = null
  if (o.description !== undefined) {
    sha = createHash('sha256').update(o.description).digest('hex')
    await sqlq(`INSERT INTO job_text_blobs (sha256, text) VALUES ($1, $2)`, [sha, o.description])
  }
  const { rows } = await sqlq(
    `INSERT INTO job_opportunities
       (title, title_key, revision, availability, first_seen_at, employer_name, employer_key, description_sha256,
        technical_roles, role_status)
     VALUES ($1, $2, $3, 'OPEN', COALESCE($4::timestamptz, now()), $5, $5, $6,
             ARRAY['BACKEND_ENGINEER'], 'RULE') RETURNING id`,
    [
      `${TAG} ${key}`,
      o.employerKey === undefined ? `${TAG}-${key}` : `${TAG}-dup`,
      o.revision ?? 1,
      o.firstSeen ?? null,
      o.employerKey ?? null,
      sha,
    ],
  )
  ids[key] = rows[0].id as string
  await link(key)
}
async function link(opp: string, linkedAt?: string): Promise<string> {
  seq += 1
  const { rows } = await sqlq(
    `INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key, source_url)
     VALUES ('GREENHOUSE_ATS', $1, 'NATIVE_ID', $2, $3) RETURNING id`,
    [`${TAG}-ns`, `${TAG}-k${seq}`, `https://jobs.example.test/${TAG}/${seq}`],
  )
  const record = rows[0].id as string
  await sqlq(
    `INSERT INTO job_opportunity_sources (source_record_id, opportunity_id, rule_version, linked_at)
     VALUES ($1, $2, 'r1', COALESCE($3::timestamptz, now()))`,
    [record, id(opp), linkedAt ?? null],
  )
  return record
}
/** A source record with no URL: no primary source, and no match for a source filter. */
async function linkWithoutUrl(opp: string, sourceType: string, linkedAt: string) {
  seq += 1
  const { rows } = await sqlq(
    `INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key)
     VALUES ($1, $2, 'NATIVE_ID', $3) RETURNING id`,
    [sourceType, `${TAG}-ns`, `${TAG}-k${seq}`],
  )
  await sqlq(
    `INSERT INTO job_opportunity_sources (source_record_id, opportunity_id, rule_version, linked_at)
     VALUES ($1, $2, 'r1', $3::timestamptz)`,
    [rows[0].id, id(opp), linkedAt],
  )
}
/** A live match row: what the recompute worker would stamp for this senior right now. */
function match(opp: string, senior: string, outcome: string, evidence: Record<string, unknown>) {
  const v = live.get(id(senior)) as SeniorVersions
  return sqlq(
    `INSERT INTO job_opportunity_matches
       (opportunity_id, senior_id, opportunity_revision, senior_profile_version,
        exclusion_version, rule_version, outcome, evidence)
     SELECT $1::uuid, $2::uuid, o.revision, $3::text, $4::text, $5::text,
            $6::job_opportunity_match_outcome, $7::jsonb
       FROM job_opportunities o WHERE o.id = $1::uuid`,
    [
      id(opp),
      id(senior),
      v.profile,
      v.exclusion,
      MATCH_RULE_VERSION,
      outcome,
      JSON.stringify(evidence),
    ],
  )
}
const lead = (opp: string, senior: string, score = 50, keyword = 'Go') =>
  match(opp, senior, 'LEAD', {
    score,
    reasons: [{ code: 'TECH_MATCH', evidence: [`${keyword}:CORE`], ruleVersion: 'r' }],
    rankWarnings: [],
  })
/** A LEAD left behind by an older revision or rule, with a score that would show if it counted. */
function staleLead(
  opp: string,
  senior: string,
  stale: { revision?: number; rule?: string; profile?: string; keyword?: string },
) {
  const v = live.get(id(senior)) as SeniorVersions
  const reasons =
    stale.keyword === undefined
      ? []
      : [{ code: 'TECH_MATCH', evidence: [`${stale.keyword}:CORE`], ruleVersion: 'r' }]
  return sqlq(
    `INSERT INTO job_opportunity_matches
       (opportunity_id, senior_id, opportunity_revision, senior_profile_version,
        exclusion_version, rule_version, outcome, evidence)
     SELECT $1::uuid, $2::uuid, COALESCE($3::int, o.revision), $4::text, $5::text, $6::text,
            'LEAD', $7::jsonb
       FROM job_opportunities o WHERE o.id = $1::uuid`,
    [
      id(opp),
      id(senior),
      stale.revision ?? null,
      stale.profile ?? v.profile,
      v.exclusion,
      stale.rule ?? MATCH_RULE_VERSION,
      JSON.stringify({ score: 900, reasons }),
    ],
  )
}
const stopListed = (opp: string, senior: string) =>
  match(opp, senior, 'EXCLUDED', {
    stage: 'SCOPED_RESTRICTIONS',
    reasons: [{ code: 'SENIOR_EXCLUSION', evidence: ['x'], ruleVersion: 'r' }],
  })
/**
 * THE ONE HELPER FOR THE EVALUATED STATE. An owner decision may add a column to this area: only this
 * helper would change, and the service reads the state through the predicates in `queue-scope.ts`.
 */
const evaluated = async (opp: string, verdict: 'OPEN' | 'EXCLUDED') => {
  const { exclusions } = await loadRoster(session.databaseService.db)
  await sqlq(
    `UPDATE job_opportunities
        SET evaluated_revision = revision, evaluation_verdict = $2, evaluated_inputs_version = $3
      WHERE id = $1`,
    [id(opp), verdict, opportunityInputsVersion(exclusions)],
  )
}
/** A verified employer needs a key (`ck_job_opportunities_verified_has_key`); its own id is unique. */
const verifyEmployer = (opp: string) =>
  sqlq(
    `UPDATE job_opportunities SET employer_verified = TRUE, employer_key = id::text WHERE id = $1`,
    [id(opp)],
  )
const grant = (opp: string, team: string) =>
  sqlq(
    `INSERT INTO job_opportunity_team_triage
       (opportunity_id, team_id, assigned_by, policy_version, opportunity_revision, expires_at)
     VALUES ($1, $2, $3, 1, 1, now() + interval '1 day')`,
    [id(opp), id(team), id('admin')],
  )
async function submit(opp: string, senior: string, team: string, by: string): Promise<string> {
  const { rows } = await sqlq(
    `INSERT INTO job_queue_assignments (senior_id, opportunity_id, scope_kind, team_id, assignee_id)
     VALUES ($1, $2, 'TEAM', $3, $4) RETURNING id`,
    [id(senior), id(opp), id(team), id(by)],
  )
  return rows[0].id as string
}
/** An ADMIN's STUDIO submission: the row with no team, which compares NULL against any team. */
async function submitStudio(opp: string, senior: string): Promise<string> {
  const { rows } = await sqlq(
    `INSERT INTO job_queue_assignments (senior_id, opportunity_id, scope_kind, team_id, assignee_id)
     VALUES ($1, $2, 'STUDIO', NULL, $3) RETURNING id`,
    [id(senior), id(opp), id('admin')],
  )
  return rows[0].id as string
}
const dismissStudio = (opp: string) =>
  sqlq(
    `INSERT INTO job_queue_dismissals (opportunity_id, scope_kind, team_id, reason, dismissed_by)
     VALUES ($1, 'STUDIO', NULL, 'not ours', $2)`,
    [id(opp), id('admin')],
  )
const dismiss = (opp: string, team: string, by: string) =>
  sqlq(
    `INSERT INTO job_queue_dismissals (opportunity_id, scope_kind, team_id, reason, dismissed_by)
     VALUES ($1, 'TEAM', $2, 'not ours', $3)`,
    [id(opp), id(team), id(by)],
  )
async function opened(opp: string, team: string, by: string) {
  const { rows } = await sqlq(
    `SELECT source_record_id FROM job_opportunity_sources WHERE opportunity_id = $1 LIMIT 1`,
    [id(opp)],
  )
  await sqlq(
    `INSERT INTO job_queue_actions
       (kind, opportunity_id, source_record_id, actor_id, scope_kind, team_id, idempotency_key)
     VALUES ('OPENED', $1, $2, $3, 'TEAM', $4, $5)`,
    [id(opp), rows[0].source_record_id, id(by), id(team), randomUUID()],
  )
}

/** The published generation row of a team, as a fact in the database. */
const publishedOf = async (team: string) =>
  (
    await sqlq(`SELECT id FROM job_queue_generations WHERE team_id = $1 AND status = 'PUBLISHED'`, [
      id(team),
    ])
  ).rows.map((r: { id: string }) => r.id)
const expireGeneration = (team: string) =>
  sqlq(
    `UPDATE job_queue_generations SET status = 'INVALIDATED', invalidated_at = now()
      WHERE team_id = $1 AND status = 'PUBLISHED'`,
    [id(team)],
  )
const expireStudio = () =>
  sqlq(
    `UPDATE job_queue_generations SET status = 'INVALIDATED', invalidated_at = now()
      WHERE scope_kind = 'STUDIO' AND status = 'PUBLISHED'`,
  )
/** The rank a team's published generation gave one opportunity. */
const rankOf = async (team: string, opp: string) =>
  (
    await sqlq(
      `SELECT e.rank_score FROM job_queue_generation_entries e
         JOIN job_queue_generations g ON g.id = e.generation_id
        WHERE g.team_id = $1 AND g.status = 'PUBLISHED' AND e.opportunity_id = $2`,
      [id(team), id(opp)],
    )
  ).rows[0]?.rank_score as number | undefined

async function refusal(p: Promise<unknown>): Promise<{ status: number; code: string }> {
  const e: unknown = await p.then(
    () => new Error('expected a refusal'),
    (err: unknown) => err,
  )
  expect(e).toBeInstanceOf(HttpException)
  const http = e as HttpException
  return { status: http.getStatus(), code: (http.getResponse() as { code: string }).code }
}
const NOT_FOUND = { status: 404, code: 'JOB_OPPORTUNITY_NOT_FOUND' }
const MALFORMED = { status: 400, code: 'JOB_QUEUE_CURSOR_MALFORMED' }
const REFRESH = { status: 409, code: 'JOB_QUEUE_REFRESH_REQUIRED' }

const hrA = () => asUser('hrA', 'HR')
const hrB = () => asUser('hrB', 'HR')
const admin = () => asUser('admin', 'ADMIN')
const itemOf = async (user: SessionUser, opp: string, over: Record<string, unknown> = {}) => {
  const res = await service.list(user, q({ tab: 'NEW', ...over }))
  return res.items.find((i) => i.opportunityId === id(opp))
}
const seniorOn = (card: JobQueueCardResponseDto, senior: string) =>
  card.seniors.items.find((s) => s.seniorId === id(senior))

describe.skipIf(!hasDatabaseUrl())('JobQueueService against Postgres (Task 6.2)', () => {
  beforeAll(async () => {
    session = await openCrmAppSession({ appPoolMax: 4 })
    const probe = await sqlq(`SELECT current_database() AS db`)
    if (probe.rows[0].db === 'crm_db') throw new Error('refusing the live database')
    const scopes = new JobQueueScopeService()
    service = new JobQueueService(session.databaseService, scopes, config)

    await mkUser('admin', 'ADMIN')
    for (const hr of ['hrA', 'hrA2', 'hrB', 'hrNone', 'hrBig']) await mkUser(hr, 'HR')
    for (const s of ['senA', 'senB', 'senShared']) await mkUser(s, 'SENIOR')
    await mkUser('junA', 'JUNIOR')
    for (const t of ['teamA', 'teamB', 'teamBig']) await mkTeam(t)
    for (const m of ['hrA', 'hrA2', 'senA', 'senShared', 'junA']) await join('teamA', m)
    for (const m of ['hrB', 'senB', 'senShared']) await join('teamB', m)
    await join('teamBig', 'hrBig')
    // 205 seniors in one team, for the 200 preview.
    await sqlq(
      `WITH made AS (
         INSERT INTO users (email, display_name, role, tech_stack)
         SELECT $1 || '-big' || g || '@example.test', $1 || ' big ' || g, 'SENIOR', ARRAY['Go']
           FROM generate_series(1, 205) g RETURNING id)
       INSERT INTO team_members (team_id, user_id) SELECT $2::uuid, id FROM made`,
      [TAG, id('teamBig')],
    )
    live = (await loadRoster(session.databaseService.db)).versions

    await mkOpp('oppShared', { description: `${TAG} secret body` })
    await link('oppShared', '2000-01-01T00:00:00Z')
    await lead('oppShared', 'senA', 50, 'KeywordA')
    await lead('oppShared', 'senB', 900, 'KeywordForeign')
    await lead('oppShared', 'senShared', 40, 'KeywordShared')

    await mkOpp('oppForeign')
    await lead('oppForeign', 'senB')

    await mkOpp('oppGrant')
    await grant('oppGrant', 'teamA')
    await evaluated('oppGrant', 'OPEN')

    await mkOpp('oppExcluded')
    await evaluated('oppExcluded', 'EXCLUDED')
  })

  afterAll(async () => {
    if (session === undefined) return
    try {
      // The only way to clean an append-only table is to be its owner, as the 1.3b spec does.
      await sqlq(`ALTER TABLE job_queue_actions DISABLE TRIGGER trg_job_queue_actions_append_only`)
      const users = `SELECT id FROM users WHERE email LIKE $1`
      await sqlq(`DELETE FROM job_queue_actions WHERE actor_id IN (${users})`, [`${TAG}%`])
      await sqlq(
        `ALTER TABLE job_queue_actions ENABLE ALWAYS TRIGGER trg_job_queue_actions_append_only`,
      )
      const teams = `SELECT id FROM teams WHERE name LIKE $1`
      await sqlq(
        `UPDATE job_queue_generations SET status = 'INVALIDATED', invalidated_at = now()
          WHERE status <> 'INVALIDATED' AND team_id IN (${teams})`,
        [`${TAG}%`],
      )
      await sqlq(`DELETE FROM job_queue_generations WHERE team_id IN (${teams})`, [`${TAG}%`])
      // Files run one at a time, and only one STUDIO generation may be PUBLISHED in the database:
      // the schema spec publishes its own, so this run must not leave one behind.
      await sqlq(
        `UPDATE job_queue_generations SET status = 'INVALIDATED', invalidated_at = now()
          WHERE scope_kind = 'STUDIO' AND status = 'PUBLISHED'`,
      )
      await sqlq(
        `DELETE FROM job_queue_generations WHERE scope_kind = 'STUDIO' AND status = 'INVALIDATED'`,
      )
      const opps = `SELECT id FROM job_opportunities WHERE title LIKE $1`
      await sqlq(`DELETE FROM job_queue_assignments WHERE opportunity_id IN (${opps})`, [`${TAG}%`])
      await sqlq(`DELETE FROM job_opportunity_sources WHERE opportunity_id IN (${opps})`, [
        `${TAG}%`,
      ])
      await sqlq(`DELETE FROM job_opportunities WHERE title LIKE $1`, [`${TAG}%`])
      await sqlq(`DELETE FROM job_source_records WHERE namespace = $1`, [`${TAG}-ns`])
      await sqlq(`DELETE FROM job_text_blobs WHERE text LIKE $1`, [`${TAG}%`])
      await sqlq(`DELETE FROM team_members WHERE team_id IN (${teams})`, [`${TAG}%`])
      await sqlq(`DELETE FROM teams WHERE name LIKE $1`, [`${TAG}%`])
      await sqlq(`DELETE FROM users WHERE email LIKE $1`, [`${TAG}%`])
    } finally {
      await session.close()
    }
  })

  describe('role and scope', () => {
    it('roles outside the queue are a 403, not an empty list', async () => {
      await expect(service.list(asUser('junA', 'JUNIOR'), q())).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      await expect(service.card(asUser('senA', 'SENIOR'), id('oppShared'))).rejects.toBeInstanceOf(
        ForbiddenException,
      )
    })

    it('an HR with no team: empty list and counts, the same 404 on a card', async () => {
      const none = asUser('hrNone', 'HR')
      await expect(service.list(none, q())).resolves.toEqual({
        items: [],
        nextCursor: null,
        counts: { NEW: 0, SUBMITTED: 0, HIDDEN: 0 },
        generation: null,
        sourcingNotice: null,
      })
      expect(await refusal(service.card(none, id('oppShared')))).toEqual(NOT_FOUND)
    })

    it('an HR naming a foreign team is the NONE scope: empty, no fallback', async () => {
      const res = await service.list(hrA(), q({ teamId: id('teamB') }))
      expect(res.items).toEqual([])
      expect(res.counts).toEqual({ NEW: 0, SUBMITTED: 0, HIDDEN: 0 })
    })

    it('a foreign opportunity is the same 404 as a missing or malformed one', async () => {
      for (const missing of [id('oppForeign'), randomUUID(), 'not-an-id']) {
        expect(await refusal(service.card(hrA(), missing))).toEqual(NOT_FOUND)
        expect(await refusal(service.sources(hrA(), missing, {}))).toEqual(NOT_FOUND)
        expect(await refusal(service.seniors(hrA(), missing, {}))).toEqual(NOT_FOUND)
      }
    })

    it('team A lists its LEAD and its grant, never the foreign row, in the raw JSON too', async () => {
      const res = await service.list(hrA(), q())
      expect(jobQueueListResponseSchema.safeParse(res).success).toBe(true)
      const listed = res.items.map((i) => i.opportunityId)
      expect(listed).toEqual(expect.arrayContaining([id('oppShared'), id('oppGrant')]))
      const raw = JSON.stringify(res)
      expect(raw).not.toContain(id('oppForeign'))
      expect(raw).not.toContain(id('senB'))
      expect(raw).not.toContain('name senB')
      expect(raw).not.toContain('KeywordForeign')
    })

    it('eligibility: a live LEAD is LEAD, a grant alone is TRIAGE', async () => {
      expect((await itemOf(hrA(), 'oppShared'))?.eligibility).toBe('LEAD')
      expect((await itemOf(hrA(), 'oppGrant'))?.eligibility).toBe('TRIAGE')
    })

    it('STUDIO: an ADMIN spans teams, EXCLUDED is not listed but opens by id', async () => {
      const res = await service.list(admin(), q())
      const listed = res.items.map((i) => i.opportunityId)
      expect(listed).toEqual(expect.arrayContaining([id('oppShared'), id('oppForeign')]))
      expect(listed).not.toContain(id('oppExcluded'))
      expect((await service.card(admin(), id('oppExcluded'))).opportunityId).toBe(id('oppExcluded'))
    })

    it('an ADMIN naming a team reads as that team, not as the studio', async () => {
      const res = await service.list(admin(), q({ teamId: id('teamA') }))
      expect(res.items.map((i) => i.opportunityId)).not.toContain(id('oppForeign'))
      const item = res.items.find((i) => i.opportunityId === id('oppShared'))
      expect(item?.matchedSeniorCount).toBe(2)
    })
  })

  describe('card-field authorization: a visible row does not license every field', () => {
    it('matched count: own seniors only, ADMIN studio-wide', async () => {
      expect((await itemOf(hrA(), 'oppShared'))?.matchedSeniorCount).toBe(2)
      expect((await itemOf(admin(), 'oppShared'))?.matchedSeniorCount).toBe(3)
    })

    it('row keywords and seniority: the own seniors only, ADMIN studio-wide', async () => {
      const own = await itemOf(hrA(), 'oppShared')
      expect(own?.matchedKeywords).toEqual(['KeywordA', 'KeywordShared'])
      expect(own?.seniority).toBe('UNKNOWN')
      expect((await itemOf(hrB(), 'oppShared'))?.matchedKeywords).toEqual([
        'KeywordForeign',
        'KeywordShared',
      ])
      expect((await itemOf(admin(), 'oppShared'))?.matchedKeywords).toEqual([
        'KeywordA',
        'KeywordForeign',
        'KeywordShared',
      ])
      expect((await itemOf(hrA(), 'oppGrant'))?.matchedKeywords).toEqual([])

      // SR-L-1: an own senior's EXCLUDED match and stale LEAD carry TECH_MATCH evidence too; the
      // (opportunity, senior) pair is unique, so each sits on its own opp, kept visible by a live LEAD.
      await mkOpp('oppLeakExcluded')
      await lead('oppLeakExcluded', 'senShared', 40, 'KeywordLive')
      await match('oppLeakExcluded', 'senA', 'EXCLUDED', {
        stage: 'SCORING',
        reasons: [{ code: 'TECH_MATCH', evidence: ['KeywordLeak:CORE'], ruleVersion: 'r' }],
      })
      await mkOpp('oppLeakStale')
      await lead('oppLeakStale', 'senShared', 40, 'KeywordLive')
      await staleLead('oppLeakStale', 'senA', { profile: 'stale-profile', keyword: 'KeywordLeak' })
      await expireGeneration('teamA')
      await expireStudio()
      for (const viewer of [hrA(), admin()]) {
        for (const opp of ['oppLeakExcluded', 'oppLeakStale']) {
          expect((await itemOf(viewer, opp))?.matchedKeywords).toEqual(['KeywordLive'])
        }
      }
    })

    it('the senior filter picks rows, never the row keywords; a foreign id adds nothing', async () => {
      const unfiltered = await itemOf(hrB(), 'oppShared')
      const byShared = await itemOf(hrB(), 'oppShared', { seniorIds: id('senShared') })
      const withForeign = await itemOf(hrB(), 'oppShared', {
        seniorIds: `${id('senShared')},${id('senA')}`,
      })
      expect(unfiltered?.matchedKeywords).toEqual(['KeywordForeign', 'KeywordShared'])
      for (const filtered of [byShared, withForeign]) {
        expect(filtered?.matchedKeywords).toEqual(unfiltered?.matchedKeywords)
        expect(filtered?.seniority).toBe(unfiltered?.seniority)
      }
      expect(JSON.stringify(withForeign)).not.toContain('KeywordA')
    })

    it('row seniority is the stored column', async () => {
      await mkOpp('oppLeadRole')
      await sqlq(`UPDATE job_opportunities SET seniority = 'LEAD' WHERE id = $1`, [
        id('oppLeadRole'),
      ])
      await lead('oppLeadRole', 'senA')
      await expireGeneration('teamA')
      expect((await itemOf(hrA(), 'oppLeadRole'))?.seniority).toBe('LEAD')
    })

    it('foreign submission, dismissal and click on a shared row: as if none, in counts too', async () => {
      await mkOpp('oppWorked')
      await lead('oppWorked', 'senA')
      await lead('oppWorked', 'senB')
      await expireGeneration('teamA')
      await expireGeneration('teamB')
      const before = await service.list(hrA(), q())
      const baseline = before.items.find((i) => i.opportunityId === id('oppWorked'))

      await submit('oppWorked', 'senB', 'teamB', 'hrB')
      await dismiss('oppWorked', 'teamB', 'hrB')
      await opened('oppWorked', 'teamB', 'hrB')

      const after = await service.list(hrA(), q())
      expect(after.counts).toEqual(before.counts)
      expect(after.items.find((i) => i.opportunityId === id('oppWorked'))).toEqual(baseline)
      const card = await service.card(hrA(), id('oppWorked'))
      expect(card).toMatchObject({ submittedSeniorCount: 0, openedByTeam: false, hidden: false })

      // The other side sees its own activity, so the assertion above is not vacuous.
      expect((await service.list(hrB(), q({ tab: 'HIDDEN' }))).counts.HIDDEN).toBeGreaterThan(0)
      const own = await service.card(hrB(), id('oppWorked'))
      expect(own).toMatchObject({ submittedSeniorCount: 1, openedByTeam: true, hidden: true })
    })

    it('stop-list: HR gets a count of their own seniors, and never who', async () => {
      await mkOpp('oppStop')
      await lead('oppStop', 'senA')
      await stopListed('oppStop', 'senShared')
      await stopListed('oppStop', 'senB')
      await expireGeneration('teamA')
      expect((await itemOf(hrA(), 'oppStop'))?.stopListedSeniorCount).toBe(1)
      const card = await service.card(hrA(), id('oppStop'))
      expect(card.stopListedSeniorCount).toBe(1)
      expect(card.seniors.items.map((s) => s.seniorId)).toEqual([id('senA')])
      expect(JSON.stringify(card)).not.toContain(id('senShared'))
    })

    it('filtering by a senior: a stop-listed row goes (owner: intended), a foreign senior is empty', async () => {
      const mine = await service.list(hrA(), q({ seniorIds: id('senShared') }))
      const listed = mine.items.map((i) => i.opportunityId)
      expect(listed).toContain(id('oppShared'))
      expect(listed).not.toContain(id('oppStop'))
      const foreign = await service.list(hrA(), q({ seniorIds: id('senB') }))
      expect(foreign.items).toEqual([])
      expect(foreign.counts).toEqual(mine.counts)
    })

    it('card keywords and names: the own seniors only', async () => {
      const card = await service.card(hrA(), id('oppShared'))
      expect(jobQueueCardResponseSchema.safeParse(card).success).toBe(true)
      expect(card.seniors.totalCount).toBe(2)
      expect(seniorOn(card, 'senA')?.matchedKeywords).toEqual(['KeywordA'])
      const raw = JSON.stringify(card)
      expect(raw).not.toContain('KeywordForeign')
      expect(raw).not.toContain('name senB')
      expect(raw).not.toContain(id('senB'))
    })

    it('senior availability (§5.2): null when never set, then follows each change', async () => {
      const availabilityOfA = async () =>
        seniorOn(await service.card(hrA(), id('oppShared')), 'senA')?.availability
      expect(await availabilityOfA()).toBeNull()
      await sqlq(
        `INSERT INTO senior_availability (user_id, status, available_from) VALUES ($1, 'FREE', '2026-11-01')`,
        [id('senA')],
      )
      expect(await availabilityOfA()).toEqual({ status: 'FREE', availableFrom: '2026-11-01' })
      await sqlq(
        `UPDATE senior_availability SET status = 'BUSY', available_from = NULL WHERE user_id = $1`,
        [id('senA')],
      )
      expect(await availabilityOfA()).toEqual({ status: 'BUSY' })
      await sqlq(`DELETE FROM senior_availability WHERE user_id = $1`, [id('senA')])
    })

    it('the rank: a foreign senior score cannot move a row in this team', async () => {
      await mkOpp('oppRankLow', { firstSeen: '2020-01-02T00:00:00Z' })
      await lead('oppRankLow', 'senA', 10)
      await lead('oppRankLow', 'senB', 999)
      await mkOpp('oppRankHigh', { firstSeen: '2020-01-01T00:00:00Z' })
      await lead('oppRankHigh', 'senA', 20)
      await expireGeneration('teamA')
      const order = (await service.list(hrA(), q())).items.map((i) => i.opportunityId)
      expect(order.indexOf(id('oppRankHigh'))).toBeLessThan(order.indexOf(id('oppRankLow')))
    })

    it('duplicates: a foreign copy is absent from the items and from the total', async () => {
      await mkOpp('dupVisible', { employerKey: `${TAG}-co` })
      await lead('dupVisible', 'senA')
      await mkOpp('dupOwn', { employerKey: `${TAG}-co` })
      await lead('dupOwn', 'senA')
      await mkOpp('dupForeign', { employerKey: `${TAG}-co` })
      await lead('dupForeign', 'senB')
      const card = await service.card(hrA(), id('dupVisible'))
      expect(card.possibleDuplicates?.totalCount).toBe(1)
      expect(card.possibleDuplicates?.items.map((d) => d.opportunityId)).toEqual([id('dupOwn')])
      expect(JSON.stringify(card)).not.toContain(id('dupForeign'))
      expect((await service.card(admin(), id('dupVisible'))).possibleDuplicates?.totalCount).toBe(2)
      expect((await service.card(hrA(), id('oppGrant'))).possibleDuplicates).toBeNull()
    })
  })

  describe('owner A3 (a): a senior shared by two teams', () => {
    let foreignSubmission = ''
    beforeAll(async () => {
      await mkOpp('oppA3')
      await lead('oppA3', 'senShared')
      await lead('oppA3', 'senA')
      foreignSubmission = await submit('oppA3', 'senShared', 'teamB', 'hrB')
    })

    it('a foreign LIVE submission is the bare marker, and nothing of the row is in the JSON', async () => {
      const card = await service.card(hrA(), id('oppA3'))
      expect(seniorOn(card, 'senShared')?.submission).toEqual({ submittedElsewhere: true })
      // The marker belongs to the senior submitted: the team's other senior on this card has none.
      expect(seniorOn(card, 'senA')?.submission).toBeNull()
      expect(card.submittedSeniorCount).toBe(0)
      const raw = JSON.stringify(card)
      expect(raw).not.toContain(foreignSubmission)
      expect(raw).not.toContain('name hrB')
      expect(raw).not.toContain(id('teamB'))
      expect(raw).not.toContain(id('hrB'))
      expect(raw).not.toContain('"version"')
      expect(raw).not.toContain('submittedAt')
      expect(raw).not.toContain('cancelledAt')
    })

    it('the team that made it sees the row in full, with the recruiter name', async () => {
      const card = await service.card(hrB(), id('oppA3'))
      expect(seniorOn(card, 'senShared')?.submission).toMatchObject({
        id: foreignSubmission,
        state: 'TAKEN',
        version: 1,
        cancelledAt: null,
        submittedByName: `${TAG} name hrB`,
      })
    })

    it('a foreign team submitting someone else marks nobody here (f.senior_id, SR-M-1)', async () => {
      await mkOpp('oppUnshared')
      await lead('oppUnshared', 'senA')
      await lead('oppUnshared', 'senB')
      await submit('oppUnshared', 'senB', 'teamB', 'hrB')
      const card = await service.card(hrA(), id('oppUnshared'))
      expect(seniorOn(card, 'senA')?.submission).toBeNull()
      expect(card.submittedSeniorCount).toBe(0)
      expect(JSON.stringify(card)).not.toContain('submittedElsewhere')
    })

    it('a shared senior submitted on another opportunity is not marked here (f.opportunity_id, SR-M-1)', async () => {
      await mkOpp('oppElsewhere')
      await lead('oppElsewhere', 'senShared')
      await submit('oppElsewhere', 'senShared', 'teamB', 'hrB')
      await mkOpp('oppNotHere')
      await lead('oppNotHere', 'senShared')
      const card = await service.card(hrA(), id('oppNotHere'))
      expect(seniorOn(card, 'senShared')?.submission).toBeNull()
      expect(JSON.stringify(card)).not.toContain('submittedElsewhere')
    })

    it('a cancelled foreign submission is indistinguishable from none', async () => {
      await sqlq(
        `UPDATE job_queue_assignments
            SET state = 'RELEASED', released_at = now(), released_by = $2, version = version + 1
          WHERE id = $1`,
        [foreignSubmission, id('hrB')],
      )
      const card = await service.card(hrA(), id('oppA3'))
      expect(seniorOn(card, 'senShared')?.submission).toBeNull()
      expect(seniorOn(card, 'senA')?.submission).toBeNull()
      expect(JSON.stringify(card)).not.toContain('submittedElsewhere')
      // The own team keeps the fact: a recorded cancellation, not an erasure.
      const own = await service.card(hrB(), id('oppA3'))
      expect(seniorOn(own, 'senShared')?.submission).toMatchObject({
        state: 'RELEASED',
        version: 2,
      })
    })

    it('an own submission shows in the own tab and counts, in full', async () => {
      await mkOpp('oppMine')
      await lead('oppMine', 'senA')
      await expireGeneration('teamA')
      const before = await service.list(hrA(), q())
      const submission = await submit('oppMine', 'senA', 'teamA', 'hrA')
      const after = await service.list(hrA(), q({ tab: 'SUBMITTED' }))
      expect(after.counts.SUBMITTED).toBe(before.counts.SUBMITTED + 1)
      expect(after.counts.NEW).toBe(before.counts.NEW - 1)
      expect(after.items.map((i) => i.opportunityId)).toContain(id('oppMine'))
      const card = await service.card(hrA(), id('oppMine'))
      expect(seniorOn(card, 'senA')?.submission).toMatchObject({
        id: submission,
        submittedByName: `${TAG} name hrA`,
      })
    })
  })

  describe('STUDIO-scoped workflow rows (SR-L-3)', () => {
    it('an ADMIN STUDIO submission (no team) is the bare marker in a TEAM view, in full in STUDIO', async () => {
      await mkOpp('studioSub')
      await lead('studioSub', 'senA')
      const submission = await submitStudio('studioSub', 'senA')
      const card = await service.card(hrA(), id('studioSub'))
      expect(seniorOn(card, 'senA')?.submission).toEqual({ submittedElsewhere: true })
      expect(card.submittedSeniorCount).toBe(0)
      const raw = JSON.stringify(card)
      expect(raw).not.toContain(submission)
      expect(raw).not.toContain('name admin')
      const studio = await service.card(admin(), id('studioSub'))
      expect(seniorOn(studio, 'senA')?.submission).toMatchObject({
        id: submission,
        submittedByName: `${TAG} name admin`,
      })
      expect(studio.submittedSeniorCount).toBe(1)
    })

    it('a STUDIO dismissal hides the row in STUDIO only', async () => {
      await mkOpp('studioHidden')
      await lead('studioHidden', 'senA')
      await dismissStudio('studioHidden')
      await expireGeneration('teamA')
      await expireStudio()
      const search = `${TAG} studioHidden`
      const inTeam = await service.list(hrA(), q({ search, tab: 'NEW' }))
      expect(inTeam.items.map((i) => i.opportunityId)).toEqual([id('studioHidden')])
      expect(inTeam.items[0]?.hidden).toBe(false)
      expect((await service.list(admin(), q({ search, tab: 'NEW' }))).items).toEqual([])
      const inStudio = await service.list(admin(), q({ search, tab: 'HIDDEN' }))
      expect(inStudio.items.map((i) => i.opportunityId)).toEqual([id('studioHidden')])
      expect(inStudio.items[0]?.hidden).toBe(true)
    })

    it('a TEAM dismissal hides the row in that team only, never in STUDIO', async () => {
      await mkOpp('teamHidden')
      await lead('teamHidden', 'senA')
      await dismiss('teamHidden', 'teamA', 'hrA')
      await expireGeneration('teamA')
      await expireStudio()
      const search = `${TAG} teamHidden`
      const inStudio = await service.list(admin(), q({ search, tab: 'NEW' }))
      expect(inStudio.items.map((i) => i.opportunityId)).toEqual([id('teamHidden')])
      expect(inStudio.items[0]?.hidden).toBe(false)
      expect((await service.list(hrA(), q({ search, tab: 'NEW' }))).items).toEqual([])
      const inTeam = await service.list(hrA(), q({ search, tab: 'HIDDEN' }))
      expect(inTeam.items[0]?.hidden).toBe(true)
    })
  })

  describe('what a stale match cannot do (SR-L-2)', () => {
    it.each([
      ['an older revision', 'staleRevision', { revision: 1 }, 2],
      ['a retired rule', 'staleRule', { rule: 'retired-rule' }, 1],
    ] as const)(
      'a LEAD of %s feeds no count, name or rank',
      async (_label, key, stale, revision) => {
        await mkOpp(key, { revision })
        await lead(key, 'senA', 10)
        await staleLead(key, 'senShared', stale)
        await expireGeneration('teamA')
        const item = await itemOf(hrA(), key, { search: `${TAG} ${key}` })
        expect(item?.matchedSeniorCount).toBe(1)
        expect(await rankOf('teamA', key)).toBe(10)
        const card = await service.card(hrA(), id(key))
        expect(card.seniors.items.map((s) => s.seniorId)).toEqual([id('senA')])
      },
    )
  })

  describe('the generation', () => {
    it('a list request publishes one, the next serves the same one', async () => {
      await expireGeneration('teamB')
      await service.list(hrB(), q())
      const first = await publishedOf('teamB')
      expect(first).toHaveLength(1)
      await service.list(hrB(), q({ search: 'something else' }))
      expect(await publishedOf('teamB')).toEqual(first)
    })

    it('concurrent first requests coalesce into one generation, with its superseded row purged', async () => {
      await expireGeneration('teamB')
      const pages = await Promise.all([
        service.list(hrB(), q({ limit: 1 })),
        service.list(hrB(), q({ limit: 1 })),
        service.list(hrB(), q({ limit: 1 })),
      ])
      const { rows } = await sqlq(`SELECT status FROM job_queue_generations WHERE team_id = $1`, [
        id('teamB'),
      ])
      expect(rows).toEqual([{ status: 'PUBLISHED' }])
      // Republishing one after another would end in the same state; each page names its generation.
      const [published] = await publishedOf('teamB')
      const served = pages.map((p) => parseCursor(p.nextCursor as string, 'L', SECRET).g)
      expect(served).toEqual([published, published, published])
    })

    it('a publish committed between the statements of one read cannot empty it (CR-M-1)', async () => {
      await expireGeneration('teamB')
      const before = await service.list(hrB(), q({ limit: 1 }))
      expect(before.items).toHaveLength(1)
      const db = session.databaseService.db
      const transaction = db.transaction.bind(db)
      vi.spyOn(db, 'transaction').mockImplementationOnce((run, config) =>
        transaction(async (tx) => {
          const execute = tx.execute.bind(tx)
          let statements = 0
          // Right after the generation lookup, another session supersedes and purges it.
          vi.spyOn(tx, 'execute').mockImplementation(((query: never) => {
            statements += 1
            const result = execute(query)
            return statements > 1
              ? result
              : result.then(async (rows) => {
                  await expireGeneration('teamB')
                  await sqlq(
                    `DELETE FROM job_queue_generations WHERE team_id = $1 AND status = 'INVALIDATED'`,
                    [id('teamB')],
                  )
                  return rows
                })
          }) as never)
          return run(tx)
        }, config),
      )
      const during = await service.list(hrB(), q({ limit: 1 }))
      vi.restoreAllMocks()
      expect(await publishedOf('teamB')).toEqual([])
      // Read at READ COMMITTED this would be a 200 with no items and zero counts.
      expect(during.items).toEqual(before.items)
      expect(during.counts).toEqual(before.counts)
      expect(
        await refusal(service.list(hrB(), q({ limit: 1, cursor: during.nextCursor }))),
      ).toEqual(REFRESH)
    })

    it('the wire states the rule and the evaluation time of the generation it read', async () => {
      await expireGeneration('teamA')
      const res = await service.list(hrA(), q())
      const { rows } = await sqlq(
        `SELECT evaluated_at FROM job_queue_generations WHERE team_id = $1 AND status = 'PUBLISHED'`,
        [id('teamA')],
      )
      expect(res.generation).toEqual({
        ruleVersion: 'eval.3+l1.1',
        evaluatedAt: new Date(rows[0].evaluated_at as string).toISOString(),
        capped: false,
      })
    })

    it('the scope rank never passes the 1000 ceiling', async () => {
      await mkOpp('rankCeiling')
      // eval.3: the rank is the best own score only, so the clamp shows on an over-range score.
      await lead('rankCeiling', 'senA', 1500)
      await lead('rankCeiling', 'senShared', 999)
      await expireGeneration('teamA')
      await service.list(hrA(), q())
      expect(await rankOf('teamA', 'rankCeiling')).toBe(1000)
    })

    it('a generation carries integer rank, its rule, and the evaluated revision', async () => {
      await expireGeneration('teamA')
      await service.list(hrA(), q())
      const [generation] = await publishedOf('teamA')
      const { rows } = await sqlq(
        `SELECT g.rule_version, e.rank_score, e.opportunity_revision
           FROM job_queue_generations g JOIN job_queue_generation_entries e ON e.generation_id = g.id
          WHERE g.id = $1 AND e.opportunity_id = $2`,
        [generation, id('oppShared')],
      )
      // The best own score, 50; the number of own seniors is not a rank input (eval.3).
      expect(rows).toEqual([
        { rule_version: MATCH_RULE_VERSION, rank_score: 50, opportunity_revision: 1 },
      ])
    })

    it('an addition waits for a new generation; a removal shows at once, in counts too', async () => {
      await expireGeneration('teamA')
      const before = await service.list(hrA(), q())
      await mkOpp('oppLate')
      await lead('oppLate', 'senA')
      const stillBefore = await service.list(hrA(), q())
      expect(stillBefore.items.map((i) => i.opportunityId)).not.toContain(id('oppLate'))
      expect(stillBefore.counts).toEqual(before.counts)

      await sqlq(
        `UPDATE job_opportunity_team_triage SET revoked_at = now() WHERE opportunity_id = $1`,
        [id('oppGrant')],
      )
      const revoked = await service.list(hrA(), q())
      expect(revoked.items.map((i) => i.opportunityId)).not.toContain(id('oppGrant'))
      expect(revoked.counts.NEW).toBe(before.counts.NEW - 1)
      await sqlq(
        `UPDATE job_opportunity_team_triage SET revoked_at = NULL WHERE opportunity_id = $1`,
        [id('oppGrant')],
      )

      await expireGeneration('teamA')
      expect((await service.list(hrA(), q())).items.map((i) => i.opportunityId)).toContain(
        id('oppLate'),
      )
    })

    it('the post-run drain retires the snapshots: a fresh opportunity lists at once, without the TTL', async () => {
      await service.list(hrA(), q())
      await service.list(admin(), q())
      const [teamBefore] = await publishedOf('teamA')
      await mkOpp('oppDrained')
      await lead('oppDrained', 'senA')
      expect((await service.list(hrA(), q())).items.map((i) => i.opportunityId)).not.toContain(
        id('oppDrained'),
      )

      // The drain's retire, as the API role (`crm_app`) the drain runs as.
      expect(await invalidateGenerationsForNewJobs(session.databaseService.db)).toBeGreaterThan(0)
      expect(await publishedOf('teamA')).toEqual([])

      expect((await service.list(hrA(), q())).items.map((i) => i.opportunityId)).toContain(
        id('oppDrained'),
      )
      expect((await service.list(admin(), q())).items.map((i) => i.opportunityId)).toContain(
        id('oppDrained'),
      )
      const [teamAfter] = await publishedOf('teamA')
      expect(teamAfter).toBeDefined()
      expect(teamAfter).not.toBe(teamBefore)
    })

    it('PR #1366 CR-M-2/CR-M-3: a retire behind a held team publish lock times out (55P03) and retires nothing', async () => {
      await service.list(hrA(), q())
      const before = await publishedOf('teamA')
      expect(before).toHaveLength(1)
      const holder = await session.admin.connect()
      try {
        await holder.query('BEGIN')
        // The key `lockScopePublish` builds in JS: the retire's SQL-built team key is the same lock,
        // or it would not wait at all.
        await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `job-queue-generation:TEAM:${id('teamA')}`,
        ])
        const err: unknown = await invalidateGenerationsForNewJobs(session.databaseService.db, {
          lockTimeoutMs: 200,
        }).then(
          () => null,
          (e: unknown) => e,
        )
        expect(findPgError(err)?.['code']).toBe('55P03')
        expect(await publishedOf('teamA')).toEqual(before)
      } finally {
        await holder.query('ROLLBACK')
        holder.release()
      }
    })

    it('an expired head is never served: the first page republishes, a cursor must refresh', async () => {
      const paged = await service.list(hrA(), q({ limit: 1 }))
      expect(paged.nextCursor).not.toBeNull()
      const [old] = await publishedOf('teamA')
      // `expires_at` is frozen by the Task 1.3 trigger, so the clock moves instead of the row.
      vi.useFakeTimers({ now: Date.now() + 16 * 60 * 1000, toFake: ['Date'] })
      try {
        expect(
          await refusal(service.list(hrA(), q({ limit: 1, cursor: paged.nextCursor }))),
        ).toEqual(REFRESH)
        await service.list(hrA(), q())
      } finally {
        vi.useRealTimers()
      }
      const [fresh] = await publishedOf('teamA')
      expect(fresh).toBeDefined()
      expect(fresh).not.toBe(old)
    })
  })

  describe('paging', () => {
    const walk = async (user: SessionUser, over: Record<string, unknown>) => {
      const seen: string[] = []
      let cursor: string | null | undefined
      do {
        const page = await service.list(
          user,
          q({ ...over, limit: 2, ...(cursor ? { cursor } : {}) }),
        )
        seen.push(...page.items.map((i) => i.opportunityId))
        cursor = page.nextCursor
      } while (cursor)
      return seen
    }

    it('ties walk once each, ordered by first seen then id, both descending', async () => {
      const when = '2021-05-05T00:00:00Z'
      for (const k of ['tie1', 'tie2', 'tie3', 'tie4', 'tie5']) {
        await mkOpp(k, { firstSeen: when })
        await lead(k, 'senA', 33)
      }
      await expireGeneration('teamA')
      const seen = await walk(hrA(), { search: `${TAG} tie` })
      const expected = ['tie1', 'tie2', 'tie3', 'tie4', 'tie5'].map(id).sort().reverse()
      expect(seen).toEqual(expected)
    })

    it('equal scores: the later first_seen_at comes first (CR-L-1)', async () => {
      for (const [k, firstSeen] of [
        ['age2021', '2021-03-03T00:00:00Z'],
        ['age2023', '2023-03-03T00:00:00Z'],
        ['age2022', '2022-03-03T00:00:00Z'],
      ] as const) {
        await mkOpp(k, { firstSeen })
        await lead(k, 'senA', 44)
      }
      await expireGeneration('teamA')
      const seen = await walk(hrA(), { search: `${TAG} age` })
      expect(seen).toEqual([id('age2023'), id('age2022'), id('age2021')])
    })

    it('a rank or source change between pages neither moves nor repeats a row', async () => {
      await expireGeneration('teamA')
      const first = await service.list(hrA(), q({ search: `${TAG} tie`, limit: 2 }))
      const [a, b] = first.items.map((i) => i.opportunityId)
      const later = (first.items[0] as { opportunityId: string }).opportunityId
      // Would jump to the top of a fresh order; this generation must not care.
      await sqlq(
        `UPDATE job_opportunity_matches SET evidence = jsonb_set(evidence, '{score}', '999') WHERE opportunity_id = ANY($1::uuid[])`,
        [[ids['tie1'], ids['tie2'], ids['tie3'], ids['tie4'], ids['tie5']]],
      )
      const added = Object.keys(ids).find((k) => ids[k] === later) as string
      await link(added)
      const second = await service.list(
        hrA(),
        q({ search: `${TAG} tie`, limit: 2, cursor: first.nextCursor }),
      )
      expect(second.items.map((i) => i.opportunityId)).not.toEqual(expect.arrayContaining([a, b]))
      expect(second.items).toHaveLength(2)
    })

    it('a revocation before LIMIT: the page still fills from what is left', async () => {
      await expireGeneration('teamA')
      const first = await service.list(hrA(), q({ search: `${TAG} tie`, limit: 1 }))
      const { rows } = await sqlq(
        `SELECT opportunity_id FROM job_queue_generation_entries e
           JOIN job_queue_generations g ON g.id = e.generation_id
          WHERE g.team_id = $1 AND g.status = 'PUBLISHED' AND e.opportunity_id = ANY($2::uuid[])
          ORDER BY e.order_key`,
        [id('teamA'), [ids['tie1'], ids['tie2'], ids['tie3'], ids['tie4'], ids['tie5']]],
      )
      const nextUp = rows[1].opportunity_id as string
      await sqlq(
        `UPDATE job_opportunity_matches SET outcome = 'EXCLUDED' WHERE opportunity_id = $1`,
        [nextUp],
      )
      const second = await service.list(
        hrA(),
        q({ search: `${TAG} tie`, limit: 1, cursor: first.nextCursor }),
      )
      expect(second.items).toHaveLength(1)
      expect(second.items[0]?.opportunityId).toBe(rows[2].opportunity_id)
      await sqlq(`UPDATE job_opportunity_matches SET outcome = 'LEAD' WHERE opportunity_id = $1`, [
        nextUp,
      ])
    })

    it('cursor misuse: another filter, actor or team grants nothing; a forged MAC is a 409', async () => {
      const page = await service.list(hrA(), q({ limit: 1 }))
      const cursor = page.nextCursor as string
      expect(await refusal(service.list(hrA(), q({ limit: 1, cursor, tab: 'HIDDEN' })))).toEqual(
        REFRESH,
      )
      expect(await refusal(service.list(asUser('hrA2', 'HR'), q({ limit: 1, cursor })))).toEqual(
        REFRESH,
      )
      expect(await refusal(service.list(hrB(), q({ limit: 1, cursor })))).toEqual(REFRESH)
      expect(await refusal(service.list(admin(), q({ limit: 1, cursor })))).toEqual(REFRESH)
      expect(
        await refusal(service.list(hrA(), q({ limit: 1, cursor: `${cursor.slice(0, -2)}xx` }))),
        // Backlog 352b: a well-formed cursor whose MAC fails is refresh-required, not malformed.
      ).toEqual(REFRESH)
    })

    it('a signed cursor aimed at a foreign generation is still refused by the generation check', async () => {
      await service.list(hrB(), q())
      const [foreign] = await publishedOf('teamB')
      const page = await service.list(hrA(), q({ limit: 1 }))
      const mine = parseCursor(page.nextCursor as string, 'L', SECRET)
      const cursor = signCursor({ ...mine, g: foreign as string }, SECRET)
      expect(await refusal(service.list(hrA(), q({ limit: 1, cursor })))).toEqual(REFRESH)
    })

    it('a roster change between pages must refresh, and the fresh walk reflects it', async () => {
      const page = await service.list(hrA(), q({ limit: 1 }))
      await mkUser('senJoined', 'SENIOR')
      await join('teamA', 'senJoined')
      expect(await refusal(service.list(hrA(), q({ limit: 1, cursor: page.nextCursor })))).toEqual(
        REFRESH,
      )
      await expect(service.list(hrA(), q({ limit: 1 }))).resolves.toBeDefined()
      await sqlq(`UPDATE team_members SET left_at = now() WHERE user_id = $1`, [id('senJoined')])
    })

    it('an HR who left the team loses the rows at the next request, cursor or not', async () => {
      await mkUser('hrLeaver', 'HR')
      await join('teamA', 'hrLeaver')
      const leaver = asUser('hrLeaver', 'HR')
      const page = await service.list(leaver, q({ limit: 1 }))
      expect(page.items).toHaveLength(1)
      await sqlq(`UPDATE team_members SET left_at = now() WHERE user_id = $1`, [id('hrLeaver')])
      await expect(service.list(leaver, q({ limit: 1, cursor: page.nextCursor }))).resolves.toEqual(
        {
          items: [],
          nextCursor: null,
          counts: { NEW: 0, SUBMITTED: 0, HIDDEN: 0 },
          generation: null,
          sourcingNotice: null,
        },
      )
    })

    it('default 20: a list row never carries a description', async () => {
      const res = await service.list(hrA(), jobQueueListQuerySchema.parse({ search: TAG }))
      expect(res.items.length).toBeLessThanOrEqual(20)
      const raw = JSON.stringify(res)
      expect(raw).not.toContain('descriptionMd')
      expect(raw).not.toContain('secret body')
    })
  })

  describe('sort by publication date', () => {
    const SEARCH = `${TAG} pub`
    const publishedAt = (opp: string, at: string | null) =>
      sqlq(`UPDATE job_opportunities SET published_at = $2::timestamptz WHERE id = $1`, [
        id(opp),
        at,
      ])
    const walk = async (over: Record<string, unknown>) => {
      const seen: string[] = []
      let cursor: string | null | undefined
      do {
        const page = await service.list(
          hrA(),
          q({ search: SEARCH, limit: 2, ...over, ...(cursor ? { cursor } : {}) }),
        )
        seen.push(...page.items.map((i) => i.opportunityId))
        cursor = page.nextCursor
      } while (cursor)
      return seen
    }

    beforeAll(async () => {
      // score, first seen, published: relevance and publication date disagree on every pair
      for (const [k, score, firstSeen, published] of [
        ['pubOld', 10, '2023-01-01T00:00:00Z', '2024-01-01T00:00:00Z'],
        ['pubNew', 20, '2023-01-01T00:00:00Z', '2025-01-01T00:00:00Z'],
        ['pubNullOld', 5, '2020-01-01T00:00:00Z', null],
        ['pubNullNew', 90, '2022-01-01T00:00:00Z', null],
        ['pubMid', 70, '2023-01-01T00:00:00Z', '2024-06-01T00:00:00Z'],
      ] as const) {
        await mkOpp(k, { firstSeen })
        await lead(k, 'senA', score)
        await publishedAt(k, published)
      }
    })

    it('newest publication first across pages; unknown dates last, newest first seen first', async () => {
      await expireGeneration('teamA')
      expect(await walk({ sort: 'published' })).toEqual(
        ['pubNew', 'pubMid', 'pubOld', 'pubNullNew', 'pubNullOld'].map(id),
      )
    })

    it('relevance stays the default and its order is unchanged', async () => {
      await expireGeneration('teamA')
      const relevance = ['pubNullNew', 'pubMid', 'pubNew', 'pubOld', 'pubNullOld'].map(id)
      expect(await walk({})).toEqual(relevance)
      expect(await walk({ sort: 'relevance' })).toEqual(relevance)
    })

    it('a publication date change between pages neither moves nor repeats a row', async () => {
      await expireGeneration('teamA')
      const first = await service.list(hrA(), q({ search: SEARCH, limit: 2, sort: 'published' }))
      expect(first.items.map((i) => i.opportunityId)).toEqual([id('pubNew'), id('pubMid')])
      // Would jump to the top of a fresh order; this generation snapshotted the old date.
      await publishedAt('pubNullOld', '2030-01-01T00:00:00Z')
      try {
        const second = await service.list(
          hrA(),
          q({ search: SEARCH, limit: 2, sort: 'published', cursor: first.nextCursor }),
        )
        expect(second.items.map((i) => i.opportunityId)).toEqual([id('pubOld'), id('pubNullNew')])
      } finally {
        await publishedAt('pubNullOld', null)
      }
    })

    it('one team pages its stored published_order_key across two pages', async () => {
      await expireGeneration('teamA')
      const first = await service.list(hrA(), q({ search: SEARCH, limit: 3, sort: 'published' }))
      const [generation] = await publishedOf('teamA')
      const keyed = await sqlq(
        `SELECT e.opportunity_id FROM job_queue_generation_entries e
          WHERE e.generation_id = $1 AND e.opportunity_id = ANY($2::uuid[])
          ORDER BY e.published_order_key`,
        [generation, ['pubOld', 'pubNew', 'pubNullOld', 'pubNullNew', 'pubMid'].map(id)],
      )
      const order = ['pubNew', 'pubMid', 'pubOld', 'pubNullNew', 'pubNullOld'].map(id)
      // the publish INSERT wrote the key, in the «спочатку нові» order
      expect(keyed.rows.map((r: { opportunity_id: string }) => r.opportunity_id)).toEqual(order)
      expect(first.items.map((i) => i.opportunityId)).toEqual(order.slice(0, 3))
      expect(first.nextCursor).toBeTruthy()
      const second = await service.list(
        hrA(),
        q({ search: SEARCH, limit: 3, sort: 'published', cursor: first.nextCursor }),
      )
      expect(second.items.map((i) => i.opportunityId)).toEqual(order.slice(3))
      expect(second.nextCursor).toBeNull()
    })

    it('a generation published before the key existed (NULL key) still pages by date', async () => {
      await expireGeneration('teamA')
      await service.list(hrA(), q({ search: SEARCH, limit: 1 }))
      const [generation] = await publishedOf('teamA')
      // The pre-deploy shape: the entries are immutable, so only the owner can fake an old row.
      // The trigger exists once the append-only DDL ran in this database; db:push alone has none.
      const immutable = 'trg_job_queue_generation_entries_immutable'
      const guarded =
        (await sqlq(`SELECT 1 FROM pg_trigger WHERE tgname = $1`, [immutable])).rowCount === 1
      if (guarded)
        await sqlq(`ALTER TABLE job_queue_generation_entries DISABLE TRIGGER ${immutable}`)
      try {
        await sqlq(
          `UPDATE job_queue_generation_entries SET published_order_key = NULL WHERE generation_id = $1`,
          [generation],
        )
      } finally {
        if (guarded)
          await sqlq(`ALTER TABLE job_queue_generation_entries ENABLE ALWAYS TRIGGER ${immutable}`)
      }
      // A stored-key read would match nothing (`NULL > -1`); the fallback numbers the order.
      expect(await walk({ sort: 'published' })).toEqual(
        ['pubNew', 'pubMid', 'pubOld', 'pubNullNew', 'pubNullOld'].map(id),
      )
      expect((await publishedOf('teamA'))[0]).toBe(generation)
      // the relevance read of the same generation keeps its stored order_key
      expect(await walk({})).toEqual(
        ['pubNullNew', 'pubMid', 'pubNew', 'pubOld', 'pubNullOld'].map(id),
      )
    })

    it('a cursor of one sort is refused by the other, both ways', async () => {
      await expireGeneration('teamA')
      const byDate = await service.list(hrA(), q({ search: SEARCH, limit: 1, sort: 'published' }))
      const byRank = await service.list(hrA(), q({ search: SEARCH, limit: 1 }))
      expect(
        await refusal(
          service.list(hrA(), q({ search: SEARCH, limit: 1, cursor: byDate.nextCursor })),
        ),
      ).toEqual(REFRESH)
      expect(
        await refusal(
          service.list(
            hrA(),
            q({ search: SEARCH, limit: 1, sort: 'published', cursor: byRank.nextCursor }),
          ),
        ),
      ).toEqual(REFRESH)
    })
  })

  describe('the card', () => {
    it('carries the description and the primary source chosen by first link', async () => {
      const card = await service.card(hrA(), id('oppShared'))
      expect(card.descriptionMd).toBe(`${TAG} secret body`)
      expect(card.alsoSeenOnCount).toBe(1)
      expect(card.sources.totalCount).toBe(2)
      const backdated = await sqlq(
        `SELECT source_record_id FROM job_opportunity_sources WHERE opportunity_id = $1 ORDER BY linked_at LIMIT 1`,
        [id('oppShared')],
      )
      expect(card.primarySource?.sourceRecordId).toBe(backdated.rows[0].source_record_id)
    })

    it('a source record with no URL is neither the primary source nor a source-filter hit (SR-L-2, CR-L-5)', async () => {
      await mkOpp('noUrl')
      await lead('noUrl', 'senA')
      await linkWithoutUrl('noUrl', 'LEVER_ATS', '1999-01-01T00:00:00Z')
      await expireGeneration('teamA')
      const search = `${TAG} noUrl`
      const res = await service.list(hrA(), q({ search }))
      expect(res.items[0]?.primarySource?.sourceType).toBe('GREENHOUSE_ATS')
      expect(res.items[0]?.alsoSeenOnCount).toBe(0)
      expect((await service.list(hrA(), q({ search, source: 'LEVER_ATS' }))).items).toEqual([])
      expect(
        (await service.list(hrA(), q({ search, source: 'GREENHOUSE_ATS' }))).items,
      ).toHaveLength(1)
    })

    it('an unlinked source leaves the count and the preview', async () => {
      await mkOpp('oppUnlink')
      await lead('oppUnlink', 'senA')
      const extra = await link('oppUnlink')
      await sqlq(
        `UPDATE job_opportunity_sources SET unlinked_at = now(), unlink_reason = 'test' WHERE source_record_id = $1`,
        [extra],
      )
      const card = await service.card(hrA(), id('oppUnlink'))
      expect(card.sources.totalCount).toBe(1)
      expect(card.alsoSeenOnCount).toBe(0)
      expect(JSON.stringify(card)).not.toContain(extra)
    })

    it('latest facts, and the newer-than-list warning after a revision bump', async () => {
      await mkOpp('oppMoved')
      await lead('oppMoved', 'senA')
      await expireGeneration('teamA')
      await service.list(hrA(), q())
      expect((await service.card(hrA(), id('oppMoved'))).newerThanList).toBe(false)
      await sqlq(`UPDATE job_opportunities SET revision = 2, title = $2 WHERE id = $1`, [
        id('oppMoved'),
        `${TAG} oppMoved renamed`,
      ])
      await sqlq(
        `UPDATE job_opportunity_matches SET opportunity_revision = 2 WHERE opportunity_id = $1`,
        [id('oppMoved')],
      )
      const card = await service.card(hrA(), id('oppMoved'))
      expect(card.title).toBe(`${TAG} oppMoved renamed`)
      expect(card.revision).toBe(2)
      expect(card.newerThanList).toBe(true)
    })

    it('over 200 seniors and over 20 sources: previews, totals and independent continuations', async () => {
      await mkOpp('oppBig')
      for (let i = 0; i < 24; i += 1) await link('oppBig')
      const { rows: seniors } = await sqlq(
        `SELECT u.id FROM users u JOIN team_members tm ON tm.user_id = u.id
          WHERE tm.team_id = $1 AND u.role = 'SENIOR' ORDER BY u.id`,
        [id('teamBig')],
      )
      expect(seniors).toHaveLength(205)
      for (const s of seniors as Array<{ id: string }>) {
        const v = live.get(s.id) as SeniorVersions
        await sqlq(
          `INSERT INTO job_opportunity_matches
             (opportunity_id, senior_id, opportunity_revision, senior_profile_version,
              exclusion_version, rule_version, outcome, evidence)
           VALUES ($1, $2, 1, $3, $4, $5, 'LEAD', '{"score":1}')`,
          [id('oppBig'), s.id, v.profile, v.exclusion, MATCH_RULE_VERSION],
        )
      }
      const big = asUser('hrBig', 'HR')
      const card = await service.card(big, id('oppBig'))
      expect(card.seniors.items).toHaveLength(200)
      expect(card.seniors.totalCount).toBe(205)
      expect(card.sources.items).toHaveLength(20)
      expect(card.sources.totalCount).toBe(25)
      expect(card.alsoSeenOnCount).toBe(24)

      const moreSeniors = await service.seniors(big, id('oppBig'), {
        cursor: card.seniors.nextCursor as string,
      })
      expect(moreSeniors.items).toHaveLength(5)
      expect(moreSeniors.totalCount).toBe(205)
      expect(moreSeniors.nextCursor).toBeNull()
      expect(
        new Set([...card.seniors.items, ...moreSeniors.items].map((s) => s.seniorId)).size,
      ).toBe(205)

      const moreSources = await service.sources(big, id('oppBig'), {
        cursor: card.sources.nextCursor as string,
      })
      expect(moreSources.items).toHaveLength(5)
      expect(moreSources.totalCount).toBe(25)
      expect(
        new Set([...card.sources.items, ...moreSources.items].map((s) => s.sourceRecordId)).size,
      ).toBe(25)

      // A continuation cursor is this actor's on this opportunity, of this kind.
      const cursor = card.sources.nextCursor as string
      expect(await refusal(service.seniors(big, id('oppBig'), { cursor }))).toEqual(MALFORMED)
      expect(await refusal(service.sources(admin(), id('oppBig'), { cursor }))).toEqual(REFRESH)
      expect(await refusal(service.sources(big, id('oppBig'), { cursor: 'forged' }))).toEqual(
        MALFORMED,
      )
    })
  })

  describe('Task 7.3b card fields: what the design reads, and what HR never gets', () => {
    const hasKey = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

    it('HR: a foreign submission on a duplicate names nobody foreign, and no senior carries a team', async () => {
      await mkOpp('dup73Card', { employerKey: `${TAG}-co73b` })
      await lead('dup73Card', 'senA')
      await mkOpp('dup73Other', { employerKey: `${TAG}-co73b` })
      await lead('dup73Other', 'senA')
      await lead('dup73Other', 'senB')
      await submit('dup73Other', 'senA', 'teamA', 'hrA')
      await submit('dup73Other', 'senB', 'teamB', 'hrB')

      const card = await service.card(hrA(), id('dup73Card'))
      expect(jobQueueCardResponseSchema.safeParse(card).success).toBe(true)
      const other = card.possibleDuplicates?.items.find((d) => d.opportunityId === id('dup73Other'))
      expect(other?.submittedSeniorNames).toEqual([`${TAG} name senA`])
      for (const s of card.seniors.items) expect(hasKey(s, 'team')).toBe(false)
      const raw = JSON.stringify(card)
      for (const foreign of [
        id('teamB'),
        `${TAG}-teamB`,
        id('senB'),
        `${TAG} name senB`,
        id('hrB'),
        `${TAG} name hrB`,
        'teamId',
        'teamName',
      ]) {
        expect(raw).not.toContain(foreign)
      }

      // STUDIO sees both submissions, so the HR assertion above is not vacuous.
      const studio = await service.card(admin(), id('dup73Card'))
      const both = studio.possibleDuplicates?.items.find(
        (d) => d.opportunityId === id('dup73Other'),
      )
      expect(both?.submittedSeniorNames).toEqual([`${TAG} name senA`, `${TAG} name senB`])
    })

    it('ADMIN (STUDIO): each senior carries one team heading; HR on the same row gets none', async () => {
      const studio = await service.card(admin(), id('oppShared'))
      expect(seniorOn(studio, 'senA')?.team).toEqual({
        teamId: id('teamA'),
        teamName: `${TAG}-teamA`,
      })
      expect(seniorOn(studio, 'senB')?.team).toEqual({
        teamId: id('teamB'),
        teamName: `${TAG}-teamB`,
      })
      // A senior in two teams sits under one heading: the first in picker (name) order.
      expect(seniorOn(studio, 'senShared')?.team).toEqual({
        teamId: id('teamA'),
        teamName: `${TAG}-teamA`,
      })
      const hr = await service.card(hrA(), id('oppShared'))
      expect(hr.seniors.items.length).toBeGreaterThan(0)
      for (const s of hr.seniors.items) expect(hasKey(s, 'team')).toBe(false)
    })

    it('match evidence, last seen and the stack come from the row the card reads', async () => {
      await mkOpp('opp73Stack')
      await lead('opp73Stack', 'senA', 50, 'Rust')
      await sqlq(
        `UPDATE job_opportunities SET last_observed_at = '2026-11-03T10:00:00Z',
                stack_keywords = ARRAY['rust', 'go'] WHERE id = $1`,
        [id('opp73Stack')],
      )
      const card = await service.card(hrA(), id('opp73Stack'))
      expect(card.lastSeenAt).toBe('2026-11-03T10:00:00.000Z')
      expect(card.stackKeywords).toEqual(['rust', 'go'])
      expect(seniorOn(card, 'senA')?.matchEvidence).toEqual([{ keyword: 'Rust', strength: 'CORE' }])
      expect(card.noMatchReason).toBeNull()
    })

    it('the engagement form is read from the primary source revision; none stated is null', async () => {
      await mkOpp('opp73Form')
      const { rows } = await sqlq(
        `SELECT source_record_id FROM job_opportunity_sources WHERE opportunity_id = $1`,
        [id('opp73Form')],
      )
      const rev = await sqlq(
        `INSERT INTO job_source_record_revisions
           (source_record_id, adapter_version, normalizer_version, content_hash, normalized, original_identity)
         VALUES ($1, 'a', 'n', $2, $3::jsonb, '{}') RETURNING id`,
        [rows[0].source_record_id, 'f'.repeat(64), JSON.stringify({ employmentType: 'B2B' })],
      )
      await sqlq(`UPDATE job_source_records SET latest_revision_id = $2 WHERE id = $1`, [
        rows[0].source_record_id,
        rev.rows[0].id,
      ])
      expect((await service.card(admin(), id('opp73Form'))).engagementForm).toBe('B2B')
      // no revision on the source: the card states no form
      expect((await service.card(admin(), id('oppExcluded'))).engagementForm).toBeNull()
    })

    it('no-match reason: an evaluated sourced card with no own row is a zero match (SPEC-H-1)', async () => {
      await mkOpp('opp73Zero')
      await evaluated('opp73Zero', 'OPEN')
      await verifyEmployer('opp73Zero')
      const zero = await service.card(admin(), id('opp73Zero'))
      expect(zero).toMatchObject({ eligibility: 'TRIAGE', matchedSeniorCount: 0 })
      expect(zero.noMatchReason).toBe('NO_MATCH')
      // the same card, before any evaluation of its current revision, is still in triage
      await sqlq(`UPDATE job_opportunities SET revision = revision + 1 WHERE id = $1`, [
        id('opp73Zero'),
      ])
      expect((await service.card(admin(), id('opp73Zero'))).noMatchReason).toBe('TRIAGE')
    })

    it('no-match reason: a card excluded at its current revision is EXCLUDED, not NO_MATCH (CR2-M-1)', async () => {
      await mkOpp('opp73Out')
      await evaluated('opp73Out', 'EXCLUDED')
      await verifyEmployer('opp73Out')
      // every own senior has an EXCLUDED row: no LEAD, TRIAGE or stop-list count
      await match('opp73Out', 'senA', 'EXCLUDED', { reasons: [] })
      const out = await service.card(admin(), id('opp73Out'))
      expect(out).toMatchObject({ eligibility: 'TRIAGE', matchedSeniorCount: 0 })
      expect(out.noMatchReason).toBe('EXCLUDED')
      // a new revision is not judged yet: triage, not the old exclusion
      await sqlq(`UPDATE job_opportunities SET revision = revision + 1 WHERE id = $1`, [
        id('opp73Out'),
      ])
      expect((await service.card(admin(), id('opp73Out'))).noMatchReason).toBe('TRIAGE')
    })

    it('no-match reason: a stop-listed card that is also EXCLUDED stays STOP_LISTED', async () => {
      await mkOpp('opp73StopOut')
      await evaluated('opp73StopOut', 'EXCLUDED')
      await verifyEmployer('opp73StopOut')
      await stopListed('opp73StopOut', 'senA')
      const stop = await service.card(admin(), id('opp73StopOut'))
      expect(stop).toMatchObject({ matchedSeniorCount: 0, stopListedSeniorCount: 1 })
      expect(stop.noMatchReason).toBe('STOP_LISTED')
    })

    it('no-match reason: an own TRIAGE match row keeps a verified, evaluated card in triage', async () => {
      await mkOpp('opp73Triage')
      await grant('opp73Triage', 'teamA')
      await evaluated('opp73Triage', 'OPEN')
      await verifyEmployer('opp73Triage')
      await match('opp73Triage', 'senA', 'TRIAGE', { reasons: [] })
      expect((await service.card(hrA(), id('opp73Triage'))).noMatchReason).toBe('TRIAGE')
      expect((await service.card(admin(), id('opp73Triage'))).noMatchReason).toBe('TRIAGE')
    })

    // Backlog 411 (SR2-L-1): the stats count the actor's own team's seniors only.
    it("no-match reason: another team's senior's TRIAGE row leaves team A's card a zero match", async () => {
      await mkOpp('opp411Triage')
      await grant('opp411Triage', 'teamA')
      await evaluated('opp411Triage', 'OPEN')
      await verifyEmployer('opp411Triage')
      await match('opp411Triage', 'senB', 'TRIAGE', { reasons: [] })
      expect((await service.card(hrA(), id('opp411Triage'))).noMatchReason).toBe('NO_MATCH')
      // the row is live: the STUDIO view, which has team B's senior, does count it
      expect((await service.card(admin(), id('opp411Triage'))).noMatchReason).toBe('TRIAGE')
    })

    it("no-match reason: another team's senior's LEAD row leaves team A's card a zero match", async () => {
      await mkOpp('opp411Lead')
      // the grant first: a live LEAD makes an opportunity no triage item (backlog 426)
      await grant('opp411Lead', 'teamA')
      await evaluated('opp411Lead', 'OPEN')
      await verifyEmployer('opp411Lead')
      await lead('opp411Lead', 'senB')
      const card = await service.card(hrA(), id('opp411Lead'))
      expect(card).toMatchObject({ matchedSeniorCount: 0 })
      expect(card.noMatchReason).toBe('NO_MATCH')
      expect((await service.card(admin(), id('opp411Lead'))).noMatchReason).toBeNull()
    })

    it('backlog 350: a granted card evaluated OPEN whose posting EXPIRY has passed is the same 404', async () => {
      await mkOpp('opp350')
      await grant('opp350', 'teamA')
      await evaluated('opp350', 'OPEN')
      await verifyEmployer('opp350')
      expect((await service.card(hrA(), id('opp350'))).opportunityId).toBe(id('opp350'))
      const { rows } = await sqlq(
        `SELECT source_record_id FROM job_opportunity_sources WHERE opportunity_id = $1`,
        [id('opp350')],
      )
      const dates = (value: string) => ({
        dates: [{ semantics: 'EXPIRY', status: 'OK', raw: 'x', value }],
      })
      const revise = async (hash: string, normalized: unknown) => {
        const rev = await sqlq(
          `INSERT INTO job_source_record_revisions
             (source_record_id, adapter_version, normalizer_version, content_hash, normalized, original_identity)
           VALUES ($1, 'a', 'n', $2, $3::jsonb, '{}') RETURNING id`,
          [rows[0].source_record_id, hash.repeat(64), JSON.stringify(normalized)],
        )
        await sqlq(`UPDATE job_source_records SET latest_revision_id = $2 WHERE id = $1`, [
          rows[0].source_record_id,
          rev.rows[0].id,
        ])
      }
      // a future expiry still shows the card
      await revise('3', dates(new Date(Date.now() + 86_400_000).toISOString()))
      expect((await service.card(hrA(), id('opp350'))).opportunityId).toBe(id('opp350'))
      const ids = async () =>
        (await service.list(hrA(), q({ tab: 'NEW' }))).items.map((i) => i.opportunityId)
      // a fresh generation, so it holds opp350
      await expireGeneration('teamA')
      expect(await ids()).toContain(id('opp350'))
      // a passed one fails closed until the sweep re-evaluates it; ADMIN STUDIO still sees it
      await revise('5', dates(new Date(Date.now() - 60_000).toISOString()))
      expect(await refusal(service.card(hrA(), id('opp350')))).toEqual(NOT_FOUND)
      // the published generation that holds it re-checks visibility on read
      expect(await ids()).not.toContain(id('opp350'))
      expect((await service.card(admin(), id('opp350'))).opportunityId).toBe(id('opp350'))
    })

    it('no-match reason: triage, stop-list and a manual card with no match are three answers', async () => {
      // evaluated OPEN, but the employer is not verified: triage
      expect((await service.card(hrA(), id('oppGrant'))).noMatchReason).toBe('TRIAGE')

      await mkOpp('opp73Stop')
      await grant('opp73Stop', 'teamA')
      await evaluated('opp73Stop', 'OPEN')
      await stopListed('opp73Stop', 'senA')
      const stop = await service.card(hrA(), id('opp73Stop'))
      expect(stop).toMatchObject({ matchedSeniorCount: 0, stopListedSeniorCount: 1 })
      expect(stop.noMatchReason).toBe('STOP_LISTED')

      await mkOpp('opp73Manual')
      await sqlq(`UPDATE job_opportunities SET manual_team_id = $2 WHERE id = $1`, [
        id('opp73Manual'),
        id('teamA'),
      ])
      expect((await service.card(hrA(), id('opp73Manual'))).noMatchReason).toBe('NO_MATCH')
    })

    it('dismissal: hide, undo, reload, hide again with the version the card returns', async () => {
      const actions = new JobQueueActionsService(
        session.databaseService,
        new JobQueueScopeService(),
      )
      await mkOpp('opp73Hide')
      await lead('opp73Hide', 'senShared')
      expect((await service.card(hrA(), id('opp73Hide'))).dismissal).toBeNull()

      const body = { scope: 'TEAM' as const, idempotencyKey: randomUUID() }
      await actions.dismiss(hrA(), id('opp73Hide'), { ...body, reason: 'NOT_RELEVANT' })
      const hidden = await service.card(hrA(), id('opp73Hide'))
      expect(hidden).toMatchObject({ hidden: true, dismissal: { scope: 'TEAM', version: 1 } })

      await actions.undo(hrA(), id('opp73Hide'), {
        scope: 'TEAM',
        idempotencyKey: randomUUID(),
        expectedVersion: hidden.dismissal?.version as number,
      })
      // The reload: the undone row still names its version, which the re-hide must send.
      const undone = await service.card(hrA(), id('opp73Hide'))
      expect(undone).toMatchObject({ hidden: false, dismissal: { scope: 'TEAM', version: 2 } })
      const again = await actions.dismiss(hrA(), id('opp73Hide'), {
        scope: 'TEAM',
        reason: 'NOT_RELEVANT',
        idempotencyKey: randomUUID(),
        expectedVersion: undone.dismissal?.version as number,
      })
      expect(again).toMatchObject({ hidden: true, version: 3 })

      // Team B's own dismissal of the same row never reaches team A, and vice versa.
      await actions.dismiss(hrB(), id('opp73Hide'), {
        scope: 'TEAM',
        reason: 'SPAM',
        idempotencyKey: randomUUID(),
      })
      expect((await service.card(hrA(), id('opp73Hide'))).dismissal).toEqual({
        scope: 'TEAM',
        version: 3,
      })
      expect((await service.card(hrB(), id('opp73Hide'))).dismissal).toEqual({
        scope: 'TEAM',
        version: 1,
      })
      // STUDIO has no dismissal of its own here: a team row is not a STUDIO row.
      expect((await service.card(admin(), id('opp73Hide'))).dismissal).toBeNull()
    })
  })

  describe('sources-17: the salary on a row and the salary filter', () => {
    const setSalary = (
      opp: string,
      min: number | null,
      max: number | null,
      currency: string,
      period: string,
      monthlyTop: number,
    ) =>
      sqlq(
        `UPDATE job_opportunities SET salary_min = $2, salary_max = $3, salary_currency = $4,
                salary_period = $5, salary_monthly_top = $6 WHERE id = $1`,
        [id(opp), min, max, currency, period, monthlyTop],
      )
    const listed = async (over: Record<string, unknown>) =>
      (await service.list(hrA(), q({ search: `${TAG} sal`, ...over }))).items
        .map((i) => i.opportunityId)
        .sort()
    const keys = (...k: string[]) => k.map(id).sort()

    beforeAll(async () => {
      for (const k of ['salEur', 'salUsd', 'salNone']) {
        await mkOpp(k)
        await lead(k, 'senA', 40)
      }
      await setSalary('salEur', 4000, 5500, 'EUR', 'MONTH', 5500)
      await setSalary('salUsd', 120000, null, 'USD', 'YEAR', 10000)
      await expireGeneration('teamA')
    })

    it('a stated salary is on the item and the card; no salary is no key at all', async () => {
      expect((await itemOf(hrA(), 'salEur'))?.salary).toEqual({
        min: 4000,
        max: 5500,
        currency: 'EUR',
        period: 'MONTH',
      })
      expect((await itemOf(hrA(), 'salUsd'))?.salary).toEqual({
        min: 120000,
        max: null,
        currency: 'USD',
        period: 'YEAR',
      })
      expect(Object.keys((await itemOf(hrA(), 'salNone')) ?? {})).not.toContain('salary')
      expect((await service.card(hrA(), id('salEur'))).salary).toEqual({
        min: 4000,
        max: 5500,
        currency: 'EUR',
        period: 'MONTH',
      })
    })

    it('stated / not stated, a currency, and a same-currency monthly minimum', async () => {
      expect(await listed({})).toEqual(keys('salEur', 'salUsd', 'salNone'))
      expect(await listed({ salary: 'STATED' })).toEqual(keys('salEur', 'salUsd'))
      expect(await listed({ salary: 'NOT_STATED' })).toEqual(keys('salNone'))
      expect(await listed({ salary: 'STATED,NOT_STATED' })).toEqual(
        keys('salEur', 'salUsd', 'salNone'),
      )
      expect(await listed({ salaryCurrency: 'EUR' })).toEqual(keys('salEur'))
      const eur = { salary: 'STATED', salaryCurrency: 'EUR' }
      expect(await listed({ ...eur, salaryMinMonthly: 5500 })).toEqual(keys('salEur'))
      expect(await listed({ ...eur, salaryMinMonthly: 5501 })).toEqual([])
      // A yearly figure compares by its monthly equivalent: 120 000 / 12 = 10 000.
      expect(await listed({ salaryCurrency: 'USD', salaryMinMonthly: 10000 })).toEqual(
        keys('salUsd'),
      )
      expect(await listed({ salaryCurrency: 'USD', salaryMinMonthly: 10001 })).toEqual([])
    })

    it('a monthly minimum without a currency is refused before the service', () => {
      expect(() => q({ salaryMinMonthly: 5000 })).toThrow()
      expect(() => q({ salary: 'NOT_STATED', salaryCurrency: 'EUR' })).toThrow()
    })

    it('a cursor issued under one salary filter is refused under another', async () => {
      const page = await service.list(
        hrA(),
        q({ search: `${TAG} sal`, limit: 1, salary: 'STATED' }),
      )
      const cursor = page.nextCursor as string
      expect(cursor).toEqual(expect.any(String))
      const again = (over: Record<string, unknown>) =>
        service.list(hrA(), q({ search: `${TAG} sal`, limit: 1, cursor, ...over }))
      expect((await again({ salary: 'STATED' })).items).toHaveLength(1)
      expect(await refusal(again({ salary: 'NOT_STATED' }))).toEqual(REFRESH)
      expect(await refusal(again({}))).toEqual(REFRESH)
      expect(await refusal(again({ salary: 'STATED', salaryCurrency: 'EUR' }))).toEqual(REFRESH)
    })
  })

  describe('generation retention (CR-M-3)', () => {
    const generationsOf = async (team: string) =>
      (await sqlq(`SELECT id FROM job_queue_generations WHERE team_id = $1`, [id(team)])).rows
    const entriesOf = async (generation: string) =>
      (
        await sqlq(
          `SELECT count(*)::int AS n FROM job_queue_generation_entries WHERE generation_id = $1`,
          [generation],
        )
      ).rows[0].n as number

    it('a team that once served a list can be deleted once its generation has expired and been purged', async () => {
      await mkTeam('teamIdle')
      await mkOpp('oppIdle')
      await grant('oppIdle', 'teamIdle')
      await evaluated('oppIdle', 'OPEN')
      await service.list(admin(), q({ teamId: id('teamIdle') }))
      const [generation] = await publishedOf('teamIdle')
      expect(await entriesOf(generation as string)).toBe(1)

      const db = session.databaseService.db
      // Not expired yet: the purge, as the API role, leaves it alone, and the team stays held.
      await purgeExpiredGenerations(db, new Date())
      expect(await publishedOf('teamIdle')).toEqual([generation])
      await expect(sqlq(`DELETE FROM teams WHERE id = $1`, [id('teamIdle')])).rejects.toThrow(
        /DELETE refused/,
      )

      // `expires_at` is frozen by the Task 1.3 trigger, so the clock moves instead of the row.
      const later = new Date(Date.now() + 16 * 60 * 1000)
      expect(await purgeExpiredGenerations(db, later)).toBeGreaterThanOrEqual(1)
      expect(await generationsOf('teamIdle')).toEqual([])
      expect(await entriesOf(generation as string)).toBe(0)

      await sqlq(`DELETE FROM teams WHERE id = $1`, [id('teamIdle')])
      const left = await sqlq(`SELECT 1 FROM teams WHERE id = $1`, [id('teamIdle')])
      expect(left.rows).toEqual([])
    })
  })

  describe('vacancy retention under a published page (CR-M-1)', () => {
    it('a fully populated opportunity is DELETED with every derived row; the same generation reads clean', async () => {
      await mkOpp('oppRetired', { description: `${TAG} retired body` })
      await mkOpp('oppNeighbour')
      for (const opp of ['oppRetired', 'oppNeighbour']) await lead(opp, 'senA')
      await grant('oppRetired', 'teamA')
      await dismiss('oppRetired', 'teamB', 'hrB')
      const retired = id('oppRetired')
      const { rows: src } = await sqlq(
        `SELECT source_record_id AS id FROM job_opportunity_sources WHERE opportunity_id = $1`,
        [retired],
      )
      const record = src[0].id as string
      const { rows: rev } = await sqlq(
        `INSERT INTO job_source_record_revisions
           (source_record_id, adapter_version, normalizer_version, content_hash, normalized,
            original_identity)
         VALUES ($1, 'v1', 'n1', $2, '{}', '{}') RETURNING id`,
        [record, createHash('sha256').update(`${TAG} revision`).digest('hex')],
      )
      await sqlq(
        `INSERT INTO job_source_record_heads (source_record_id, latest_revision_id, observed_at, observation_seq)
         VALUES ($1, $2, now(), 1)`,
        [record, rev[0].id],
      )
      await sqlq(
        `INSERT INTO job_source_record_inventory_misses
           (source_record_id, board, config_version, first_miss_run_id, first_miss_at,
            last_miss_run_id, last_miss_at, last_inventory_size)
         VALUES ($1, $2, 1, $3, now(), $3, now(), 3)`,
        [record, `GREENHOUSE_ATS:${TAG}`, randomUUID()],
      )
      await sqlq(
        `INSERT INTO job_opportunity_identity_tokens
           (namespace_kind, token_key, opportunity_id, source_record_id, rule_version)
         VALUES ('ATS_JOB_KEY', $1, $2, $3, 'r1')`,
        [`${TAG}-token`, retired, record],
      )

      // A page read publishes the team's generation, with an entry for the opportunity.
      expect(await itemOf(hrA(), 'oppRetired')).toBeDefined()
      expect(await rankOf('teamA', 'oppRetired')).toBeDefined()
      const published = await publishedOf('teamA')
      expect(published).toHaveLength(1)

      await sqlq(
        `UPDATE job_opportunities SET first_seen_at = now() - interval '61 days' WHERE id = $1`,
        [retired],
      )
      const outcome = await session.databaseService.db.transaction((tx) =>
        purgeOpportunity(tx, retired),
      )
      expect(outcome).toBe('DELETED')

      const left = async (table: string, column: string, value: string) =>
        (await sqlq(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [value])).rows.length
      for (const table of [
        'job_opportunities',
        'job_opportunity_sources',
        'job_opportunity_matches',
        'job_opportunity_team_triage',
        'job_opportunity_identity_tokens',
        'job_queue_dismissals',
        'job_queue_generation_entries',
      ])
        expect(
          await left(table, table === 'job_opportunities' ? 'id' : 'opportunity_id', retired),
        ).toBe(0)
      for (const table of [
        'job_source_record_revisions',
        'job_source_record_heads',
        'job_source_record_inventory_misses',
      ])
        expect(await left(table, 'source_record_id', record)).toBe(0)
      expect(await left('job_source_records', 'id', record)).toBe(0)

      // The same published generation, read again: no error, the purged row gone, the rest intact.
      expect(await publishedOf('teamA')).toEqual(published)
      const res = await service.list(hrA(), q({ tab: 'NEW' }))
      expect(res.items.some((i) => i.opportunityId === retired)).toBe(false)
      expect(res.items.some((i) => i.opportunityId === id('oppNeighbour'))).toBe(true)
      // The published-date order (#1509's `published_order_key`) reads the same frame.
      const byDate = await service.list(hrA(), q({ tab: 'NEW', sort: 'published' }))
      expect(byDate.items.some((i) => i.opportunityId === retired)).toBe(false)
      expect(byDate.items.some((i) => i.opportunityId === id('oppNeighbour'))).toBe(true)
    })
  })
})
