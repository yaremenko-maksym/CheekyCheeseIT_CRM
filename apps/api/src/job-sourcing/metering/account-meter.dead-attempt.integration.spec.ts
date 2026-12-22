import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  openCrmAppSession,
  type CrmAppSession,
} from '../../database/__test-helpers__/crm-app-session'
import * as schema from '../../database/schema'
import { LedgerFixtures, LedgerKit, SpecCatalog, specRegistry } from '../../test/ledger-fixtures'
import { hasDatabaseUrl } from '../../test/require-real-db'
import { ageRun } from '../../test/run-aging'
import { JobRunLedger } from '../ownership/job-run-ledger'
import { AccountMeterError } from './account-meter.binding'
import {
  createAccountMeter,
  lockAccountMeters,
  settleDeadAttemptReservations,
} from './account-meter.store'

/**
 * BACKLOG-followups 308, "a crashed worker strands a reservation that nobody can classify or
 * settle": the recovery entry point keyed by ATTEMPT. Against real Postgres, as `crm_app`; every
 * claim is asserted by the meter's counter VALUES and the rows' statuses.
 *
 * Fail-safe direction: only a RESERVED row of a dead run that never transmitted is released;
 * everything else is held as UNCERTAIN (counted as spent).
 */
const TAG = randomUUID().slice(0, 8)

let session: CrmAppSession
let fx: LedgerFixtures
let kit: LedgerKit
let ledger: JobRunLedger

const db = () => drizzle(session.pool, { schema })

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error('expected a rejection')
}

function settle(accountKey: string, attemptId: string) {
  return db().transaction(async (tx) => {
    const meters = await lockAccountMeters(tx, accountKey)
    return settleDeadAttemptReservations(tx, attemptId, meters)
  })
}

async function statusesOfAttempt(attemptId: string): Promise<string[]> {
  const { rows } = await session.admin.query(
    `SELECT status FROM job_account_meter_reservations
      WHERE starts_with(attempt_id, $1) ORDER BY attempt_id`,
    [`${attemptId}#`],
  )
  return rows.map((r: { status: string }) => r.status)
}

