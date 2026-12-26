import { randomUUID } from 'node:crypto'
import { HttpException } from '@nestjs/common'
import type {
  JobQueueTeamTriageGrantRequest,
  JobQueueTeamTriageSubscribeRequest,
  SessionUser,
} from '@crm/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  type CrmAppSession,
  openCrmAppSession,
} from '../../database/__test-helpers__/crm-app-session'
import { hasDatabaseUrl } from '../../test/require-real-db'
import { JobQueueActionsService } from './queue-actions.service'
import { STUDIO_SCOPE } from './queue-scope'
import { JobQueueScopeService } from './queue-scope.service'

/**
 * Backlog 573: the WHERE and ON CONFLICT parts of the triage writes against a real Postgres, as
 * `crm_app`. The unit spec reads the statements as text; here a dropped or changed condition gives
 * another row. One case per part, each with a neighbour row the write must not touch. The routes
 * and their guards are in the route spec. NEVER `crm_db`: `openCrmAppSession` refuses it.
 */
const TAG = `qtri-${randomUUID().slice(0, 8)}`
const ACTION_TRIGGERS = [
  'trg_job_queue_actions_append_only',
  'trg_job_queue_actions_no_truncate',
] as const

let session: CrmAppSession
let scopes: JobQueueScopeService
let actions: JobQueueActionsService
let admin: SessionUser

const q = (text: string, params: unknown[] = []) => session.admin.query(text, params)
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

async function mkAdmin(name: string): Promise<SessionUser> {
  const email = `${TAG}-${name}@example.test`
  const { rows } = await q(
    `INSERT INTO users (email, display_name, role) VALUES ($1, $1, 'ADMIN') RETURNING id`,
    [email],
  )
  return { id: rows[0].id as string, role: 'ADMIN', email } as SessionUser
}
async function mkTeam(): Promise<string> {
  const { rows } = await q(`INSERT INTO teams (name, type) VALUES ($1, 'SENIOR') RETURNING id`, [
    `${TAG}-${randomUUID()}`,
  ])
  return rows[0].id as string
}
async function mkOpp(): Promise<string> {
  const { rows } = await q(
    `INSERT INTO job_opportunities (title, title_key, employer_name)
     VALUES ($1, $1, $2) RETURNING id`,
    [`${TAG} ${randomUUID()}`, `${TAG} Employer`],
  )
  return rows[0].id as string
}
async function policyVersion(): Promise<number> {
  const db = session.databaseService.db
  return scopes.triagePolicyVersion(await scopes.liveVersions(STUDIO_SCOPE, db), db)
}

const grant = async (
  opp: string,
  teamId: string,
  over: Partial<JobQueueTeamTriageGrantRequest> = {},
  who = admin,
) =>
  actions.grantTeamTriage(who, opp, {
    teamId,
    expectedOpportunityRevision: 1,
    policyVersion: await policyVersion(),
    reason: 'first',
    expiresAt: inDays(1),
    idempotencyKey: randomUUID(),
    ...over,
  })
const revoke = (opp: string, teamId: string, expectedGrantVersion: number) =>
  actions.revokeTeamTriage(admin, opp, teamId, {
    expectedGrantVersion,
    reason: 'over',
    idempotencyKey: randomUUID(),
  })
const subscribe = async (teamId: string, over: Partial<JobQueueTeamTriageSubscribeRequest> = {}) =>
  actions.subscribeTeamTriage(admin, {
    teamId,
    roleFamily: 'DATA',
    sourceTypes: ['GREENHOUSE_ATS'],
    policyVersion: await policyVersion(),
    reason: 'rule',
    expiresAt: inDays(1),
    idempotencyKey: randomUUID(),
    ...over,
  })
const unsubscribe = (id: string, expectedSubscriptionVersion: number) =>
  actions.unsubscribeTeamTriage(admin, id, {
    expectedSubscriptionVersion,
    reason: 'over',
    idempotencyKey: randomUUID(),
  })

const grantRow = async (opp: string, teamId: string) =>
  (
    await q(
      `SELECT * FROM job_opportunity_team_triage WHERE opportunity_id = $1 AND team_id = $2`,
      [opp, teamId],
    )
  ).rows[0]
const subscriptionRow = async (id: string) =>
  (await q(`SELECT * FROM job_team_triage_subscriptions WHERE id = $1`, [id])).rows[0]
const liveRules = async (teamId: string) =>
  (
    await q(
      `SELECT id FROM job_team_triage_subscriptions WHERE team_id = $1 AND revoked_at IS NULL`,
      [teamId],
    )
  ).rows.length

