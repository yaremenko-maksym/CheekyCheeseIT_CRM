import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  reachedReason,
  type HttpResult,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * #1615 group 3 (owner 2026-12-10; supersedes OQ-5 of PR #1559): a MANAGER archives, unarchives and
 * previews his own project and team, and previews the archive of a user he may archive, under the
 * cascade-in-scope rule. Manager A owns teams A1 / A2 / drop A and projects A1 / AC / AX; manager B
 * owns team B and projects B / B2. Senior A2 leads B's project B2, so archiving team A2 would
 * cascade outside A's scope.
 */

const NS = 'b2a10615-0003'
const SEN_A1 = nsId(NS, 10)
const J_A1 = nsId(NS, 11)
const SEN_A2 = nsId(NS, 12)
const SEN_B = nsId(NS, 13)
const SEN_AC = nsId(NS, 14) // archived senior of A's archived project AC, on A's archived team
const SEN_BX = nsId(NS, 15) // archived senior of A's archived project AX, on B's archived team
const DROP_A = nsId(NS, 16)
const SEN_CD = nsId(NS, 17) // live senior of A's archived project CD (CD-2 lock order)
const SEN_CD2 = nsId(NS, 18) // the senior a concurrent write moves project CD2 to
const SEN_SH = nsId(NS, 19) // senior of projects SH / SHR, approver of their share changes (SR-M-3)
const ADM_X = nsId(NS, 70) // two extra ADMINs for the deadlock-retry races (SR-M-6 / 7 / 8)
const ADM_Y = nsId(NS, 71)
// SO7-4: each left an older archived team; the first two are archived with the team they joined.
const SEN_TO_A = nsId(NS, 72) // left B's team for A's
const SEN_TO_B = nsId(NS, 73) // left A's team for B's
const SEN_LIVE = nsId(NS, 74) // active, still on an archived team of A
const USERS = [
  SEN_TO_A,
  SEN_TO_B,
  SEN_LIVE,
  SEN_A1,
  J_A1,
  SEN_A2,
  SEN_B,
  SEN_AC,
  SEN_BX,
  DROP_A,
  SEN_CD,
  SEN_CD2,
  SEN_SH,
  ADM_X,
  ADM_Y,
]
const TEAM_A1 = nsId(NS, 20)
const TEAM_A2 = nsId(NS, 21)
const TEAM_B = nsId(NS, 22)
const TEAM_AC = nsId(NS, 23)
const TEAM_BX = nsId(NS, 24)
const TEAM_DROP_A = nsId(NS, 25)
const TEAM_LEFT_B = nsId(NS, 26)
const TEAM_JOINED_A = nsId(NS, 27)
const TEAM_LEFT_A = nsId(NS, 28)
const TEAM_JOINED_B = nsId(NS, 29)
const TEAM_OLD_A = nsId(NS, 44)
const TEAMS = [
  ...[TEAM_A1, TEAM_A2, TEAM_B, TEAM_AC, TEAM_BX, TEAM_DROP_A],
  ...[TEAM_LEFT_B, TEAM_JOINED_A, TEAM_LEFT_A, TEAM_JOINED_B, TEAM_OLD_A],
]
const PROJ_TO_A = nsId(NS, 75) // archived projects of A, one per SO7-4 senior
const PROJ_TO_B = nsId(NS, 76)
const PROJ_LIVE = nsId(NS, 77)
const PROJ_A1 = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const PROJ_B2 = nsId(NS, 32)
const PROJ_AC = nsId(NS, 33)
const PROJ_AX = nsId(NS, 34)
const PROJ_AR = nsId(NS, 35) // A's archived project, untouched by the archive tests (SR-M-2)
const PROJ_BR = nsId(NS, 36) // B's archived project (SR-M-2)
const PROJ_CD = nsId(NS, 37) // A's archived project of SEN_CD: unarchive waits on the senior lock
const PROJ_CD2 = nsId(NS, 38) // A's archived project of SEN_CD: its senior changes under the wait
const PROJ_SH = nsId(NS, 60) // live project of SEN_SH with a pending share change (approve race)
const PROJ_SHR = nsId(NS, 61) // live project of SEN_SH with a pending share change (reject race)
const PROJ_ADM = nsId(NS, 62) // live project whose senior is the ADMIN (SR-M-4)
const PROJ_RX = nsId(NS, 63) // A's live project an ADMIN moves to B while A archives it (CR-H-4)
const PROJ_LV = nsId(NS, 64) // A's own live FOP project (senior = A): the SR-M-2 control
const PROJ_UX = nsId(NS, 65) // archived project of ADMIN X (SR-M-7)
const PROJ_UY = nsId(NS, 66) // archived project of ADMIN Y (SR-M-7)
const PROJ_MS = nsId(NS, 67) // archived project of ADMIN X, manager share set while it unarchives (SR-M-8)
const PROJECTS = [
  PROJ_TO_A,
  PROJ_TO_B,
  PROJ_LIVE,
  PROJ_A1,
  PROJ_B,
  PROJ_B2,
  PROJ_AC,
  PROJ_AX,
  PROJ_AR,
  PROJ_BR,
  PROJ_CD,
  PROJ_CD2,
  PROJ_SH,
  PROJ_SHR,
  PROJ_ADM,
  PROJ_RX,
  PROJ_LV,
  PROJ_UX,
  PROJ_UY,
  PROJ_MS,
]
const TX_PEND_A = nsId(NS, 40) // pending income to senior A1 on A's project: A's snapshot
const TX_PEND_B = nsId(NS, 41) // pending income to senior A1 on B's project: B's snapshot
const TX_ARCH_A = nsId(NS, 42) // paid income on A's archived project: A's snapshot
const TX_ARCH_B = nsId(NS, 43) // paid income on B's archived project: B's snapshot
const TXS = [TX_PEND_A, TX_PEND_B, TX_ARCH_A, TX_ARCH_B]
const DOC_CON_A = nsId(NS, 50) // CONTRACT of A's archived project
const DOC_CON_B = nsId(NS, 51) // CONTRACT of B's archived project
const DOCS = [DOC_CON_A, DOC_CON_B]

