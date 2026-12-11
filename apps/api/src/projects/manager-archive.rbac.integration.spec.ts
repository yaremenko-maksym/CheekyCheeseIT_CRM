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
const USERS = [SEN_A1, J_A1, SEN_A2, SEN_B, SEN_AC, SEN_BX, DROP_A, SEN_CD, SEN_CD2]
const TEAM_A1 = nsId(NS, 20)
const TEAM_A2 = nsId(NS, 21)
const TEAM_B = nsId(NS, 22)
const TEAM_AC = nsId(NS, 23)
const TEAM_BX = nsId(NS, 24)
const TEAM_DROP_A = nsId(NS, 25)
const TEAMS = [TEAM_A1, TEAM_A2, TEAM_B, TEAM_AC, TEAM_BX, TEAM_DROP_A]
const PROJ_A1 = nsId(NS, 30)
const PROJ_B = nsId(NS, 31)
const PROJ_B2 = nsId(NS, 32)
const PROJ_AC = nsId(NS, 33)
const PROJ_AX = nsId(NS, 34)
const PROJ_AR = nsId(NS, 35) // A's archived project, untouched by the archive tests (SR-M-2)
const PROJ_BR = nsId(NS, 36) // B's archived project (SR-M-2)
const PROJ_CD = nsId(NS, 37) // A's archived project of SEN_CD: unarchive waits on the senior lock
const PROJ_CD2 = nsId(NS, 38) // A's archived project of SEN_CD: its senior changes under the wait
const PROJECTS = [PROJ_A1, PROJ_B, PROJ_B2, PROJ_AC, PROJ_AX, PROJ_AR, PROJ_BR, PROJ_CD, PROJ_CD2]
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
      await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [USERS])
      await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
      await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM transactions WHERE id = ANY($1::uuid[])`, [TXS])
      await q(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [DOCS])
      await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
      await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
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
      ]
      for (const [id, role] of roles) {
        await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
          id,
          `${id}@archive.spec`,
          `Archive spec ${role}`,
          role,
        ])
      }
      await q(`UPDATE users SET archived_at = now() WHERE id = ANY($1::uuid[])`, [[SEN_AC, SEN_BX]])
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
      await project(PROJ_CD, SEN_CD, mgrA, true)
      await project(PROJ_CD2, SEN_CD, mgrA, true)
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

    it('drop team: his archive 2xx; the unarchive keeps its 404; the other manager refused first', async () => {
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
      expect(
        (await app.call(app.manager, 'POST', `/api/teams/${TEAM_DROP_A}/unarchive`)).status,
      ).toBe(404)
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
