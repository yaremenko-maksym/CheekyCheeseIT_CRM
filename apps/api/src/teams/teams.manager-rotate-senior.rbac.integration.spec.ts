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
 *
 * Role matrix aligned with the owner decision of 2026-12-23: only ADMIN and MANAGER rotate. HR_T, an
 * onboarded HR and active member of DROP_HR, is refused by the guard; ADMIN and the team's MANAGER
 * rotate the same team.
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
// The archive race (CR-M-5 / SR-M-1): MGR_RACE, the MANAGER and a member of DROP_RACE (senior
// OLD_RACE), rotates it to FREE_RACE.
const DROP_RACE = nsId(NS, 25)
const MGR_RACE = nsId(NS, 30)
const OLD_RACE = nsId(NS, 31)
const FREE_RACE = nsId(NS, 32)
// SR-M-3 (fix round 3): MGR_SR3, the MANAGER and a member of DROP_SR3 (senior OLD_SR3), rotates it
// to FREE_SR3 while a second rotation names MGR_SR3 as the new senior.
const DROP_SR3 = nsId(NS, 26)
const MGR_SR3 = nsId(NS, 33)
const OLD_SR3 = nsId(NS, 34)
const FREE_SR3 = nsId(NS, 35)
// Two rotations of DROP_SER (senior OLD_SER), to SER_1 and SER_2, at once.
const DROP_SER = nsId(NS, 27)
const OLD_SER = nsId(NS, 36)
const SER_1 = nsId(NS, 37)
const SER_2 = nsId(NS, 38)
// SR-L-4: manager A's DROP_L4 with its senior SEN_L4; HR_L4 (created by A) is the HR he adds.
const DROP_L4 = nsId(NS, 28)
const SEN_L4 = nsId(NS, 39)
const HR_L4 = nsId(NS, 40)
// Manager A's DROP_HR (senior OLD_HR) with HR_T as an active member; FREE_HR1 was created by A,
// FREE_HR2 by nobody.
const DROP_HR = nsId(NS, 29)
const HR_T = nsId(NS, 41)
const OLD_HR = nsId(NS, 42)
const FREE_HR1 = nsId(NS, 43)
const FREE_HR2 = nsId(NS, 44)
const RACE_MANAGERS = [MGR_RACE, MGR_SR3]
/** Onboarded actors this spec creates: the race MANAGERs (active ToS) and HR_T (also a contract). */
const ACTORS = [...RACE_MANAGERS, HR_T]
const USERS = [
  OLD_A,
  FREE_A,
  FREE_A2,
  FREE_B,
  OLD_B,
  OWNER_FREE,
  ...ACTORS,
  OLD_RACE,
  FREE_RACE,
  OLD_SR3,
  FREE_SR3,
  OLD_SER,
  SER_1,
  SER_2,
  SEN_L4,
  HR_L4,
  OLD_HR,
  FREE_HR1,
  FREE_HR2,
]
const TEAMS = [
  DROP_A,
  DROP_B,
  DROP_OWNER,
  DROP_A_ARCH,
  REGULAR_A,
  DROP_RACE,
  DROP_SR3,
  DROP_SER,
  DROP_L4,
  DROP_HR,
]
const POLLS = 200
const POLL_MS = 50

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

  /** Backends waiting on a lock that `pid` holds. */
  const blockedBy = async (pid: number): Promise<number[]> => {
    const res = await q(`SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`, [
      pid,
    ])
    return res.rows.map((r: { pid: number }) => r.pid)
  }

  /** Polls `probe` (bounded) until it returns true; the result says whether it ever did. */
  const eventually = async (probe: () => Promise<boolean>): Promise<boolean> => {
    for (let i = 0; i < POLLS; i++) {
      if (await probe()) return true
      await sleep(POLL_MS)
    }
    return false
  }

  /** A blocker transaction on its own connection, with its backend pid. */
  const blocker = async () => {
    const conn = await app.pool.connect()
    await conn.query('BEGIN')
    await conn.query(`SET LOCAL lock_timeout = '15s'`)
    const pid = (await conn.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid
    return { conn, pid }
  }

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [ACTORS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [ACTORS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    // The race MANAGERs first: FREE_RACE / FREE_SR3 are created by them (exclusively theirs).
    for (const mgr of RACE_MANAGERS) {
      await q(
        `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Rotate spec MANAGER', 'MANAGER')`,
        [mgr, `${mgr}@rotate.spec`],
      )
    }
    await q(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'Rotate spec HR', 'HR')`,
      [HR_T, `${HR_T}@rotate.spec`],
    )
    const seniors: [string, string | null][] = [
      [OLD_A, app.manager.id],
      [FREE_A, app.manager.id],
      [FREE_A2, app.manager.id],
      [FREE_B, app.otherManager.id],
      [OLD_B, app.otherManager.id],
      [OWNER_FREE, null],
      [OLD_RACE, null],
      [FREE_RACE, MGR_RACE],
      [OLD_SR3, null],
      [FREE_SR3, MGR_SR3],
      [OLD_SER, null],
      [SER_1, null],
      [SER_2, null],
      [SEN_L4, app.manager.id],
      [OLD_HR, null],
      [FREE_HR1, app.manager.id],
      [FREE_HR2, null],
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
    await q(
      `INSERT INTO teams (id, name, type, manager_id) VALUES ($1, 'Rotate drop L4', 'DROP', $2)`,
      [DROP_L4, app.manager.id],
    )
    await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [DROP_L4, SEN_L4])
    await q(
      `INSERT INTO users (id, email, display_name, role, created_by_id) VALUES ($1, $2, 'Rotate spec HR L4', 'HR', $3)`,
      [HR_L4, `${HR_L4}@rotate.spec`, app.manager.id],
    )
    // The actors are onboarded: active ToS, and HR_T a signed contract (a MANAGER needs none). A race
    // MANAGER is an active member of his DROP team beside its current senior, so archiving him writes
    // a `team_member_removed` audit row on that team, and the rotate writes the detach audit row
    // (`actor_id` = him).
    await app.signContracts([HR_T])
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, id FROM tos_versions, unnest($1::uuid[]) AS u WHERE is_active ON CONFLICT DO NOTHING`,
      [ACTORS],
    )
    const raceTeams: [string, string, string | null, string[]][] = [
      [DROP_RACE, 'Rotate drop race', MGR_RACE, [MGR_RACE, OLD_RACE]],
      [DROP_SR3, 'Rotate drop SR-M-3', MGR_SR3, [MGR_SR3, OLD_SR3]],
      [DROP_SER, 'Rotate drop serial', null, [OLD_SER]],
      [DROP_HR, 'Rotate drop HR', app.manager.id, [HR_T, OLD_HR]],
    ]
    for (const [id, name, managerId, members] of raceTeams) {
      await q(`INSERT INTO teams (id, name, type, manager_id) VALUES ($1, $2, 'DROP', $3)`, [
        id,
        name,
        managerId,
      ])
      await q(`INSERT INTO team_members (team_id, user_id) SELECT $1, unnest($2::uuid[])`, [
        id,
        members,
      ])
    }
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
    expect(res.body).not.toHaveProperty('notes')
    expect(res.body).not.toHaveProperty('seniorSharePercentOverride')
    expect(await activeMembers(DROP_A)).toEqual([FREE_A])
    const old = await q(
      `SELECT left_at IS NOT NULL AS left FROM team_members WHERE team_id = $1 AND user_id = $2`,
      [DROP_A, OLD_A],
    )
    expect(old.rows).toEqual([{ left: true }])
  })

  it('an HR member of the team → 403, nothing changes; ADMIN and the team MANAGER rotate it', async () => {
    const hr: Session = { id: HR_T, email: `${HR_T}@rotate.spec`, role: 'HR' }
    const auditRows = async (): Promise<number> =>
      (await q(`SELECT count(*)::int AS n FROM team_audit_log WHERE target_id = $1`, [DROP_HR]))
        .rows[0].n
    const auditBefore = await auditRows()
    const res = await rotate(hr, DROP_HR, FREE_HR1)
    expect(deniedReason(res)).toBeNull()
    expect(await activeMembers(DROP_HR)).toEqual([HR_T, OLD_HR].sort())
    expect(await auditRows()).toBe(auditBefore)

    expect(reachedReason(await rotate(app.manager, DROP_HR, FREE_HR1))).toBeNull()
    expect(await activeMembers(DROP_HR)).toEqual([HR_T, FREE_HR1].sort())
    expect(reachedReason(await rotate(app.admin, DROP_HR, FREE_HR2))).toBeNull()
    expect(await activeMembers(DROP_HR)).toEqual([HR_T, FREE_HR2].sort())
  })

  /**
   * CR-M-5 / SR-M-1: archiving the acting MANAGER while he rotates. Tx A replays the lock order of
   * `UserArchiveService.archive` (the MANAGER's `users` row FOR UPDATE, its archive and membership writes, then a `team_audit_log` insert on
   * this team, whose FK takes KEY SHARE on the team row). The rotate holds the team row and waits on
   * the MANAGER's `users` row at its own audit insert. A team lock of FOR UPDATE closed the cycle (40P01,
   * a 500); FOR NO KEY UPDATE lets A's KEY SHARE through, so A commits and the rotate completes.
   */
  it('MANAGER rotate vs an archive of that MANAGER: no deadlock, A commits and the rotate is 2xx', async () => {
    const mgr: Session = { id: MGR_RACE, email: `${MGR_RACE}@rotate.spec`, role: 'MANAGER' }
    const a = await app.pool.connect()
    let rotation: Promise<HttpResult> | undefined
    try {
      await a.query('BEGIN')
      await a.query(`SET LOCAL lock_timeout = '15s'`)
      const aPid = (await a.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid
      await a.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [MGR_RACE])
      await a.query(`UPDATE users SET archived_at = now(), updated_at = now() WHERE id = $1`, [
        MGR_RACE,
      ])
      await a.query(
        `UPDATE team_members SET left_at = now() WHERE user_id = $1 AND left_at IS NULL`,
        [MGR_RACE],
      )

      rotation = rotate(mgr, DROP_RACE, FREE_RACE)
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

  /**
   * SR-M-3: R1 by MGR_SR3 holds DROP_SR3 (users(FREE_SR3) FOR UPDATE, then the team row) and is
   * paused by tx B on the old senior's membership row. R2 names MGR_SR3, R1's actor, as the new
   * senior. Locking users(MGR_SR3) before proving it a SENIOR made R2 hold the row R1's audit insert
   * needs (FK KEY SHARE) while R2 waited on the team row: a cycle (40P01, a 500). R2 must now be
   * refused before it takes any lock, and R1 must complete.
   */
  it('a rotation naming another rotation’s actor as the new senior: 400 before any lock, the other completes', async () => {
    const mgr: Session = { id: MGR_SR3, email: `${MGR_SR3}@rotate.spec`, role: 'MANAGER' }
    const b = await blocker()
    let r1: Promise<HttpResult> | undefined
    let r2: Promise<HttpResult> | undefined
    try {
      await b.conn.query(
        `SELECT id FROM team_members WHERE team_id = $1 AND user_id = $2 FOR UPDATE`,
        [DROP_SR3, OLD_SR3],
      )
      r1 = rotate(mgr, DROP_SR3, FREE_SR3)
      // Existence before absence: R1 must be seen waiting on B (it then holds the team row).
      let r1Pid = 0
      expect(
        await eventually(async () => {
          r1Pid = (await blockedBy(b.pid))[0] ?? 0
          return r1Pid > 0
        }),
      ).toBe(true)

      let r2Settled = false
      r2 = rotate(app.admin, DROP_SR3, MGR_SR3).finally(() => {
        r2Settled = true
      })
      // R2 either settles or is seen waiting on R1's team row (the bug), whichever comes first.
      const r2Waited = await eventually(async () =>
        r2Settled ? true : (await blockedBy(r1Pid)).length > 0,
      ).then((seen) => seen && !r2Settled)
      await b.conn.query('COMMIT')

      const [res1, res2] = await Promise.all([r1, r2])
      expect({ status: res2.status, code: codeOf(res2) }).toEqual({
        status: 400,
        code: 'TEAM_USER_NOT_FOUND_OR_WRONG_ROLE',
      })
      expect(reachedReason(res1)).toBeNull()
      expect(r2Waited).toBe(false)
      expect(await activeMembers(DROP_SR3)).toEqual([MGR_SR3, FREE_SR3].sort())
    } finally {
      await b.conn.query('ROLLBACK').catch(() => undefined)
      b.conn.release()
      await Promise.allSettled([r1, r2])
    }
  }, 60_000)

  /**
   * SR-L-4: a rotation naming the team's current senior S, while T's MANAGER adds an HR to T. The add
   * holds the team row FOR UPDATE and then inserts a notification for every active member, S among
   * them (FK KEY SHARE on `users(S)`). Tx B holds `notifications` in SHARE mode, so the add is
   * parked after its team lock, before its first notification insert. A rotation that locked
   * `users(S)` before checking S's membership would wait on the add's team row while the add waits
   * on S: 40P01. The rotation must answer 400 before it takes any lock, and the add must commit
   * with its notification to S.
   */
  it('a rotation naming the current senior vs a MANAGER add to that team: 400 before any lock, the add notifies', async () => {
    const b = await blocker()
    let add: Promise<HttpResult> | undefined
    let rot: Promise<HttpResult> | undefined
    try {
      await b.conn.query('LOCK TABLE notifications IN SHARE MODE')
      add = app.call(app.manager, 'POST', `/api/teams/${DROP_L4}/members`, { userId: HR_L4 })
      // Existence before absence: the add must be seen parked on B (it then holds the team row).
      let addPid = 0
      expect(
        await eventually(async () => {
          addPid = (await blockedBy(b.pid))[0] ?? 0
          return addPid > 0
        }),
      ).toBe(true)

      let rotSettled = false
      rot = rotate(app.admin, DROP_L4, SEN_L4).finally(() => {
        rotSettled = true
      })
      // The rotation either settles or is seen waiting on the add's team row (the bug).
      const rotWaited = await eventually(async () =>
        rotSettled ? true : (await blockedBy(addPid)).length > 0,
      ).then((seen) => seen && !rotSettled)
      await b.conn.query('COMMIT')

      const [addRes, rotRes] = await Promise.all([add, rot])
      expect({ status: rotRes.status, code: codeOf(rotRes) }).toEqual({
        status: 400,
        code: 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM',
      })
      expect(reachedReason(addRes)).toBeNull()
      expect(rotWaited).toBe(false)
      expect(await activeMembers(DROP_L4)).toEqual([SEN_L4, HR_L4].sort())
      const told = await q(
        `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'TEAM_NEW_MEMBER' AND subject_id = $2`,
        [SEN_L4, DROP_L4],
      )
      expect(told.rows[0].n).toBe(1)
    } finally {
      await b.conn.query('ROLLBACK').catch(() => undefined)
      b.conn.release()
      await Promise.allSettled([add, rot])
    }
  }, 60_000)

  /**
   * Two rotations of one team to two valid seniors, released together by tx B on the team row:
   * they serialise on that row. Both are 201: the second detaches the senior the first attached
   * (CR-L-1: no 409, so a deadlock caught by the net fails this case). The team ends with exactly
   * one active senior.
   */
  it('two rotations of one team to two valid seniors serialise: both 201, one senior', async () => {
    const b = await blocker()
    let both: Promise<HttpResult[]> | undefined
    try {
      await b.conn.query(`SELECT id FROM teams WHERE id = $1 FOR NO KEY UPDATE`, [DROP_SER])
      both = Promise.all([rotate(app.admin, DROP_SER, SER_1), rotate(app.admin, DROP_SER, SER_2)])
      // Existence before absence: both must be seen waiting for B's team row. The first waits on B;
      // the second queues behind the first waiter's tuple lock, so it names that waiter, not B.
      const waiters = async (): Promise<number> => {
        const first = await blockedBy(b.pid)
        const behind = await Promise.all(first.map(blockedBy))
        return new Set([...first, ...behind.flat()]).size
      }
      expect(await eventually(async () => (await waiters()) === 2)).toBe(true)
      await b.conn.query('COMMIT')

      const results = await both
      expect(results.map((res) => res.status)).toEqual([201, 201])
      const active = await activeMembers(DROP_SER)
      expect(active).toHaveLength(1)
      expect([SER_1, SER_2]).toContain(active[0])
    } finally {
      await b.conn.query('ROLLBACK').catch(() => undefined)
      b.conn.release()
      await both?.catch(() => undefined)
    }
  }, 60_000)
})
