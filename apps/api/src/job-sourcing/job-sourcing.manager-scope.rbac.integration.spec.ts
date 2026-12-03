import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  type HttpResult,
  type ManagerDenyApp,
  nsId,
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
const NOT_EXCLUSIVE = 'MANAGER_USER_NOT_EXCLUSIVE'
const USERS = `SELECT id FROM users WHERE email LIKE $1`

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

async function mkUser(key: string, role = 'SENIOR') {
  const { rows } = await sqlq(
    `INSERT INTO users (email, display_name, role, tech_stack) VALUES ($1, $2, $3::role, $4) RETURNING id`,
    [`${TAG}-${key}@example.test`, `${TAG} ${key}`, role, ['Go']],
  )
  ids[key] = rows[0].id as string
}
/** An onboarded MANAGER session beyond the two the app seeds (signed contract + ToS). */
async function mkManager(key: string): Promise<Session> {
  await mkUser(key, 'MANAGER')
  const who: Session = { id: id(key), email: `${TAG}-${key}@example.test`, role: 'MANAGER' }
  await sqlq(
    `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
     VALUES ($1, $2, 'deny spec', 'SIGNED', $3)`,
    [who.id, nsId(NS, 3), app.admin.id],
  )
  await sqlq(
    `INSERT INTO tos_acceptances (user_id, tos_version_id)
     SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
    [who.id],
  )
  return who
}
const join = (team: string, member: string) =>
  sqlq(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [id(team), id(member)])
async function mkSuggestion(key: string, senior: string) {
  const { rows } = await sqlq(
    `INSERT INTO job_postings (source_type, external_id, url, title, company_name,
       company_name_normalized, description_md, fingerprint)
     VALUES ('DOU_RSS', $1, $2, $3, 'Acme', 'acme', 'x', $1) RETURNING id`,
    [`${TAG}-${key}`, `https://jobs.example.test/${TAG}/${key}`, `${TAG} ${key}`],
  )
  const s = await sqlq(
    `INSERT INTO job_suggestions (posting_id, senior_id) VALUES ($1, $2) RETURNING id`,
    [rows[0].id, id(senior)],
  )
  ids[key] = s.rows[0].id as string
}
/** A fixture step in a `beforeAll` (no `expect` there): a non-null reason fails the setup. */
const setupOk = (reason: string | null) => {
  if (reason !== null) throw new Error(reason)
}
/** The row(s) as JSON: a refused write must leave this byte-identical. */
const snapshot = async (text: string, params: unknown[]) =>
  JSON.stringify((await sqlq(text, params)).rows)
const reload = async () => {
  live = (await loadRoster(drizzle(app.pool) as unknown as SqlExecutor)).versions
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
  ids[`${key}:rec`] = record.rows[0].id as string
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
  await sqlq(`DELETE FROM job_exclusion_filters WHERE senior_id IN (${USERS})`, like)
  await sqlq(`DELETE FROM job_suggestions WHERE senior_id IN (${USERS})`, like)
  await sqlq(`DELETE FROM job_postings WHERE title LIKE $1`, like)
  await sqlq(`DELETE FROM team_members WHERE team_id IN (${teams})`, like)
  await sqlq(`DELETE FROM teams WHERE name LIKE $1`, like)
  for (const table of ['tos_acceptances', 'employee_contracts'])
    await sqlq(`DELETE FROM ${table} WHERE user_id IN (${USERS})`, like)
  await sqlq(`DELETE FROM users WHERE email LIKE $1`, like)
}

