import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  reachedReason,
  type HttpResult,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Issue #1615 group 4: `POST /teams/:id/rotate-senior` for a MANAGER over the real app. He rotates
 * the senior of a live DROP team he manages (`teams.managerId = me`), and only to a senior who is
 * exclusively his (`isExclusivelyMine`). Another manager's team, the owner's team, an archived team
 * and a regular team stay refused.
 *
 * Manager A manages DROP_A (senior OLD_A) and the archived DROP_A_ARCH; manager B manages DROP_B
 * (senior OLD_B); DROP_OWNER has no manager. FREE_A / FREE_A2 were created by A and sit on no team,
 * FREE_B was created by B.
 */

const NS = 'b2a11615-0004'
const OLD_A = nsId(NS, 10)
const FREE_A = nsId(NS, 11)
const FREE_A2 = nsId(NS, 12)
const FREE_B = nsId(NS, 13)
const OLD_B = nsId(NS, 14)
const OWNER_FREE = nsId(NS, 15)
const DROP_A = nsId(NS, 20)
const DROP_B = nsId(NS, 21)
const DROP_OWNER = nsId(NS, 22)
const DROP_A_ARCH = nsId(NS, 23)
const REGULAR_A = nsId(NS, 24)
// The archive race (CR-M-5 / SR-M-1): HR_RACE rotates DROP_RACE (senior OLD_RACE) to FREE_RACE.
const DROP_RACE = nsId(NS, 25)
const HR_RACE = nsId(NS, 30)
const OLD_RACE = nsId(NS, 31)
const FREE_RACE = nsId(NS, 32)
const USERS = [OLD_A, FREE_A, FREE_A2, FREE_B, OLD_B, OWNER_FREE, HR_RACE, OLD_RACE, FREE_RACE]
const TEAMS = [DROP_A, DROP_B, DROP_OWNER, DROP_A_ARCH, REGULAR_A, DROP_RACE]

const codeOf = (res: HttpResult): unknown => (res.body as { code?: unknown } | null)?.code

