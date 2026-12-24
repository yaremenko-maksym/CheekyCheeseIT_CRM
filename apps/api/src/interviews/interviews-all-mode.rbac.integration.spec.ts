import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { hasDatabaseUrl } from '../test/require-real-db'
import type { InterviewAccessPolicyService } from './interview-access-policy.service'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Interviews redesign, owner decision D1, over the real app and real Postgres:
 * `GET /api/interviews?seniorId=all` answers exactly the union of the boards the caller's board
 * selector offers (`GET /interviews/seniors`), each read one by one. No role gains a row: an archived
 * senior is left out of `all` for every role, though his board still opens by id.
 *
 * Fixtures:
 * - TEAM_H: HR_H, SEN_H and SEN_ARCH (archived; archiving leaves the team row active).
 * - TEAM_F: SEN_FOREIGN only — a foreign board for HR_H and the MANAGER.
 * - TEAM_M: managed by `app.manager`, holds SEN_M and SEN_ARCH_M (archived).
 * - SEN_SHARED: in TEAM_M and TEAM_F, so the MANAGER reads the board but may not write to it.
 * - SEN_TEAMLESS: in no team (the teamless SENIOR refusal).
 * - HR_EMPTY and `app.otherManager`: no accessible senior at all.
 */

const NS = 'a11b0001-0001'
const SEN_H = nsId(NS, 10)
const SEN_ARCH = nsId(NS, 11)
const SEN_FOREIGN = nsId(NS, 12)
const SEN_M = nsId(NS, 13)
const SEN_TEAMLESS = nsId(NS, 14)
const SEN_ARCH_M = nsId(NS, 15)
const SEN_SHARED = nsId(NS, 16)
const SENIORS = [SEN_H, SEN_ARCH, SEN_FOREIGN, SEN_M, SEN_TEAMLESS, SEN_ARCH_M, SEN_SHARED]
const HR_H = nsId(NS, 20)
const HR_EMPTY = nsId(NS, 21)
const JUNIOR = nsId(NS, 22)
const DROP = nsId(NS, 23)
const USERS = [...SENIORS, HR_H, HR_EMPTY, JUNIOR, DROP]
const TEAM_H = nsId(NS, 30)
const TEAM_F = nsId(NS, 31)
const TEAM_M = nsId(NS, 32)
const TEAMS = [TEAM_H, TEAM_F, TEAM_M]
const INT_H1 = nsId(NS, 40)
const INT_H2 = nsId(NS, 41)
const INT_ARCH = nsId(NS, 42)
const INT_FOREIGN = nsId(NS, 43)
const INT_M = nsId(NS, 44)
const INT_TEAMLESS = nsId(NS, 45)
const INT_ARCH_M = nsId(NS, 46)
const INT_SHARED = nsId(NS, 47)
const DOMAIN = '@allmode.spec'

const session = (id: string, role: Session['role']): Session => ({
  id,
  email: `${id}${DOMAIN}`,
  role,
})
const hrH = session(HR_H, 'HR')
const hrEmpty = session(HR_EMPTY, 'HR')
const seniorH = session(SEN_H, 'SENIOR')
const seniorTeamless = session(SEN_TEAMLESS, 'SENIOR')
const junior = session(JUNIOR, 'JUNIOR')
const drop = session(DROP, 'DROP')

type Card = { id: string; seniorId: string }

