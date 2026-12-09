import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  ensureActiveTos,
  deniedReason,
  reachedReason,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Balances + pending obligations: MANAGER default deny over the real app (manager-role plan PR 2).
 *
 * `BalanceController` / `PendingObligationsController` carry no `@Roles` — the service asserts
 * (`assertCanReadAdminBalance`, `assertCanReadSeniorBalance`, `assertCanReadTotalEarned`,
 * `assertCanListPendingObligations`). An ONBOARDED MANAGER must be refused by those asserts,
 * the ADMIN control must reach the handler. Even his own id is refused: no grant in PR 2.
 */

describe.skipIf(!hasDatabaseUrl())('balance — MANAGER deny over HTTP', () => {
  let app: ManagerDenyApp
  beforeAll(async () => {
    app = await bootManagerDenyApp('b2a10001-0001')
  }, 300_000)
  afterAll(async () => {
    await app?.close()
  })

  const routes = (selfId: string, adminId: string) => [
    `/api/balances/admin/${adminId}`,
    `/api/balances/senior/${selfId}`,
    `/api/balances/total-earned/${selfId}`,
    '/api/pending-obligations',
  ]

  it('MANAGER is refused by the handler on every route (own id included)', async () => {
    for (const url of routes(app.manager.id, app.admin.id)) {
      const res = await app.call(app.manager, 'GET', url)
      expect(deniedReason(res), url).toBeNull()
    }
  })

  it('ADMIN control reaches every handler', async () => {
    // total-earned of a MANAGER target is refused for everyone (AC 4) — control on the ADMIN's own id
    for (const url of routes(app.admin.id, app.admin.id)) {
      const res = await app.call(app.admin, 'GET', url)
      expect(reachedReason(res), url).toBeNull()
    }
  })

  // A MANAGER needs no contract (owner decision 2026-12-09): the ToS is his only onboarding step.
  it('a non-onboarded MANAGER is still held at the onboarding gate', async () => {
    const dropTos = await ensureActiveTos(app)
    const saved = await app.pool.query(`SELECT * FROM tos_acceptances WHERE user_id = $1`, [
      app.manager.id,
    ])
    try {
      // SO-1: with no acceptance to delete the case could pass or fail for the wrong reason.
      expect(saved.rowCount).toBeGreaterThan(0)
      await app.pool.query(`DELETE FROM tos_acceptances WHERE user_id = $1`, [app.manager.id])
      const res = await app.call(app.manager, 'GET', '/api/pending-obligations')
      expect(res.status).toBe(403)
      expect(JSON.stringify(res.body)).toContain('ONBOARDING_REQUIRED')
    } finally {
      await app.pool.query(
        `INSERT INTO tos_acceptances SELECT * FROM json_populate_recordset(null::tos_acceptances, $1)`,
        [JSON.stringify(saved.rows)],
      )
      await dropTos()
    }
  })
})