describe.skipIf(!hasDatabaseUrl())('teams — MANAGER rotate-senior over HTTP (#1615 g4)', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)

  /** Active members of a team, sorted. */
  const activeMembers = async (teamId: string): Promise<string[]> => {
    const res = await q(
      `SELECT user_id FROM team_members WHERE team_id = $1 AND left_at IS NULL ORDER BY user_id`,
      [teamId],
    )
    return res.rows.map((r: { user_id: string }) => r.user_id)
  }

  const rotate = (who: ManagerDenyApp['manager'], teamId: string, newSeniorId: string) =>
    app.call(who, 'POST', `/api/teams/${teamId}/rotate-senior`, { newSeniorId })

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = $1`, [HR_RACE])
    await q(`DELETE FROM employee_contracts WHERE user_id = $1`, [HR_RACE])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    const seniors: [string, string | null][] = [
      [OLD_A, app.manager.id],
      [FREE_A, app.manager.id],
      [FREE_A2, app.manager.id],
      [FREE_B, app.otherManager.id],
      [OLD_B, app.otherManager.id],
      [OWNER_FREE, null],
      [OLD_RACE, null],
      [FREE_RACE, null],
    ]
    for (const [id, createdBy] of seniors) {
      await q(
        `INSERT INTO users (id, email, display_name, role, created_by_id) VALUES ($1, $2, 'Rotate spec SENIOR', 'SENIOR', $3)`,
        [id, `${id}@rotate.spec`, createdBy],
      )
    }
    await q(
      `INSERT INTO teams (id, name, type, manager_id, archived_at) VALUES
         ($1, 'Rotate drop A', 'DROP', $5, NULL),
         ($2, 'Rotate drop B', 'DROP', $6, NULL),
         ($3, 'Rotate drop owner', 'DROP', NULL, NULL),
         ($4, 'Rotate drop A archived', 'DROP', $5, now())`,
      [DROP_A, DROP_B, DROP_OWNER, DROP_A_ARCH, app.manager.id, app.otherManager.id],
    )
    await q(`INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Rotate regular A', $2)`, [
      REGULAR_A,
      app.manager.id,
    ])
    await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2), ($3, $4)`, [
      DROP_A,
      OLD_A,
      DROP_B,
      OLD_B,
    ])
    // The race HR: onboarded (signed contract + active ToS), an active member of DROP_RACE beside
    // its current senior, so the rotate writes the detach audit row (`actor_id = HR_RACE`).
    await q(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Rotate spec HR', 'HR')`,
      [HR_RACE, `${HR_RACE}@rotate.spec`],
    )
    await app.signContracts([HR_RACE])
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [HR_RACE],
    )
    await q(`INSERT INTO teams (id, name, type) VALUES ($1, 'Rotate drop race', 'DROP')`, [
      DROP_RACE,
    ])
    await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2), ($1, $3)`, [
      DROP_RACE,
      HR_RACE,
      OLD_RACE,
    ])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('a senior who is not exclusively his → 403 MANAGER_USER_NOT_EXCLUSIVE, roster unchanged', async () => {
    for (const senior of [FREE_B, OWNER_FREE]) {
      const res = await rotate(app.manager, DROP_A, senior)
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
    }
    expect(await activeMembers(DROP_A)).toEqual([OLD_A])
  })

  it('the owner team (no manager) → 403 MANAGER_TEAM_OUT_OF_SCOPE (ADMIN control 2xx)', async () => {
    const res = await rotate(app.manager, DROP_OWNER, FREE_A2)
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
    expect(await activeMembers(DROP_OWNER)).toEqual([])
    expect(reachedReason(await rotate(app.admin, DROP_OWNER, OWNER_FREE))).toBeNull()
    expect(await activeMembers(DROP_OWNER)).toEqual([OWNER_FREE])
  })

  it('two-manager leak: neither manager rotates the senior on the other one team', async () => {
    const aOnB = await rotate(app.manager, DROP_B, FREE_A2)
    expect(deniedReason(aOnB)).toBeNull()
    expect(codeOf(aOnB)).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
    expect(await activeMembers(DROP_B)).toEqual([OLD_B])
    const bOnA = await rotate(app.otherManager, DROP_A, FREE_B)
    expect(deniedReason(bOnA)).toBeNull()
    expect(codeOf(bOnA)).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
    expect(await activeMembers(DROP_A)).toEqual([OLD_A])
  })

  it('his archived DROP team → refused (400 TEAM_ALREADY_ARCHIVED, as for every role)', async () => {
    const res = await rotate(app.manager, DROP_A_ARCH, FREE_A2)
    expect(res.status).toBe(400)
    expect(codeOf(res)).toBe('TEAM_ALREADY_ARCHIVED')
    expect(await activeMembers(DROP_A_ARCH)).toEqual([])
  })

  it('his regular (non-DROP) team → refused (400 TEAM_DROP_TEAMS_ONLY, as for every role)', async () => {
    const res = await rotate(app.manager, REGULAR_A, FREE_A2)
    expect(res.status).toBe(400)
    expect(codeOf(res)).toBe('TEAM_DROP_TEAMS_ONLY')
    expect(await activeMembers(REGULAR_A)).toEqual([])
  })

  it('his live DROP team + an exclusively-his senior → 2xx: old senior detached, new one active', async () => {
    const res = await rotate(app.manager, DROP_A, FREE_A)
    expect(reachedReason(res)).toBeNull()
    expect((res.body as { id: string }).id).toBe(DROP_A)
    expect(res.body).not.toHaveProperty('managerSharePercentOverride')
    expect(await activeMembers(DROP_A)).toEqual([FREE_A])
    const old = await q(
      `SELECT left_at IS NOT NULL AS left FROM team_members WHERE team_id = $1 AND user_id = $2`,
      [DROP_A, OLD_A],
    )
    expect(old.rows).toEqual([{ left: true }])
  })

  /**
   * CR-M-5 / SR-M-1: archiving the acting HR while it rotates. Tx A replays the lock order of
   * `UserArchiveService.archive` (the HR's `users` row FOR UPDATE, its archive and membership writes, then a `team_audit_log` insert on
   * this team, whose FK takes KEY SHARE on the team row). The rotate holds the team row and waits on
   * the HR's `users` row at its own audit insert. A team lock of FOR UPDATE closed the cycle (40P01,
   * a 500); FOR NO KEY UPDATE lets A's KEY SHARE through, so A commits and the rotate completes.
   */
  it('HR rotate vs an archive of that HR: no deadlock, A commits and the rotate is 2xx', async () => {
    const hr: Session = { id: HR_RACE, email: `${HR_RACE}@rotate.spec`, role: 'HR' }
    const a = await app.pool.connect()
    let rotation: Promise<HttpResult> | undefined
    try {
      await a.query('BEGIN')
      await a.query(`SET LOCAL lock_timeout = '15s'`)
      const aPid = (await a.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid
      await a.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [HR_RACE])
      await a.query(`UPDATE users SET archived_at = now(), updated_at = now() WHERE id = $1`, [
        HR_RACE,
      ])
      await a.query(
        `UPDATE team_members SET left_at = now() WHERE user_id = $1 AND left_at IS NULL`,
        [HR_RACE],
      )

      rotation = rotate(hr, DROP_RACE, FREE_RACE)
      // Existence before absence: the rotate must be seen waiting on A before A goes on.
      let waiting = false
      for (let i = 0; i < 200 && !waiting; i++) {
        const res = await q(
          `SELECT 1 FROM pg_stat_activity
            WHERE $1 = ANY(pg_blocking_pids(pid)) AND query ILIKE '%team_audit_log%'`,
          [aPid],
        )
        waiting = (res.rowCount ?? 0) > 0
        if (!waiting) await sleep(50)
      }
      expect(waiting).toBe(true)

      // A's audit insert on the team the rotate holds: its FK takes KEY SHARE on DROP_RACE.
      const aInsert = await a
        .query(
          `INSERT INTO team_audit_log (actor_id, target_id, action, changes)
           VALUES ($1, $2, 'team_member_removed', '{}'::jsonb)`,
          [app.admin.id, DROP_RACE],
        )
        .then(
          () => null,
          (err: { code?: string }) => err.code ?? 'error',
        )
      expect(aInsert).toBeNull()
      await a.query('COMMIT')

      const res = await rotation
      expect(reachedReason(res)).toBeNull()
      expect(await activeMembers(DROP_RACE)).toEqual([FREE_RACE])
    } finally {
      await a.query('ROLLBACK').catch(() => undefined)
      a.release()
      await rotation?.catch(() => undefined)
    }
  }, 60_000)
})
