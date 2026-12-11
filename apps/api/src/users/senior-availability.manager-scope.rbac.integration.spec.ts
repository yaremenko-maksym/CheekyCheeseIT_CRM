import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Issue #1615 group 2 over the real app: senior availability for a MANAGER (owner 2026-12-10,
 * chat: read + write). He reads the availability of a senior in his read scope (`getManagerScope`)
 * and sets it only for a senior exclusively his (`isExclusivelyMine`). Everything else is the
 * users module's 403 (`users-access.service.ts`: no tabs -> 403), decided without saying whether
 * the target exists, and nothing is written.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - SEN_A: member of A's team — readable and exclusively A's;
 * - SEN_B: member of B's team — B's only;
 * - SEN_SHARED: member of B's team and senior of A's project — both read it, neither owns it;
 * - SEN_OWNER: no tie — nobody's scope;
 * - SEN_ARCHIVED: archived member of A's team — out of scope;
 * - HR_A: an HR in A's team — readable, but not a senior.
 */

const NS = 'b16150a2-0002'
const SEN_A = nsId(NS, 10)
const SEN_B = nsId(NS, 11)
const SEN_SHARED = nsId(NS, 12)
const SEN_OWNER = nsId(NS, 13)
const SEN_ARCHIVED = nsId(NS, 14)
const HR_A = nsId(NS, 15)
const SENIORS = [SEN_A, SEN_B, SEN_SHARED, SEN_OWNER, SEN_ARCHIVED]
const PEOPLE = [...SENIORS, HR_A]
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const PROJ_A = nsId(NS, 30)
const DOMAIN = '@mavail.spec'
const FREE = { status: 'FREE', availableFrom: '2026-12-20' } as const
const BUSY = { status: 'BUSY' } as const