const is2xx = (res: HttpResult) => res.status >= 200 && res.status < 300

describe.skipIf(!hasDatabaseUrl())(
  '#1615 g3 — MANAGER archive / unarchive / impact over HTTP',
  () => {
    let app: ManagerDenyApp
    const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
    const archivedAt = async (table: 'projects' | 'teams' | 'users', id: string) =>
      (await q(`SELECT archived_at FROM ${table} WHERE id = $1`, [id])).rows[0]?.archived_at ?? null

    async function cleanup(): Promise<void> {
      await q(`DELETE FROM notifications WHERE subject_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM project_finance_settings WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [USERS])
      await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
      await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [PROJECTS])
      await q(
        `DELETE FROM transactions WHERE id = ANY($1::uuid[]) OR project_id = ANY($2::uuid[])`,
        [TXS, PROJECTS],
      )
      await q(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [DOCS])
      await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
      await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
      await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [USERS])
      await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
    }

    beforeAll(async () => {
      app = await bootManagerDenyApp(NS)
      await cleanup()
      const mgrA = app.manager.id
      const mgrB = app.otherManager.id
      const roles: [string, string][] = [
        [SEN_A1, 'SENIOR'],
        [J_A1, 'JUNIOR'],
        [SEN_A2, 'SENIOR'],
        [SEN_B, 'SENIOR'],
        [SEN_AC, 'SENIOR'],
        [SEN_BX, 'SENIOR'],
        [DROP_A, 'DROP'],
        [SEN_CD, 'SENIOR'],
        [SEN_CD2, 'SENIOR'],
        [SEN_SH, 'SENIOR'],
        [ADM_X, 'ADMIN'],
        [ADM_Y, 'ADMIN'],
        [SEN_TO_A, 'SENIOR'],
        [SEN_TO_B, 'SENIOR'],
        [SEN_LIVE, 'SENIOR'],
      ]
      for (const [id, role] of roles) {
        await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
          id,
          `${id}@archive.spec`,
          `Archive spec ${role}`,
          role,
        ])
      }
      await q(`UPDATE users SET archived_at = now() WHERE id = ANY($1::uuid[])`, [
        [SEN_AC, SEN_BX, SEN_TO_A, SEN_TO_B],
      ])
      const team = (
        id: string,
        name: string,
        managerId: string,
        archived = false,
        type = 'SENIOR',
      ) =>
        q(
          `INSERT INTO teams (id, name, type, manager_id, archived_at)
         VALUES ($1, $2, $3::team_type, $4, CASE WHEN $5 THEN now() END)`,
          [id, name, type, managerId, archived],
        )
      await team(TEAM_A1, 'Archive A1', mgrA)
      await team(TEAM_A2, 'Archive A2', mgrA)
      await team(TEAM_B, 'Archive B', mgrB)
      await team(TEAM_AC, 'Archive AC', mgrA, true)
      await team(TEAM_BX, 'Archive BX', mgrB, true)
      await team(TEAM_DROP_A, 'Archive drop A', mgrA, false, 'DROP')
      for (const [teamId, userId] of [
        [TEAM_A1, SEN_A1],
        [TEAM_A2, SEN_A2],
        [TEAM_B, SEN_B],
        [TEAM_AC, SEN_AC],
        [TEAM_BX, SEN_BX],
        [TEAM_DROP_A, DROP_A],
      ]) {
        await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
      }
      await team(TEAM_LEFT_B, 'Archive left B', mgrB, true)
      await team(TEAM_JOINED_A, 'Archive joined A', mgrA, true)
      await team(TEAM_LEFT_A, 'Archive left A', mgrA, true)
      await team(TEAM_JOINED_B, 'Archive joined B', mgrB, true)
      await team(TEAM_OLD_A, 'Archive old A', mgrA, true)
      // The team he left comes first, where an unordered first-row lookup lands.
      for (const [teamId, userId, left] of [
        [TEAM_LEFT_B, SEN_TO_A, true],
        [TEAM_JOINED_A, SEN_TO_A, false],
        [TEAM_LEFT_A, SEN_TO_B, true],
        [TEAM_JOINED_B, SEN_TO_B, false],
        [TEAM_OLD_A, SEN_LIVE, false],
      ]) {
        await q(
          `INSERT INTO team_members (team_id, user_id, left_at) VALUES ($1, $2, CASE WHEN $3 THEN now() END)`,
          [teamId, userId, left],
        )
      }
      const project = (id: string, seniorId: string, managerId: string, archived = false) =>
        q(
          `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, archived_at)
         VALUES ($1, $2, 'Archive Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, CASE WHEN $5 THEN now() END)`,
          [id, `Archive ${id.slice(-2)}`, seniorId, managerId, archived],
        )
      await project(PROJ_A1, SEN_A1, mgrA)
      await project(PROJ_B, SEN_B, mgrB)
      await project(PROJ_B2, SEN_A2, mgrB)
      await project(PROJ_AC, SEN_AC, mgrA, true)
      await project(PROJ_AX, SEN_BX, mgrA, true)
      await project(PROJ_TO_A, SEN_TO_A, mgrA, true)
      await project(PROJ_TO_B, SEN_TO_B, mgrA, true)
      await project(PROJ_LIVE, SEN_LIVE, mgrA, true)
      await project(PROJ_CD, SEN_CD, mgrA, true)
      await project(PROJ_CD2, SEN_CD, mgrA, true)
      await project(PROJ_SH, SEN_SH, mgrA)
      await project(PROJ_SHR, SEN_SH, mgrA)
      await project(PROJ_ADM, app.admin.id, mgrA)
      await project(PROJ_RX, SEN_A2, mgrA)
      // The admin-income route takes only the caller's own project (seniorId === self).
      await project(PROJ_LV, mgrA, mgrA)
      await q(`UPDATE projects SET payment_type = 'FOP' WHERE id = $1`, [PROJ_LV])
      await project(PROJ_UX, ADM_X, mgrA, true)
      await project(PROJ_UY, ADM_Y, mgrA, true)
      await project(PROJ_MS, ADM_X, mgrA, true)
      for (const projectId of [PROJ_SH, PROJ_SHR]) {
        await q(`UPDATE projects SET pending_senior_share_percent_override = 30 WHERE id = $1`, [
          projectId,
        ])
        await q(
          `INSERT INTO approvals (subject_type, subject_id, approver_user_id, proposed_by_user_id)
         VALUES ('PROJECT_SENIOR_SHARE', $1, $2, $3)`,
          [projectId, SEN_SH, app.admin.id],
        )
      }
      await app.signContracts([SEN_SH])
      // SEN_SH calls routes himself: onboarded means the active ToS too (CI's db:seed has one).
      await q(
        `INSERT INTO tos_acceptances (user_id, tos_version_id)
         SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
        [SEN_SH],
      )
      await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [PROJ_A1, J_A1])
      const pending = (id: string, projectId: string, managerId: string) =>
        q(
          `INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by, project_id, receiver_id, manager_id)
         VALUES ($1, 'SENIOR_INCOME', 'PENDING', 100, 'USD', now(), to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM'), $2, $3, $4, $5)`,
          [id, app.admin.id, projectId, SEN_A1, managerId],
        )
      await pending(TX_PEND_A, PROJ_A1, mgrA)
      await pending(TX_PEND_B, PROJ_B, mgrB)
      // SR-M-2: one archived project per manager, each with a paid income row and a CONTRACT.
      await project(PROJ_AR, SEN_A1, mgrA, true)
      await project(PROJ_BR, SEN_B, mgrB, true)
      for (const [id, projectId, receiverId, managerId] of [
        [TX_ARCH_A, PROJ_AR, SEN_A1, mgrA],
        [TX_ARCH_B, PROJ_BR, SEN_B, mgrB],
      ]) {
        await q(
          `INSERT INTO transactions (id, type, status, amount, currency, tx_date, period_month, created_by, project_id, receiver_id, manager_id)
         VALUES ($1, 'SENIOR_INCOME', 'PAID', 100, 'USD', now(), to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM'), $2, $3, $4, $5)`,
          [id, app.admin.id, projectId, receiverId, managerId],
        )
      }
      for (const [id, ownerId, projectId] of [
        [DOC_CON_A, SEN_A1, PROJ_AR],
        [DOC_CON_B, SEN_B, PROJ_BR],
      ]) {
        await q(
          `INSERT INTO documents (id, owner_id, project_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
         VALUES ($1, $2, $3, 'CONTRACT', 'contract.pdf', $4, 10, 'application/pdf', $5)`,
          [id, ownerId, projectId, `archive-spec/${id}.pdf`, app.admin.id],
        )
      }
    }, 300_000)

    afterAll(async () => {
      if (app) await cleanup()
      await app?.close()
    })

    it('project impact: his project 200; another manager project 403; the other manager on his 403', async () => {
      const mine = await app.call(app.manager, 'GET', `/api/projects/${PROJ_A1}/archive-impact`)
      expect(mine.status, JSON.stringify(mine.body)).toBe(200)
      expect(mine.body).toEqual({ type: 'project', activeMembersCount: 1 })
      expect(
        deniedReason(await app.call(app.manager, 'GET', `/api/projects/${PROJ_B}/archive-impact`)),
      ).toBeNull()
      const leak = await app.call(
        app.otherManager,
        'GET',
        `/api/projects/${PROJ_A1}/archive-impact`,
      )
      expect(deniedReason(leak)).toBeNull()
      expect(JSON.stringify(leak.body)).not.toContain('activeMembersCount')
    })

    it('project archive + unarchive: his own 2xx (junior leaves); the other manager refused, nothing written', async () => {
      expect(
        deniedReason(await app.call(app.otherManager, 'DELETE', `/api/projects/${PROJ_A1}`)),
      ).toBeNull()
      expect(await archivedAt('projects', PROJ_A1)).toBeNull()
      expect(
        deniedReason(await app.call(app.manager, 'DELETE', `/api/projects/${PROJ_B}`)),
      ).toBeNull()
      expect(await archivedAt('projects', PROJ_B)).toBeNull()

      const archive = await app.call(app.manager, 'DELETE', `/api/projects/${PROJ_A1}`)
      expect(is2xx(archive), JSON.stringify(archive.body)).toBe(true)
      expect(await archivedAt('projects', PROJ_A1)).not.toBeNull()
      const member = await q(`SELECT left_at FROM project_members WHERE project_id = $1`, [PROJ_A1])
      expect(member.rows[0].left_at).not.toBeNull()
      // archived and still his: read-only, a second archive is a state error, not a scope one
      expect((await app.call(app.manager, 'GET', `/api/projects/${PROJ_A1}`)).status).toBe(200)
      expect((await app.call(app.manager, 'DELETE', `/api/projects/${PROJ_A1}`)).status).toBe(400)

      expect(
        deniedReason(
          await app.call(app.otherManager, 'POST', `/api/projects/${PROJ_A1}/unarchive`),
        ),
      ).toBeNull()
      expect(await archivedAt('projects', PROJ_A1)).not.toBeNull()
      const unarchive = await app.call(app.manager, 'POST', `/api/projects/${PROJ_A1}/unarchive`)
      expect(is2xx(unarchive), JSON.stringify(unarchive.body)).toBe(true)
      expect(await archivedAt('projects', PROJ_A1)).toBeNull()
    })

    it('project unarchive cascade: in scope 409 then 2xx with cascade; out of scope 403 before the 409', async () => {
      const ask = await app.call(app.manager, 'POST', `/api/projects/${PROJ_AC}/unarchive`)
      expect(ask.status, JSON.stringify(ask.body)).toBe(409)
      const done = await app.call(
        app.manager,
        'POST',
        `/api/projects/${PROJ_AC}/unarchive?cascade=true`,
      )
      expect(is2xx(done), JSON.stringify(done.body)).toBe(true)
      expect(await archivedAt('projects', PROJ_AC)).toBeNull()
      expect(await archivedAt('users', SEN_AC)).toBeNull()
      expect(await archivedAt('teams', TEAM_AC)).toBeNull()

      for (const url of [
        `/api/projects/${PROJ_AX}/unarchive`,
        `/api/projects/${PROJ_AX}/unarchive?cascade=true`,
      ]) {
        const res = await app.call(app.manager, 'POST', url)
        expect(deniedReason(res)).toBeNull()
        expect(JSON.stringify(res.body)).not.toContain('requiresCascade')
      }
      expect(await archivedAt('projects', PROJ_AX)).not.toBeNull()
      expect(await archivedAt('users', SEN_BX)).not.toBeNull()
      expect(await archivedAt('teams', TEAM_BX)).not.toBeNull()
      // ADMIN control: the same row asks him for the cascade
      expect(
        reachedReason(await app.call(app.admin, 'POST', `/api/projects/${PROJ_AX}/unarchive`), 409),
      ).toBeNull()
    })

    it('SO7-4: the question names the team the restore brings back, not one the senior left', async () => {
      const url = `/api/projects/${PROJ_TO_A}/unarchive`
      // The left team is of manager B: it neither refuses manager A nor is named to anybody.
      for (const actor of [app.admin, app.manager]) {
        const ask = await app.call(actor, 'POST', url)
        expect(ask.status, JSON.stringify(ask.body)).toBe(409)
        expect(ask.body).toMatchObject({
          requiresCascade: true,
          entities: [
            { type: 'user', id: SEN_TO_A },
            { type: 'team', id: TEAM_JOINED_A, name: 'Archive joined A' },
          ],
        })
      }
      const done = await app.call(app.manager, 'POST', `${url}?cascade=true`)
      expect(is2xx(done), JSON.stringify(done.body)).toBe(true)
      expect(await archivedAt('projects', PROJ_TO_A)).toBeNull()
      expect(await archivedAt('users', SEN_TO_A)).toBeNull()
      expect(await archivedAt('teams', TEAM_JOINED_A)).toBeNull()
      expect(await archivedAt('teams', TEAM_LEFT_B)).not.toBeNull()
    })

    it("SO7-4: a manager is refused when the team to restore is another's, though the senior left his", async () => {
      const url = `/api/projects/${PROJ_TO_B}/unarchive`
      for (const u of [url, `${url}?cascade=true`]) {
        const res = await app.call(app.manager, 'POST', u)
        expect(deniedReason(res)).toBeNull()
        expect(JSON.stringify(res.body)).not.toContain('Archive ')
      }
      expect(await archivedAt('projects', PROJ_TO_B)).not.toBeNull()
      expect(await archivedAt('users', SEN_TO_B)).not.toBeNull()
      const ask = await app.call(app.admin, 'POST', url)
      expect(ask.body).toMatchObject({
        entities: [
          { type: 'user', id: SEN_TO_B },
          { type: 'team', id: TEAM_JOINED_B },
        ],
      })
    })

    it('SO7-4: an active senior on an archived team: no question, the team stays archived', async () => {
      const res = await app.call(app.manager, 'POST', `/api/projects/${PROJ_LIVE}/unarchive`)
      expect(is2xx(res), JSON.stringify(res.body)).toBe(true)
      expect(await archivedAt('projects', PROJ_LIVE)).toBeNull()
      expect(await archivedAt('teams', TEAM_OLD_A)).not.toBeNull()
    })

    /**
     * PR #1623 fix round 2 (CD-2): `UserArchiveService.archive(S)` locks the senior row, then writes
     * his project rows. Project unarchive takes the same order (senior, then project), so a
     * transaction holding the senior and then writing the project never deadlocks with it (40P01).
     */
    async function unarchiveUnderSeniorLock(projectId: string, newSenior: string) {
      const holder = await app.pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [SEN_CD])
        const holderPid = (await holder.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid
        const pending = app.call(app.manager, 'POST', `/api/projects/${projectId}/unarchive`)
        // Bounded wait until the unarchive is blocked on a row lock (existence before absence).
        let waiting = 0
        for (let i = 0; i < 200 && waiting === 0; i++) {
          await new Promise((r) => setTimeout(r, 25))
          waiting = (
            await q(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND state = 'active'
                  AND datname = current_database() AND pid <> $1`,
              [holderPid],
            )
          ).rows[0].n
        }
        expect(waiting, 'the unarchive never blocked on the held senior lock').toBeGreaterThan(0)
        let holderError: { code?: string } | null = null
        try {
          // as archive(S) does: the project row written while the senior row is held
          await holder.query(
            `UPDATE projects SET senior_id = $2, updated_at = now() WHERE id = $1`,
            [projectId, newSenior],
          )
          await holder.query('COMMIT')
        } catch (e) {
          holderError = e as { code?: string }
          await holder.query('ROLLBACK')
        }
        return { res: await pending, holderError }
      } finally {
        holder.release()
      }
    }

    it('project unarchive under a held senior lock waits, then completes: no deadlock (CD-2)', async () => {
      const { res, holderError } = await unarchiveUnderSeniorLock(PROJ_CD, SEN_CD)
      expect(holderError?.code, 'the senior-lock holder was the deadlock victim').toBeUndefined()
      expect(is2xx(res), JSON.stringify(res.body)).toBe(true)
      expect(await archivedAt('projects', PROJ_CD)).toBeNull()
    })

    it('project unarchive answers 409 and writes nothing when its senior changed under the lock wait', async () => {
      const { res, holderError } = await unarchiveUnderSeniorLock(PROJ_CD2, SEN_CD2)
      expect(holderError?.code, 'the senior-lock holder was the deadlock victim').toBeUndefined()
      expect(res.status, JSON.stringify(res.body)).toBe(409)
      expect(JSON.stringify(res.body)).not.toContain('requiresCascade')
      expect(await archivedAt('projects', PROJ_CD2)).not.toBeNull()
    })

    /**
     * PR #1623 fix round 3 (SR-M-3 / SR-M-4): one global lock order, the `users` row first, then
     * project rows. The holder plays `UserArchiveService.archive(S)`: S `FOR UPDATE`, then a write of
     * S's project. A request that took the project first and only then referenced S (an audit
     * `actor_id`, `project_finance_settings.updated_by`) closed a cycle with it: 40P01 and a 500.
     */
    async function underUserRowLock(
      userId: string,
      projectId: string,
      fire: () => Promise<HttpResult>,
      holderSql = `UPDATE projects SET updated_at = now() WHERE id = $1`,
    ) {
      const holder = await app.pool.connect()
      let holderError: { code?: string } | null = null
      let waited = false
      try {
        await holder.query('BEGIN')
        await holder.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId])
        const holderPid = (await holder.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid
        const pending = fire()
        // Bounded wait until the request is blocked on a row lock (existence before absence).
        for (let i = 0; i < 200 && !waited; i++) {
          await new Promise((r) => setTimeout(r, 25))
          waited =
            (
              await q(
                `SELECT count(*)::int AS n FROM pg_stat_activity
                  WHERE wait_event_type = 'Lock' AND state = 'active'
                    AND datname = current_database() AND pid <> $1`,
                [holderPid],
              )
            ).rows[0].n > 0
        }
        try {
          await holder.query(holderSql, [projectId])
          await holder.query('COMMIT')
        } catch (e) {
          holderError = e as { code?: string }
          await holder.query('ROLLBACK')
        }
        return { res: await pending, holderError, waited }
      } finally {
        holder.release()
      }
    }

    const approvalStatus = async (projectId: string) =>
      (await q(`SELECT status FROM approvals WHERE subject_id = $1`, [projectId])).rows[0]?.status
    const senior = { id: SEN_SH, email: `${SEN_SH}@archive.spec`, role: 'SENIOR' as const }

    it('SR-M-3: share-change approve under a held senior lock waits, then applies: no deadlock', async () => {
      const { res, holderError, waited } = await underUserRowLock(SEN_SH, PROJ_SH, () =>
        app.call(senior, 'POST', `/api/projects/${PROJ_SH}/senior-share/approve`),
      )
      expect(holderError?.code, 'the senior-lock holder was the deadlock victim').toBeUndefined()
      expect(is2xx(res), JSON.stringify(res.body)).toBe(true)
      expect(waited, 'the approve never waited on the senior row before the project').toBe(true)
      expect(await approvalStatus(PROJ_SH)).toBe('APPROVED')
    })

    it('SR-M-3: share-change reject takes the senior row before the project too', async () => {
      const { res, holderError, waited } = await underUserRowLock(SEN_SH, PROJ_SHR, () =>
        app.call(senior, 'POST', `/api/projects/${PROJ_SHR}/senior-share/reject`, {
          reason: 'lock order spec',
        }),
      )
      expect(holderError?.code, 'the senior-lock holder was the deadlock victim').toBeUndefined()
      expect(is2xx(res), JSON.stringify(res.body)).toBe(true)
      expect(waited, 'the reject never waited on the senior row before the project').toBe(true)
      expect(await approvalStatus(PROJ_SHR)).toBe('REJECTED')
    })

    it('SR-M-4: an ADMIN archives his own project under a held lock on his row: no deadlock', async () => {
      const { res, holderError, waited } = await underUserRowLock(app.admin.id, PROJ_ADM, () =>
        app.call(app.admin, 'DELETE', `/api/projects/${PROJ_ADM}`),
      )
      expect(holderError?.code, 'the actor-lock holder was the deadlock victim').toBeUndefined()
      expect(is2xx(res), JSON.stringify(res.body)).toBe(true)
      expect(waited, 'the archive never waited on the actor row before the project').toBe(true)
      expect(await archivedAt('projects', PROJ_ADM)).not.toBeNull()
    })

    /**
     * PR #1623 fix round 4 (owner decision 2026-12-12): the deadlock class is closed by a bounded
     * retry of the whole transaction on 40P01, not by lock order. Each case below builds the cycle
     * on purpose: the holder blocks every request on its SECOND lock, so all of them hold their
     * first lock when the holder commits. Without the retry Postgres kills one side: a 500.
     */
    async function raceBehindHolder(
      holderSql: string,
      holderParams: unknown[],
      fires: (() => Promise<HttpResult>)[],
    ) {
      const holder = await app.pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query(holderSql, holderParams)
        const holderPid = (await holder.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid
        const pending: Promise<HttpResult>[] = []
        let blocked = 0
        for (const fire of fires) {
          pending.push(fire())
          // Bounded wait until this request too is blocked on a row lock (existence before absence).
          for (let i = 0; i < 200 && blocked < pending.length; i++) {
            await new Promise((r) => setTimeout(r, 25))
            blocked = (
              await q(
                `SELECT count(*)::int AS n FROM pg_stat_activity
                  WHERE wait_event_type = 'Lock' AND state = 'active'
                    AND datname = current_database() AND pid <> $1`,
                [holderPid],
              )
            ).rows[0].n
          }
        }
        await holder.query('COMMIT')
        return { results: await Promise.all(pending), blocked }
      } finally {
        holder.release()
      }
    }
    const adminX = { id: ADM_X, email: `${ADM_X}@archive.spec`, role: 'ADMIN' as const }
    const adminY = { id: ADM_Y, email: `${ADM_Y}@archive.spec`, role: 'ADMIN' as const }

    it('SR-M-6: two ADMINs archive each other: both refused 403 before any lock', async () => {
      // The holder conflicts with every user lock of an archive, so a refusal under lock would queue.
      const { results, blocked } = await raceBehindHolder(
        `SELECT id FROM users WHERE id = ANY($1::uuid[]) FOR NO KEY UPDATE`,
        [[ADM_X, ADM_Y]],
        [
          () => app.call(adminX, 'DELETE', `/api/users/${ADM_Y}`),
          () => app.call(adminY, 'DELETE', `/api/users/${ADM_X}`),
        ],
      )
      expect(blocked, 'a refused archive waits for no locked row').toBe(0)
      for (const res of results) {
        expect(res.status, JSON.stringify(res.body)).toBe(403)
        expect(deniedReason(res)).toBeNull()
        expect((res.body as { code?: string }).code).toBe('CANNOT_ARCHIVE_ANOTHER_ADMIN')
      }
      expect(await archivedAt('users', ADM_X)).toBeNull()
      expect(await archivedAt('users', ADM_Y)).toBeNull()
    })

    it("SR-M-7: two ADMIN seniors unarchive each other's projects: both 2xx, never a 500", async () => {
      // The holder blocks each unarchive on its project, after the senior's FOR UPDATE.
      const { results, blocked } = await raceBehindHolder(
        `SELECT id FROM projects WHERE id = ANY($1::uuid[]) FOR UPDATE`,
        [[PROJ_UX, PROJ_UY]],
        [
          () => app.call(adminX, 'POST', `/api/projects/${PROJ_UY}/unarchive`),
          () => app.call(adminY, 'POST', `/api/projects/${PROJ_UX}/unarchive`),
        ],
      )
      expect(blocked, 'both unarchives were blocked behind the holder').toBe(2)
      for (const res of results) expect(is2xx(res), JSON.stringify(res.body)).toBe(true)
      expect(await archivedAt('projects', PROJ_UX)).toBeNull()
      expect(await archivedAt('projects', PROJ_UY)).toBeNull()
    })

    it('SR-M-8: a project manager-share set races a project unarchive: both 2xx, never a 500', async () => {
      // The setter queues on the project first, so it locks it first and then needs KEY SHARE on
      // ADMIN X, whose row the unarchive (X is the senior) already holds FOR UPDATE.
      const { results, blocked } = await raceBehindHolder(
        `SELECT id FROM projects WHERE id = $1 FOR UPDATE`,
        [PROJ_MS],
        [
          () =>
            app.call(adminX, 'PATCH', `/api/projects/${PROJ_MS}/manager-share`, {
              managerSharePercent: 20,
            }),
          () => app.call(app.admin, 'POST', `/api/projects/${PROJ_MS}/unarchive`),
        ],
      )
      expect(blocked, 'both writers were blocked behind the holder').toBe(2)
      for (const res of results) expect(is2xx(res), JSON.stringify(res.body)).toBe(true)
      const row = (
        await q(`SELECT archived_at, manager_share_percent_override FROM projects WHERE id = $1`, [
          PROJ_MS,
        ])
      ).rows[0]
      expect(row.archived_at).toBeNull()
      expect(row.manager_share_percent_override).toBe(20)
    })

    it('CR-H-4: an ADMIN moves his project to B while A archives it: A is refused, nothing archived, no 500', async () => {
      const holder = await app.pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query(`UPDATE projects SET manager_id = $2 WHERE id = $1`, [
          PROJ_RX,
          app.otherManager.id,
        ])
        const holderPid = (await holder.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid
        const pending = app.call(app.manager, 'DELETE', `/api/projects/${PROJ_RX}`)
        let waited = false
        for (let i = 0; i < 200 && !waited; i++) {
          await new Promise((r) => setTimeout(r, 25))
          waited =
            (
              await q(
                `SELECT count(*)::int AS n FROM pg_stat_activity
                  WHERE wait_event_type = 'Lock' AND state = 'active'
                    AND datname = current_database() AND pid <> $1`,
                [holderPid],
              )
            ).rows[0].n > 0
        }
        await holder.query('COMMIT')
        const res = await pending
        expect(waited, 'the archive never waited on the reassigning write').toBe(true)
        expect(res.status, JSON.stringify(res.body)).not.toBe(500)
        expect([403, 409]).toContain(res.status)
        expect(await archivedAt('projects', PROJ_RX)).toBeNull()
      } finally {
        holder.release()
      }
    })

    it('team impact: his team 200; a cascade out of his scope 403; another manager team 403', async () => {
      const mine = await app.call(app.manager, 'GET', `/api/teams/${TEAM_A1}/archive-impact`)
      expect(mine.status, JSON.stringify(mine.body)).toBe(200)
      expect(
        deniedReason(await app.call(app.manager, 'GET', `/api/teams/${TEAM_A2}/archive-impact`)),
      ).toBeNull()
      expect(
        deniedReason(await app.call(app.manager, 'GET', `/api/teams/${TEAM_B}/archive-impact`)),
      ).toBeNull()
      expect(
        deniedReason(
          await app.call(app.otherManager, 'GET', `/api/teams/${TEAM_A1}/archive-impact`),
        ),
      ).toBeNull()
    })

    it('team archive: a cascade out of his scope 403, nothing archived; another manager team 403', async () => {
      expect(
        deniedReason(await app.call(app.manager, 'DELETE', `/api/teams/${TEAM_A2}`)),
      ).toBeNull()
      expect(await archivedAt('teams', TEAM_A2)).toBeNull()
      expect(await archivedAt('users', SEN_A2)).toBeNull()
      expect(await archivedAt('projects', PROJ_B2)).toBeNull()
      expect(deniedReason(await app.call(app.manager, 'DELETE', `/api/teams/${TEAM_B}`))).toBeNull()
      expect(await archivedAt('teams', TEAM_B)).toBeNull()
      expect(
        deniedReason(await app.call(app.otherManager, 'DELETE', `/api/teams/${TEAM_A1}`)),
      ).toBeNull()
      expect(await archivedAt('teams', TEAM_A1)).toBeNull()
    })

    it('team archive + unarchive: his own 2xx; archived it reads but refuses an edit; the other manager refused', async () => {
      const archive = await app.call(app.manager, 'DELETE', `/api/teams/${TEAM_A1}`)
      expect(is2xx(archive), JSON.stringify(archive.body)).toBe(true)
      expect(await archivedAt('teams', TEAM_A1)).not.toBeNull()
      expect(await archivedAt('users', SEN_A1)).not.toBeNull()
      expect(await archivedAt('projects', PROJ_A1)).not.toBeNull()

      expect((await app.call(app.manager, 'GET', `/api/teams/${TEAM_A1}`)).status).toBe(200)
      expect(
        deniedReason(await app.call(app.manager, 'PATCH', `/api/teams/${TEAM_A1}`, { name: 'x' })),
      ).toBeNull()
      expect(
        deniedReason(await app.call(app.otherManager, 'POST', `/api/teams/${TEAM_A1}/unarchive`)),
      ).toBeNull()
      expect(await archivedAt('teams', TEAM_A1)).not.toBeNull()

      const unarchive = await app.call(app.manager, 'POST', `/api/teams/${TEAM_A1}/unarchive`)
      expect(is2xx(unarchive), JSON.stringify(unarchive.body)).toBe(true)
      expect(await archivedAt('teams', TEAM_A1)).toBeNull()
      expect(await archivedAt('users', SEN_A1)).toBeNull()
      // the cascade never brings his projects back: that stays an explicit project unarchive
      expect(await archivedAt('projects', PROJ_A1)).not.toBeNull()
      const project = await app.call(app.manager, 'POST', `/api/projects/${PROJ_A1}/unarchive`)
      expect(is2xx(project), JSON.stringify(project.body)).toBe(true)
    })

    it('drop team: his archive and unarchive 2xx, the drop with it; the other manager refused first', async () => {
      expect(
        deniedReason(await app.call(app.otherManager, 'DELETE', `/api/teams/${TEAM_DROP_A}`)),
      ).toBeNull()
      const archive = await app.call(app.manager, 'DELETE', `/api/teams/${TEAM_DROP_A}`)
      expect(is2xx(archive), JSON.stringify(archive.body)).toBe(true)
      expect(await archivedAt('teams', TEAM_DROP_A)).not.toBeNull()
      expect(
        deniedReason(
          await app.call(app.otherManager, 'POST', `/api/teams/${TEAM_DROP_A}/unarchive`),
        ),
      ).toBeNull()
      expect(await archivedAt('teams', TEAM_DROP_A)).not.toBeNull()
      expect(await archivedAt('users', DROP_A)).not.toBeNull()
      const back = await app.call(app.manager, 'POST', `/api/teams/${TEAM_DROP_A}/unarchive`)
      expect(is2xx(back), JSON.stringify(back.body)).toBe(true)
      expect(await archivedAt('teams', TEAM_DROP_A)).toBeNull()
      expect(await archivedAt('users', DROP_A)).toBeNull()
    })

    it('user impact: in scope 200 with only his money; out of scope and the other manager 403', async () => {
      const mine = await app.call(app.manager, 'GET', `/api/users/${SEN_A1}/archive-impact`)
      expect(mine.status, JSON.stringify(mine.body)).toBe(200)
      const pendingIds = (
        mine.body as { pendingTransactions: { id: string }[] }
      ).pendingTransactions.map((t) => t.id)
      expect(pendingIds).toEqual([TX_PEND_A])
      const admin = await app.call(app.admin, 'GET', `/api/users/${SEN_A1}/archive-impact`)
      const adminIds = (
        admin.body as { pendingTransactions: { id: string }[] }
      ).pendingTransactions.map((t) => t.id)
      expect(adminIds.sort()).toEqual([TX_PEND_A, TX_PEND_B].sort())

      expect(
        deniedReason(await app.call(app.manager, 'GET', `/api/users/${SEN_A2}/archive-impact`)),
      ).toBeNull()
      expect(
        deniedReason(await app.call(app.manager, 'GET', `/api/users/${SEN_B}/archive-impact`)),
      ).toBeNull()
      const leak = await app.call(app.otherManager, 'GET', `/api/users/${SEN_A1}/archive-impact`)
      expect(deniedReason(leak)).toBeNull()
      expect(JSON.stringify(leak.body)).not.toContain(TX_PEND_A)
    })

    // Review round 1 on PR #1623 (SR-M-2): the archived-project money and contract reads open only
    // his own archived project; another manager's archived project stays hidden.
    it("transactions: his archived project's row reads (list + by id); another manager's archived one does not", async () => {
      const list = await app.call(app.manager, 'GET', '/api/transactions')
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      expect(JSON.stringify(list.body)).toContain(TX_ARCH_A)
      expect(JSON.stringify(list.body)).not.toContain(TX_ARCH_B)
      const byProject = await app.call(app.manager, 'GET', `/api/transactions?projectId=${PROJ_BR}`)
      expect(JSON.stringify(byProject.body)).not.toContain(TX_ARCH_B)
      expect((await app.call(app.manager, 'GET', `/api/transactions/${TX_ARCH_A}`)).status).toBe(
        200,
      )
      expect((await app.call(app.manager, 'GET', `/api/transactions/${TX_ARCH_B}`)).status).toBe(
        403,
      )
      // mirror: B reads his archived row, not A's
      expect(
        (await app.call(app.otherManager, 'GET', `/api/transactions/${TX_ARCH_B}`)).status,
      ).toBe(200)
      expect(
        (await app.call(app.otherManager, 'GET', `/api/transactions/${TX_ARCH_A}`)).status,
      ).toBe(403)
    })

    it("SR-M-2: a cash write on his archived project is refused; that project's finance rows still read 200", async () => {
      const notes = 'g3-archived-project-income'
      const write = await app.call(app.manager, 'POST', '/api/transactions/admin-income', {
        idempotencyKey: randomUUID(),
        projectId: PROJ_AR,
        amount: 100,
        currency: 'USD',
        receiptExternalUrl: 'https://example.com/g3-archived-project-income',
        notes,
      })
      expect(deniedReason(write)).toBeNull()
      expect((write.body as { code?: string }).code).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      expect((await q(`SELECT id FROM transactions WHERE notes = $1`, [notes])).rows).toEqual([])
      const rows = await app.call(app.manager, 'GET', `/api/transactions?projectId=${PROJ_AR}`)
      expect(rows.status, JSON.stringify(rows.body)).toBe(200)
      expect(JSON.stringify(rows.body)).toContain(TX_ARCH_A)
      expect((await app.call(app.manager, 'GET', `/api/transactions/${TX_ARCH_A}`)).status).toBe(
        200,
      )
      // Control: the same write on his own live project succeeds, and fails with the same scope 403
      // once that project is archived, so the refusal above is the archive clause.
      const income = (notes: string) =>
        app.call(app.manager, 'POST', '/api/transactions/admin-income', {
          idempotencyKey: randomUUID(),
          projectId: PROJ_LV,
          amount: 100,
          currency: 'USD',
          receiptExternalUrl: `https://example.com/${notes}`,
          notes,
        })
      const live = await income('g3-live-project-income')
      expect(live.status, JSON.stringify(live.body)).toBe(201)
      await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJ_LV])
      const archived = await income('g3-live-project-income-archived')
      expect(deniedReason(archived)).toBeNull()
      expect((archived.body as { code?: string }).code).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      expect(
        (
          await q(`SELECT notes FROM transactions WHERE notes LIKE 'g3-live-project-income%'`)
        ).rows.map((r) => r.notes),
      ).toEqual(['g3-live-project-income'])
    })

    it("documents: his archived project's CONTRACT is listed and downloadable; another manager's is not", async () => {
      const list = await app.call(app.manager, 'GET', '/api/documents?category=CONTRACT')
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      expect(JSON.stringify(list.body)).toContain(DOC_CON_A)
      expect(JSON.stringify(list.body)).not.toContain(DOC_CON_B)
      const adminMine = await app.call(app.admin, 'GET', `/api/documents/${DOC_CON_A}/download`)
      const mine = await app.call(app.manager, 'GET', `/api/documents/${DOC_CON_A}/download`)
      expect(mine.status).not.toBe(404)
      expect(mine.status).toBe(adminMine.status)
      const foreign = await app.call(app.manager, 'GET', `/api/documents/${DOC_CON_B}/download`)
      expect(foreign.status).toBe(404)
      expect(foreign.body).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' })
    })
  },
)