async function expectConflict(p: Promise<unknown>, code = 'JOB_QUEUE_VERSION_CONFLICT') {
  const e: unknown = await p.then(
    () => new Error('expected a refusal, got a result'),
    (err: unknown) => err,
  )
  expect(e).toBeInstanceOf(HttpException)
  expect((e as HttpException).getStatus()).toBe(409)
  expect((e as HttpException).getResponse()).toMatchObject({ code })
}

describe.skipIf(!hasDatabaseUrl())('the triage writes against Postgres (backlog 573)', () => {
  beforeAll(async () => {
    session = await openCrmAppSession({ appPoolMax: 6 })
    scopes = new JobQueueScopeService()
    actions = new JobQueueActionsService(session.databaseService, scopes)
    admin = await mkAdmin('admin')
  })

  afterAll(async () => {
    if (session === undefined) return
    try {
      // The only way to clean an append-only table is to be its owner (the append-only spec's way).
      for (const name of ACTION_TRIGGERS) {
        await q(`ALTER TABLE job_queue_actions DISABLE TRIGGER ${name}`)
      }
      const tag = [`${TAG}%`]
      const teams = `SELECT id FROM teams WHERE name LIKE $1`
      await q(`DELETE FROM job_queue_actions WHERE subject_team_id IN (${teams})`, tag)
      await q(`DELETE FROM job_opportunity_team_triage WHERE team_id IN (${teams})`, tag)
      await q(`DELETE FROM job_team_triage_subscriptions WHERE team_id IN (${teams})`, tag)
      await q(`DELETE FROM job_opportunities WHERE title LIKE $1`, tag)
      await q(`DELETE FROM teams WHERE name LIKE $1`, tag)
      await q(`DELETE FROM users WHERE email LIKE $1`, tag)
    } finally {
      for (const name of ACTION_TRIGGERS) {
        await q(`ALTER TABLE job_queue_actions ENABLE ALWAYS TRIGGER ${name}`)
      }
      await session.close()
    }
  })

  describe('grant', () => {
    it('after a revoke: the same row, live again, at the next version and with the new content', async () => {
      const [opp, team] = [await mkOpp(), await mkTeam()]
      const first = await grant(opp, team)
      await revoke(opp, team, 1)
      await q(`UPDATE job_opportunities SET revision = 2 WHERE id = $1`, [opp])
      const other = await mkAdmin('second')
      const expiresAt = inDays(3)
      const again = await grant(
        opp,
        team,
        { reason: 'second', expiresAt, expectedOpportunityRevision: 2 },
        other,
      )
      expect(again).toMatchObject({
        id: first.id,
        assignedBy: other.id,
        opportunityRevision: 2,
        grantVersion: 3,
        expiresAt,
        revokedAt: null,
      })
      // the evidence of the new grant only: no revoke reason of the old one
      expect(again.evidence).toEqual({ reason: 'second' })
    })

    it('an expired grant that nobody revoked is granted again; a live one is refused', async () => {
      const [opp, team] = [await mkOpp(), await mkTeam()]
      await grant(opp, team)
      await expectConflict(grant(opp, team), 'JOB_QUEUE_TRIAGE_ALREADY_GRANTED')
      await q(
        `UPDATE job_opportunity_team_triage SET expires_at = now() - interval '1 minute'
          WHERE opportunity_id = $1`,
        [opp],
      )
      expect(await grant(opp, team)).toMatchObject({ grantVersion: 2, revokedAt: null })
    })

    it('a live grant of another team, or on another opportunity, does not block it', async () => {
      const [opp, otherOpp, team, otherTeam] = [
        await mkOpp(),
        await mkOpp(),
        await mkTeam(),
        await mkTeam(),
      ]
      await grant(opp, otherTeam)
      await grant(otherOpp, team)
      expect(await grant(opp, team)).toMatchObject({ grantVersion: 1 })
    })
  })

  describe('revoke', () => {
    it('ends the one grant named: another team and another opportunity keep theirs', async () => {
      const [opp, otherOpp, team, otherTeam] = [
        await mkOpp(),
        await mkOpp(),
        await mkTeam(),
        await mkTeam(),
      ]
      await grant(opp, team)
      await grant(opp, otherTeam)
      await grant(otherOpp, team)
      const done = await revoke(opp, team, 1)
      expect(done.grantVersion).toBe(2)
      expect(done.evidence).toEqual({ reason: 'first', revokeReason: 'over' })
      expect((await grantRow(opp, team)).revoked_at).not.toBeNull()
      for (const kept of [await grantRow(opp, otherTeam), await grantRow(otherOpp, team)]) {
        expect(kept).toMatchObject({ revoked_at: null, grant_version: 1 })
      }
    })

    it('a stale version, and a grant already revoked at its current version, change nothing', async () => {
      const [opp, team] = [await mkOpp(), await mkTeam()]
      await grant(opp, team)
      await expectConflict(revoke(opp, team, 2))
      expect(await grantRow(opp, team)).toMatchObject({ revoked_at: null, grant_version: 1 })
      await revoke(opp, team, 1)
      const before = await grantRow(opp, team)
      await expectConflict(revoke(opp, team, 2))
      expect(await grantRow(opp, team)).toEqual(before)
    })
  })

  describe('subscribe', () => {
    it('only a live rule of the same team, family and exact source set is a duplicate', async () => {
      const [team, otherTeam] = [await mkTeam(), await mkTeam()]
      await subscribe(team, { sourceTypes: ['GREENHOUSE_ATS', 'LEVER_ATS'] })
      // the same set in another order
      await expectConflict(subscribe(team, { sourceTypes: ['LEVER_ATS', 'GREENHOUSE_ATS'] }))
      expect(await liveRules(team)).toBe(1)
      await subscribe(otherTeam, { sourceTypes: ['GREENHOUSE_ATS', 'LEVER_ATS'] })
      await subscribe(team, {
        roleFamily: 'SOFTWARE',
        sourceTypes: ['GREENHOUSE_ATS', 'LEVER_ATS'],
      })
      // a part of the set, and a wider set
      await subscribe(team, { sourceTypes: ['GREENHOUSE_ATS'] })
      await subscribe(team, { sourceTypes: ['GREENHOUSE_ATS', 'LEVER_ATS', 'ASHBY_ATS'] })
      expect(await liveRules(team)).toBe(4)
      expect(await liveRules(otherTeam)).toBe(1)
    })

    it('a revoked rule and an expired rule do not block the same rule', async () => {
      const team = await mkTeam()
      const revoked = await subscribe(team)
      await unsubscribe(revoked.id, 1)
      const expired = await subscribe(team)
      await q(
        `UPDATE job_team_triage_subscriptions SET expires_at = now() - interval '1 minute'
          WHERE id = $1`,
        [expired.id],
      )
      expect(await subscribe(team)).toMatchObject({ subscriptionVersion: 1, revokedAt: null })
    })

    it('two at once: one rule is written, the other is the conflict', async () => {
      const team = await mkTeam()
      const lockClass = 0x74726961 // TRIAGE_SUBSCRIPTION_LOCK_CLASS
      const holder = await session.admin.connect()
      let both: Promise<PromiseSettledResult<unknown>[]> | undefined
      try {
        // Hold the lock of this team and family until both wait for it. Without it, a run in which
        // one simply finishes first looks the same as a run in which they are ordered.
        await holder.query('BEGIN')
        await holder.query(`SELECT pg_advisory_xact_lock($1::int, hashtext($2))`, [
          lockClass,
          `${team}:DATA`,
        ])
        both = Promise.allSettled([subscribe(team), subscribe(team)])
        await vi.waitFor(
          async () => {
            const { rows } = await holder.query(
              `SELECT count(*)::int AS n FROM pg_locks
                WHERE locktype = 'advisory' AND NOT granted AND classid = $1::int::oid
                  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
              [lockClass],
            )
            expect(rows[0].n).toBe(2)
          },
          { timeout: 5_000, interval: 50 },
        )
      } finally {
        await holder.query('ROLLBACK')
        holder.release()
        await both
      }
      const settled = await both
      expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected'])
      const refused = settled.find((s) => s.status === 'rejected')
      await expectConflict(Promise.reject((refused as PromiseRejectedResult).reason))
      expect(await liveRules(team)).toBe(1)
    }, 15_000)
  })

  describe('unsubscribe', () => {
    it('ends the one rule named, and stores who ended it and why', async () => {
      const team = await mkTeam()
      const one = await subscribe(team)
      const other = await subscribe(team, { roleFamily: 'SOFTWARE' })
      expect((await unsubscribe(one.id, 1)).subscriptionVersion).toBe(2)
      const row = await subscriptionRow(one.id)
      expect(row).toMatchObject({ revoked_by: admin.id, revoke_reason: 'over' })
      expect(row.revoked_at).not.toBeNull()
      expect(await subscriptionRow(other.id)).toMatchObject({
        revoked_at: null,
        subscription_version: 1,
      })
    })

    it('a stale version, and a rule already ended at its current version, change nothing', async () => {
      const { id } = await subscribe(await mkTeam())
      await expectConflict(unsubscribe(id, 2))
      expect(await subscriptionRow(id)).toMatchObject({ revoked_at: null, subscription_version: 1 })
      await unsubscribe(id, 1)
      const before = await subscriptionRow(id)
      await expectConflict(unsubscribe(id, 2))
      expect(await subscriptionRow(id)).toEqual(before)
    })
  })
})
