import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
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

  it('a non-onboarded MANAGER is still held at the onboarding gate', async () => {
    await app.pool.query(`UPDATE employee_contracts SET status = 'DRAFT' WHERE user_id = $1`, [
      app.manager.id,
    ])
    try {
      const res = await app.call(app.manager, 'GET', '/api/pending-obligations')
      expect(res.status).toBe(403)
      expect(JSON.stringify(res.body)).toContain('ONBOARDING_REQUIRED')
    } finally {
      await app.pool.query(`UPDATE employee_contracts SET status = 'SIGNED' WHERE user_id = $1`, [
        app.manager.id,
      ])
    }
  })
})