describe.skipIf(!hasDatabaseUrl())('interviews — GET ?seniorId=all (D1) over HTTP', () => {
  let app: ManagerDenyApp

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const list = (who: Session, seniorId: string) =>
    app.call(who, 'GET', `/api/interviews?seniorId=${seniorId}`)

  async function allIds(who: Session): Promise<string[]> {
    const res = await list(who, 'all')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return (res.body as Card[]).map((c) => c.id).sort()
  }

  /** The union of the one-by-one answers over `seniorIds`; a 403 is a board he may not open. */
  async function unionIds(who: Session, seniorIds: string[]): Promise<string[]> {
    const ids = new Set<string>()
    for (const seniorId of seniorIds) {
      const res = await list(who, seniorId)
      if (res.status === 403) continue
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      for (const c of res.body as Card[]) ids.add(c.id)
    }
    return [...ids].sort()
  }

  async function selectorIds(who: Session): Promise<string[]> {
    const res = await app.call(who, 'GET', '/api/interviews/seniors')
    expect(res.status).toBe(200)
    return (res.body as { id: string }[]).map((s) => s.id)
  }

  async function cleanup(): Promise<void> {
    await q(`DELETE FROM interviews WHERE senior_id = ANY($1::uuid[])`, [SENIORS])
    await q(`DELETE FROM team_members WHERE team_id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [TEAMS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [id, role] of [
      [SEN_H, 'SENIOR'],
      [SEN_FOREIGN, 'SENIOR'],
      [SEN_M, 'SENIOR'],
      [SEN_TEAMLESS, 'SENIOR'],
      [SEN_SHARED, 'SENIOR'],
      [HR_H, 'HR'],
      [HR_EMPTY, 'HR'],
      [JUNIOR, 'JUNIOR'],
      [DROP, 'DROP'],
    ] as const) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        `${id}${DOMAIN}`,
        `All mode ${role}`,
        role,
      ])
    }
    for (const id of [SEN_ARCH, SEN_ARCH_M]) {
      await q(
        `INSERT INTO users (id, email, display_name, role, archived_at)
         VALUES ($1, $2, 'All mode archived SENIOR', 'SENIOR', now())`,
        [id, `${id}${DOMAIN}`],
      )
    }
    // Every session must pass the onboarding guard, or a 403 would prove nothing about the read.
    await app.signContracts(USERS)
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, t.id FROM tos_versions t, unnest($1::uuid[]) AS u WHERE t.is_active
       ON CONFLICT DO NOTHING`,
      [USERS],
    )
    await q(
      `INSERT INTO teams (id, name, manager_id)
       VALUES ($1, 'All mode H', NULL), ($2, 'All mode F', NULL), ($3, 'All mode M', $4)`,
      [TEAM_H, TEAM_F, TEAM_M, app.manager.id],
    )
    for (const [teamId, userId] of [
      [TEAM_H, HR_H],
      [TEAM_H, SEN_H],
      [TEAM_H, SEN_ARCH],
      [TEAM_F, SEN_FOREIGN],
      [TEAM_M, SEN_M],
      [TEAM_M, SEN_ARCH_M],
      [TEAM_M, SEN_SHARED],
      [TEAM_F, SEN_SHARED],
    ]) {
      await q(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, userId])
    }
    for (const [id, seniorId, stage] of [
      [INT_H1, SEN_H, 'HR_SCREEN'],
      [INT_H2, SEN_H, 'OFFER_RECEIVED'],
      [INT_ARCH, SEN_ARCH, 'HR_SCREEN'],
      [INT_FOREIGN, SEN_FOREIGN, 'HR_SCREEN'],
      [INT_M, SEN_M, 'HR_SCREEN'],
      [INT_TEAMLESS, SEN_TEAMLESS, 'HR_SCREEN'],
      [INT_ARCH_M, SEN_ARCH_M, 'HR_SCREEN'],
      [INT_SHARED, SEN_SHARED, 'HR_SCREEN'],
    ]) {
      await q(
        `INSERT INTO interviews (id, senior_id, company_name, stage) VALUES ($1, $2, 'All mode Co', $3)`,
        [id, seniorId, stage],
      )
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('ADMIN: `all` equals the union over his board selector; the archived senior is absent', async () => {
    const selector = await selectorIds(app.admin)
    expect(selector).not.toContain(SEN_ARCH)
    expect(selector).not.toContain(SEN_ARCH_M)
    const all = await allIds(app.admin)
    expect(all).toEqual(await unionIds(app.admin, selector))
    expect(all).toEqual(expect.arrayContaining([INT_H1, INT_H2, INT_FOREIGN, INT_M, INT_TEAMLESS]))
    expect(all).not.toContain(INT_ARCH)
    expect(all).not.toContain(INT_ARCH_M)
    // He can still open the archived board by id: `all` deliberately follows the selector.
    expect((await list(app.admin, SEN_ARCH)).status).toBe(200)
  })

  it('HR: `all` equals the union over his selector; the foreign and the archived boards are absent', async () => {
    // The app runs the compiled build, so the provider token is the compiled class.
    const { InterviewAccessPolicyService: PolicyToken } = requireCompiled<{
      InterviewAccessPolicyService: abstract new (...a: never[]) => InterviewAccessPolicyService
    }>('interviews/interview-access-policy.service')
    const accessible = await app
      .get(PolicyToken)
      .getAccessibleSeniorIds({ id: HR_H, role: 'HR' } as SessionUser)
    // Archiving keeps the team row, so the HR's gate still holds the archived senior.
    expect([...accessible].sort()).toEqual([SEN_H, SEN_ARCH].sort())
    const selector = await selectorIds(hrH)
    expect(selector).toEqual([SEN_H])

    const all = await allIds(hrH)
    expect(all).toEqual(await unionIds(hrH, selector))
    expect(all).toEqual([INT_H1, INT_H2].sort())
    expect(all).not.toContain(INT_FOREIGN)
    // The archived board still opens by id and holds a card, so its absence above is the filter.
    expect(await unionIds(hrH, [SEN_ARCH])).toEqual([INT_ARCH])
    expect(all).not.toContain(INT_ARCH)
  })

  it('MANAGER: `all` equals the union over his selector; foreign, HR-team and archived boards are absent', async () => {
    const selector = await selectorIds(app.manager)
    expect(selector).toContain(SEN_M)
    expect(selector).not.toContain(SEN_ARCH_M)
    const all = await allIds(app.manager)
    expect(all).toEqual(await unionIds(app.manager, selector))
    expect(all).toEqual([INT_M, INT_SHARED].sort())
    expect(await unionIds(app.manager, [SEN_ARCH_M])).toEqual([INT_ARCH_M])
    expect(all).not.toContain(INT_ARCH_M)
  })

  it('MANAGER: `all` holds a shared senior’s card, and his write to it is still refused', async () => {
    const seniors = (await app.call(app.manager, 'GET', '/api/interviews/seniors')).body as {
      id: string
      canWrite: boolean
    }[]
    expect(seniors.find((s) => s.id === SEN_SHARED)?.canWrite).toBe(false)
    expect(seniors.find((s) => s.id === SEN_M)?.canWrite).toBe(true)
    expect(await allIds(app.manager)).toContain(INT_SHARED)
    const move = await app.call(app.manager, 'PATCH', `/api/interviews/${INT_SHARED}/move`, {
      stage: 'TECH_INTERVIEW',
      position: 0,
    })
    expect(move.status, JSON.stringify(move.body)).toBe(403)
    expect((move.body as { code?: string }).code).toBe('MANAGER_USER_NOT_EXCLUSIVE')
  })

  it('HR and MANAGER with no accessible senior get [] (the filter is never dropped)', async () => {
    for (const who of [hrEmpty, app.otherManager]) {
      expect(await allIds(who)).toEqual([])
      expect(await unionIds(who, SENIORS)).toEqual([])
    }
  })

  it('SENIOR: `all` is his own board, the same answer as his one-by-one read', async () => {
    const all = await list(seniorH, 'all')
    expect(all.status).toBe(200)
    const own = await list(seniorH, SEN_H)
    expect(all.body).toEqual(own.body)
    expect(await allIds(seniorH)).toEqual(await unionIds(seniorH, SENIORS))
    expect(await allIds(seniorH)).toEqual([INT_H1, INT_H2].sort())
  })

  it('a teamless SENIOR, JUNIOR and DROP are refused with 403 by the handler', async () => {
    const teamless = await list(seniorTeamless, 'all')
    expect(deniedReason(teamless)).toBeNull()
    expect((teamless.body as { code?: string }).code).toBe('INTERVIEW_NO_ACTIVE_TEAM')
    for (const who of [junior, drop]) {
      expect(deniedReason(await list(who, 'all'))).toBeNull()
    }
  })

  it('a malformed id is 400 and a missing id keeps its 403, for every reading role', async () => {
    for (const who of [app.admin, hrH, app.manager]) {
      for (const raw of ['ALL', 'all2', 'everyone']) {
        expect((await list(who, raw)).status).toBe(400)
      }
      expect((await app.call(who, 'GET', '/api/interviews')).status).toBe(403)
    }
  })
})