describe.skipIf(!hasDatabaseUrl())('settleDeadAttemptReservations (BACKLOG 308)', () => {
  beforeAll(async () => {
    session = await openCrmAppSession()
    fx = new LedgerFixtures(session.admin, TAG)
    const catalog = new SpecCatalog()
    ledger = new JobRunLedger(db(), specRegistry(['JSEARCH_API']), catalog)
    const { rows } = await session.admin.query(
      `INSERT INTO users (email, display_name, role) VALUES ($1, 'dead attempt spec', 'ADMIN') RETURNING id`,
      [`deadattempt-${TAG}@example.test`],
    )
    kit = new LedgerKit(ledger, fx, catalog, rows[0].id as string)
  }, 120_000)

  afterAll(async () => {
    if (session === undefined) return
    try {
      // Runless reservations have no run for `fx.cleanup` to find them by.
      await session.admin.query(
        `DELETE FROM job_account_meter_reservations WHERE meter_id IN
           (SELECT id FROM job_account_meters WHERE account_key LIKE $1)`,
        [`t3spec:${TAG}-%`],
      )
      await fx.cleanup()
      await session.admin.query(`DELETE FROM users WHERE id = $1`, [kit.actor])
    } finally {
      await session.close()
    }
  })

  async function claimedMeteredRun() {
    const meterId = await fx.meter(fx.accountKey(`m-${randomUUID().slice(0, 6)}`), null)
    const s = await kit.reporting(
      { type: 'JSEARCH_API', accountMeterId: meterId },
      { quotaDeclared: true },
    )
    const run = await kit.claimOne(s)
    return { meterId, run, meter: ledger.meterFor(run, { REQUEST: 'DAY' }) }
  }

  async function runlessMeter(attemptId: string) {
    const accountKey = fx.accountKey(`r-${randomUUID().slice(0, 6)}`)
    const meterId = await fx.meter(accountKey, null)
    const cycleId = await kit.scheduledCycle()
    const binding = { accountKey, windows: { REQUEST: 'DAY' as const }, cycleId, runId: null }
    return {
      accountKey,
      meterId,
      cycleId,
      meter: createAccountMeter(db(), { ...binding, attemptId }),
      sibling: (other: string) => createAccountMeter(db(), { ...binding, attemptId: other }),
    }
  }

  it('a RESERVED row of a dead run that never transmitted is released', async () => {
    const { meterId, run, meter } = await claimedMeteredRun()
    await meter.reserve('REQUEST', 3)
    await ageRun(session.admin, run.runId, 10 * 60_000)

    expect(await settle(run.accountKey, run.attemptId)).toEqual({ released: 1, held: 0 })
    expect(await fx.counters(meterId)).toEqual({ used: 0, reserved: 0, uncertain: 0 })
    expect(await statusesOfAttempt(run.attemptId)).toEqual(['RELEASED'])
  })

  it('a dead run that transmitted: its SENT and its RESERVED rows are both held', async () => {
    const { meterId, run, meter } = await claimedMeteredRun()
    const sent = (await meter.reserve('REQUEST', 2))!
    await meter.markSent(sent)
    await meter.reserve('REQUEST', 5)
    await ageRun(session.admin, run.runId, 10 * 60_000)

    expect(await settle(run.accountKey, run.attemptId)).toEqual({ released: 0, held: 2 })
    expect(await fx.counters(meterId)).toEqual({ used: 0, reserved: 0, uncertain: 7 })
    expect(await statusesOfAttempt(run.attemptId)).toEqual(['UNCERTAIN', 'UNCERTAIN'])
  })

  it('a runless attempt cannot be proven unsent: RESERVED and SENT are both held', async () => {
    const attemptId = `dead-${randomUUID().slice(0, 8)}`
    const { accountKey, meterId, meter } = await runlessMeter(attemptId)
    await meter.reserve('REQUEST', 4)
    const sent = (await meter.reserve('REQUEST', 1))!
    await meter.markSent(sent)

    expect(await settle(accountKey, attemptId)).toEqual({ released: 0, held: 2 })
    expect(await fx.counters(meterId)).toEqual({ used: 0, reserved: 0, uncertain: 5 })
  })

  it('a second call settles nothing and leaves the hold where it was', async () => {
    const attemptId = `dead-${randomUUID().slice(0, 8)}`
    const { accountKey, meterId, meter } = await runlessMeter(attemptId)
    await meter.reserve('REQUEST', 4)
    await settle(accountKey, attemptId)

    expect(await settle(accountKey, attemptId)).toEqual({ released: 0, held: 0 })
    expect(await fx.counters(meterId)).toEqual({ used: 0, reserved: 0, uncertain: 4 })
  })

  it('a neighbouring attempt whose id merely starts the same is untouched', async () => {
    const attemptId = `dead-${randomUUID().slice(0, 8)}`
    const { accountKey, meterId, meter, sibling } = await runlessMeter(attemptId)
    await meter.reserve('REQUEST', 1)
    await sibling(`${attemptId}0`).reserve('REQUEST', 2)

    expect(await settle(accountKey, attemptId)).toEqual({ released: 0, held: 1 })
    expect(await statusesOfAttempt(`${attemptId}0`)).toEqual(['RESERVED'])
    expect(await fx.counters(meterId)).toEqual({ used: 0, reserved: 2, uncertain: 1 })
  })

  it('a run still alive is not dead: refused, and nothing is written', async () => {
    const { meterId, run, meter } = await claimedMeteredRun()
    await meter.reserve('REQUEST', 3)

    const err = await rejection(settle(run.accountKey, run.attemptId))
    expect(err).toBeInstanceOf(AccountMeterError)
    expect((err as AccountMeterError).code).toBe('ILLEGAL_TRANSITION')
    expect(await fx.counters(meterId)).toEqual({ used: 0, reserved: 3, uncertain: 0 })
    expect(await statusesOfAttempt(run.attemptId)).toEqual(['RESERVED'])
  })

  it('a reservation on a meter the caller did not lock is an invariant breach', async () => {
    const attemptId = `dead-${randomUUID().slice(0, 8)}`
    const { meterId, meter } = await runlessMeter(attemptId)
    await meter.reserve('REQUEST', 2)

    const err = await rejection(
      db().transaction((tx) => settleDeadAttemptReservations(tx, attemptId, new Map())),
    )
    expect(String(err)).toContain('is on a meter that is not locked')
    expect(await fx.counters(meterId)).toEqual({ used: 0, reserved: 2, uncertain: 0 })
  })

  it.each(['', '   ', 'a#b'])(
    'an invalid attempt id %j is refused before any query',
    async (id) => {
      const err = await rejection(
        db().transaction((tx) => settleDeadAttemptReservations(tx, id, new Map())),
      )
      expect((err as AccountMeterError).code).toBe('INVALID_BINDING')
    },
  )
})
