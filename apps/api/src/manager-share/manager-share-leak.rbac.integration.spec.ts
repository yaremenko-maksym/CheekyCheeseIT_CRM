import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * #1578 SR-H-1 / S5-1 over the real app: every write response a non-ADMIN reaches that used to
 * hand back a whole `teams` / `users` row carries none of the ADMIN-only manager share keys. The
 * stored values are non-null, so an absent key is the projection, not an empty column.
 *
 * Fixtures (manager A = `app.manager`, managerSharePercent 30):
 * - TEAM_M: A's SENIOR team, override 25. TEAM_DROP: A's DROP team, override 25, HR_T + SENIOR_OLD.
 * - SENIOR_FREE, HR_FREE, SENIOR_NEW: created by A, no team (his `POST /teams`; his rotate-senior).
 * - HR_T: an onboarded HR of TEAM_DROP (the HR create path).
 */

const NS = 'b2a10011-0578'
const HR_T = nsId(NS, 10)
const SENIOR_FREE = nsId(NS, 11)
const HR_FREE = nsId(NS, 12)
const SENIOR_OLD = nsId(NS, 13)
const SENIOR_NEW = nsId(NS, 14)
const TEAM_M = nsId(NS, 20)
const TEAM_DROP = nsId(NS, 21)
const USERS = [HR_T, SENIOR_FREE, HR_FREE, SENIOR_OLD, SENIOR_NEW]
const DOMAIN = '@mleak.spec'

const SHARE_KEYS = [
  'managerSharePercent',
  'managerSharePercentOverride',
  'managerSharePercentSource',
]
const leakedKeys = (body: unknown): string[] =>
  typeof body === 'object' && body !== null ? SHARE_KEYS.filter((k) => k in body) : ['<no body>']

