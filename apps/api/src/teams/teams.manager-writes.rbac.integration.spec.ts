import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3, part 2a over the real app: team writes (design §5 "Add a user to a
 * team", "Set `teams.managerId` when creating a senior or a team"). In scope a MANAGER's write
 * answers 2xx and lands; out of scope it answers 403 and writes nothing.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - TEAM_A: A's team holding HR_A, HR_A2 and manager B as a MANAGER member (a team with both an
 *   HR and a manager; B's row grants him nothing there); TEAM_A2: A's team, no senior;
 *   TEAM_AX: A's archived team; TEAM_B: B's team holding SENIOR_B and HR_B.
 * - TEAM_D: an unmanaged DROP team (the ADMIN's drop-team attach of a senior who leads a team).
 * - SENIOR_FREE, SENIOR_FREE2, HR_FREE, JUNIOR_FREE, DROP_FREE: created by A, no tie — his.
 * - DROP_B: a drop on TEAM_B — not his.
 * - HR_T: an onboarded HR of TEAM_A (the HR create path).
 */

const NS = 'b2a10011-0011'
const HR_A = nsId(NS, 10)
const HR_A2 = nsId(NS, 11)
const HR_B = nsId(NS, 12)
const SENIOR_B = nsId(NS, 13)
const SENIOR_FREE = nsId(NS, 14)
const SENIOR_FREE2 = nsId(NS, 15)
const HR_FREE = nsId(NS, 16)
const JUNIOR_FREE = nsId(NS, 17)
const HR_T = nsId(NS, 18)
const DROP_FREE = nsId(NS, 19)
const TEAM_A = nsId(NS, 20)
const TEAM_A2 = nsId(NS, 21)
const TEAM_AX = nsId(NS, 22)
const TEAM_B = nsId(NS, 23)
const TEAM_D = nsId(NS, 24)
const DROP_B = nsId(NS, 25)
const DROP_TIED = nsId(NS, 26) // created by A, then the drop of a project of B's senior
const PROJ_TIED = nsId(NS, 30)
const USERS = [
  HR_A,
  HR_A2,
  HR_B,
  SENIOR_B,
  SENIOR_FREE,
  SENIOR_FREE2,
  HR_FREE,
  JUNIOR_FREE,
  HR_T,
  DROP_FREE,
  DROP_B,
  DROP_TIED,
]
const TEAMS = [TEAM_A, TEAM_A2, TEAM_AX, TEAM_B, TEAM_D]
const DOMAIN = '@mteams.spec'

const codeOf = (body: unknown) => (body as { code?: string } | null)?.code

describe.skipIf(!hasDatabaseUrl())('teams — MANAGER writes over HTTP (PR 3 p2a)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session
  const hr: Session = { id: HR_T, email: `${HR_T}${DOMAIN}`, role: 'HR' }

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const active = async (teamId: string) =>
    (
      await q(
        `SELECT user_id FROM team_members WHERE team_id = $1 AND left_at IS NULL ORDER BY user_id`,
        [teamId],
      )
    ).rows.map((r: { user_id: string }) => r.user_id)
  const teamsNamed = async (name: string) =>
    (await q(`SELECT id, manager_id FROM teams WHERE name = $1`, [name])).rows as {
      id: string
      manager_id: string | null
    }[]

  async function cleanup(): Promise<void> {
    const created = (
      await q(`SELECT id FROM users WHERE email LIKE $1 AND id <> ALL($2::uuid[])`, [
        `%${DOMAIN}`,
        USERS,
      ])
    ).rows.map((r: { id: string }) => r.id)
    const users = [...USERS, ...created]
    const teams = [
      ...TEAMS,
      ...(await q(`SELECT id FROM teams WHERE name LIKE 'Mteams%'`)).rows.map(
        (r: { id: string }) => r.id,
      ),
    ]
    await q(`DELETE FROM projects WHERE id = $1`, [PROJ_TIED])
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [teams])
    await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [teams])
    await q(`DELETE FROM team_members WHERE user_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [teams])
    await q(`DELETE FROM tos_acceptances WHERE user_id = $1`, [HR_T])
    await q(`DELETE FROM employee_contracts WHERE user_id = $1`, [HR_T])
    await q(`DELETE FROM user_emails WHERE user_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    const roles: [string, string][] = [
      [HR_A, 'HR'],
      [HR_A2, 'HR'],
      [HR_B, 'HR'],
      [SENIOR_B, 'SENIOR'],
      [SENIOR_FREE, 'SENIOR'],
      [SENIOR_FREE2, 'SENIOR'],
      [HR_FREE, 'HR'],
      [JUNIOR_FREE, 'JUNIOR'],
      [HR_T, 'HR'],
      [DROP_FREE, 'DROP'],
      [DROP_B, 'DROP'],
      [DROP_TIED, 'DROP'],
    ]
    for (const [id, role] of roles) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}${DOMAIN}`,
        `Mteams ${role}`,
        role,
      ])
    }
    await q(`UPDATE users SET created_by_id = $1 WHERE id = ANY($2::uuid[])`, [
      mgrA.id,
      [SENIOR_FREE, SENIOR_FREE2, HR_FREE, JUNIOR_FREE, DROP_FREE, DROP_TIED],
    ])
    await q(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       VALUES ($1, $2, 'mteams spec', 'SIGNED', $3)`,
      [HR_T, nsId(NS, 3), app.admin.id],
    )
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [HR_T],
    )
    await q(
      `INSERT INTO teams (id, name, manager_id, archived_at) VALUES
         ($1, 'Mteams A', $5, NULL), ($2, 'Mteams A2', $5, NULL),
         ($3, 'Mteams AX', $5, now()), ($4, 'Mteams B', $6, NULL)`,
      [TEAM_A, TEAM_A2, TEAM_AX, TEAM_B, mgrA.id, mgrB.id],
    )
    await q(`INSERT INTO teams (id, name, type) VALUES ($1, 'Mteams D', 'DROP')`, [TEAM_D])
    for (const [team, u] of [
      [TEAM_A, HR_A],
      [TEAM_A, HR_A2],
      [TEAM_A, HR_T],
      [TEAM_A, mgrB.id],
      [TEAM_B, SENIOR_B],
      [TEAM_B, HR_B],
      [TEAM_B, DROP_B],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
    }
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, drop_id, rate, status, manager_id)
       VALUES ($1, 'Mteams tied', 'Mteams Co', 'Other', now(), $2, $3, 1000, 'ACTIVE', $4)`,
      [PROJ_TIED, SENIOR_B, DROP_TIED, mgrB.id],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  describe('POST /teams', () => {
    it('his own senior and HR: 201, the team is his', async () => {
      const res = await app.call(mgrA, 'POST', '/api/teams', {
        name: 'Mteams created',
        seniorId: SENIOR_FREE,
        hrIds: [HR_FREE],
        accountantId: null,
      })
      expect(res.status).toBe(201)
      const [team] = await teamsNamed('Mteams created')
      expect(team?.manager_id).toBe(mgrA.id)
      expect(await active(team!.id)).toEqual([SENIOR_FREE, HR_FREE].sort())
    })

    it("another manager's senior or HR: 403 MANAGER_USER_NOT_EXCLUSIVE, no team", async () => {
      for (const [name, seniorId, hrIds] of [
        ['Mteams foreign senior', SENIOR_B, [HR_A]],
        ['Mteams foreign hr', SENIOR_FREE2, [HR_B]],
      ] as const) {
        const res = await app.call(mgrA, 'POST', '/api/teams', {
          name,
          seniorId,
          hrIds,
          accountantId: null,
        })
        expect(res.status, name).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
        expect(await teamsNamed(name)).toEqual([])
      }
    })

    it('ADMIN: unchanged, the team gets no manager', async () => {
      const res = await app.call(app.admin, 'POST', '/api/teams', {
        name: 'Mteams admin',
        seniorId: SENIOR_FREE2,
        hrIds: [HR_A],
        accountantId: null,
      })
      expect(res.status).toBe(201)
      expect((await teamsNamed('Mteams admin'))[0]?.manager_id).toBeNull()
      await q(`UPDATE team_members SET left_at = now() WHERE user_id = $1`, [SENIOR_FREE2])
    })
  })

  describe('POST /teams/:id/members', () => {
    it('his live team, a user exclusively his: 201, active', async () => {
      const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A}/members`, {
        userId: JUNIOR_FREE,
      })
      expect(res.status).toBe(201)
      expect(await active(TEAM_A)).toContain(JUNIOR_FREE)
    })

    it('a senior exclusively his joins his senior-less team: 201', async () => {
      const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A2}/members`, {
        userId: SENIOR_FREE2,
      })
      expect(res.status).toBe(201)
      expect(await active(TEAM_A2)).toEqual([SENIOR_FREE2])
    })

    it('a senior active on another team: 400 for the MANAGER and the ADMIN alike, no row', async () => {
      // SENIOR_FREE leads "Mteams created" (POST /teams above); TEAM_A has no senior
      for (const who of [mgrA, app.admin]) {
        const res = await app.call(who, 'POST', `/api/teams/${TEAM_A}/members`, {
          userId: SENIOR_FREE,
        })
        expect(res.status, who.role).toBe(400)
        expect(codeOf(res.body)).toBe('TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM')
        expect(await active(TEAM_A)).not.toContain(SENIOR_FREE)
      }
    })

    it('the ADMIN attaches a senior who leads a team to a DROP team: 201 (main behaviour)', async () => {
      // SENIOR_FREE leads "Mteams created"; DROP memberships are outside the one-team rule
      const res = await app.call(app.admin, 'POST', `/api/teams/${TEAM_D}/members`, {
        userId: SENIOR_FREE,
      })
      expect(res.status).toBe(201)
      expect(await active(TEAM_D)).toEqual([SENIOR_FREE])
    })

    it('a drop exclusively his (owner 2026-12-01, OQ-7): 201, active', async () => {
      const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A}/members`, {
        userId: DROP_FREE,
      })
      expect(res.status).toBe(201)
      expect(await active(TEAM_A)).toContain(DROP_FREE)
    })

    it("another manager's drop: 403 MANAGER_USER_NOT_EXCLUSIVE, no row", async () => {
      const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A2}/members`, { userId: DROP_B })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect(await active(TEAM_A2)).not.toContain(DROP_B)
    })

    // Review round 6 (SO-R5-1): a drop he created, tied since to a project of another manager's
    // senior, is no longer his. Over HTTP the check before the transaction refuses it; the same
    // check re-made under the locks is pinned by the unit specs.
    it('a drop he created with a foreign project tie: 403 MANAGER_USER_NOT_EXCLUSIVE, no row', async () => {
      const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A}/members`, {
        userId: DROP_TIED,
      })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      const rows = await q(`SELECT 1 FROM team_members WHERE user_id = $1`, [DROP_TIED])
      expect(rows.rows).toEqual([])
    })

    it('a user of another manager: 403 MANAGER_USER_NOT_EXCLUSIVE, no row', async () => {
      const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A}/members`, { userId: HR_B })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect(await active(TEAM_A)).not.toContain(HR_B)
    })

    it('a MANAGER as the member: ADMIN only (TEAM_ADD_MANAGER_ADMIN_ONLY)', async () => {
      const res = await app.call(mgrA, 'POST', `/api/teams/${TEAM_A2}/members`, {
        userId: mgrB.id,
      })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('TEAM_ADD_MANAGER_ADMIN_ONLY')
      expect(await active(TEAM_A2)).not.toContain(mgrB.id)
    })

    it("a team he only sits on, another manager's team, his archived team: MANAGER_TEAM_OUT_OF_SCOPE", async () => {
      for (const [who, team] of [
        [mgrB, TEAM_A],
        [mgrA, TEAM_B],
        [mgrA, TEAM_AX],
      ] as const) {
        const before = await active(team)
        const res = await app.call(who, 'POST', `/api/teams/${team}/members`, {
          userId: HR_FREE,
        })
        expect(res.status, team).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
        expect(await active(team)).toEqual(before)
      }
    })
  })

  describe('DELETE /teams/:id/members/:userId', () => {
    it('his live team: the HR leaves (200)', async () => {
      const res = await app.call(mgrA, 'DELETE', `/api/teams/${TEAM_A}/members/${HR_A2}`)
      expect(res.status).toBe(200)
      expect(await active(TEAM_A)).not.toContain(HR_A2)
    })

    it('the MANAGER member: ADMIN only (TEAM_REMOVE_MANAGER_ADMIN_ONLY), row stays', async () => {
      const res = await app.call(mgrA, 'DELETE', `/api/teams/${TEAM_A}/members/${mgrB.id}`)
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('TEAM_REMOVE_MANAGER_ADMIN_ONLY')
      expect(await active(TEAM_A)).toContain(mgrB.id)
    })

    it("another manager's team, or one he only sits on: 403, row stays", async () => {
      const foreign = await app.call(mgrA, 'DELETE', `/api/teams/${TEAM_B}/members/${HR_B}`)
      expect(foreign.status).toBe(403)
      expect(codeOf(foreign.body)).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
      const member = await app.call(mgrB, 'DELETE', `/api/teams/${TEAM_A}/members/${HR_A}`)
      expect(member.status).toBe(403)
      expect(codeOf(member.body)).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
      expect(await active(TEAM_B)).toContain(HR_B)
      expect(await active(TEAM_A)).toContain(HR_A)
    })
  })

  describe('HR creates a senior and picks the manager of the new team', () => {
    const seniorBody = (local: string, over: Record<string, unknown> = {}) => ({
      email: `${local}${DOMAIN}`,
      displayName: `Mteams ${local}`,
      legalFullName: 'Шевченко Тарас Григорович',
      role: 'SENIOR',
      technicalRoles: ['BACKEND_ENGINEER'],
      hrIds: [HR_T],
      ...over,
    })
    const newTeamOf = async (local: string) =>
      (
        await q(
          `SELECT t.manager_id FROM teams t JOIN team_members m ON m.team_id = t.id
           JOIN users u ON u.id = m.user_id WHERE u.email = $1`,
          [`${local}${DOMAIN}`],
        )
      ).rows as { manager_id: string | null }[]

    it('any manager: 201, the new team is his', async () => {
      const res = await app.call(
        hr,
        'POST',
        '/api/users',
        seniorBody('hr-pick-b', { managerId: mgrB.id }),
      )
      expect(res.status).toBe(201)
      expect(await newTeamOf('hr-pick-b')).toEqual([{ manager_id: mgrB.id }])
    })

    it('no manager picked: the team has none, as before', async () => {
      const res = await app.call(hr, 'POST', '/api/users', seniorBody('hr-pick-none'))
      expect(res.status).toBe(201)
      expect(await newTeamOf('hr-pick-none')).toEqual([{ manager_id: null }])
    })

    it('a user who is not an active MANAGER: 400 MANAGER_ASSIGN_NOT_A_MANAGER, nobody created', async () => {
      const res = await app.call(
        hr,
        'POST',
        '/api/users',
        seniorBody('hr-pick-bad', { managerId: HR_A }),
      )
      expect(res.status).toBe(400)
      expect(codeOf(res.body)).toBe('MANAGER_ASSIGN_NOT_A_MANAGER')
      const rows = await q(`SELECT 1 FROM users WHERE email = $1`, [`hr-pick-bad${DOMAIN}`])
      expect(rows.rows).toEqual([])
    })
  })
})
