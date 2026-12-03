import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  ABSENT_ID,
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 5a, item 5 / AC 5 over the real app (all three `APP_GUARD`s, the real
 * services, a scratch DB): the manager share setters are ADMIN only. An onboarded MANAGER is refused
 * with 403 even on his own team, project and user, writes nothing and leaves no audit row; the ADMIN
 * sets and clears each level and every change lands in that level's audit log. The existing update
 * endpoints do not carry the new columns, so no other route writes them.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm5a \
 *     pnpm --filter @crm/api test -- manager-share-settings.rbac.integration
 */

const NS = 'b2a10012-0012'
const SENIOR = nsId(NS, 10)
const DROP_MINE = nsId(NS, 11) // created by the manager: a user he may edit through PATCH users/:id
const MANAGER_TARGET = nsId(NS, 12) // the only role with a default manager share (S5-5)
// `@AdminWriteThrottle` allows 5 writes a minute per user and handler; the #1578 cases run as
// their own ADMINs so the throttle never answers for them.
const ADMIN_B = nsId(NS, 13)
const ADMIN_C = nsId(NS, 14)
const adminSession = (id: string) => ({ id, email: `${id}@mgrshare.spec`, role: 'ADMIN' as const })
const TEAM = nsId(NS, 20)
const PROJECT = nsId(NS, 30)

const codeOf = (body: unknown) => (body as { code?: string } | null)?.code