describe.skipIf(!hasDatabaseUrl())(
  'senior availability — MANAGER in scope over HTTP (#1615 g2)',
  () => {
    let app: ManagerDenyApp
    let mgrA: Session
    let mgrB: Session

    const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
    const url = (userId: string) => `/api/users/${userId}/availability`
    const get = (who: Session, userId: string) => app.call(who, 'GET', url(userId))
    const put = (who: Session, userId: string, body: unknown) =>
      app.call(who, 'PUT', url(userId), body)
    const stored = async (userId: string) =>
      (
        await q(
          `SELECT status::text AS status, available_from::text AS "availableFrom"
           FROM senior_availability WHERE user_id = $1`,
          [userId],
        )
      ).rows[0] as { status: string; availableFrom: string | null } | undefined

    async function cleanup(): Promise<void> {
      await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [PEOPLE])
      await q(`DELETE FROM senior_availability WHERE user_id = ANY($1::uuid[])`, [PEOPLE])
      await q(`DELETE FROM project_members WHERE project_id = $1`, [PROJ_A])
      await q(`DELETE FROM projects WHERE id = $1`, [PROJ_A])
      await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [[TEAM_A, TEAM_B]])
      await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [[TEAM_A, TEAM_B]])
      await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [PEOPLE])
    }

    beforeAll(async () => {
      app = await bootManagerDenyApp(NS)
      mgrA = app.manager
      mgrB = app.otherManager
      await cleanup()
      for (const id of SENIORS) {
        await q(
          `INSERT INTO users (id, email, display_name, role, archived_at)
         VALUES ($1, $2, 'Mavail senior', 'SENIOR', $3)`,
          [id, `${id}${DOMAIN}`, id === SEN_ARCHIVED ? new Date() : null],
        )
      }
      await q(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Mavail HR', 'HR')`,
        [HR_A, `${HR_A}${DOMAIN}`],
      )
      // every target starts BUSY, so a refused write is visible as "still BUSY"
      for (const id of SENIORS) {
        await q(`INSERT INTO senior_availability (user_id, status) VALUES ($1, 'BUSY')`, [id])
      }
      await q(
        `INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Mavail A', $2), ($3, 'Mavail B', $4)`,
        [TEAM_A, mgrA.id, TEAM_B, mgrB.id],
      )
      for (const [teamId, userId] of [
        [TEAM_A, SEN_A],
        [TEAM_A, SEN_ARCHIVED],
        [TEAM_A, HR_A],
        [TEAM_B, SEN_B],
        [TEAM_B, SEN_SHARED],
      ]) {
        await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
      }
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Mavail A', 'Mavail Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
        [PROJ_A, SEN_SHARED, mgrA.id],
      )
    }, 300_000)

    afterAll(async () => {
      if (app) await cleanup()
      await app?.close()
    })

    it('read: a senior he reads answers 200 (exclusive or shared); foreign, owner, archived and non-senior targets 403', async () => {
      for (const seniorId of [SEN_A, SEN_SHARED]) {
        const res = await get(mgrA, seniorId)
        expect(res.status).toBe(200)
        expect(res.body).toEqual(BUSY)
      }
      for (const userId of [SEN_B, SEN_OWNER, SEN_ARCHIVED, HR_A, mgrB.id]) {
        expect((await get(mgrA, userId)).status).toBe(403)
      }
    })

    it('write: only his exclusive senior changes; shared, foreign, owner and archived seniors are 403 and untouched', async () => {
      const mine = await put(mgrA, SEN_A, FREE)
      expect(mine.status).toBe(200)
      expect(mine.body).toEqual(FREE)
      expect(await stored(SEN_A)).toEqual(FREE)
      const { rows: audit } = await q(
        `SELECT actor_id AS "actorId" FROM user_audit_log
        WHERE target_id = $1 AND action = 'availability_change'`,
        [SEN_A],
      )
      expect(audit).toEqual([{ actorId: mgrA.id }])

      for (const userId of [SEN_SHARED, SEN_B, SEN_OWNER, SEN_ARCHIVED, HR_A]) {
        expect((await put(mgrA, userId, FREE)).status).toBe(403)
      }
      for (const seniorId of [SEN_SHARED, SEN_B, SEN_OWNER, SEN_ARCHIVED]) {
        expect(await stored(seniorId)).toEqual({ status: 'BUSY', availableFrom: null })
      }
      expect(await stored(HR_A)).toBeUndefined()
    })

    it('a missing user: a MANAGER gets 403 on read and write (no existence oracle), an ADMIN 404; nothing written', async () => {
      const missing = nsId(NS, 99)
      expect((await get(mgrA, missing)).status).toBe(403)
      expect((await put(mgrA, missing, FREE)).status).toBe(403)
      expect((await get(app.admin, missing)).status).toBe(404)
      expect((await put(app.admin, missing, FREE)).status).toBe(404)
      expect(await stored(missing)).toBeUndefined()
    })

    it('two managers: B neither reads nor sets A’s senior, A neither reads nor sets B’s; each still works his own', async () => {
      await put(mgrA, SEN_A, FREE)

      expect((await get(mgrB, SEN_A)).status).toBe(403)
      expect((await put(mgrB, SEN_A, BUSY)).status).toBe(403)
      expect(await stored(SEN_A)).toEqual(FREE)

      expect((await put(mgrB, SEN_B, FREE)).status).toBe(200)
      expect(await stored(SEN_B)).toEqual(FREE)
      expect((await get(mgrA, SEN_B)).status).toBe(403)
      expect((await put(mgrA, SEN_B, BUSY)).status).toBe(403)
      expect(await stored(SEN_B)).toEqual(FREE)

      // the shared senior: B reads him through her team, but he is not exclusively hers either
      expect((await get(mgrB, SEN_SHARED)).status).toBe(200)
      expect((await put(mgrB, SEN_SHARED, FREE)).status).toBe(403)
      expect(await stored(SEN_SHARED)).toEqual({ status: 'BUSY', availableFrom: null })
    })
  },
)