describe.skipIf(!hasDatabaseUrl())('manager share — no leak in non-ADMIN write responses', () => {
  let app: ManagerDenyApp
  let mgr: Session
  const hr: Session = { id: HR_T, email: `${HR_T}${DOMAIN}`, role: 'HR' }

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)

  async function cleanup(): Promise<void> {
    const created = (
      await q(`SELECT id FROM users WHERE email LIKE $1 AND id <> ALL($2::uuid[])`, [
        `%${DOMAIN}`,
        USERS,
      ])
    ).rows.map((r: { id: string }) => r.id)
    const users = [...USERS, ...created]
    const teams = [
      TEAM_M,
      TEAM_DROP,
      ...(
        await q(
          `SELECT DISTINCT team_id AS id FROM team_members WHERE user_id = ANY($1::uuid[])
           UNION SELECT id FROM teams WHERE name LIKE 'Mleak%'`,
          [users],
        )
      ).rows.map((r: { id: string }) => r.id),
    ]
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [teams])
    await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [[...users, mgr.id]])
    await q(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [[...users, mgr.id]])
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
    mgr = app.manager
    await cleanup()
    const roles: [string, string][] = [
      [HR_T, 'HR'],
      [SENIOR_FREE, 'SENIOR'],
      [HR_FREE, 'HR'],
      [SENIOR_OLD, 'SENIOR'],
      [SENIOR_NEW, 'SENIOR'],
    ]
    for (const [id, role] of roles) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}${DOMAIN}`,
        `Mleak ${role}`,
        role,
      ])
    }
    await q(`UPDATE users SET created_by_id = $1 WHERE id = ANY($2::uuid[])`, [
      mgr.id,
      [SENIOR_FREE, HR_FREE, SENIOR_NEW],
    ])
    await q(`UPDATE users SET manager_share_percent = 30 WHERE id = $1`, [mgr.id])
    await q(
      `INSERT INTO employee_contracts (user_id, source_template_id, body_markdown, status, created_by_user_id)
       VALUES ($1, $2, 'mleak spec', 'SIGNED', $3)`,
      [HR_T, nsId(NS, 3), app.admin.id],
    )
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [HR_T],
    )
    await q(
      `INSERT INTO teams (id, name, type, manager_id, manager_share_percent_override) VALUES
         ($1, 'Mleak M', 'SENIOR', $3, 25), ($2, 'Mleak D', 'DROP', $3, 25)`,
      [TEAM_M, TEAM_DROP, mgr.id],
    )
    for (const [team, u] of [
      [TEAM_DROP, HR_T],
      [TEAM_DROP, SENIOR_OLD],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('MANAGER POST /teams: 201, no manager share key', async () => {
    const res = await app.call(mgr, 'POST', '/api/teams', {
      name: 'Mleak created',
      seniorId: SENIOR_FREE,
      hrIds: [HR_FREE],
      accountantId: null,
    })
    expect(res.status).toBe(201)
    expect(leakedKeys(res.body)).toEqual([])
  })

  it('MANAGER PATCH /teams/:id on a team with an override: 200, no manager share key', async () => {
    const res = await app.call(mgr, 'PATCH', `/api/teams/${TEAM_M}`, { name: 'Mleak renamed' })
    expect(res.status).toBe(200)
    expect(leakedKeys(res.body)).toEqual([])
    const stored = await q(`SELECT manager_share_percent_override AS v FROM teams WHERE id = $1`, [
      TEAM_M,
    ])
    expect(stored.rows[0]?.v).toBe(25)
  })

  it('MANAGER POST /teams/:id/rotate-senior on a drop team with an override: 2xx, no key', async () => {
    const res = await app.call(mgr, 'POST', `/api/teams/${TEAM_DROP}/rotate-senior`, {
      newSeniorId: SENIOR_NEW,
    })
    expect(res.status).toBe(201)
    expect(leakedKeys(res.body)).toEqual([])
  })

  // `createDropTeam` (#1578 round 2): the drop-team insert behind a MANAGER's drop creation.
  it('MANAGER POST /users/drops (createDropTeam): 201, no manager share key', async () => {
    const res = await app.call(mgr, 'POST', '/api/users/drops', {
      email: `mleak-drop${DOMAIN}`,
      displayName: 'Mleak drop',
      legalFullName: 'Шевченко Тарас Григорович',
      hrIds: [HR_T],
    })
    expect(res.status).toBe(201)
    const body = res.body as { user?: unknown; teamId?: string }
    expect(leakedKeys(body)).toEqual([])
    expect(leakedKeys(body.user)).toEqual([])
    const team = await q(`SELECT manager_id AS m FROM teams WHERE id = $1 AND type = 'DROP'`, [
      body.teamId,
    ])
    expect(team.rows[0]?.m).toBe(mgr.id)
  })

  it('HR POST /users (create a senior): 201, no manager share key', async () => {
    const res = await app.call(hr, 'POST', '/api/users', {
      email: `hr-made${DOMAIN}`,
      displayName: 'Mleak hr-made',
      legalFullName: 'Шевченко Тарас Григорович',
      role: 'SENIOR',
      technicalRoles: ['BACKEND_ENGINEER'],
      hrIds: [HR_T],
    })
    expect(res.status).toBe(201)
    expect(leakedKeys(res.body)).toEqual([])
  })

  it('MANAGER PATCH /users/me with a stored share: 200, no manager share key', async () => {
    const res = await app.call(mgr, 'PATCH', '/api/users/me', { displayName: 'Mleak manager' })
    expect(res.status).toBe(200)
    expect(leakedKeys(res.body)).toEqual([])
  })

  it('MANAGER PATCH /users/me/requisites with a stored share: 200, no manager share key', async () => {
    const res = await app.call(mgr, 'PATCH', '/api/users/me/requisites', {
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: `0x${'ab'.repeat(20)}`,
    })
    expect(res.status).toBe(200)
    expect(leakedKeys(res.body)).toEqual([])
    const stored = await q(`SELECT manager_share_percent AS v FROM users WHERE id = $1`, [mgr.id])
    expect(stored.rows[0]?.v).toBe(30)
  })
})
