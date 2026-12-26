import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
 * - DROP_B: in B's drop team;
 * - DROP_R / DROP_R2: each a member of A's regular team TEAM_A (joined first) and of his own drop
 *   team — the archive closes the regular membership and archives only the drop team (SO-2);
 *   DROP_R2 is the drop of A's live project PROJ_R2, so archiving DROP_R must leave both alone;
 * - DROP_N: in A's drop team DTEAM_N; A adds him to TEAM_A through the API (a third drop on a
 *   regular team, OQ-7), and is refused on A's empty drop team DTEAM_E (one live drop team each);
 *   he also keeps an active row on A's archived old drop team DTEAM_OLD (SR-R4-L-2);
 * - PROJ_B: B's live project with DROP_B as its drop (SPEC-L-7: archiving DROP_A leaves it alone).
 */

const NS = 'b2a1000f-000f'
const HR_A = nsId(NS, 10)
const HR_B = nsId(NS, 11)
const DROP_A = nsId(NS, 12)
const DROP_A2 = nsId(NS, 13)
const DROP_X = nsId(NS, 14)
const DROP_B = nsId(NS, 15)
const SENIOR_DA = nsId(NS, 16)
const DROP_R = nsId(NS, 17)
const DROP_R2 = nsId(NS, 18)
const DROP_N = nsId(NS, 19)
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const DTEAM_A = nsId(NS, 22)
const DTEAM_A2 = nsId(NS, 23)
const DTEAM_X = nsId(NS, 24)
const DTEAM_B = nsId(NS, 25)
const DTEAM_R = nsId(NS, 26)
const DTEAM_R2 = nsId(NS, 27)
const DTEAM_N = nsId(NS, 28)
const DTEAM_E = nsId(NS, 29)
const PROJ_DA = nsId(NS, 30)
const PROJ_XB = nsId(NS, 31)
const PROJ_B = nsId(NS, 32)
const PROJ_R2 = nsId(NS, 33)
const DTEAM_OLD = nsId(NS, 34)
// Round 5 (SO-R4-2): an archived drop with no team, and an empty live drop team of manager A.
const DROP_ARC = nsId(NS, 35)
const DTEAM_Z = nsId(NS, 36)
const USERS = [
  ...[HR_A, HR_B, DROP_A, DROP_A2, DROP_X, DROP_B, SENIOR_DA, DROP_R, DROP_R2, DROP_N],
  DROP_ARC,
]
const TEAMS = [
  ...[TEAM_A, TEAM_B, DTEAM_A, DTEAM_A2, DTEAM_X, DTEAM_B],
  ...[DTEAM_R, DTEAM_R2, DTEAM_N, DTEAM_E, DTEAM_OLD, DTEAM_Z],
]
const PROJECTS = [PROJ_DA, PROJ_XB, PROJ_B, PROJ_R2]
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
          `SELECT id, role::text AS role, created_by_id, payment_method, wallet_usdt_erc20, bank_uah_iban, locale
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
      // One MANAGER makes all the creates `@AdminWriteThrottle` allows in a minute; a new case adds one.
      vi.stubEnv('THROTTLE_RELAXED', 'true')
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
        [DROP_R, 'DROP'],
        [DROP_R2, 'DROP'],
        [DROP_N, 'DROP'],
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
         ($5, 'Mdrops drop X', $7, 'DROP'), ($6, 'Mdrops drop B', $8, 'DROP'),
         ($9, 'Mdrops drop R', $7, 'DROP'), ($10, 'Mdrops drop R2', $7, 'DROP'),
         ($11, 'Mdrops drop N', $7, 'DROP'), ($12, 'Mdrops drop E', $7, 'DROP')`,
        [
          ...[TEAM_A, TEAM_B, DTEAM_A, DTEAM_A2, DTEAM_X, DTEAM_B, mgrA.id, mgrB.id],
          ...[DTEAM_R, DTEAM_R2, DTEAM_N, DTEAM_E],
        ],
      )
      // The regular membership is the older row, so an unfiltered "first membership" lookup lands on it.
      await q(
        `INSERT INTO team_members (team_id, user_id, joined_at) VALUES
         ($1, $2, now() - interval '2 days'), ($1, $3, now() - interval '2 days'),
         ($4, $2, now() - interval '1 day'), ($5, $3, now() - interval '1 day')`,
        [TEAM_A, DROP_R, DROP_R2, DTEAM_R, DTEAM_R2],
      )
      for (const [team, u] of [
        [TEAM_A, HR_A],
        [TEAM_B, HR_B],
        [DTEAM_A, DROP_A],
        [DTEAM_A, SENIOR_DA],
        [DTEAM_A2, DROP_A2],
        [DTEAM_X, DROP_X],
        [DTEAM_B, DROP_B],
        [DTEAM_N, DROP_N],
      ]) {
        await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
      }
      await q(
        `INSERT INTO teams (id, name, manager_id, type, archived_at) VALUES ($1, 'Mdrops drop old', $2, 'DROP', now())`,
        [DTEAM_OLD, mgrA.id],
      )
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [DTEAM_OLD, DROP_N])
      await q(
        `INSERT INTO users (id, email, display_name, role, archived_at) VALUES ($1, $2, 'Mdrops arc', 'DROP', now())`,
        [DROP_ARC, `${DROP_ARC}${DOMAIN}`],
      )
      await q(
        `INSERT INTO teams (id, name, manager_id, type) VALUES ($1, 'Mdrops drop Z', $2, 'DROP')`,
        [DTEAM_Z, mgrA.id],
      )
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, drop_id, rate, status, manager_id)
       VALUES ($1, 'Mdrops DA', 'Mdrops Co', 'Other', now(), $2, $3, 1000, 'ACTIVE', $4),
              ($5, 'Mdrops XB', 'Mdrops Co', 'Other', now(), $2, $6, 1000, 'ACTIVE', $7),
              ($8, 'Mdrops B', 'Mdrops Co', 'Other', now(), $2, $9, 1000, 'ACTIVE', $7),
              ($10, 'Mdrops R2', 'Mdrops Co', 'Other', now(), $2, $11, 1000, 'ACTIVE', $4)`,
        [
          PROJ_DA,
          SENIOR_DA,
          DROP_A,
          mgrA.id,
          PROJ_XB,
          DROP_X,
          mgrB.id,
          PROJ_B,
          DROP_B,
          PROJ_R2,
          DROP_R2,
        ],
      )
    }, 300_000)

    afterAll(async () => {
      vi.unstubAllEnvs()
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
          locale: 'uk',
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

      // MANAGER first: the ADMIN's drop team has no manager, after it HR_A is no longer only his.
      it.each(['MANAGER', 'ADMIN'] as const)(
        '%s: the chosen interface language is stored',
        async (role) => {
          const local = `locale-${role.toLowerCase()}`
          const res = await app.call(
            role === 'ADMIN' ? app.admin : mgrA,
            'POST',
            '/api/users/drops',
            dropBody(local, {
              paymentMethod: 'USDT_ERC20',
              walletUsdtErc20: `0x${'b'.repeat(40)}`,
              locale: 'en',
            }),
          )
          expect(res.status, JSON.stringify(res.body)).toBe(201)
          expect(await byEmail(local)).toMatchObject({ locale: 'en' })
        },
      )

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
          locale: 'uk',
        })
        const teamId = (res.body as { teamId: string }).teamId
        const team = (await q(`SELECT manager_id FROM teams WHERE id = $1`, [teamId])).rows[0]
        expect(team).toEqual({ manager_id: null })
      })
    })

    describe('POST /teams/:id/members — one drop per team (SO-1)', () => {
      it.each([
        ['the MANAGER', () => mgrA, DROP_A2],
        ['the ADMIN', () => app.admin, DROP_B],
      ])(
        '%s adds a second drop to a drop team: 400 TEAM_ALREADY_HAS_DROP, no row',
        async (_who, session, drop) => {
          const res = await app.call(session(), 'POST', `/api/teams/${DTEAM_A}/members`, {
            userId: drop,
          })
          expect(res.status, JSON.stringify(res.body)).toBe(400)
          expect(codeOf(res.body)).toBe('TEAM_ALREADY_HAS_DROP')
          expect(await activeTeamMembers(DTEAM_A)).toEqual([DROP_A, SENIOR_DA].sort())
          const rows = await q(`SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`, [
            DTEAM_A,
            drop,
          ])
          expect(rows.rowCount).toBe(0)
        },
      )

      it('the MANAGER adds a third drop to his regular team: 201, every drop stays (OQ-7, CR3-M-1)', async () => {
        const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A}/members`, { userId: DROP_N })
        expect(res.status, JSON.stringify(res.body)).toBe(201)
        expect(await activeTeamMembers(TEAM_A)).toEqual([HR_A, DROP_R, DROP_R2, DROP_N].sort())
      })

      it('a drop already on a live drop team: 400 TEAM_DROP_ON_OTHER_DROP_TEAM, no row', async () => {
        const res = await app.call(mgrA, 'POST', `/api/teams/${DTEAM_E}/members`, {
          userId: DROP_N,
        })
        expect(res.status, JSON.stringify(res.body)).toBe(400)
        expect(codeOf(res.body)).toBe('TEAM_DROP_ON_OTHER_DROP_TEAM')
        const rows = await q(`SELECT 1 FROM team_members WHERE team_id = $1`, [DTEAM_E])
        expect(rows.rowCount).toBe(0)
        expect(await activeTeamMembers(DTEAM_N)).toEqual([DROP_N])
      })

      // Round 5 (SO-R4-2): the drop is re-read under its row lock; an archived drop never fills a
      // drop team's slot.
      // Backlog 503(b): the archived-user pre-check now answers first; DROP_ARCHIVED stays the
      // under-lock answer (team-membership.drop-slot.util.spec.ts).
      it('an archived drop: 400 ARCHIVED_USER_CANNOT_JOIN_TEAM, no row', async () => {
        const res = await app.call(app.admin, 'POST', `/api/teams/${DTEAM_Z}/members`, {
          userId: DROP_ARC,
        })
        expect(res.status, JSON.stringify(res.body)).toBe(400)
        expect(codeOf(res.body)).toBe('ARCHIVED_USER_CANNOT_JOIN_TEAM')
        const rows = await q(`SELECT 1 FROM team_members WHERE team_id = $1`, [DTEAM_Z])
        expect(rows.rowCount).toBe(0)
      })
    })

    // Round 4 (SR-R4-L-2): the slot guard ignores an archived drop team, and that stays correct
    // because the pair-unarchive takes his live drop team before an archived one (`dropTeamIdOf`), so
    // the old team of a drop who works on a new one is never revived.
    it('the archived old team of a drop who is on a live one: 400 USER_NOT_ARCHIVED, still archived', async () => {
      const res = await app.call(app.admin, 'POST', `/api/teams/${DTEAM_OLD}/unarchive`)
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(codeOf(res.body)).toBe('USER_NOT_ARCHIVED')
      expect(await archivedAt('teams', DTEAM_OLD)).not.toBeNull()
      expect(await activeTeamMembers(DTEAM_N)).toEqual([DROP_N])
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
        // SO-1: the refused second drops were never on DTEAM_A, so the cascade leaves them alone.
        for (const id of [DROP_A2, DROP_B]) expect(await archivedAt('users', id)).toBeNull()
        for (const id of [DTEAM_A2, DTEAM_B]) expect(await archivedAt('teams', id)).toBeNull()
        expect(await activeTeamMembers(DTEAM_A2)).toEqual([DROP_A2])
        expect(await activeTeamMembers(DTEAM_B)).toEqual([DROP_B])
        expect(await archivedAt('projects', PROJ_B)).toBeNull() // SPEC-L-7
      })

      it('his drop on his regular team too: 200, drop team archived, regular team live, membership closed (SO-2)', async () => {
        // CR4-L-2 (round 4): own setup, so the test passes when run alone. The "third drop" add
        // above puts DROP_N on TEAM_A in file order; this insert is a no-op then.
        await q(
          `INSERT INTO team_members (team_id, user_id) SELECT $1::uuid, $2::uuid WHERE NOT EXISTS
           (SELECT 1 FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid AND left_at IS NULL)`,
          [TEAM_A, DROP_N],
        )
        const res = await app.call(mgrA, 'DELETE', `/api/users/drops/${DROP_R}`)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await archivedAt('users', DROP_R)).not.toBeNull()
        expect(await archivedAt('teams', DTEAM_R)).not.toBeNull()
        expect(await archivedAt('teams', TEAM_A)).toBeNull()
        expect(await activeTeamMembers(TEAM_A)).not.toContain(DROP_R)
        expect(await activeTeamMembers(TEAM_A)).toContain(HR_A)
        // SO-1 / SPEC-L-7: the other drops on the same regular team, their teams and projects stay.
        expect(await activeTeamMembers(TEAM_A)).toEqual(expect.arrayContaining([DROP_R2, DROP_N]))
        for (const id of [DROP_R2, DROP_N]) expect(await archivedAt('users', id)).toBeNull()
        for (const id of [DTEAM_R2, DTEAM_N]) expect(await archivedAt('teams', id)).toBeNull()
        expect(await archivedAt('projects', PROJ_R2)).toBeNull()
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

      it('his drop on his regular team too: 200, drop team archived, regular team live, membership closed (SO-2)', async () => {
        const res = await app.call(mgrA, 'DELETE', `/api/users/${DROP_R2}`)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await archivedAt('users', DROP_R2)).not.toBeNull()
        expect(await archivedAt('teams', DTEAM_R2)).not.toBeNull()
        expect(await archivedAt('teams', TEAM_A)).toBeNull()
        expect(await activeTeamMembers(TEAM_A)).not.toContain(DROP_R2)
        expect(await activeTeamMembers(TEAM_A)).toContain(HR_A)
      })
    })
  },
)