describe.skipIf(!hasDatabaseUrl())('manager share setters — ADMIN only over HTTP (PR 5a)', () => {
  let app: ManagerDenyApp

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const value = async (table: 'users' | 'teams' | 'projects', id: string) => {
    const column = table === 'users' ? 'manager_share_percent' : 'manager_share_percent_override'
    return (await q(`SELECT ${column} AS v FROM ${table} WHERE id = $1`, [id])).rows[0]
      ?.v as unknown
  }
  const audits = async (log: string, id: string) =>
    (await q(`SELECT actor_id, action, changes FROM ${log} WHERE target_id = $1`, [id])).rows

  const LEVELS = [
    {
      route: 'users',
      table: 'users',
      id: MANAGER_TARGET,
      log: 'user_audit_log',
      action: 'profile_edit',
      key: 'managerSharePercent',
    },
    {
      route: 'teams',
      table: 'teams',
      id: TEAM,
      log: 'team_audit_log',
      action: 'team_updated',
      key: 'managerSharePercentOverride',
    },
    {
      route: 'projects',
      table: 'projects',
      id: PROJECT,
      log: 'project_audit_log',
      action: 'project_edited',
      key: 'managerSharePercentOverride',
    },
  ] as const

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM project_audit_log WHERE target_id = $1`, [PROJECT])
    await q(`DELETE FROM team_audit_log WHERE target_id = $1`, [TEAM])
    await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [
      [SENIOR, DROP_MINE, MANAGER_TARGET],
    ])
    await q(`DELETE FROM user_audit_log WHERE actor_id = ANY($1::uuid[])`, [[ADMIN_B, ADMIN_C]])
    await q(`DELETE FROM project_members WHERE project_id = $1`, [PROJECT])
    await q(`DELETE FROM projects WHERE id = $1`, [PROJECT])
    await q(`DELETE FROM team_members WHERE team_id = $1`, [TEAM])
    await q(`DELETE FROM teams WHERE id = $1`, [TEAM])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [SENIOR, DROP_MINE, MANAGER_TARGET, ADMIN_B, ADMIN_C],
    ])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    const user = (id: string, role: string) =>
      q(
        `INSERT INTO users (id, email, display_name, role, created_by_id) VALUES ($1, $2, $3, $4::role, $5)`,
        [id, `${id}@mgrshare.spec`, `Manager share spec ${role}`, role, app.manager.id],
      )
    await user(SENIOR, 'SENIOR')
    await user(DROP_MINE, 'DROP')
    await user(MANAGER_TARGET, 'MANAGER')
    await user(ADMIN_B, 'ADMIN')
    await user(ADMIN_C, 'ADMIN')
    // Everything below is the manager's own: his team, his project, his senior.
    await q(`INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Manager share spec team', $2)`, [
      TEAM,
      app.manager.id,
    ])
    await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2), ($1, $3)`, [
      TEAM,
      SENIOR,
      app.manager.id,
    ])
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'Manager share spec project', 'Spec Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJECT, SENIOR, app.manager.id],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it.each(LEVELS)(
    'MANAGER is refused on $route/:id/manager-share and nothing is written',
    async (level) => {
      const res = await app.call(
        app.manager,
        'PATCH',
        `/api/${level.route}/${level.id}/manager-share`,
        {
          managerSharePercent: 50,
        },
      )
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('FORBIDDEN_INSUFFICIENT_ROLE')
      expect(await value(level.table, level.id)).toBeNull()
      expect(await audits(level.log, level.id)).toEqual([])
    },
  )

  it.each(LEVELS)(
    'ADMIN sets and clears $route/:id/manager-share, each change audited',
    async (level) => {
      const set = await app.call(
        app.admin,
        'PATCH',
        `/api/${level.route}/${level.id}/manager-share`,
        {
          managerSharePercent: 35,
        },
      )
      expect(set.status).toBe(200)
      expect(set.body).toEqual({ id: level.id, managerSharePercent: 35 })
      expect(await value(level.table, level.id)).toBe(35)

      const clear = await app.call(
        app.admin,
        'PATCH',
        `/api/${level.route}/${level.id}/manager-share`,
        {
          managerSharePercent: null,
        },
      )
      expect(clear.status).toBe(200)
      expect(await value(level.table, level.id)).toBeNull()

      const rows = await audits(level.log, level.id)
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            actor_id: app.admin.id,
            action: level.action,
            changes: { [level.key]: { before: null, after: 35 } },
          },
          {
            actor_id: app.admin.id,
            action: level.action,
            changes: { [level.key]: { before: 35, after: null } },
          },
        ]),
      )
      expect(rows).toHaveLength(2)
    },
  )

  it.each(LEVELS)(
    'ADMIN: an out-of-range percent is a 400 and an unknown id a 404 on $route',
    async (level) => {
      const bad = await app.call(
        app.admin,
        'PATCH',
        `/api/${level.route}/${level.id}/manager-share`,
        {
          managerSharePercent: 101,
        },
      )
      expect(bad.status).toBe(400)
      const missing = await app.call(
        app.admin,
        'PATCH',
        `/api/${level.route}/${ABSENT_ID}/manager-share`,
        {
          managerSharePercent: 10,
        },
      )
      expect(missing.status).toBe(404)
    },
  )

  it('ADMIN: an archived manager keeps his default (entitlement choke point), nothing audited', async () => {
    const before = (await audits('user_audit_log', MANAGER_TARGET)).length
    await q(`UPDATE users SET archived_at = now() WHERE id = $1`, [MANAGER_TARGET])
    try {
      const res = await app.call(
        adminSession(ADMIN_B),
        'PATCH',
        `/api/users/${MANAGER_TARGET}/manager-share`,
        {
          managerSharePercent: 20,
        },
      )
      expect(res.status).toBe(400)
      expect(codeOf(res.body)).toBe('ENTITLEMENT_TARGET_ARCHIVED')
      expect(await value('users', MANAGER_TARGET)).toBeNull()
      expect(await audits('user_audit_log', MANAGER_TARGET)).toHaveLength(before)
    } finally {
      await q(`UPDATE users SET archived_at = NULL WHERE id = $1`, [MANAGER_TARGET])
    }
  })

  it.each([
    ['SENIOR', SENIOR],
    ['DROP', DROP_MINE],
  ])(
    'S5-5: ADMIN cannot give a %s a manager share default: 400, nothing written or audited',
    async (_role, id) => {
      const res = await app.call(adminSession(ADMIN_B), 'PATCH', `/api/users/${id}/manager-share`, {
        managerSharePercent: 20,
      })
      expect(res.status).toBe(400)
      expect(codeOf(res.body)).toBe('MANAGER_ASSIGN_NOT_A_MANAGER')
      expect(await value('users', id)).toBeNull()
      expect(await audits('user_audit_log', id)).toEqual([])
    },
  )

  it('S9-1: ADMIN clears the stale default of a demoted manager (non-MANAGER): 200, cleared, audited', async () => {
    // A default left from when the user was a MANAGER (the role changed, the column stayed).
    await q(`UPDATE users SET manager_share_percent = 25 WHERE id = $1`, [SENIOR])
    try {
      const res = await app.call(
        adminSession(ADMIN_B),
        'PATCH',
        `/api/users/${SENIOR}/manager-share`,
        {
          managerSharePercent: null,
        },
      )
      expect(res.status).toBe(200)
      expect(await value('users', SENIOR)).toBeNull()
      const rows = await audits('user_audit_log', SENIOR)
      expect(rows.map((r) => (r.changes as Record<string, unknown>).managerSharePercent)).toEqual([
        { before: 25, after: null },
      ])
    } finally {
      await q(`UPDATE users SET manager_share_percent = NULL WHERE id = $1`, [SENIOR])
      await q(`DELETE FROM user_audit_log WHERE target_id = $1`, [SENIOR])
    }
  })

  it.each(LEVELS)(
    'SR-H-2: two concurrent ADMIN writes on $route serialize on the row lock, so the audit chain is unbroken',
    async (level) => {
      await q(`DELETE FROM ${level.log} WHERE target_id = $1`, [level.id])
      const url = `/api/${level.route}/${level.id}/manager-share`
      const [a, b] = await Promise.all([
        app.call(adminSession(ADMIN_C), 'PATCH', url, { managerSharePercent: 50 }),
        app.call(adminSession(ADMIN_C), 'PATCH', url, { managerSharePercent: 60 }),
      ])
      expect([a.status, b.status]).toEqual([200, 200])

      const changes = (await audits(level.log, level.id)).map(
        (r) => (r.changes as Record<string, { before: unknown; after: unknown }>)[level.key]!,
      )
      expect(changes).toHaveLength(2)
      // Without the lock both writers read `before: null`. With it, the second one reads what
      // the first one committed, and the stored value is the second one's `after`.
      const first = changes.find((c) => c.before === null)!
      const second = changes.find((c) => c !== first)!
      expect(first).toBeDefined()
      expect(second.before).toBe(first.after)
      expect(await value(level.table, level.id)).toBe(second.after)

      await app.call(adminSession(ADMIN_C), 'PATCH', url, { managerSharePercent: null })
      await q(`DELETE FROM ${level.log} WHERE target_id = $1`, [level.id])
    },
  )

  it('the existing update endpoints never write the new columns, for MANAGER or ADMIN', async () => {
    const attempts = [
      {
        url: `/api/users/${DROP_MINE}`,
        body: { managerSharePercent: 77 },
        table: 'users' as const,
        id: DROP_MINE,
      },
      {
        url: `/api/teams/${TEAM}`,
        body: { managerSharePercentOverride: 77 },
        table: 'teams' as const,
        id: TEAM,
      },
      {
        url: `/api/projects/${PROJECT}`,
        body: { managerSharePercentOverride: 77 },
        table: 'projects' as const,
        id: PROJECT,
      },
    ]
    for (const who of [app.manager, app.admin]) {
      for (const a of attempts) {
        const res = await app.call(who, 'PATCH', a.url, a.body)
        expect(res.status, `${who.role} ${a.url}`).toBeLessThan(500)
        expect(await value(a.table, a.id), `${who.role} ${a.url}`).toBeNull()
      }
    }
  })
})
