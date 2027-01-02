import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * The team's `telegram` / `telegramChannel` are gone from the API, the columns stay (owner decision
 * 2026-12-18). An old web bundle still sends both for a while, so every write that accepted them
 * must ignore them: the rest of the body is applied, the stored values are kept, the answer is the
 * usual one. A value the old schema refused is ignored too.
 *
 * Fixtures: SENIOR_A (with HR_A) on manager A's TEAM_A; SENIOR_FA, created by manager A, whose only
 * team is manager B's archived TEAM_FA; TEAM_B, manager B's live team without HR_A; JUNIOR_A and
 * HR_M, created by manager A, on no team (HR_M stays exclusively his, HR_A joins the ADMIN's drop
 * teams).
 */

const NS = 'b2a10026-0026'
const SENIOR_A = nsId(NS, 10)
const HR_A = nsId(NS, 11)
const SENIOR_FA = nsId(NS, 12)
const JUNIOR_A = nsId(NS, 13)
const SENIOR_FREE = nsId(NS, 14)
const HR_M = nsId(NS, 15)
const TEAM_A = nsId(NS, 20)
const TEAM_FA = nsId(NS, 21)
const TEAM_B = nsId(NS, 22)
const TEAMS = [TEAM_A, TEAM_FA, TEAM_B]
const DOMAIN = '@teamtg.spec'
const NEW_TEAM = 'Teamtg created'

const STORED = { telegram: 'https://t.me/stored_chat', telegram_channel: '@stored_channel' }
const EMPTY = { telegram: null, telegram_channel: null }

/** A valid value, both ways to clear it, and values the old schemas refused. */
const CHANNELS = ['@other_channel', '', null, 'no spaces allowed', 42]
const CHATS = ['https://t.me/other_chat', '', null, 'https://example.com/chat', 42]