describe.skipIf(!hasDatabaseUrl())('job sourcing — MANAGER scope over HTTP (plan PR 3b)', () => {
  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    for (const s of ['senA', 'senB', 'senO']) await mkUser(s)
    await mkTeam('teamA', app.manager.id, 'senA')
    await mkTeam('teamB', app.otherManager.id, 'senB')
    await mkTeam('teamO', null, 'senO')
    await reload()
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

    it('S6-1: deleting another manager’s senior exclusion is the missing-id 404; the row survives', async () => {
      const created = await app.call(app.admin, 'POST', '/api/job-sourcing/exclusions', {
        scope: 'SENIOR',
        seniorId: id('senB'),
        kind: 'KEYWORD',
        value: 'zz-keep-not-a-title-zz', // no TAG: a KEYWORD on senB would stop-list every card below
      })
      expect(reachedReason(created)).toBeNull()
      const exclusionId = (created.body as { id: string }).id
      const res = await app.call(
        app.manager,
        'DELETE',
        `/api/job-sourcing/exclusions/${exclusionId}`,
      )
      const missing = await app.call(
        app.manager,
        'DELETE',
        `/api/job-sourcing/exclusions/${randomUUID()}`,
      )
      expect(res.status).toBe(404)
      expect(res.body).toEqual(missing.body)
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

  /**
   * Review round 1 (SPEC-M-1, SR-M-1, CR-M-1, S6-2, S6-7): every widened handler the cases above do
   * not reach, out of scope, table by table. Each write asserts the refusal AND that its row is
   * byte-identical afterwards; each control is manager B (or the ADMIN) reaching the same row.
   */
  describe('every other widened handler, out of scope', () => {
    let submission: { id: string; version: number }
    let dismissal: { version: number }
    let teamless: Session

    beforeAll(async () => {
      await mkOpp('oppB2')
      await reload() // S6-1 above bumped senB's exclusion version; a stale LEAD is not eligible
      await lead('oppB2', 'senB')
      await mkOpp('oppB3')
      await lead('oppB3', 'senB')
      const submitted = await app.call(
        app.otherManager,
        'POST',
        `/api/job-queue/${id('oppB3')}/submissions`,
        {
          teamId: id('teamB'),
          seniorId: id('senB'),
          idempotencyKey: randomUUID(),
          expectedOpportunityRevision: 1,
        },
      )
      setupOk(reachedReason(submitted))
      submission = (submitted.body as { submission: typeof submission }).submission
      const dismissed = await app.call(
        app.otherManager,
        'POST',
        `/api/job-queue/${id('oppB2')}/dismiss`,
        dismissBody(id('teamB')),
      )
      setupOk(reachedReason(dismissed))
      dismissal = dismissed.body as typeof dismissal
      await mkSuggestion('sugA', 'senA')
      await mkSuggestion('sugB', 'senB')
      teamless = await mkManager('mgrNone')
    })

    it('card sources and seniors: another manager’s and the owner’s card are the uniform 404', async () => {
      for (const opp of ['oppB', 'oppO'])
        for (const tail of ['sources', 'seniors']) {
          const url = `/api/job-queue/${id(opp)}/${tail}`
          const res = await app.call(app.manager, 'GET', url)
          expect(res.status, url).toBe(404)
          expect(code(res)).toBe(NOT_FOUND)
          expect(reachedReason(await app.call(app.admin, 'GET', url)), url).toBeNull()
        }
    })

    it('submit on another manager’s or the owner’s card is the 404 and records nothing', async () => {
      const rows = `SELECT * FROM job_queue_assignments WHERE opportunity_id = ANY($1::uuid[]) ORDER BY id`
      const opps = [[id('oppB'), id('oppO')]]
      const before = await snapshot(rows, opps)
      for (const [opp, senior, team] of [
        ['oppB', 'senB', 'teamB'],
        ['oppO', 'senO', 'teamO'],
      ] as const)
        for (const teamId of [id(team), undefined]) {
          const res = await app.call(app.manager, 'POST', `/api/job-queue/${id(opp)}/submissions`, {
            ...(teamId ? { teamId } : {}),
            seniorId: id(senior),
            idempotencyKey: randomUUID(),
            expectedOpportunityRevision: 1,
          })
          expect(res.status, `${opp} ${teamId}`).toBe(404)
          expect(code(res)).toBe(NOT_FOUND)
        }
      expect(await snapshot(rows, opps)).toBe(before)
    })

    it('cancel of manager B’s submission is the 404; the submission is unchanged', async () => {
      const row = `SELECT * FROM job_queue_assignments WHERE id = $1`
      const before = await snapshot(row, [submission.id])
      for (const teamId of [id('teamB'), undefined]) {
        const res = await app.call(
          app.manager,
          'POST',
          `/api/job-queue/${id('oppB3')}/submissions/${submission.id}/cancel`,
          {
            ...(teamId ? { teamId } : {}),
            idempotencyKey: randomUUID(),
            expectedVersion: submission.version,
          },
        )
        expect(res.status).toBe(404)
        expect(code(res)).toBe(NOT_FOUND)
      }
      expect(await snapshot(row, [submission.id])).toBe(before)
    })

    it('undo of manager B’s dismissal is the 404; the dismissal is unchanged', async () => {
      const rows = `SELECT * FROM job_queue_dismissals WHERE opportunity_id = $1 ORDER BY id`
      const before = await snapshot(rows, [id('oppB2')])
      expect(before).not.toBe('[]')
      for (const teamId of [id('teamB'), undefined]) {
        const res = await app.call(app.manager, 'POST', `/api/job-queue/${id('oppB2')}/undo`, {
          ...(teamId ? { teamId } : {}),
          scope: 'TEAM',
          idempotencyKey: randomUUID(),
          expectedVersion: dismissal.version,
        })
        expect(res.status).toBe(404)
        expect(code(res)).toBe(NOT_FOUND)
      }
      expect(await snapshot(rows, [id('oppB2')])).toBe(before)
    })

    it('opened on another manager’s or the owner’s card is the 404 and logs nothing', async () => {
      const rows = `SELECT * FROM job_queue_actions WHERE opportunity_id = ANY($1::uuid[]) ORDER BY id`
      const opps = [[id('oppB'), id('oppO')]]
      const before = await snapshot(rows, opps)
      for (const [opp, team] of [
        ['oppB', 'teamB'],
        ['oppO', 'teamO'],
      ] as const)
        for (const teamId of [id(team), undefined]) {
          const res = await app.call(app.manager, 'POST', `/api/job-queue/${id(opp)}/opened`, {
            ...(teamId ? { teamId } : {}),
            sourceRecordId: id(`${opp}:rec`),
          })
          expect(res.status, `${opp} ${teamId}`).toBe(404)
          expect(code(res)).toBe(NOT_FOUND)
        }
      expect(await snapshot(rows, opps)).toBe(before)
    })

    it('a manual card for another manager’s team or senior answers like a missing senior and creates no card', async () => {
      const manual = (team: string, seniorId: string, title: string) =>
        app.call(app.manager, 'POST', '/api/job-queue/manual', {
          title,
          companyName: 'Acme Inc',
          descriptionMd: title,
          idempotencyKey: randomUUID(),
          submission: { teamId: id(team), seniorId, resumeId: randomUUID() },
        })
      for (const [team, status, errorCode] of [
        ['teamB', 404, NOT_FOUND],
        ['teamA', 422, 'JOB_QUEUE_SENIOR_INELIGIBLE'],
      ] as const) {
        const title = `${TAG} manual ${team}`
        const res = await manual(team, id('senB'), title)
        const missing = await manual(team, randomUUID(), `${title} missing`)
        expect([res.status, code(res)], `${team}: ${JSON.stringify(res.body)}`).toEqual([
          status,
          errorCode,
        ])
        expect(res.body).toEqual(missing.body)
        const { rows } = await sqlq(
          `SELECT count(*)::int AS n FROM job_opportunities WHERE title LIKE $1`,
          [`${title}%`],
        )
        expect(rows[0].n).toBe(0)
      }
    })

    it('manual parse and pick: a MANAGER with no team is the 403', async () => {
      for (const [url, body] of [
        ['/api/job-queue/manual/parse', { text: 'Senior Go developer wanted' }],
        [
          '/api/job-queue/manual/pick',
          {
            tabTitle: 'Senior Go developer',
            blocks: [
              {
                t: 'Senior Go developer wanted',
                k: 'h1',
                fs: 32,
                fw: 700,
                x: 0,
                y: 0,
                w: 800,
                r: 'main',
              },
            ],
          },
        ],
      ] as const)
        expect(deniedReason(await app.call(teamless, 'POST', url, body)), url).toBeNull()
    })

    it('S6-1: another manager’s suggestion status is the missing-id 404; his own is set', async () => {
      const row = `SELECT * FROM job_suggestions WHERE id = $1`
      const before = await snapshot(row, [id('sugB')])
      const patch = (sid: string) =>
        app.call(app.manager, 'PATCH', `/api/job-sourcing/suggestions/${sid}/status`, {
          status: 'APPLIED',
        })
      const foreign = await patch(id('sugB'))
      const missing = await patch(randomUUID())
      expect(foreign.status).toBe(404)
      expect(foreign.status).toBe(missing.status)
      expect(foreign.body).toEqual(missing.body)
      expect(await snapshot(row, [id('sugB')])).toBe(before)
      expect(reachedReason(await patch(id('sugA')))).toBeNull()
    })
  })

  /** Review round 1, S6-4: a sourcing WRITE needs an exclusively-his SENIOR; reads stay wider. */
  describe('sourcing writes need an exclusively-his SENIOR', () => {
    let sharedExclusion: string

    beforeAll(async () => {
      await mkUser('senShared')
      await join('teamA', 'senShared')
      await join('teamB', 'senShared')
      await mkUser('junA', 'JUNIOR')
      await join('teamA', 'junA')
      await reload() // S10-6: the joins changed teams A and B; a later lead() needs the live versions
      await mkSuggestion('sugShared', 'senShared')
      const created = await app.call(app.admin, 'POST', '/api/job-sourcing/exclusions', {
        scope: 'SENIOR',
        seniorId: id('senShared'),
        kind: 'KEYWORD',
        value: 'zz-shared-not-a-title-zz',
      })
      setupOk(reachedReason(created))
      sharedExclusion = (created.body as { id: string }).id
    })

    it('reads a shared senior’s board, but creating an exclusion for him or a JUNIOR is refused', async () => {
      const read = `/api/job-sourcing/exclusions?seniorId=${id('senShared')}`
      expect(reachedReason(await app.call(app.manager, 'GET', read))).toBeNull()
      for (const target of ['senShared', 'junA']) {
        const res = await app.call(app.manager, 'POST', '/api/job-sourcing/exclusions', {
          scope: 'SENIOR',
          seniorId: id(target),
          kind: 'COMPANY',
          value: `${TAG} refused ${target}`,
        })
        expect(res.status, target).toBe(403)
        expect(code(res), target).toBe(NOT_EXCLUSIVE)
      }
      const { rows } = await sqlq(
        `SELECT count(*)::int AS n FROM job_exclusion_filters WHERE value LIKE $1`,
        [`${TAG} refused%`],
      )
      expect(rows[0].n).toBe(0)
    })

    it('a shared senior’s suggestion status and exclusion delete are refused; both rows unchanged', async () => {
      const rows = `SELECT (SELECT row_to_json(s) FROM job_suggestions s WHERE s.id = $1) AS s,
                           (SELECT row_to_json(e) FROM job_exclusion_filters e WHERE e.id = $2) AS e`
      const params = [id('sugShared'), sharedExclusion]
      const before = await snapshot(rows, params)
      for (const [method, url, body] of [
        [
          'PATCH',
          `/api/job-sourcing/suggestions/${id('sugShared')}/status`,
          { status: 'REJECTED' },
        ],
        ['DELETE', `/api/job-sourcing/exclusions/${sharedExclusion}`, undefined],
      ] as const) {
        const res = await app.call(app.manager, method, url, body)
        expect(res.status, url).toBe(403)
        expect(code(res), url).toBe(NOT_EXCLUSIVE)
      }
      expect(await snapshot(rows, params)).toBe(before)
    })
  })

  /** Review round 1, SPEC-M-1: a MANAGER of two teams names either one, never a third. */
  describe('a MANAGER of two teams', () => {
    let two: Session

    beforeAll(async () => {
      two = await mkManager('mgrTwo')
      for (const s of ['senM1', 'senM2']) await mkUser(s)
      await mkTeam('teamM1', two.id, 'senM1')
      await mkTeam('teamM2', two.id, 'senM2')
      await reload()
      // oppB4: a fresh NEW card of team B (CR-M-1), so naming team B fails once the team guard goes
      for (const [opp, senior] of [
        ['oppM1', 'senM1'],
        ['oppM2', 'senM2'],
        ['oppM3', 'senM2'],
        ['oppM4', 'senM2'],
        ['oppB4', 'senB'],
      ] as const) {
        await mkOpp(opp)
        await lead(opp, senior)
      }
    })

    const listTeam = async (teamId?: string, who: Session = two) => {
      const res = await app.call(
        who,
        'GET',
        `/api/job-queue?search=${TAG}&tab=NEW&limit=50${teamId ? `&teamId=${teamId}` : ''}`,
      )
      expect(reachedReason(res, 200)).toBeNull()
      return (res.body as { items: Array<{ opportunityId: string }> }).items
        .map((i) => i.opportunityId)
        .sort()
    }

    it('reads each named team alone, both unnamed, and nothing of a team he does not manage', async () => {
      const m2 = [id('oppM2'), id('oppM3'), id('oppM4')].sort()
      expect(await listTeam(id('teamM1'))).toEqual([id('oppM1')])
      expect(await listTeam(id('teamM2'))).toEqual(m2)
      expect(await listTeam()).toEqual([id('oppM1'), ...m2].sort())
      // CR-M-1: team B's queue is not empty (its manager sees oppB4), so the [] is the team guard
      expect(await listTeam(id('teamB'), app.otherManager)).toContain(id('oppB4'))
      expect(await listTeam(id('teamB'))).toEqual([])
    })

    it('writes the named team’s card only; a card of his other team or a foreign team is the 404', async () => {
      const rows = `SELECT * FROM job_queue_dismissals WHERE opportunity_id = ANY($1::uuid[]) ORDER BY id`
      const opps = [[id('oppM1'), id('oppM2'), id('oppM3'), id('oppB4')]]
      for (const [opp, team] of [
        ['oppM1', 'teamM2'],
        ['oppB4', 'teamB'],
      ] as const) {
        const res = await app.call(
          two,
          'POST',
          `/api/job-queue/${id(opp)}/dismiss`,
          dismissBody(id(team)),
        )
        expect(res.status, `${opp} as ${team}`).toBe(404)
        expect(code(res)).toBe(NOT_FOUND)
      }
      expect(await snapshot(rows, opps)).toBe('[]')
      const own = await app.call(
        two,
        'POST',
        `/api/job-queue/${id('oppM3')}/dismiss`,
        dismissBody(id('teamM2')),
      )
      expect(reachedReason(own)).toBeNull()
      expect(await listTeam(id('teamM2'))).toEqual([id('oppM2'), id('oppM4')].sort())
      expect(await listTeam(id('teamM1'))).toEqual([id('oppM1')])
    })

    it('S10-1: a write that names no team lands on the team that sees the card, never his other one', async () => {
      const teamsOf = async (table: string, opp: string) =>
        (await sqlq(`SELECT team_id FROM ${table} WHERE opportunity_id = $1`, [id(opp)])).rows.map(
          (r) => r.team_id as string,
        )
      const dismissed = await app.call(
        two,
        'POST',
        `/api/job-queue/${id('oppM2')}/dismiss`,
        dismissBody(),
      )
      expect(reachedReason(dismissed)).toBeNull()
      expect(await teamsOf('job_queue_dismissals', 'oppM2')).toEqual([id('teamM2')])
      const submitted = await app.call(two, 'POST', `/api/job-queue/${id('oppM4')}/submissions`, {
        seniorId: id('senM2'),
        idempotencyKey: randomUUID(),
        expectedOpportunityRevision: 1,
      })
      expect(reachedReason(submitted)).toBeNull()
      expect(await teamsOf('job_queue_assignments', 'oppM4')).toEqual([id('teamM2')])
      expect(await listTeam(id('teamM1'))).toEqual([id('oppM1')])
    })
  })
})
