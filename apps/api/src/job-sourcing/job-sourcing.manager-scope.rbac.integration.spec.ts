import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  type HttpResult,
  type ManagerDenyApp,
  reachedReason,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'
import { loadRoster, MATCH_RULE_VERSION, type SeniorVersions } from './runtime/recompute-inputs'
import type { SqlExecutor } from './scheduling/host-state'

/**
 * Manager-role plan PR 3b (part 2): job sourcing and the job queue for a scoped MANAGER, over the
 * real app (every guard, the real services) on a scratch DB.
 *
 * Manager A manages team A (senior A); manager B manages team B (senior B); the owner's team O
 * (no manager) holds senior O. Manager A reads and writes only team A's queue and senior A's
 * sourcing: B's and the owner's rows answer the uniform 404 (queue, opportunity) or the coded 403
 * (a named senior). Triage, suppress and recompute stay ADMIN only. The ADMIN control reaches
 * every row, so each refusal is a scope answer, not a missing row.
 */
const NS = 'b3b20002-0002'
const TAG = `m3b2${randomUUID().slice(0, 8)}`
const ACTION_TRIGGERS = [
  'trg_job_queue_actions_append_only',
  'trg_job_queue_actions_no_truncate',
] as const
const NOT_FOUND = 'JOB_OPPORTUNITY_NOT_FOUND'
const ROLE_403 = 'FORBIDDEN_INSUFFICIENT_ROLE'

const ids: Record<string, string> = {}
const id = (key: string) => ids[key] as string
let app: ManagerDenyApp
let live: ReadonlyMap<string, SeniorVersions>
let seq = 0

const sqlq = (text: string, params: unknown[] = []) => app.pool.query(text, params)
const code = (res: HttpResult) => (res.body as { code?: string } | null)?.code
const listed = async (who: Session) => {
  const res = await app.call(who, 'GET', `/api/job-queue?search=${TAG}&tab=NEW&limit=50`)
  expect(reachedReason(res, 200)).toBeNull()
  return (res.body as { items: Array<{ opportunityId: string }> }).items
    .map((i) => i.opportunityId)
    .sort()
}
const dismissBody = (teamId?: string) => ({
  ...(teamId ? { teamId } : {}),
  scope: 'TEAM',
  reason: 'NOT_RELEVANT',
  idempotencyKey: randomUUID(),
})

async function mkUser(key: string) {
  const { rows } = await sqlq(
    `INSERT INTO users (email, display_name, role, tech_stack) VALUES ($1, $2, 'SENIOR', $3) RETURNING id`,
    [`${TAG}-${key}@example.test`, `${TAG} ${key}`, ['Go']],
  )
  ids[key] = rows[0].id as string
}
async function mkTeam(key: string, managerId: string | null, member: string) {
  seq += 1
  const { rows } = await sqlq(
    `INSERT INTO teams (name, type, manager_id, created_at)
     VALUES ($1, 'SENIOR', $2, now() - interval '1 hour' + make_interval(secs => $3)) RETURNING id`,
    [`${TAG}-${key}`, managerId, seq],
  )
  ids[key] = rows[0].id as string
  await sqlq(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [id(key), id(member)])
}
async function mkOpp(key: string) {
  const { rows } = await sqlq(
    `INSERT INTO job_opportunities
       (title, title_key, revision, availability, first_seen_at, technical_roles, role_status)
     VALUES ($1, $2, 1, 'OPEN', now(), ARRAY['BACKEND_ENGINEER'], 'RULE') RETURNING id`,
    [`${TAG} ${key}`, `${TAG}-${key}`],
  )
  ids[key] = rows[0].id as string
  seq += 1
  const record = await sqlq(
    `INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key, source_url)
     VALUES ('GREENHOUSE_ATS', $1, 'NATIVE_ID', $2, $3) RETURNING id`,
    [`${TAG}-ns`, `${TAG}-k${seq}`, `https://jobs.example.test/${TAG}/${seq}`],
  )
  await sqlq(
    `INSERT INTO job_opportunity_sources (source_record_id, opportunity_id, rule_version)
     VALUES ($1, $2, 'r1')`,
    [record.rows[0].id, id(key)],
  )
}
/** A live LEAD: what the recompute worker would stamp for this senior right now. */
function lead(opp: string, senior: string) {
  const v = live.get(id(senior)) as SeniorVersions
  return sqlq(
    `INSERT INTO job_opportunity_matches
       (opportunity_id, senior_id, opportunity_revision, senior_profile_version,
        exclusion_version, rule_version, outcome, evidence)
     SELECT $1::uuid, $2::uuid, o.revision, $3, $4, $5, 'LEAD', $6::jsonb
       FROM job_opportunities o WHERE o.id = $1::uuid`,
    [
      id(opp),
      id(senior),
      v.profile,
      v.exclusion,
      MATCH_RULE_VERSION,
      JSON.stringify({
        score: 50,
        reasons: [{ code: 'TECH_MATCH', evidence: ['Go:CORE'], ruleVersion: 'r' }],
        rankWarnings: [],
      }),
    ],
  )
}

