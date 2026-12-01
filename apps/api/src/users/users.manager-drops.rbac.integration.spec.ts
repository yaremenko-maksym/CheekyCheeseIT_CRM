import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3, part 2a over the real app: a MANAGER creates and archives DROP users
 * (design §5 "Create users", RBAC checklist `createDrop` / `archiveDrop`). In scope it answers 2xx
 * and writes; out of scope it answers 403 and writes nothing. The payout requisites in his body are
 * not stored (they stay ADMIN-only, as on his `POST /users`).
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - HR_A: in A's team — exclusively A's; HR_B: in B's team;
 * - DROP_A: in A's drop team with SENIOR_DA, the drop of A's project PROJ_DA — archive in scope;
 * - DROP_A2: alone in A's second drop team — archived through `DELETE /users/:id`;
 * - DROP_X: in A's drop team but the drop of B's project PROJ_XB — the cascade leaves his scope;
 * - DROP_B: in B's drop team.
 */

const NS = 'b2a1000f-000f'
const HR_A = nsId(NS, 10)
const HR_B = nsId(NS, 11)
const DROP_A = nsId(NS, 12)
const DROP_A2 = nsId(NS, 13)
const DROP_X = nsId(NS, 14)
const DROP_B = nsId(NS, 15)
const SENIOR_DA = nsId(NS, 16)
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const DTEAM_A = nsId(NS, 22)
const DTEAM_A2 = nsId(NS, 23)
const DTEAM_X = nsId(NS, 24)
const DTEAM_B = nsId(NS, 25)
const PROJ_DA = nsId(NS, 30)
const PROJ_XB = nsId(NS, 31)
const USERS = [HR_A, HR_B, DROP_A, DROP_A2, DROP_X, DROP_B, SENIOR_DA]
const TEAMS = [TEAM_A, TEAM_B, DTEAM_A, DTEAM_A2, DTEAM_X, DTEAM_B]
const PROJECTS = [PROJ_DA, PROJ_XB]
const DOMAIN = '@mdrops.spec'

const codeOf = (body: unknown) => (body as { code?: string } | null)?.code
const dropBody = (local: string, over: Record<string, unknown> = {}) => ({
  email: `${local}${DOMAIN}`,
  displayName: `Mdrops ${local}`,
  legalFullName: 'Шевченко Тарас Григорович',
  hrIds: [HR_A],
  ...over,
})

