import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type HttpResult,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Guard-less self endpoints (task item 4) for the ONBOARDED MANAGER over the real app:
 * notifications, pending, `auth/me` and the telemetry intake. They stay as they are — his own
 * rows only. Each one is shown against a REAL row of another user (a SENIOR's notification,
 * a live approval the SENIOR proposed) that must not be read, changed or deleted.
 */

const NS = 'b2a10007-0007'
const SENIOR_ID = nsId(NS, 10)
const SENIOR_NOTIFICATION = nsId(NS, 11)
const MANAGER_NOTIFICATION = nsId(NS, 12)
const SENIOR_APPROVAL = nsId(NS, 13)

function refusedReason(res: HttpResult): string | null {
  if (res.status !== 403 && res.status !== 404) return `expected 403/404, got ${res.status}`
  const body = JSON.stringify(res.body)
  if (body.includes('ONBOARDING_REQUIRED')) return 'refused by OnboardingGuard, not by the handler'
  if (body.includes('Senior notification')) return 'leaked the senior notification'
  return null
}

describe.skipIf(!hasDatabaseUrl())(
  'notifications / pending / me — MANAGER self endpoints over HTTP',
  () => {
    let app: ManagerDenyApp

    async function cleanup(): Promise<void> {
      await app.pool.query(`DELETE FROM approvals WHERE id = $1`, [SENIOR_APPROVAL])
      await app.pool.query(`DELETE FROM notifications WHERE id = ANY($1::uuid[])`, [
        [SENIOR_NOTIFICATION, MANAGER_NOTIFICATION],
      ])
      await app.pool.query(`DELETE FROM notification_preferences WHERE user_id = $1`, [SENIOR_ID])
      await app.pool.query(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
    }

    async function seniorState(): Promise<unknown[]> {
      const { rows } = await app.pool.query(
        `SELECT (SELECT read_at FROM notifications WHERE id = $2) AS read_at,
              (SELECT count(*)::int FROM notifications WHERE user_id = $1) AS notifications,
              (SELECT count(*)::int FROM notification_preferences WHERE user_id = $1) AS prefs`,
        [SENIOR_ID, SENIOR_NOTIFICATION],
      )
      return rows
    }

    beforeAll(async () => {
      app = await bootManagerDenyApp(NS)
      await cleanup()
      await app.pool.query(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Deny spec SENIOR', 'SENIOR')`,
        [SENIOR_ID, `${SENIOR_ID}@deny.test`],
      )
      await app.pool.query(
        `INSERT INTO notifications (id, user_id, type, title)
       VALUES ($1, $3, 'SYSTEM', 'Senior notification'), ($2, $4, 'SYSTEM', 'Manager notification')`,
        [SENIOR_NOTIFICATION, MANAGER_NOTIFICATION, SENIOR_ID, app.manager.id],
      )
      await app.pool.query(
        `INSERT INTO approvals (id, subject_type, subject_id, approver_user_id, proposed_by_user_id)
       VALUES ($1, 'USER_SENIOR_SHARE', $2, $3, $2)`,
        [SENIOR_APPROVAL, SENIOR_ID, app.admin.id],
      )
    }, 300_000)

    afterAll(async () => {
      if (app) await cleanup()
      await app?.close()
    })

    it('notifications: his list only; another user’s notification cannot be read or deleted', async () => {
      const before = await seniorState()
      const list = await app.call(app.manager, 'GET', '/api/notifications')
      expect(list.status).toBe(200)
      expect(JSON.stringify(list.body)).toContain(MANAGER_NOTIFICATION)
      expect(JSON.stringify(list.body)).not.toContain(SENIOR_NOTIFICATION)

      const read = await app.call(
        app.manager,
        'PATCH',
        `/api/notifications/${SENIOR_NOTIFICATION}/read`,
      )
      expect(refusedReason(read)).toBeNull()
      const del = await app.call(app.manager, 'DELETE', `/api/notifications/${SENIOR_NOTIFICATION}`)
      expect(refusedReason(del)).toBeNull()
      expect(
        (await app.call(app.manager, 'PATCH', '/api/notifications/read-all')).status,
      ).toBeLessThan(300)
      expect(await seniorState()).toEqual(before)
    })

    it('notification preferences: read and written for himself only', async () => {
      const before = await seniorState()
      const get = await app.call(app.manager, 'GET', '/api/notifications/preferences')
      expect(get.status).toBe(200)
      const put = await app.call(app.manager, 'PUT', '/api/notifications/preferences', {
        items: [],
        userId: SENIOR_ID,
      })
      expect(put.status).toBeLessThan(500)
      expect(await seniorState()).toEqual(before)
    })

    it('pending and auth/me: about himself only', async () => {
      const pending = await app.call(app.manager, 'GET', '/api/pending')
      expect(pending.status).toBe(200)
      expect(JSON.stringify(pending.body)).not.toContain(SENIOR_APPROVAL)
      expect(JSON.stringify((await app.call(app.admin, 'GET', '/api/pending')).body)).toContain(
        SENIOR_APPROVAL,
      )
      const me = await app.call(app.manager, 'GET', '/api/auth/me')
      expect(me.status).toBe(200)
      expect(JSON.stringify(me.body)).toContain(app.manager.id)
      expect(JSON.stringify(me.body)).not.toContain(SENIOR_ID)
    })

    it('telemetry intake: accepts, returns no data', async () => {
      const err = await app.call(app.manager, 'POST', '/api/telemetry/errors', {
        message: 'deny spec',
      })
      expect(err.status).toBe(204)
      const events = await app.call(app.manager, 'POST', '/api/telemetry/events', { events: [] })
      expect(events.status).toBeLessThan(500)
      expect(JSON.stringify(events.body ?? '')).not.toContain(SENIOR_ID)
    })

    it('stop-impersonating: a MANAGER session with no impersonation gets no ADMIN session', async () => {
      const res = await app.call(app.manager, 'POST', '/api/auth/stop-impersonating')
      expect(res.status).toBe(400)
      expect(JSON.stringify(res.body)).toContain('IMPERSONATION_NOT_ACTIVE')
      expect(JSON.stringify(res.body)).not.toContain(app.admin.id)
    })
  },
)