async function cleanup(): Promise<void> {
  const teams = `SELECT id FROM teams WHERE name LIKE $1`
  const opps = `SELECT id FROM job_opportunities WHERE title LIKE $1`
  const like = [`${TAG}%`]
  await sqlq(
    `UPDATE job_queue_generations SET status = 'INVALIDATED', invalidated_at = now()
      WHERE status <> 'INVALIDATED' AND team_id IN (${teams})`,
    like,
  )
  await sqlq(`DELETE FROM job_queue_generations WHERE team_id IN (${teams})`, like)
  // Only one STUDIO generation may be PUBLISHED in the database: leave none behind.
  await sqlq(
    `UPDATE job_queue_generations SET status = 'INVALIDATED', invalidated_at = now()
      WHERE scope_kind = 'STUDIO' AND status = 'PUBLISHED'`,
  )
  await sqlq(
    `DELETE FROM job_queue_generations WHERE scope_kind = 'STUDIO' AND status = 'INVALIDATED'`,
  )
  // An append-only table is cleaned only by its owner, with its triggers off.
  for (const name of ACTION_TRIGGERS)
    await sqlq(`ALTER TABLE job_queue_actions DISABLE TRIGGER ${name}`)
  try {
    await sqlq(
      `DELETE FROM job_queue_actions WHERE opportunity_id IN (${opps}) OR subject_team_id IN (${teams})`,
      like,
    )
    for (const table of ['job_queue_assignments', 'job_queue_dismissals'])
      await sqlq(`DELETE FROM ${table} WHERE opportunity_id IN (${opps})`, like)
  } finally {
    for (const name of ACTION_TRIGGERS)
      await sqlq(`ALTER TABLE job_queue_actions ENABLE ALWAYS TRIGGER ${name}`)
  }
  await sqlq(`DELETE FROM job_opportunity_matches WHERE opportunity_id IN (${opps})`, like)
  await sqlq(`DELETE FROM job_opportunity_sources WHERE opportunity_id IN (${opps})`, like)
  await sqlq(`DELETE FROM job_opportunities WHERE title LIKE $1`, like)
  await sqlq(`DELETE FROM job_source_records WHERE namespace = $1`, [`${TAG}-ns`])
  await sqlq(
    `DELETE FROM job_exclusion_filters WHERE senior_id IN (SELECT id FROM users WHERE email LIKE $1)`,
    like,
  )
  await sqlq(`DELETE FROM team_members WHERE team_id IN (${teams})`, like)
  await sqlq(`DELETE FROM teams WHERE name LIKE $1`, like)
  await sqlq(`DELETE FROM users WHERE email LIKE $1`, like)
}