describe.skipIf(!hasDatabaseUrl())(
  'users — MANAGER drop create / archive over HTTP (PR 3 p2a)',
  () => {
    let app: ManagerDenyApp
    let mgrA: Session
    let mgrB: Session

    const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
    const byEmail = async (local: string) =>
      (
        await q(
          `SELECT id, role::text AS role, created_by_id, payment_method, wallet_usdt_erc20, bank_uah_iban
           FROM users WHERE email = $1`,
          [`${local}${DOMAIN}`],
        )
      ).rows[0] as Record<string, unknown> | undefined
    const archivedAt = async (table: 'projects' | 'teams' | 'users', id: string) =>
      (await q(`SELECT archived_at AS v FROM ${table} WHERE id = $1`, [id])).rows[0]?.v as unknown
    const activeTeamMembers = async (teamId: string) =>
      (
        await q(
          `SELECT user_id FROM team_members WHERE team_id = $1 AND left_at IS NULL ORDER BY user_id`,
          [teamId],
        )
      ).rows.map((r: { user_id: string }) => r.user_id)

    async function cleanup(): Promise<void> {
      const created = (
        await q(`SELECT id FROM users WHERE email LIKE $1`, [`%${DOMAIN}`])
      ).rows.map((r: { id: string }) => r.id)
      const users = [...USERS, ...created]
      const teams = [
        ...TEAMS,
        ...(
          await q(`SELECT DISTINCT team_id FROM team_members WHERE user_id = ANY($1::uuid[])`, [
            created,
          ])
        ).rows.map((r: { team_id: string }) => r.team_id),
      ]
      const all = [...users, mgrA?.id, mgrB?.id, app?.admin.id].filter(Boolean)
      await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [all])
      await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [teams])
      await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
      await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [teams])
      await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [teams])
      await q(`DELETE FROM user_emails WHERE user_id = ANY($1::uuid[])`, [users])
      await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users])
    }

    beforeAll(async () => {
      app = await bootManagerDenyApp(NS)
      mgrA = app.manager
      mgrB = app.otherManager
      await cleanup()
      for (const [id, role] of [
        [HR_A, 'HR'],
        [HR_B, 'HR'],
        [DROP_A, 'DROP'],
        [DROP_A2, 'DROP'],
        [DROP_X, 'DROP'],
        [DROP_B, 'DROP'],
        [SENIOR_DA, 'SENIOR'],
      ]) {
        await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
          id,
          `${id}${DOMAIN}`,
          `Mdrops ${role}`,
          role,
        ])
      }
      await q(
        `INSERT INTO teams (id, name, manager_id, type) VALUES
         ($1, 'Mdrops A', $7, 'SENIOR'), ($2, 'Mdrops B', $8, 'SENIOR'),
         ($3, 'Mdrops drop A', $7, 'DROP'), ($4, 'Mdrops drop A2', $7, 'DROP'),
         ($5, 'Mdrops drop X', $7, 'DROP'), ($6, 'Mdrops drop B', $8, 'DROP')`,
        [TEAM_A, TEAM_B, DTEAM_A, DTEAM_A2, DTEAM_X, DTEAM_B, mgrA.id, mgrB.id],
      )
      for (const [team, u] of [
        [TEAM_A, HR_A],
        [TEAM_B, HR_B],
        [DTEAM_A, DROP_A],
        [DTEAM_A, SENIOR_DA],
        [DTEAM_A2, DROP_A2],
        [DTEAM_X, DROP_X],
        [DTEAM_B, DROP_B],
      ]) {
        await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
      }
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, drop_id, rate, status, manager_id)
       VALUES ($1, 'Mdrops DA', 'Mdrops Co', 'Other', now(), $2, $3, 1000, 'ACTIVE', $4),
              ($5, 'Mdrops XB', 'Mdrops Co', 'Other', now(), $2, $6, 1000, 'ACTIVE', $7)`,
        [PROJ_DA, SENIOR_DA, DROP_A, mgrA.id, PROJ_XB, DROP_X, mgrB.id],
      )
    }, 300_000)

    afterAll(async () => {
      if (app) await cleanup()
      await app?.close()
    })

    describe('POST /users/drops', () => {
      it('his HRs: 201, the drop and its team are his, requisites not stored', async () => {
        const res = await app.call(
          mgrA,
          'POST',
          '/api/users/drops',
          dropBody('new-drop', {
            paymentMethod: 'USDT_ERC20',
            walletUsdtErc20: `0x${'a'.repeat(40)}`,
            bankUahIban: `UA${'1'.repeat(27)}`,
          }),
        )
        expect(res.status, JSON.stringify(res.body)).toBe(201)
        const row = await byEmail('new-drop')
        expect(row).toEqual({
          id: expect.any(String),
          role: 'DROP',
          created_by_id: mgrA.id,
          payment_method: null,
          wallet_usdt_erc20: null,
          bank_uah_iban: null,
        })
        // Review round 1 (SR-H-1): the answer is his profile-view projection, never the raw row.
        const created = res.body as { teamId: string; user: Record<string, unknown> }
        expect(created.user).toMatchObject({ id: row!['id'], role: 'DROP' })
        expect(created.user).not.toHaveProperty('googleId')
        // Value level: the requisites he sent are not echoed back.
        const sent = [`0x${'a'.repeat(40)}`, `UA${'1'.repeat(27)}`]
        for (const v of sent) expect(JSON.stringify(res.body)).not.toContain(v)
        const teamId = created.teamId
        const team = (
          await q(`SELECT manager_id, type::text AS type FROM teams WHERE id = $1`, [teamId])
        ).rows[0]
        expect(team).toEqual({ manager_id: mgrA.id, type: 'DROP' })
        expect(await activeTeamMembers(teamId)).toEqual([HR_A, row!['id']].sort())
        // In his read scope, out of the other manager's.
        // The drop fills his requisites later (OQ-8); with real values in the row his read still
        // carries none of them.
        const hidden = [`0x${'c'.repeat(40)}`, `UA${'2'.repeat(27)}`, '1234509876', 'mdrops-google']
        await q(
          `UPDATE users SET wallet_usdt_erc20 = $2, bank_uah_iban = $3, bank_uah_rnokpp = $4, google_id = $5
           WHERE id = $1`,
          [row!['id'], ...hidden],
        )
        const own = await app.call(mgrA, 'GET', `/api/users/${String(row!['id'])}`)
        expect(own.status).toBe(200)
        for (const v of hidden) expect(JSON.stringify(own.body), v).not.toContain(v)
        const other = await app.call(mgrB, 'GET', `/api/users/${String(row!['id'])}`)
        expect(deniedReason(other)).toBeNull()
      })

      it('an HR that is not exclusively his: 403 MANAGER_USER_NOT_EXCLUSIVE, nothing written', async () => {
        const res = await app.call(
          mgrA,
          'POST',
          '/api/users/drops',
          dropBody('drop-hr-b', { hrIds: [HR_A, HR_B] }),
        )
        expect(deniedReason(res)).toBeNull()
        expect(res.status).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
        expect(await byEmail('drop-hr-b')).toBeUndefined()
      })

      it('the scope refusal answers before the email check: 403, not 409', async () => {
        const res = await app.call(mgrA, 'POST', '/api/users/drops', {
          ...dropBody('x'),
          email: `${HR_A}${DOMAIN}`,
          hrIds: [HR_B],
        })
        expect(res.status).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      })

      it('no legal full name: 400, nothing written', async () => {
        const res = await app.call(mgrA, 'POST', '/api/users/drops', {
          ...dropBody('drop-no-legal'),
          legalFullName: undefined,
        })
        expect(res.status).toBe(400)
        expect(JSON.stringify(res.body)).toContain('LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT')
        expect(await byEmail('drop-no-legal')).toBeUndefined()
      })

      it('ADMIN still stores the requisites and leaves the team unassigned', async () => {
        const res = await app.call(
          app.admin,
          'POST',
          '/api/users/drops',
          dropBody('admin-drop', {
            paymentMethod: 'USDT_ERC20',
            walletUsdtErc20: `0x${'b'.repeat(40)}`,
          }),
        )
        expect(res.status, JSON.stringify(res.body)).toBe(201)
        expect(await byEmail('admin-drop')).toMatchObject({
          payment_method: 'USDT_ERC20',
          wallet_usdt_erc20: `0x${'b'.repeat(40)}`,
          created_by_id: null,
        })
        const teamId = (res.body as { teamId: string }).teamId
        const team = (await q(`SELECT manager_id FROM teams WHERE id = $1`, [teamId])).rows[0]
        expect(team).toEqual({ manager_id: null })
      })
    })

    describe('DELETE /users/drops/:id', () => {
      it('a drop whose cascade is out of his scope: 403 MANAGER_ARCHIVE_OUT_OF_SCOPE, nothing changed', async () => {
        const res = await app.call(mgrA, 'DELETE', `/api/users/drops/${DROP_X}`)
        expect(deniedReason(res)).toBeNull()
        expect(res.status).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
        expect(await archivedAt('users', DROP_X)).toBeNull()
        expect(await archivedAt('teams', DTEAM_X)).toBeNull()
        expect(await archivedAt('projects', PROJ_XB)).toBeNull()
      })

      it("the other manager's drop: 403, nothing changed", async () => {
        const res = await app.call(mgrA, 'DELETE', `/api/users/drops/${DROP_B}`)
        expect(res.status).toBe(403)
        expect(await archivedAt('users', DROP_B)).toBeNull()
        expect(await archivedAt('teams', DTEAM_B)).toBeNull()
      })

      it('his drop: 200, drop, drop team and drop project archived, the senior detached', async () => {
        const res = await app.call(mgrA, 'DELETE', `/api/users/drops/${DROP_A}`)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await archivedAt('users', DROP_A)).not.toBeNull()
        expect(await archivedAt('teams', DTEAM_A)).not.toBeNull()
        expect(await archivedAt('projects', PROJ_DA)).not.toBeNull()
        expect(await archivedAt('users', SENIOR_DA)).toBeNull()
      })
    })

    describe('DELETE /users/:id on a DROP', () => {
      it("the other manager cannot archive A's drop: 403, nothing changed", async () => {
        const res = await app.call(mgrB, 'DELETE', `/api/users/${DROP_A2}`)
        expect(res.status).toBe(403)
        expect(await archivedAt('users', DROP_A2)).toBeNull()
      })

      it('a drop whose cascade is out of his scope: 403, nothing changed', async () => {
        const res = await app.call(mgrA, 'DELETE', `/api/users/${DROP_X}`)
        expect(res.status).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
        expect(await archivedAt('users', DROP_X)).toBeNull()
      })

      it('his drop: 200, drop and drop team archived', async () => {
        const res = await app.call(mgrA, 'DELETE', `/api/users/${DROP_A2}`)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await archivedAt('users', DROP_A2)).not.toBeNull()
        expect(await archivedAt('teams', DTEAM_A2)).not.toBeNull()
      })
    })
  },
)
