import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { waitUntilBlockedBy } from '../finance/__test-helpers__/real-locks'
import { hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Review round 3 on PR #1559 over the real app: a SENIOR or a DROP can sit on a regular team and
 * on a drop team at once, so every "his team" lookup names which one it means (SO-R2-3..6).
 *
 * Fixtures (all written by the ADMIN):
 * - SENIOR_S: on drop team DTEAM_S (the older row, so an unordered first-row lookup lands on it)
 *   and on his regular team TEAM_S with HR_1; DROP_S is on TEAM_S (older row) and on DTEAM_S;
 * - SENIOR_O: only on drop team DTEAM_O (with DROP_O) — no regular team;
 * - DROP_U: alone on drop team DTEAM_U — archived and restored with it, also in a race.
 * Round 5 (SO-R4-1):
 * - SENIOR_A: on live drop team DTEAM_A (the older row, with HR_D) and on his ARCHIVED regular team
 *   TEAM_A — any regular team, even an archived one, wins over a drop team.
 * PR #1798, CR-L-3:
 * - DROP_R, SENIOR_R: archived, each on two archived teams of their kind (OLD archived before LAST).
 */

const NS = 'b2a10011-0011'
const SENIOR_S = nsId(NS, 10)
const SENIOR_O = nsId(NS, 11)
const DROP_S = nsId(NS, 12)
const DROP_O = nsId(NS, 13)
const DROP_U = nsId(NS, 14)
const HR_1 = nsId(NS, 15)
const HR_2 = nsId(NS, 16)
const TEAM_S = nsId(NS, 20)
const DTEAM_S = nsId(NS, 21)
const DTEAM_O = nsId(NS, 22)
const DTEAM_U = nsId(NS, 23)
const SENIOR_A = nsId(NS, 17)
const HR_D = nsId(NS, 18)
const HR_N = nsId(NS, 19)
const TEAM_A = nsId(NS, 24)
const DTEAM_A = nsId(NS, 25)
const DROP_R = nsId(NS, 30)
const SENIOR_R = nsId(NS, 31)
const DTEAM_OLD = nsId(NS, 32)
const DTEAM_LAST = nsId(NS, 33)
const TEAM_OLD = nsId(NS, 34)
const TEAM_LAST = nsId(NS, 35)

const USERS = [
  ...[SENIOR_S, SENIOR_O, DROP_S, DROP_O, DROP_U, HR_1, HR_2, SENIOR_A, HR_D, HR_N],
  ...[DROP_R, SENIOR_R],
]
const TEAMS = [
  ...[TEAM_S, DTEAM_S, DTEAM_O, DTEAM_U, TEAM_A, DTEAM_A],
  ...[DTEAM_OLD, DTEAM_LAST, TEAM_OLD, TEAM_LAST],
]
const DOMAIN = '@lookups.spec'
const CREATED_EMAIL = `created-uppercase${DOMAIN}`

const codeOf = (body: unknown) => (body as { code?: string } | null)?.code

describe.skipIf(!hasDatabaseUrl())('users — senior / drop team lookups (PR #1559 round 3)', () => {
  let app: ManagerDenyApp

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const team = async (id: string) =>
    (await q(`SELECT archived_at FROM teams WHERE id = $1`, [id])).rows[0] as {
      archived_at: Date | null
    }
  const activeTeamMembers = async (teamId: string) =>
    (
      await q(
        `SELECT user_id FROM team_members WHERE team_id = $1 AND left_at IS NULL ORDER BY user_id`,
        [teamId],
      )
    ).rows.map((r: { user_id: string }) => r.user_id)
  const userArchivedAt = async (id: string) =>
    (await q(`SELECT archived_at AS v FROM users WHERE id = $1`, [id])).rows[0]?.v as unknown

  /** The senior the uppercase test creates, with every team made for them. */
  async function cleanupCreated(): Promise<void> {
    const ids = (await q(`SELECT id FROM users WHERE email = $1`, [CREATED_EMAIL])).rows.map(
      (r: { id: string }) => r.id,
    )
    const own = (
      await q(`SELECT DISTINCT team_id FROM team_members WHERE user_id = ANY($1::uuid[])`, [ids])
    ).rows.map((r: { team_id: string }) => r.team_id)
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [own])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [own])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM user_emails WHERE user_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids])
  }

  async function cleanup(): Promise<void> {
    await cleanupCreated()
    const all = [...USERS, app?.admin.id].filter(Boolean)
    await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [all])
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM user_emails WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [id, role] of [
      [SENIOR_S, 'SENIOR'],
      [SENIOR_O, 'SENIOR'],
      [DROP_S, 'DROP'],
      [DROP_O, 'DROP'],
      [DROP_U, 'DROP'],
      [HR_1, 'HR'],
      [HR_2, 'HR'],
      [SENIOR_A, 'SENIOR'],
      [HR_D, 'HR'],
      [HR_N, 'HR'],
      [DROP_R, 'DROP'],
      [SENIOR_R, 'SENIOR'],
    ]) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}${DOMAIN}`,
        `Lookups ${role}`,
        role,
      ])
    }
    await q(
      `INSERT INTO teams (id, name, type) VALUES
       ($1, 'Lookups regular S', 'SENIOR'), ($2, 'Lookups drop S', 'DROP'),
       ($3, 'Lookups drop O', 'DROP'), ($4, 'Lookups drop U', 'DROP')`,
      [TEAM_S, DTEAM_S, DTEAM_O, DTEAM_U],
    )
    await q(
      `INSERT INTO teams (id, name, type, archived_at) VALUES
       ($1, 'Lookups regular A', 'SENIOR', now()), ($2, 'Lookups drop A', 'DROP', NULL)`,
      [TEAM_A, DTEAM_A],
    )
    await q(
      `INSERT INTO teams (id, name, type, archived_at) VALUES
       ($1, 'Lookups drop old', 'DROP', now() - interval '2 days'),
       ($2, 'Lookups drop last', 'DROP', now() - interval '1 day'),
       ($3, 'Lookups regular old', 'SENIOR', now() - interval '2 days'),
       ($4, 'Lookups regular last', 'SENIOR', now() - interval '1 day')`,
      [DTEAM_OLD, DTEAM_LAST, TEAM_OLD, TEAM_LAST],
    )
    await q(`UPDATE users SET archived_at = now() WHERE id = ANY($1::uuid[])`, [[DROP_R, SENIOR_R]])
    // Insertion order is the point: the "wrong" team's row comes first for SENIOR_S and DROP_S.
    for (const [t, u] of [
      [DTEAM_S, SENIOR_S],
      [TEAM_S, DROP_S],
      [TEAM_S, SENIOR_S],
      [TEAM_S, HR_1],
      [DTEAM_S, DROP_S],
      [DTEAM_O, SENIOR_O],
      [DTEAM_O, DROP_O],
      [DTEAM_U, DROP_U],
      [DTEAM_A, SENIOR_A],
      [DTEAM_A, HR_D],
      [TEAM_A, SENIOR_A],
      [DTEAM_LAST, DROP_R],
      [DTEAM_OLD, DROP_R],
      [TEAM_LAST, SENIOR_R],
      [TEAM_OLD, SENIOR_R],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [t, u])
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('PATCH a senior: the HR reconcile lands on his regular team only (SO-R2-3)', async () => {
    const res = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_S}`, {
      hrIds: [HR_1, HR_2],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(await activeTeamMembers(TEAM_S)).toEqual([HR_1, HR_2, SENIOR_S, DROP_S].sort())
    expect(await activeTeamMembers(DTEAM_S)).toEqual([SENIOR_S, DROP_S].sort())
  })

  // The database returns ids in lowercase, a body may carry them in uppercase.
  it('PATCH a senior with uppercase hrIds: a listed HR stays, a new one joins once', async () => {
    const auditRows = async () =>
      (
        await q(
          `SELECT action, changes->'userId'->>'after' AS added FROM team_audit_log
            WHERE target_id = $1 ORDER BY created_at`,
          [TEAM_S],
        )
      ).rows
    const listed = [HR_1, HR_2].map((id) => id.toUpperCase())
    const before = await auditRows()

    const same = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_S}`, { hrIds: listed })
    expect(same.status, JSON.stringify(same.body)).toBe(200)
    expect(await activeTeamMembers(TEAM_S)).toEqual([HR_1, HR_2, SENIOR_S, DROP_S].sort())
    expect(await auditRows()).toEqual(before)

    const joined = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_S}`, {
      hrIds: [...listed, HR_N, HR_N.toUpperCase()],
    })
    expect(joined.status, JSON.stringify(joined.body)).toBe(200)
    expect(await activeTeamMembers(TEAM_S)).toEqual([HR_1, HR_2, HR_N, SENIOR_S, DROP_S].sort())
    expect((await auditRows()).slice(before.length)).toEqual([
      { action: 'team_member_added', added: HR_N },
    ])

    // An id that is not an HR stays refused in any case.
    const refused = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_S}`, {
      hrIds: [...listed, DROP_O.toUpperCase()],
    })
    expect(refused.status).toBe(400)
    expect(codeOf(refused.body)).toBe('TEAM_HR_MEMBER_MUST_BE_HR')
  })

  it('uppercase hrIds: a new senior and a rejoining one get their new team', async () => {
    const hrIds = [HR_N, HR_N.toUpperCase()]
    const senior = {
      email: CREATED_EMAIL,
      displayName: 'Lookups created',
      role: 'SENIOR',
      monthlySalary: 1000,
      legalFullName: 'Шевченко Тарас Григорович',
      technicalRoles: SENIOR_TECHNICAL_ROLES,
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: `0x${'1'.repeat(40)}`,
    }
    const notHr = { hrIds: [DROP_O.toUpperCase()] }
    const refused = await app.call(app.admin, 'POST', '/api/users', { ...senior, ...notHr })
    expect(refused.status).toBe(400)
    expect(codeOf(refused.body)).toBe('TEAM_HR_MEMBER_MUST_BE_HR')

    const created = await app.call(app.admin, 'POST', '/api/users', { ...senior, hrIds })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const { id } = (await q(`SELECT id FROM users WHERE email = $1`, [CREATED_EMAIL])).rows[0] as {
      id: string
    }
    const teamOf = async () =>
      (
        await q(`SELECT team_id FROM team_members WHERE user_id = $1 AND left_at IS NULL`, [id])
      ).rows.map((r: { team_id: string }) => r.team_id)
    const [first] = await teamOf()
    expect(await activeTeamMembers(first as string)).toEqual([HR_N, id].sort())

    await q(`UPDATE team_members SET left_at = now() WHERE user_id = $1`, [id])
    await app.signContracts([id])
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active`,
      [id],
    )
    const who = { id, email: CREATED_EMAIL, role: 'SENIOR' as const }
    const rejoin = (over: object) =>
      app.call(who, 'POST', '/api/users/me/rejoin-team', { teamMode: 'CREATE_NEW', ...over })
    const wrong = await rejoin(notHr)
    expect(wrong.status, JSON.stringify(wrong.body)).toBe(400)
    expect(codeOf(wrong.body)).toBe('TEAM_HR_MEMBER_MUST_BE_HR')

    const back = await rejoin({ hrIds })
    expect(back.status, JSON.stringify(back.body)).toBe(201)
    const [second] = await teamOf()
    expect(second).not.toBe(first)
    expect(await activeTeamMembers(second as string)).toEqual([HR_N, id].sort())
  })

  // Round 5 (SO-R4-1): a live drop team never outranks his regular team, even an archived one.
  it('PATCH a senior whose regular team is archived: the HR reconcile stays on that team, the drop team is untouched', async () => {
    const res = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_A}`, { hrIds: [HR_N] })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(await activeTeamMembers(TEAM_A)).toEqual([HR_N, SENIOR_A].sort())
    expect(await activeTeamMembers(DTEAM_A)).toEqual([HR_D, SENIOR_A].sort())
  })

  it('PATCH a drop-team-only senior: the HR reconcile lands on his drop team (SO-R2-5)', async () => {
    const res = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_O}`, {
      hrIds: [HR_N],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(await activeTeamMembers(DTEAM_O)).toEqual([HR_N, SENIOR_O, DROP_O].sort())
    // the archive case below counts this team's members
    await q(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [DTEAM_O, HR_N])
  })

  it('archive impact: a senior previews his regular team, a drop his drop team (SO-R2-3, SO-R2-6)', async () => {
    const senior = await app.call(app.admin, 'GET', `/api/users/${SENIOR_S}/archive-impact`)
    expect(senior.status).toBe(200)
    expect(senior.body).toMatchObject({ role: 'SENIOR', teamName: 'Lookups regular S' })
    const drop = await app.call(app.admin, 'GET', `/api/users/${DROP_S}/archive-impact`)
    expect(drop.status).toBe(200)
    // The archive detaches the live senior of the drop team, so the preview names them (PR #1798, CR-L-2).
    expect(drop.body).toMatchObject({
      role: 'DROP',
      teamName: 'Lookups drop S',
      detachedSeniorName: 'Lookups SENIOR',
    })
    const alone = await app.call(app.admin, 'GET', `/api/users/${DROP_U}/archive-impact`)
    expect(alone.body).toMatchObject({ teamName: 'Lookups drop U', detachedSeniorName: null })
  })

  // PR #1807, CR-L-1: an add refuses a second senior, a role change of an HR on the team does not.
  it('archive impact: both seniors of a drop team are named, by the drop and by the team', async () => {
    await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [DTEAM_S, HR_2])
    try {
      const promoted = await app.call(app.admin, 'PATCH', `/api/users/${HR_2}`, {
        role: 'SENIOR',
        technicalRoles: SENIOR_TECHNICAL_ROLES,
      })
      expect(promoted.status, JSON.stringify(promoted.body)).toBe(200)
      const names = (value: unknown) => String(value).split(', ').sort()
      const both = ['Lookups HR', 'Lookups SENIOR']
      const drop = await app.call(app.admin, 'GET', `/api/users/${DROP_S}/archive-impact`)
      expect(names((drop.body as { detachedSeniorName: string }).detachedSeniorName)).toEqual(both)
      const team = await app.call(app.admin, 'GET', `/api/teams/${DTEAM_S}/archive-impact`)
      expect(names((team.body as { seniorName: string }).seniorName)).toEqual(both)
    } finally {
      await q(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [DTEAM_S, HR_2])
      await q(`UPDATE users SET role = 'HR', technical_roles = '{}' WHERE id = $1`, [HR_2])
    }
  })

  it('archive / unarchive a senior: only his regular team follows, never his drop team (SO-R2-3)', async () => {
    const archived = await app.call(app.admin, 'DELETE', `/api/users/${SENIOR_S}`)
    expect(archived.status, JSON.stringify(archived.body)).toBe(200)
    expect((await team(TEAM_S)).archived_at).not.toBeNull()
    expect((await team(DTEAM_S)).archived_at).toBeNull()
    const back = await app.call(app.admin, 'POST', `/api/users/${SENIOR_S}/unarchive`)
    expect(back.status, JSON.stringify(back.body)).toBe(201)
    expect((await team(TEAM_S)).archived_at).toBeNull()
    expect((await team(DTEAM_S)).archived_at).toBeNull()
  })

  it('archive a drop-team-only senior: no team is archived (his drop team is the drop cascade)', async () => {
    const res = await app.call(app.admin, 'DELETE', `/api/users/${SENIOR_O}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((await team(DTEAM_O)).archived_at).toBeNull()
    expect(await activeTeamMembers(DTEAM_O)).toEqual([SENIOR_O, DROP_O].sort())
  })

  it('drop archive, unarchive, archive again: his drop team follows him each time (#1733 QA r1)', async () => {
    for (let round = 0; round < 2; round++) {
      const archived = await app.call(app.admin, 'DELETE', `/api/users/drops/${DROP_U}`)
      expect(archived.status, JSON.stringify(archived.body)).toBe(200)
      expect(await userArchivedAt(DROP_U)).not.toBeNull()
      expect((await team(DTEAM_U)).archived_at).not.toBeNull()
      const back = await app.call(app.admin, 'POST', `/api/users/${DROP_U}/unarchive`)
      expect(back.status, JSON.stringify(back.body)).toBe(201)
      expect(await userArchivedAt(DROP_U)).toBeNull()
      expect((await team(DTEAM_U)).archived_at).toBeNull()
      expect(await activeTeamMembers(DTEAM_U)).toEqual([DROP_U])
    }
  })

  it('a drop restored earlier without his team: his archive is refused, a restore brings the team back', async () => {
    await q(`UPDATE teams SET archived_at = now() WHERE id = $1`, [DTEAM_U])
    const refused = await app.call(app.admin, 'DELETE', `/api/users/drops/${DROP_U}`)
    expect(refused.status, JSON.stringify(refused.body)).toBe(400)
    expect(codeOf(refused.body)).toBe('TEAM_ALREADY_ARCHIVED')
    const back = await app.call(app.admin, 'POST', `/api/teams/${DTEAM_U}/unarchive`)
    expect(back.status, JSON.stringify(back.body)).toBe(201)
    expect((await team(DTEAM_U)).archived_at).toBeNull()
  })

  it('two restores of one drop at once: one restores the pair, the other answers USER_NOT_ARCHIVED', async () => {
    const archived = await app.call(app.admin, 'DELETE', `/api/users/drops/${DROP_U}`)
    expect(archived.status, JSON.stringify(archived.body)).toBe(200)
    await q(`DELETE FROM team_audit_log WHERE target_id = $1`, [DTEAM_U])
    const holder = await app.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [DROP_U])
      const both = Promise.all([
        app.call(app.admin, 'POST', `/api/users/${DROP_U}/unarchive`),
        app.call(app.admin, 'POST', `/api/teams/${DTEAM_U}/unarchive`),
      ])
      await waitUntilBlockedBy(app.pool, holder)
      await holder.query('COMMIT')
      const answers = await both
      expect(answers.map((r) => r.status).sort()).toEqual([201, 400])
      expect(codeOf(answers.find((r) => r.status === 400)?.body)).toBe('USER_NOT_ARCHIVED')
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
    }
    expect((await team(DTEAM_U)).archived_at).toBeNull()
    const audit = await q(`SELECT action FROM team_audit_log WHERE target_id = $1`, [DTEAM_U])
    expect(audit.rows).toEqual([{ action: 'team_unarchived' }])
  })

  // The slot guard of a join ignores an archived drop team, so a restore must read his teams only
  // under his row lock: otherwise he ends up on two live ones.
  it('a restore that waits for his join to another drop team leaves the old team archived', async () => {
    await q(`UPDATE teams SET archived_at = now() WHERE id = $1`, [DTEAM_U])
    const rival = await app.pool.connect()
    try {
      await rival.query('BEGIN')
      await rival.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [DROP_U])
      await rival.query(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [
        DTEAM_A,
        DROP_U,
      ])
      const restore = app.call(app.admin, 'POST', `/api/teams/${DTEAM_U}/unarchive`)
      await waitUntilBlockedBy(app.pool, rival)
      await rival.query('COMMIT')
      const res = await restore
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(codeOf(res.body)).toBe('USER_NOT_ARCHIVED')
    } finally {
      await rival.query('ROLLBACK')
      rival.release()
    }
    expect((await team(DTEAM_U)).archived_at).not.toBeNull()
    expect((await team(DTEAM_A)).archived_at).toBeNull()
  })

  // PR #1798, CR-L-3: a restore takes the team archived last. Asked for another one, it answered
  // 201 while a different team came back.
  it('a team restore that waits while another team becomes the one to restore is refused', async () => {
    const rival = await app.pool.connect()
    try {
      await rival.query('BEGIN')
      await rival.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [DROP_R])
      await rival.query(`UPDATE teams SET archived_at = now() WHERE id = $1`, [DTEAM_OLD])
      const restore = app.call(app.admin, 'POST', `/api/teams/${DTEAM_LAST}/unarchive`)
      await waitUntilBlockedBy(app.pool, rival)
      await rival.query('COMMIT')
      const res = await restore
      expect(res.status, JSON.stringify(res.body)).toBe(409)
      expect(codeOf(res.body)).toBe('TEAM_RESTORES_ANOTHER_TEAM')
      expect(await userArchivedAt(DROP_R)).not.toBeNull()
      expect((await team(DTEAM_OLD)).archived_at).not.toBeNull()
    } finally {
      await rival.query('ROLLBACK')
      rival.release()
      // The state the next test starts from, also when this one is red.
      await q(`UPDATE teams SET archived_at = now() - interval '2 days' WHERE id = $1`, [DTEAM_OLD])
      await q(`UPDATE users SET archived_at = now() WHERE id = $1`, [DROP_R])
    }
  })

  it.each([
    ['drop', 'smaller', DROP_R, DTEAM_OLD, DTEAM_LAST],
    ['drop', 'larger', DROP_R, DTEAM_LAST, DTEAM_OLD],
    ['senior', 'smaller', SENIOR_R, TEAM_OLD, TEAM_LAST],
    ['senior', 'larger', SENIOR_R, TEAM_LAST, TEAM_OLD],
  ])(
    'restore of the older archived %s team (%s id) is refused, of the last one works',
    async (...row) => {
      const [, , user, old, last] = row
      await q(`UPDATE users SET archived_at = now() WHERE id = $1`, [user])
      await q(`UPDATE teams SET archived_at = now() - interval '2 days' WHERE id = $1`, [old])
      await q(`UPDATE teams SET archived_at = now() - interval '1 day' WHERE id = $1`, [last])

      const refused = await app.call(app.admin, 'POST', `/api/teams/${old}/unarchive`)
      expect(refused.status, JSON.stringify(refused.body)).toBe(409)
      expect(codeOf(refused.body)).toBe('TEAM_RESTORES_ANOTHER_TEAM')
      expect(await userArchivedAt(user)).not.toBeNull()
      expect((await team(old)).archived_at).not.toBeNull()
      expect((await team(last)).archived_at).not.toBeNull()

      const back = await app.call(app.admin, 'POST', `/api/teams/${last}/unarchive`)
      expect(back.status, JSON.stringify(back.body)).toBe(201)
      expect(await userArchivedAt(user)).toBeNull()
      expect((await team(old)).archived_at).not.toBeNull()
      expect((await team(last)).archived_at).toBeNull()
    },
  )
})