describe.skipIf(!hasDatabaseUrl())('job sourcing — MANAGER scope over HTTP (plan PR 3b)', () => {
  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    for (const s of ['senA', 'senB', 'senO']) await mkUser(s)
    await mkTeam('teamA', app.manager.id, 'senA')
    await mkTeam('teamB', app.otherManager.id, 'senB')
    await mkTeam('teamO', null, 'senO')
    live = (await loadRoster(drizzle(app.pool) as unknown as SqlExecutor)).versions
    for (const [opp, senior] of [
      ['oppA', 'senA'],
      ['oppB', 'senB'],
      ['oppO', 'senO'],
    ] as const) {
      await mkOpp(opp)
      await lead(opp, senior)
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  describe('job queue', () => {
    it('lists only the opportunities of the teams he manages; the ADMIN sees all three', async () => {
      expect(await listed(app.manager)).toEqual([id('oppA')])
      expect(await listed(app.otherManager)).toEqual([id('oppB')])
      expect(await listed(app.admin)).toEqual([id('oppA'), id('oppB'), id('oppO')].sort())
    })

    it('naming a team he does not manage lists nothing', async () => {
      const res = await app.call(
        app.manager,
        'GET',
        `/api/job-queue?search=${TAG}&tab=NEW&limit=50&teamId=${id('teamB')}`,
      )
      expect(reachedReason(res, 200)).toBeNull()
      expect((res.body as { items: unknown[] }).items).toEqual([])
    })

    it('senior options carry only his team’s senior', async () => {
      const res = await app.call(app.manager, 'GET', '/api/job-queue/seniors')
      expect(reachedReason(res, 200)).toBeNull()
      const body = JSON.stringify(res.body)
      expect(body).toContain(id('senA'))
      expect(body).not.toContain(id('senB'))
      expect(body).not.toContain(id('senO'))
    })

    it('opens his card; another manager’s and the owner’s are the uniform 404', async () => {
      expect(
        reachedReason(await app.call(app.manager, 'GET', `/api/job-queue/${id('oppA')}`), 200),
      ).toBeNull()
      for (const opp of ['oppB', 'oppO']) {
        const res = await app.call(app.manager, 'GET', `/api/job-queue/${id(opp)}`)
        expect(res.status).toBe(404)
        expect(code(res)).toBe(NOT_FOUND)
        expect(JSON.stringify(res.body)).not.toContain(TAG)
        expect(
          reachedReason(await app.call(app.admin, 'GET', `/api/job-queue/${id(opp)}`), 200),
        ).toBeNull()
      }
    })

    it('cannot dismiss another manager’s or the owner’s item, named team or not', async () => {
      for (const [opp, team] of [
        ['oppB', 'teamB'],
        ['oppO', 'teamO'],
      ] as const) {
        for (const body of [dismissBody(id(team)), dismissBody()]) {
          const res = await app.call(app.manager, 'POST', `/api/job-queue/${id(opp)}/dismiss`, body)
          expect(res.status).toBe(404)
          expect(code(res)).toBe(NOT_FOUND)
        }
      }
      const { rows } = await sqlq(
        `SELECT count(*)::int AS n FROM job_queue_dismissals WHERE opportunity_id = ANY($1::uuid[])`,
        [[id('oppB'), id('oppO')]],
      )
      expect(rows[0].n).toBe(0)
    })

    it('dismisses an item of his own team (the write ties him through teams.manager_id)', async () => {
      const res = await app.call(
        app.manager,
        'POST',
        `/api/job-queue/${id('oppA')}/dismiss`,
        dismissBody(id('teamA')),
      )
      expect(reachedReason(res, 200)).toBeNull()
      expect(await listed(app.manager)).toEqual([])
    })

    it('triage, suppress and recompute stay ADMIN only', async () => {
      for (const [method, url, body] of [
        ['POST', '/api/job-queue/recompute', {}],
        ['POST', `/api/job-queue/${id('oppB')}/suppress`, {}],
        ['POST', `/api/job-queue/${id('oppB')}/team-triage`, { teamId: id('teamA') }],
        ['DELETE', `/api/job-queue/${id('oppB')}/team-triage/${id('teamA')}`, undefined],
        ['POST', '/api/job-queue/team-triage-subscriptions', { teamId: id('teamA') }],
        ['DELETE', `/api/job-queue/team-triage-subscriptions/${id('teamA')}`, undefined],
      ] as const) {
        const res = await app.call(app.manager, method, url, body)
        expect(deniedReason(res), `${method} ${url}`).toBeNull()
      }
    })
  })

  describe('sourcing (per senior)', () => {
    it('reads exclusions and suggestions of his senior; another manager’s and the owner’s are a 403', async () => {
      for (const path of ['exclusions', 'suggestions']) {
        const own = await app.call(
          app.manager,
          'GET',
          `/api/job-sourcing/${path}?seniorId=${id('senA')}`,
        )
        expect(reachedReason(own, 200), path).toBeNull()
        for (const senior of ['senB', 'senO']) {
          const url = `/api/job-sourcing/${path}?seniorId=${id(senior)}`
          const res = await app.call(app.manager, 'GET', url)
          expect(res.status, url).toBe(403)
          expect(code(res)).toBe(ROLE_403)
          expect(reachedReason(await app.call(app.admin, 'GET', url), 200), url).toBeNull()
        }
      }
    })

    it('writes exclusions only for his senior; never the GLOBAL list', async () => {
      const body = (senior: string) => ({
        scope: 'SENIOR',
        seniorId: id(senior),
        kind: 'COMPANY',
        value: `${TAG} Acme`,
      })
      const own = await app.call(app.manager, 'POST', '/api/job-sourcing/exclusions', body('senA'))
      expect(reachedReason(own)).toBeNull()
      for (const senior of ['senB', 'senO']) {
        const res = await app.call(
          app.manager,
          'POST',
          '/api/job-sourcing/exclusions',
          body(senior),
        )
        expect(res.status).toBe(403)
      }
      const global = await app.call(app.manager, 'POST', '/api/job-sourcing/exclusions', {
        scope: 'GLOBAL',
        kind: 'COMPANY',
        value: `${TAG} Global`,
      })
      expect(global.status).toBe(403)
      const { rows } = await sqlq(
        `SELECT count(*)::int AS n FROM job_exclusion_filters WHERE value LIKE $1 AND (senior_id IS NULL OR senior_id <> $2)`,
        [`${TAG}%`, id('senA')],
      )
      expect(rows[0].n).toBe(0)
    })

    it('cannot delete another manager’s senior exclusion; the ADMIN-created row survives', async () => {
      const created = await app.call(app.admin, 'POST', '/api/job-sourcing/exclusions', {
        scope: 'SENIOR',
        seniorId: id('senB'),
        kind: 'KEYWORD',
        value: `${TAG} keep`,
      })
      expect(reachedReason(created)).toBeNull()
      const exclusionId = (created.body as { id: string }).id
      const res = await app.call(
        app.manager,
        'DELETE',
        `/api/job-sourcing/exclusions/${exclusionId}`,
      )
      expect(res.status).toBe(403)
      const { rows } = await sqlq(
        `SELECT count(*)::int AS n FROM job_exclusion_filters WHERE id = $1`,
        [exclusionId],
      )
      expect(rows[0].n).toBe(1)
    })

    it('opens an opportunity of his senior; another manager’s and the owner’s are the uniform 404', async () => {
      const own = await app.call(
        app.manager,
        'POST',
        `/api/job-sourcing/opportunities/${id('oppA')}/open`,
      )
      expect(reachedReason(own)).toBeNull()
      for (const opp of ['oppB', 'oppO']) {
        const url = `/api/job-sourcing/opportunities/${id(opp)}/open`
        const res = await app.call(app.manager, 'POST', url)
        expect(res.status, url).toBe(404)
        expect(code(res)).toBe(NOT_FOUND)
        expect(reachedReason(await app.call(app.admin, 'POST', url)), url).toBeNull()
      }
    })

    it('source management and collection stay ADMIN only', async () => {
      for (const [method, url] of [
        ['GET', '/api/job-sourcing/sources'],
        ['POST', '/api/job-sourcing/collect'],
      ] as const) {
        expect(
          deniedReason(
            await app.call(app.manager, method, url, method === 'POST' ? {} : undefined),
          ),
          url,
        ).toBeNull()
      }
    })
  })
})
