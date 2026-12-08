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
 * Manager-role plan PR 3, part 2a over the real app: the MANAGER user writes (design §5 "Edit /
 * archive users, user-level defaults", "Change a user's role"), the archive cascade check (AC 5)
 * and owner Q7 (a tie-less user he created joins his read scope). Every grant is proved twice: in
 * scope it answers 2xx and writes the row, out of scope it is refused 403 and writes nothing.
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`):
 * - SENIOR_A: in team A (A's) and the senior of project A (A's) — exclusively A's;
 * - JUNIOR_A: an active member of project A — exclusively A's;
 * - SENIOR_X: the senior of project A2 (A's) but a member of team B (B's) — shared (§5 archive case);
 * - HR_ARCH: created by A, his only membership is on A's ARCHIVED team — tie-less, but the archive
 *   cascade would end a membership on an archived team (out of scope, owner Q1);
 * - UNTIED: created by A, no tie at all (Q7);
 * - SENIOR_B: B's.
 * Review round 1 on PR #1559 (owner 2026-12-01, CR-M-1):
 * - DROP_FREE: a DROP created by A with no tie; DROP_TIED: created by A, an active member of A's
 *   DROP team; DROP_B: a member of B's DROP team.
 */

const NS = 'b2a1000e-000e'
const SENIOR_A = nsId(NS, 10)
const JUNIOR_A = nsId(NS, 11)
const SENIOR_X = nsId(NS, 12)
const HR_ARCH = nsId(NS, 13)
const UNTIED = nsId(NS, 14)
const SENIOR_B = nsId(NS, 15)
const DROP_FREE = nsId(NS, 16)
const DROP_TIED = nsId(NS, 17)
const DROP_B = nsId(NS, 18)
const TEAM_A_DROP = nsId(NS, 23)
const TEAM_B_DROP = nsId(NS, 24)
const TEAM_A = nsId(NS, 20)
const TEAM_B = nsId(NS, 21)
const TEAM_A_ARCHIVED = nsId(NS, 22)
// Round 4 (SR-R4-M-1): seniors he created whose only team is archived — his, or manager B's.
const SENIOR_ARCH = nsId(NS, 19)
const SENIOR_FA = nsId(NS, 25)
const TEAM_B_ARCHIVED = nsId(NS, 26)
const PROJ_A = nsId(NS, 30)
const PROJ_A2 = nsId(NS, 31)
const PROJ_B = nsId(NS, 32)
const USERS = [
  SENIOR_A,
  JUNIOR_A,
  SENIOR_X,
  HR_ARCH,
  UNTIED,
  SENIOR_B,
  DROP_FREE,
  DROP_TIED,
  DROP_B,
  SENIOR_ARCH,
  SENIOR_FA,
]
const TEAMS = [TEAM_A, TEAM_B, TEAM_A_ARCHIVED, TEAM_A_DROP, TEAM_B_DROP, TEAM_B_ARCHIVED]
const CREATED_EMAIL = 'mgr-created-hr@uwrites.spec'
// Review round 1 (SR-H-1): what a MANAGER never gets back from a write.
const HIDDEN = [
  '0x00000000000000000000000000000000000fedcb',
  'UA903052992990004149000000001',
  '5550009998',
  'uwrites-google-sentinel',
]
const PROJECTS = [PROJ_A, PROJ_A2, PROJ_B]

const codeOf = (body: unknown) => (body as { code?: string } | null)?.code

describe.skipIf(!hasDatabaseUrl())('users — MANAGER writes over HTTP (PR 3 p2a)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const userRow = async (id: string) =>
    (
      await q(
        `SELECT email, display_name, role::text AS role, monthly_salary, admin_note, wallet_usdt_erc20,
                archived_at, registration_address, legal_full_name FROM users WHERE id = $1`,
        [id],
      )
    ).rows[0] as Record<string, unknown>
  const archivedAt = async (table: 'projects' | 'teams', id: string) =>
    (await q(`SELECT archived_at AS v FROM ${table} WHERE id = $1`, [id])).rows[0]?.v as unknown
  const activeMemberships = async (userId: string) =>
    Number(
      (
        await q(
          `SELECT (SELECT count(*) FROM team_members WHERE user_id = $1 AND left_at IS NULL)
                + (SELECT count(*) FROM project_members WHERE user_id = $1 AND left_at IS NULL) AS n`,
          [userId],
        )
      ).rows[0].n,
    )

  async function cleanup(): Promise<void> {
    const all = [...USERS, mgrA?.id, mgrB?.id, app?.admin.id].filter(Boolean)
    await q(`DELETE FROM user_audit_log WHERE target_id = ANY($1::uuid[])`, [all])
    await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM team_audit_log WHERE target_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [all])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM user_emails WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
    const created = (await q(`SELECT id FROM users WHERE email = $1`, [CREATED_EMAIL])).rows
    for (const { id } of created as { id: string }[]) {
      await q(`DELETE FROM user_audit_log WHERE target_id = $1`, [id])
      await q(`DELETE FROM user_emails WHERE user_id = $1`, [id])
      await q(`DELETE FROM users WHERE id = $1`, [id])
    }
  }

  /** SR-H-1: a MANAGER's answer has none of the hidden values. */
  const expectNoHidden = (body: unknown, label: string) => {
    const raw = JSON.stringify(body)
    for (const secret of HIDDEN) expect(raw, `${label} leaks ${secret}`).not.toContain(secret)
    expect(raw, label).not.toContain('googleId')
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    const user = (id: string, role: string, createdBy: string | null = null) =>
      q(
        `INSERT INTO users (id, email, display_name, role, created_by_id, monthly_salary)
         VALUES ($1, $2, $3, $4::role, $5, $6)`,
        [
          id,
          `${id}@uwrites.spec`,
          `Uwrites ${role}`,
          role,
          createdBy,
          role === 'SENIOR' ? null : 500,
        ],
      )
    await user(SENIOR_A, 'SENIOR')
    await user(JUNIOR_A, 'JUNIOR')
    await user(SENIOR_X, 'SENIOR')
    await user(HR_ARCH, 'HR', mgrA.id)
    await user(UNTIED, 'JUNIOR', mgrA.id)
    await user(SENIOR_B, 'SENIOR')
    await user(DROP_FREE, 'DROP', mgrA.id)
    await user(DROP_TIED, 'DROP', mgrA.id)
    await user(DROP_B, 'DROP')
    await user(SENIOR_ARCH, 'SENIOR', mgrA.id)
    await user(SENIOR_FA, 'SENIOR', mgrA.id)
    await q(
      `UPDATE users SET wallet_usdt_erc20 = $2, bank_uah_iban = $3, bank_uah_rnokpp = $4, google_id = $5
       WHERE id = $1`,
      [JUNIOR_A, ...HIDDEN],
    )
    await q(
      `INSERT INTO teams (id, name, manager_id, archived_at) VALUES
         ($1, 'Uwrites team A', $2, NULL), ($3, 'Uwrites team B', $4, NULL),
         ($5, 'Uwrites team A archived', $2, now()), ($6, 'Uwrites team B archived', $4, now())`,
      [TEAM_A, mgrA.id, TEAM_B, mgrB.id, TEAM_A_ARCHIVED, TEAM_B_ARCHIVED],
    )
    await q(
      `INSERT INTO teams (id, name, manager_id, type) VALUES
         ($1, 'Uwrites drop team A', $2, 'DROP'), ($3, 'Uwrites drop team B', $4, 'DROP')`,
      [TEAM_A_DROP, mgrA.id, TEAM_B_DROP, mgrB.id],
    )
    for (const [team, u] of [
      [TEAM_A, SENIOR_A],
      [TEAM_B, SENIOR_X],
      [TEAM_B, SENIOR_B],
      [TEAM_A_ARCHIVED, HR_ARCH],
      [TEAM_A_ARCHIVED, SENIOR_ARCH],
      [TEAM_B_ARCHIVED, SENIOR_FA],
      [TEAM_A_DROP, DROP_TIED],
      [TEAM_B_DROP, DROP_B],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [team, u])
    }
    const project = (id: string, seniorId: string, managerId: string) =>
      q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'Uwrites Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `Uwrites ${id.slice(-2)}`, seniorId, managerId],
      )
    await project(PROJ_A, SENIOR_A, mgrA.id)
    await project(PROJ_A2, SENIOR_X, mgrA.id)
    await project(PROJ_B, SENIOR_B, mgrB.id)
    await q(`INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`, [PROJ_A, JUNIOR_A])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  describe('PATCH /users/:id — profile fields', () => {
    it('an exclusively-his user: 200, the allowed fields written', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/users/${JUNIOR_A}`, {
        displayName: 'Uwrites renamed',
        monthlySalary: 700,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expectNoHidden(res.body, 'edit')
      const row = await userRow(JUNIOR_A)
      expect(row['display_name']).toBe('Uwrites renamed')
      expect(Number(row['monthly_salary'])).toBe(700)
    })

    it('owner 2026-12-01 (SR-M-1): he writes the address and the legal name, and reads them back', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/users/${JUNIOR_A}`, {
        registrationAddress: 'Uwrites address 1',
        legalFullName: 'Uwrites Legal Name',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body).toMatchObject({
        id: JUNIOR_A,
        registrationAddress: 'Uwrites address 1',
        legalFullName: 'Uwrites Legal Name',
      })
      expectNoHidden(res.body, 'edit')
      const row = await userRow(JUNIOR_A)
      expect(row['registration_address']).toBe('Uwrites address 1')
      expect(row['legal_full_name']).toBe('Uwrites Legal Name')
      const view = await app.call(mgrA, 'GET', `/api/users/${JUNIOR_A}`)
      expect(view.status, JSON.stringify(view.body)).toBe(200)
      expect((view.body as { user: unknown }).user).toMatchObject({
        registrationAddress: 'Uwrites address 1',
        legalFullName: 'Uwrites Legal Name',
      })
      expectNoHidden(view.body, 'view')
      const other = await app.call(mgrB, 'GET', `/api/users/${JUNIOR_A}`)
      expect(other.status).toBe(403)
    })

    it('CR-M-3: role into MANAGER or ADMIN on PATCH /users/:id: 403, nothing written', async () => {
      for (const [role, code] of [
        ['MANAGER', 'MANAGER_ROLE_CHANGE_FORBIDDEN'],
        ['ADMIN', 'ADMIN_ROLE_ASSIGNMENT_FORBIDDEN'],
      ]) {
        const before = await userRow(JUNIOR_A)
        const res = await app.call(mgrA, 'PATCH', `/api/users/${JUNIOR_A}`, {
          displayName: 'Must not land',
          role,
        })
        expect(res.status, JSON.stringify(res.body)).toBe(403)
        expect(codeOf(res.body)).toBe(code)
        expect(await userRow(JUNIOR_A)).toEqual(before)
      }
    })

    it.each([
      ['the login email', { email: 'changed@uwrites.spec' }],
      [
        'payout requisites',
        { paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0x' + 'a'.repeat(40) },
      ],
      ['the HR wiring', { hrIds: [] }],
    ])('%s: 403 MANAGER_FIELD_FORBIDDEN, nothing written', async (_label, patch) => {
      const before = await userRow(SENIOR_A)
      const res = await app.call(mgrA, 'PATCH', `/api/users/${SENIOR_A}`, {
        displayName: 'Must not land',
        ...patch,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_FIELD_FORBIDDEN')
      expect(await userRow(SENIOR_A)).toEqual(before)
    })

    it('ADMIN still edits the login email (regression)', async () => {
      const res = await app.call(app.admin, 'PATCH', `/api/users/${UNTIED}`, {
        email: `${UNTIED}-new@uwrites.spec`,
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect((await userRow(UNTIED))['email']).toBe(`${UNTIED}-new@uwrites.spec`)
    })
  })

  describe('targets that are not exclusively his: every write refused 403, nothing written', () => {
    const writes = (id: string): [string, 'PATCH' | 'DELETE', string, unknown][] => [
      ['edit', 'PATCH', `/api/users/${id}`, { displayName: 'Must not land' }],
      ['role', 'PATCH', `/api/users/${id}/role`, { role: 'JUNIOR' }],
      ['salary', 'PATCH', `/api/users/${id}/salary`, { monthlySalary: 800 }],
      ['note', 'PATCH', `/api/users/${id}/note`, { note: 'must not land' }],
      ['archive', 'DELETE', `/api/users/${id}`, undefined],
    ]

    it.each([
      ['a user shared with manager B', () => SENIOR_X],
      ['manager B’s user', () => SENIOR_B],
      ['another MANAGER', () => mgrB.id],
      ['an ADMIN', () => app.admin.id],
    ])('%s', async (_label, target) => {
      const id = target()
      const before = await userRow(id)
      for (const [name, method, url, body] of writes(id)) {
        const res = await app.call(mgrA, method, url, body)
        expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(403)
      }
      expect(await userRow(id)).toEqual(before)
    })

    it('himself: edit, role, salary, note refused 403; archive refused CANNOT_ARCHIVE_YOURSELF', async () => {
      const before = await userRow(mgrA.id)
      for (const [name, method, url, body] of writes(mgrA.id)) {
        const res = await app.call(mgrA, method, url, body)
        expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(403)
        const want = name === 'archive' ? 'CANNOT_ARCHIVE_YOURSELF' : 'MANAGER_USER_NOT_EXCLUSIVE'
        expect(codeOf(res.body), name).toBe(want)
      }
      expect(await userRow(mgrA.id)).toEqual(before)
    })
  })

  describe('role, salary, note on an exclusively-his user', () => {
    it('role: JUNIOR to HR 200; into MANAGER or ADMIN stays refused', async () => {
      // Review round 2 on PR #1559: seeded payout requisites and the Google id stay out of the answer.
      const pii = {
        bank_uah_iban: `UA${'7'.repeat(27)}`,
        bank_uah_rnokpp: '7777777777',
        wallet_usdt_erc20: `0x${'7'.repeat(40)}`,
        google_id: `gid-${UNTIED}`,
      }
      await q(
        `UPDATE users SET bank_uah_iban = $2, bank_uah_rnokpp = $3, wallet_usdt_erc20 = $4, google_id = $5
         WHERE id = $1`,
        [UNTIED, ...Object.values(pii)],
      )
      const ok = await app.call(mgrA, 'PATCH', `/api/users/${UNTIED}/role`, { role: 'HR' })
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      expect(ok.body).toMatchObject({ id: UNTIED, role: 'HR' })
      expectNoHidden(ok.body, 'role')
      for (const value of Object.values(pii)) expect(JSON.stringify(ok.body)).not.toContain(value)
      expect((await userRow(UNTIED))['role']).toBe('HR')
      for (const [role, code] of [
        ['MANAGER', 'MANAGER_ROLE_CHANGE_FORBIDDEN'],
        ['ADMIN', 'ADMIN_ROLE_ASSIGNMENT_FORBIDDEN'],
      ]) {
        const res = await app.call(mgrA, 'PATCH', `/api/users/${UNTIED}/role`, { role })
        expect(res.status, role).toBe(403)
        expect(codeOf(res.body)).toBe(code)
      }
      expect((await userRow(UNTIED))['role']).toBe('HR')
    })

    it('CR-M-1: his tie-less drop out of DROP 200; a tied drop 409 on both routes; into DROP 403', async () => {
      const ok = await app.call(mgrA, 'PATCH', `/api/users/${DROP_FREE}/role`, { role: 'JUNIOR' })
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      expect((await userRow(DROP_FREE))['role']).toBe('JUNIOR')
      const before = await userRow(DROP_TIED)
      for (const [url, body] of [
        [`/api/users/${DROP_TIED}/role`, { role: 'JUNIOR' }],
        [`/api/users/${DROP_TIED}`, { role: 'HR', displayName: 'Must not land' }],
      ] as const) {
        const res = await app.call(mgrA, 'PATCH', url, body)
        expect(res.status, JSON.stringify(res.body)).toBe(409)
        expect(codeOf(res.body)).toBe('MANAGER_DROP_ROLE_LIVE_TIES')
      }
      expect(await userRow(DROP_TIED)).toEqual(before)
      const into = await app.call(mgrA, 'PATCH', `/api/users/${DROP_FREE}/role`, { role: 'DROP' })
      expect(into.status).toBe(403)
      expect(codeOf(into.body)).toBe('DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT')
      const foreign = await app.call(mgrA, 'PATCH', `/api/users/${DROP_B}/role`, { role: 'JUNIOR' })
      expect(foreign.status).toBe(403)
      expect(codeOf(foreign.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect((await userRow(DROP_B))['role']).toBe('DROP')
    })

    it('CR-M-1: the ADMIN path is unchanged: a tied drop out of DROP still passes', async () => {
      const res = await app.call(app.admin, 'PATCH', `/api/users/${DROP_TIED}/role`, {
        role: 'JUNIOR',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      await q(`UPDATE users SET role = 'DROP' WHERE id = $1`, [DROP_TIED])
    })

    it('salary and note: 200, written', async () => {
      const salary = await app.call(mgrA, 'PATCH', `/api/users/${JUNIOR_A}/salary`, {
        monthlySalary: 900,
      })
      expect(salary.status, JSON.stringify(salary.body)).toBe(200)
      expectNoHidden(salary.body, 'salary')
      const note = await app.call(mgrA, 'PATCH', `/api/users/${JUNIOR_A}/note`, {
        note: 'uwrites note',
      })
      expect(note.status, JSON.stringify(note.body)).toBe(200)
      expectNoHidden(note.body, 'note')
      const row = await userRow(JUNIOR_A)
      expect(Number(row['monthly_salary'])).toBe(900)
      expect(row['admin_note']).toBe('uwrites note')
      // owner 2026-12-01: the note is shared; he reads it in his view.
      const view = await app.call(mgrA, 'GET', `/api/users/${JUNIOR_A}`)
      expect(JSON.stringify(view.body)).toContain('uwrites note')
    })

    it('SR-M-1: he creates a user with a registration address; the answer is his projection', async () => {
      const res = await app.call(mgrA, 'POST', '/api/users', {
        email: CREATED_EMAIL,
        displayName: 'Uwrites Created HR',
        role: 'HR',
        monthlySalary: 1000,
        legalFullName: 'Uwrites Created Legal',
        registrationAddress: 'Uwrites created address',
        walletUsdtErc20: HIDDEN[0],
      })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expectNoHidden(res.body, 'create')
      expect(res.body).toMatchObject({ registrationAddress: 'Uwrites created address' })
      const row = (
        await q(`SELECT registration_address, wallet_usdt_erc20 FROM users WHERE email = $1`, [
          CREATED_EMAIL,
        ])
      ).rows[0]
      expect(row).toEqual({
        registration_address: 'Uwrites created address',
        wallet_usdt_erc20: null,
      })
    })

    it('senior share cancel: his senior 201, proposal gone; a shared or foreign senior 403, kept', async () => {
      const pending = async (id: string) =>
        (await q(`SELECT pending_senior_share_percent AS p FROM users WHERE id = $1`, [id])).rows[0]
          ?.p as number | null
      const own = await app.call(mgrA, 'PATCH', `/api/users/${SENIOR_A}/salary`, {
        seniorSharePercent: 31,
      })
      expect(own.status, JSON.stringify(own.body)).toBe(200)
      const shared = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_X}/salary`, {
        seniorSharePercent: 32,
      })
      expect(shared.status, JSON.stringify(shared.body)).toBe(200)
      expect(Number(await pending(SENIOR_A))).toBe(31)
      expect(Number(await pending(SENIOR_X))).toBe(32)
      for (const [who, id] of [
        [mgrA, SENIOR_X],
        [mgrB, SENIOR_A],
      ] as const) {
        const res = await app.call(who, 'POST', `/api/users/${id}/senior-share/cancel`)
        expect(res.status, id).toBe(403)
        expect(codeOf(res.body)).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      }
      expect(Number(await pending(SENIOR_A))).toBe(31)
      expect(Number(await pending(SENIOR_X))).toBe(32)
      const ok = await app.call(mgrA, 'POST', `/api/users/${SENIOR_A}/senior-share/cancel`)
      expect(ok.status, JSON.stringify(ok.body)).toBe(201)
      expect(await pending(SENIOR_A)).toBeNull()
    })
  })

  // Review round 4 on PR #1559 (SR-R4-M-1): a MANAGER writes a senior's team channel only on a
  // live team of his. The senior is exclusively his in every case (no live tie elsewhere).
  describe('PATCH /users/:id — teamTelegramChannel', () => {
    const channel = async (teamId: string) =>
      (await q(`SELECT telegram_channel AS v FROM teams WHERE id = $1`, [teamId])).rows[0]
        ?.v as unknown

    it('his senior on his live team: 200, the channel written', async () => {
      const res = await app.call(mgrA, 'PATCH', `/api/users/${SENIOR_A}`, {
        teamTelegramChannel: '@uwrites_a',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await channel(TEAM_A)).toBe('@uwrites_a')
    })

    it.each([
      ['his archived team', () => SENIOR_ARCH, () => TEAM_A_ARCHIVED],
      ['manager B’s archived team', () => SENIOR_FA, () => TEAM_B_ARCHIVED],
    ])('a senior on %s: 403 MANAGER_TEAM_OUT_OF_SCOPE, nothing written', async (_l, sid, tid) => {
      const before = await userRow(sid())
      const res = await app.call(mgrA, 'PATCH', `/api/users/${sid()}`, {
        displayName: 'Must not land',
        teamTelegramChannel: '@uwrites_no',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
      expect(await channel(tid())).toBeNull()
      expect(await userRow(sid())).toEqual(before)
    })

    it('ADMIN unchanged: the channel of an archived team is written', async () => {
      const res = await app.call(app.admin, 'PATCH', `/api/users/${SENIOR_FA}`, {
        teamTelegramChannel: '@uwrites_admin',
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await channel(TEAM_B_ARCHIVED)).toBe('@uwrites_admin')
    })
  })

  describe('owner Q7: a tie-less user he created joins his read scope', () => {
    it('manager A reads UNTIED and lists him; manager B does not', async () => {
      const mine = await app.call(mgrA, 'GET', `/api/users/${UNTIED}`)
      expect(mine.status, JSON.stringify(mine.body)).toBe(200)
      const list = await app.call(mgrA, 'GET', '/api/users')
      expect((list.body as { id: string }[]).map((u) => u.id)).toContain(UNTIED)
      const other = await app.call(mgrB, 'GET', `/api/users/${UNTIED}`)
      expect(deniedReason(other)).toBeNull()
      const otherList = await app.call(mgrB, 'GET', '/api/users')
      expect((otherList.body as { id: string }[]).map((u) => u.id)).not.toContain(UNTIED)
    })
  })

  describe('archive (AC 5): the cascade must stay in his scope', () => {
    it('his project’s senior who sits in manager B’s team: 403, nothing archived or detached', async () => {
      const res = await app.call(mgrA, 'DELETE', `/api/users/${SENIOR_X}`)
      expect(res.status, JSON.stringify(res.body)).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
      expect((await userRow(SENIOR_X))['archived_at']).toBeNull()
      expect(await archivedAt('projects', PROJ_A2)).toBeNull()
      expect(await archivedAt('teams', TEAM_B)).toBeNull()
      expect(await activeMemberships(SENIOR_X)).toBe(1)
    })

    it('a user he created whose membership sits on his archived team: 403, membership kept', async () => {
      const res = await app.call(mgrA, 'DELETE', `/api/users/${HR_ARCH}`)
      expect(res.status, JSON.stringify(res.body)).toBe(403)
      expect(codeOf(res.body)).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
      expect((await userRow(HR_ARCH))['archived_at']).toBeNull()
      expect(await activeMemberships(HR_ARCH)).toBe(1)
    })

    it('his senior: 200, the senior, his team and his project archived', async () => {
      const res = await app.call(mgrA, 'DELETE', `/api/users/${SENIOR_A}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      // SR-H-1: the id and the date only.
      expect(Object.keys(res.body as object).sort()).toEqual(['archivedAt', 'id'])
      expect((await userRow(SENIOR_A))['archived_at']).not.toBeNull()
      expect(await archivedAt('teams', TEAM_A)).not.toBeNull()
      expect(await archivedAt('projects', PROJ_A)).not.toBeNull()
    })
  })
})