describe.skipIf(!hasDatabaseUrl())('team telegram fields are ignored by the API', () => {
  let app: ManagerDenyApp

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const stored = async (teamId: string) =>
    (await q(`SELECT telegram, telegram_channel FROM teams WHERE id = $1`, [teamId]))
      .rows[0] as unknown
  const displayName = async (id: string) =>
    (await q(`SELECT display_name AS v FROM users WHERE id = $1`, [id])).rows[0]?.v as unknown
  const auditRows = async (teamId: string) =>
    (await q(`SELECT changes FROM team_audit_log WHERE target_id = $1`, [teamId])).rows

  /** The team object itself; a member keeps his own `telegram`. */
  const expectNoTeamTelegram = (team: unknown) => {
    expect(team).toEqual(expect.objectContaining({ id: expect.any(String) }))
    expect(Object.keys(team as object)).not.toContain('telegram')
    expect(Object.keys(team as object)).not.toContain('telegramChannel')
  }

  async function cleanup(): Promise<void> {
    const ids = (res: { rows: { id: string }[] }) => res.rows.map((r) => r.id)
    const users = ids(await q(`SELECT id FROM users WHERE email LIKE $1`, [`%${DOMAIN}`]))
    const teams = [
      ...TEAMS,
      ...ids(
        await q(
          `SELECT DISTINCT t.id FROM teams t LEFT JOIN team_members m ON m.team_id = t.id
           WHERE t.name = $1 OR m.user_id = ANY($2::uuid[])`,
          [NEW_TEAM, users],
        ),
      ),
    ]
    await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [teams])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [teams])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [teams])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM user_emails WHERE user_id = ANY($1::uuid[])`, [users])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [id, role, createdBy] of [
      [SENIOR_A, 'SENIOR', null],
      [HR_A, 'HR', null],
      [SENIOR_FA, 'SENIOR', app.manager.id],
      [JUNIOR_A, 'JUNIOR', app.manager.id],
      [SENIOR_FREE, 'SENIOR', app.manager.id],
      [HR_M, 'HR', app.manager.id],
    ]) {
      await q(
        `INSERT INTO users (id, email, display_name, role, created_by_id)
         VALUES ($1, $2, $3, $4::role, $5)`,
        [id, `${id}${DOMAIN}`, `Teamtg ${role}`, role, createdBy],
      )
    }
    await q(
      `INSERT INTO teams (id, name, manager_id, archived_at) VALUES
         ($1, 'Teamtg A', $2, NULL), ($3, 'Teamtg FA', $4, now()), ($5, 'Teamtg B', $4, NULL)`,
      [TEAM_A, app.manager.id, TEAM_FA, app.otherManager.id, TEAM_B],
    )
    for (const [team, user] of [
      [TEAM_A, SENIOR_A],
      [TEAM_A, HR_A],
      [TEAM_FA, SENIOR_FA],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, user])
    }
    await app.signContracts([HR_A])
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
      [HR_A],
    )
  }, 300_000)

  beforeEach(async () => {
    await q(`UPDATE teams SET telegram = $2, telegram_channel = $3 WHERE id = ANY($1::uuid[])`, [
      TEAMS,
      STORED.telegram,
      STORED.telegram_channel,
    ])
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
  })

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const ACTORS: [string, () => Session][] = [
    ['ADMIN', () => app.admin],
    ['MANAGER', () => app.manager],
  ]

  describe.each(ACTORS)('%s', (role, actor) => {
    it.each(CHATS.map((telegram, i) => ({ telegram, telegramChannel: CHANNELS[i] })))(
      'PATCH /teams/:id ignores %j, the rest of the body is written',
      async (fields) => {
        const notes = `note ${role} ${JSON.stringify(fields)}`
        const res = await app.call(actor(), 'PATCH', `/api/teams/${TEAM_A}`, {
          name: 'Teamtg A',
          notes,
          ...fields,
        })
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(res.body).toMatchObject({ id: TEAM_A })
        // `notes` come with the edit form of the team.
        expect((res.body as { notes?: string }).notes).toBe(role === 'ADMIN' ? notes : undefined)
        const { rows } = await q(`SELECT notes FROM teams WHERE id = $1`, [TEAM_A])
        expect(rows).toEqual([{ notes }])
        expectNoTeamTelegram(res.body)
        expect(await stored(TEAM_A)).toEqual(STORED)
      },
    )

    it('PATCH /teams/:id with the required name and only the old fields: 200, they are untouched', async () => {
      const res = await app.call(actor(), 'PATCH', `/api/teams/${TEAM_A}`, {
        name: 'Teamtg A',
        telegram: 'https://t.me/only_this',
        telegramChannel: '@only_this',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body).toMatchObject({ id: TEAM_A, name: 'Teamtg A' })
      expectNoTeamTelegram(res.body)
      expect(await stored(TEAM_A)).toEqual(STORED)
    })

    it.each(CHANNELS)('PATCH /users/:id ignores teamTelegramChannel %j', async (value) => {
      const name = `Teamtg ${role} ${JSON.stringify(value)}`
      const res = await app.call(actor(), 'PATCH', `/api/users/${SENIOR_A}`, {
        displayName: name,
        teamTelegramChannel: value,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await displayName(SENIOR_A)).toBe(name)
      expect(await stored(TEAM_A)).toEqual(STORED)
      expect(await auditRows(TEAM_A)).toEqual([])
    })

    // An old dialog with only the channel edited sends a body of this one key.
    it('PATCH /users/:id with nothing but teamTelegramChannel: 200, the team is untouched', async () => {
      const res = await app.call(actor(), 'PATCH', `/api/users/${SENIOR_A}`, {
        teamTelegramChannel: '@only_this',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await stored(TEAM_A)).toEqual(STORED)
      expect(await auditRows(TEAM_A)).toEqual([])
    })

    it('PATCH /users/:id of a JUNIOR ignores the field: no SENIOR-only 400', async () => {
      const res = await app.call(actor(), 'PATCH', `/api/users/${JUNIOR_A}`, {
        displayName: `Teamtg junior ${role}`,
        teamTelegramChannel: '@other_channel',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await displayName(JUNIOR_A)).toBe(`Teamtg junior ${role}`)
    })

    it.each(['@other_channel', 'no spaces allowed'])(
      'POST /users/drops ignores telegramChannel %j: 201, the new team has none',
      async (telegramChannel) => {
        const email = `drop-${role}-${telegramChannel.length}${DOMAIN}`.toLowerCase()
        const res = await app.call(actor(), 'POST', '/api/users/drops', {
          email,
          displayName: 'Teamtg drop',
          legalFullName: 'Шевченко Тарас Григорович',
          hrIds: [role === 'MANAGER' ? HR_M : HR_A],
          paymentMethod: 'USDT_ERC20',
          walletUsdtErc20: `0x${'a'.repeat(40)}`,
          telegramChannel,
        })
        expect(res.status, JSON.stringify(res.body)).toBe(201)
        const team = (
          await q(
            `SELECT t.id FROM teams t JOIN team_members m ON m.team_id = t.id
               JOIN users u ON u.id = m.user_id WHERE u.email = $1`,
            [email],
          )
        ).rows[0] as { id: string }
        expect(await stored(team.id)).toEqual(EMPTY)
      },
    )

    it('GET /teams and GET /teams/:id do not return the fields', async () => {
      const one = await app.call(actor(), 'GET', `/api/teams/${TEAM_A}`)
      expect(one.status).toBe(200)
      expectNoTeamTelegram(one.body)
      const list = await app.call(actor(), 'GET', '/api/teams')
      expect(list.status).toBe(200)
      expectNoTeamTelegram((list.body as { id: string }[]).find((t) => t.id === TEAM_A))
    })
  })

  describe('HR', () => {
    const hr: Session = { id: HR_A, email: `${HR_A}${DOMAIN}`, role: 'HR' }

    it.each(CHATS.map((telegram, i) => ({ telegram, telegramChannel: CHANNELS[i] })))(
      'PATCH /teams/:id of the own team ignores %j, the rest of the body is written',
      async (fields) => {
        const notes = `note HR ${JSON.stringify(fields)}`
        const res = await app.call(hr, 'PATCH', `/api/teams/${TEAM_A}`, {
          name: 'Teamtg A',
          notes,
          ...fields,
        })
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(res.body).toMatchObject({ id: TEAM_A, notes })
        expectNoTeamTelegram(res.body)
        expect(await stored(TEAM_A)).toEqual(STORED)
      },
    )

    it.each([{}, { telegram: 'https://t.me/other_chat', telegramChannel: '@other_channel' }])(
      'PATCH /teams/:id of a team without this HR, extra %j: 403, nothing is written',
      async (extra) => {
        const res = await app.call(hr, 'PATCH', `/api/teams/${TEAM_B}`, {
          name: 'Must not land',
          ...extra,
        })
        expect(deniedReason(res)).toBeNull()
        expect((await q(`SELECT name FROM teams WHERE id = $1`, [TEAM_B])).rows).toEqual([
          { name: 'Teamtg B' },
        ])
        expect(await stored(TEAM_B)).toEqual(STORED)
      },
    )
  })

  // The manager scope check on the channel goes with the channel. The same edit without the field is
  // 200 (first row), so ignoring the field opens no other write.
  it.each([{}, { teamTelegramChannel: '@other_channel' }])(
    'MANAGER edits his senior whose only team is another manager’s archived one, extra %j: 200',
    async (extra) => {
      const name = `Teamtg FA ${Object.keys(extra).length}`
      const res = await app.call(app.manager, 'PATCH', `/api/users/${SENIOR_FA}`, {
        displayName: name,
        ...extra,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await displayName(SENIOR_FA)).toBe(name)
      expect(await stored(TEAM_FA)).toEqual(STORED)
    },
  )

  it('POST /teams ignores telegramChannel, a formerly refused value too: 201, the new team has none', async () => {
    const res = await app.call(app.admin, 'POST', '/api/teams', {
      name: NEW_TEAM,
      seniorId: SENIOR_FREE,
      hrIds: [HR_A],
      accountantId: null,
      telegramChannel: 'no spaces allowed',
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expectNoTeamTelegram(res.body)
    expect(await stored((res.body as { id: string }).id)).toEqual(EMPTY)
  })
})
