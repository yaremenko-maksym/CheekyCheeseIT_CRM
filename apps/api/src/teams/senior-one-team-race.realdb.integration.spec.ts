/**
 * Security review of PR #1690, SR-H-2 and SR-M-3: a SENIOR is on one team. REAL DB, two clients.
 *
 * Every join path checked "this senior is on no other active team" before its transaction, or under
 * `FOR KEY SHARE`, which does not conflict with itself. So two joins of one senior to two teams both
 * passed. Each join now locks his `users` row `FOR NO KEY UPDATE` and repeats the check under it.
 * A change of role to SENIOR is the other way onto two teams (HRs and JUNIORs may be on many): it is
 * refused, and the joins of a non-SENIOR hold `FOR SHARE`, which conflicts with the role UPDATE.
 *
 * INTERLEAVING: the first transaction parks after its whole callback, before COMMIT (`client.park`,
 * one seam for every path). The second starts, and the spec waits until its backend is blocked on a
 * lock or the call has settled. Without the fix it settles, so the failure is an assertion, not a
 * timeout. Deadlocks are counted on `db.transaction`, under any retry.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run senior-one-team-race.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { getHrScope } from '../common/hr-access.service'
import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import * as schema from '../database/schema'
import {
  jobDirtyWork,
  notifications,
  teamAuditLog,
  teamMembers,
  teams,
  userAuditLog,
  users,
} from '../database/schema'
import { NotificationsService } from '../notifications/notifications.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { AuditLogService } from '../users/audit-log.service'
import { RejoinTeamService } from '../users/rejoin-team.service'
import { UsersService } from '../users/users.service'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsService } from './teams.service'

// Stable id namespace 16901- (#1690, SR-H-2)
const userId = (n: number) => `16901000-0000-4000-aa00-00000000000${n}`
const teamId = (n: number) => `16901000-0000-4000-cc00-00000000000${n}`
const ADMIN_ID = userId(1)
const MANAGER_ID = userId(2)
const SENIOR_ID = userId(3)
const DROP_A_ID = userId(4)
const DROP_B_ID = userId(5)
const HR1_ID = userId(6)
const HR2_ID = userId(7)
const SENIOR2_ID = userId(8)
const EMAIL_PREFIX = 'i16901-'
const REGULAR = { A: teamId(1), B: teamId(2) }
/** Regular teams the senior left once: an add takes its reactivation branch. */
const LEFT = { A: teamId(3), B: teamId(4) }
const DROP = { A: teamId(5), B: teamId(6) }
const SEEDED_TEAMS = [...Object.values(REGULAR), ...Object.values(LEFT), ...Object.values(DROP)]

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const MANAGER = { id: MANAGER_ID, role: 'MANAGER' } as SessionUser

const ON_ANOTHER = { status: 400, response: { code: 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM' } }
const HAS_TEAM = { status: 400, response: { code: 'ALREADY_HAS_ACTIVE_TEAM' } }
const NOT_EXCLUSIVE = { status: 403, response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' } }
const ROLE_CHANGED = {
  status: 409,
  response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
}

type Park = () => Promise<void>
type Client = { pool: Pool; svc: DatabaseService; deadlocks: number; park: Park | undefined }

function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, deadlocks: 0, park: undefined }
  const original = db.transaction.bind(db)
  db.transaction = (async (run: Parameters<typeof original>[0], config) => {
    try {
      return await original(async (tx) => {
        const result = await run(tx)
        await client.park?.()
        return result
      }, config)
    } catch (err) {
      if (isDeadlock(err)) client.deadlocks += 1
      throw err
    }
  }) as typeof db.transaction
  Object.assign(svc, { pool, db })
  return client
}

function makeGate() {
  let release!: () => void
  const open = new Promise<void>((r) => (release = r))
  let arrive!: () => void
  const reached = new Promise<void>((r) => (arrive = r))
  return {
    reached,
    release,
    pass: async (): Promise<void> => {
      arrive()
      await open
    },
  }
}

const APP_FIRST = 'crm-16901-first'
const APP_SECOND = 'crm-16901-second'
let first: Client
let second: Client
let observer: Pool

/** Until a backend of the second client waits for a lock (true), or its call has settled (false). */
async function blocksOnLock(call: Promise<unknown>): Promise<boolean> {
  let settled = false
  const mark = () => {
    settled = true
  }
  call.then(mark, mark)
  for (let i = 0; i < 200 && !settled; i += 1) {
    const { rows } = await observer.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock'`,
      [APP_SECOND],
    )
    if (Number(rows[0]?.n) > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

/** `winner` runs on the first client and parks before COMMIT; `loser` starts on the second. */
async function race(
  winner: (client: Client) => Promise<unknown>,
  loser: (client: Client) => Promise<unknown>,
) {
  const gate = makeGate()
  first.park = gate.pass
  const won = winner(first)
  // A winner refused before its COMMIT never reaches the gate: surface its error, not a timeout.
  await Promise.race([gate.reached, won.then(() => undefined)])
  const lost = loser(second)
  const blocked = await blocksOnLock(lost)
  gate.release()
  const [w, l] = await Promise.allSettled([won, lost])
  return { winner: w, loser: l, blocked }
}

const notificationsOf = (client: Client) =>
  new NotificationsService(client.svc, { record: () => undefined } as never)
const teamsService = (client: Client) =>
  new TeamsService(
    client.svc,
    // UsersService: only archive / unarchive call it; no share proposal in this file
    { cancelShareProposalsInTx: async () => undefined } as never,
    new TeamAuditLogService(client.svc),
    notificationsOf(client),
  )
const usersService = (client: Client) =>
  new UsersService(
    client.svc,
    {} as never,
    new AuditLogService(client.svc),
    {} as never,
    new TeamAuditLogService(client.svc),
    {} as never,
    teamsService(client),
    {} as never,
    { getStatusInTx: async () => 'NONE' as const } as never, // no share proposal in this file
    notificationsOf(client),
    { cancelPendingOfSeniorInTx: async () => undefined } as never,
  )
const rejoinService = (client: Client) =>
  new RejoinTeamService(client.svc, teamsService(client), {
    findById: (id) => client.svc.db.query.users.findFirst({ where: eq(users.id, id) }),
  })

async function wipe(): Promise<void> {
  const db = first.svc.db
  const userIds = (
    await db
      .select({ id: users.id })
      .from(users)
      .where(like(users.email, `${EMAIL_PREFIX}%`))
  ).map((u) => u.id)
  const memberOf = await db
    .select({ id: teamMembers.teamId })
    .from(teamMembers)
    .where(inArray(teamMembers.userId, userIds))
  const teamIds = [...SEEDED_TEAMS, ...memberOf.map((t) => t.id)]
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, userIds))
  await db.delete(notifications).where(inArray(notifications.userId, userIds))
  await db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, teamIds))
  await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds))
  await db.delete(teams).where(inArray(teams.id, teamIds))
  await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, userIds))
  await db.delete(users).where(inArray(users.id, userIds))
}

async function activeTeams(user: string): Promise<string[]> {
  const rows = await first.svc.db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, user), isNull(teamMembers.leftAt)))
  return rows.map((r) => r.teamId).sort()
}
async function liveTeams(user: string): Promise<string[]> {
  const rows = await first.svc.db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, user), isNull(teamMembers.leftAt), isNull(teams.archivedAt)))
  return rows.map((r) => r.teamId).sort()
}
async function activeMembers(team: string): Promise<string[]> {
  const rows = await first.svc.db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, team), isNull(teamMembers.leftAt)))
  return rows.map((r) => r.userId).sort()
}
async function roleOf(user: string): Promise<string | undefined> {
  return (await first.svc.db.query.users.findFirst({ where: eq(users.id, user) }))?.role
}
const joinRows = (user: string, teamIds: string[]) =>
  first.svc.db.insert(teamMembers).values(teamIds.map((t) => ({ teamId: t, userId: user })))

describe.skipIf(!hasDatabaseUrl())('#1690 SR-H-2 / SR-M-3: one senior, one team (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'team_members', column: 'left_at' },
      { table: 'users', column: 'technical_roles' },
    ])
    first = makeClient(APP_FIRST)
    second = makeClient(APP_SECOND)
    observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
  })

  beforeEach(async () => {
    for (const client of [first, second]) {
      client.park = undefined
      client.deadlocks = 0
    }
    await wipe()
    const db = first.svc.db
    const user = (id: string, role: 'ADMIN' | 'MANAGER' | 'SENIOR' | 'DROP' | 'HR') => ({
      id,
      role,
      email: `${EMAIL_PREFIX}${id}@test.spec`,
      displayName: `I16901 ${id.slice(-1)}`,
      googleId: `g-${id}`,
      // Untied and created by the MANAGER: exclusively his, so his own create and add pass.
      createdById: role === 'ADMIN' || role === 'MANAGER' ? null : MANAGER_ID,
      // The HRs hold them too, so the role floor lets `PATCH /:id/role` make them a SENIOR.
      technicalRoles: role === 'SENIOR' || role === 'HR' ? SENIOR_TECHNICAL_ROLES : [],
      monthlySalary: role === 'HR' ? '1000' : null,
    })
    await db.insert(users).values([user(ADMIN_ID, 'ADMIN'), user(MANAGER_ID, 'MANAGER')])
    await db
      .insert(users)
      .values([
        user(SENIOR_ID, 'SENIOR'),
        user(SENIOR2_ID, 'SENIOR'),
        user(DROP_A_ID, 'DROP'),
        user(DROP_B_ID, 'DROP'),
        user(HR1_ID, 'HR'),
        user(HR2_ID, 'HR'),
      ])
    const team = (id: string, type: 'SENIOR' | 'DROP') => ({
      id,
      name: `I16901 team ${id.slice(-1)}`,
      managerId: MANAGER_ID,
      ...(type === 'DROP' ? { type } : {}),
    })
    await db
      .insert(teams)
      .values([
        ...[...Object.values(REGULAR), ...Object.values(LEFT)].map((id) => team(id, 'SENIOR')),
        ...Object.values(DROP).map((id) => team(id, 'DROP')),
      ])
    await db.insert(teamMembers).values([
      { teamId: DROP.A, userId: DROP_A_ID },
      { teamId: DROP.B, userId: DROP_B_ID },
      ...Object.values(LEFT).map((id) => ({
        teamId: id,
        userId: SENIOR_ID,
        leftAt: new Date('2026-01-02T03:04:05.000Z'),
      })),
    ])
    // The audit rows that make him a former member of both drop teams, so he may rejoin either.
    await db.insert(teamAuditLog).values(
      Object.values(DROP).map((id) => ({
        targetId: id,
        action: 'team_member_removed' as const,
        changes: {
          userId: { before: SENIOR_ID, after: null },
          role: { before: 'SENIOR', after: null },
        },
      })),
    )
  })

  afterAll(async () => {
    if (first) await wipe()
    await first?.pool.end()
    await second?.pool.end()
    await observer?.end()
  })

  /** Every path that joins an EXISTING senior, each to team A or team B of its kind. */
  const joins: Array<{
    name: string
    kind: 'regular' | 'drop'
    run: (client: Client, slot: 'A' | 'B') => Promise<unknown>
    refusal: object
    /** An ADMIN or MANAGER add counts regular teams only: a senior on a DROP team may be added. */
    countsDropTeams: boolean
  }> = [
    {
      name: 'rejoin, new team',
      kind: 'regular',
      run: (c, slot) =>
        rejoinService(c).rejoinTeam(SENIOR_ID, {
          teamMode: 'CREATE_NEW',
          hrIds: [slot === 'A' ? HR1_ID : HR2_ID],
        }),
      refusal: HAS_TEAM,
      countsDropTeams: true,
    },
    {
      name: 'rejoin, former drop team',
      kind: 'drop',
      run: (c, slot) =>
        rejoinService(c).rejoinTeam(SENIOR_ID, {
          teamMode: 'JOIN_DROP_TEAM',
          dropTeamId: DROP[slot],
        }),
      refusal: HAS_TEAM,
      countsDropTeams: true,
    },
    ...[ADMIN, MANAGER].map((writer) => ({
      name: `team create by ${writer.role}`,
      kind: 'regular' as const,
      run: (c: Client, slot: 'A' | 'B') =>
        teamsService(c).create(`I16901 new ${slot}`, SENIOR_ID, [HR1_ID], writer),
      refusal: ON_ANOTHER,
      countsDropTeams: true,
    })),
    {
      name: 'join of a drop team inside a caller’s transaction',
      kind: 'drop',
      run: (c, slot) =>
        c.svc.db.transaction((tx) =>
          teamsService(c).addSeniorToDropTeam(DROP[slot], SENIOR_ID, tx),
        ),
      refusal: ON_ANOTHER,
      countsDropTeams: true,
    },
    ...[ADMIN, MANAGER].flatMap((writer) => [
      {
        name: `add by ${writer.role}, insert`,
        kind: 'regular' as const,
        run: (c: Client, slot: 'A' | 'B') =>
          teamsService(c).addMember(REGULAR[slot], SENIOR_ID, writer),
        refusal: ON_ANOTHER,
        countsDropTeams: false,
      },
      {
        name: `add by ${writer.role}, reactivation`,
        kind: 'regular' as const,
        run: (c: Client, slot: 'A' | 'B') =>
          teamsService(c).addMember(LEFT[slot], SENIOR_ID, writer),
        refusal: ON_ANOTHER,
        countsDropTeams: false,
      },
    ]),
    {
      name: 'rotation into a drop team',
      kind: 'drop',
      run: (c, slot) => teamsService(c).rotateSenior(DROP[slot], SENIOR_ID, ADMIN),
      refusal: ON_ANOTHER,
      countsDropTeams: true,
    },
  ]
  const pairs = joins.flatMap((winner) => joins.map((loser) => ({ winner, loser })))

  it.each(pairs)(
    'two joins of one senior: $winner.name, then $loser.name',
    async ({ winner, loser }) => {
      const result = await race(
        (c) => winner.run(c, 'A'),
        (c) => loser.run(c, 'B'),
      )

      expect(result.winner).toMatchObject({ status: 'fulfilled' })
      // The owner allows a SENIOR on several DROP teams; only these joins do not count them.
      const bothJoin = winner.kind === 'drop' && !loser.countsDropTeams
      // A team made by a rejoin or by an ADMIN has no manager: the senior is not the MANAGER's alone,
      // and that check comes first.
      const unmanaged = ['rejoin, new team', 'team create by ADMIN'].includes(winner.name)
      const refusal =
        unmanaged && loser.name.startsWith('add by MANAGER') ? NOT_EXCLUSIVE : loser.refusal
      expect(result.loser).toMatchObject(
        bothJoin ? { status: 'fulfilled' } : { status: 'rejected', reason: refusal },
      )
      expect(await activeTeams(SENIOR_ID)).toHaveLength(bothJoin ? 2 : 1)
      expect(result.blocked).toBe(true)
      expect(first.deadlocks + second.deadlocks).toBe(0)
    },
    20_000,
  )

  it.each([ADMIN, MANAGER])(
    'two adds of one senior to two DROP teams by $role both succeed',
    async (writer) => {
      const result = await race(
        (c) => teamsService(c).addMember(DROP.A, SENIOR_ID, writer),
        (c) => teamsService(c).addMember(DROP.B, SENIOR_ID, writer),
      )

      expect(result.winner).toMatchObject({ status: 'fulfilled' })
      expect(result.loser).toMatchObject({ status: 'fulfilled' })
      expect(await activeTeams(SENIOR_ID)).toEqual([DROP.A, DROP.B])
      expect(first.deadlocks + second.deadlocks).toBe(0)
    },
    20_000,
  )

  /** The two endpoints that write a role, as the ADMIN. */
  const roleChanges: Array<{
    name: string
    run: (client: Client, user: string) => Promise<unknown>
  }> = [
    {
      name: 'PATCH /users/:id/role',
      run: (c, user) => usersService(c).changeRole(user, 'SENIOR', ADMIN_ID, ADMIN),
    },
    {
      name: 'PATCH /users/:id',
      run: (c, user) => usersService(c).adminUpdateUser(user, { role: 'SENIOR' }, ADMIN_ID, ADMIN),
    },
  ]

  describe.each(roleChanges)('a change of role to SENIOR, $name', ({ run }) => {
    const archiveTeam = (id: string) =>
      first.svc.db.update(teams).set({ archivedAt: new Date() }).where(eq(teams.id, id))

    it('is refused with two active regular teams, and writes nothing', async () => {
      await joinRows(HR1_ID, [REGULAR.A, REGULAR.B])

      await expect(run(first, HR1_ID)).rejects.toMatchObject(ON_ANOTHER)
      expect(await roleOf(HR1_ID)).toBe('HR')
    })

    it.each([
      { name: 'one regular team', teamIds: [REGULAR.A] },
      { name: 'one regular team and two DROP teams', teamIds: [REGULAR.A, DROP.A, DROP.B] },
    ])('is allowed with $name', async ({ teamIds }) => {
      await joinRows(HR1_ID, teamIds)

      await run(first, HR1_ID)
      expect(await roleOf(HR1_ID)).toBe('SENIOR')
      expect(await activeTeams(HR1_ID)).toEqual(teamIds)
    })

    it('does not count a membership he left', async () => {
      await joinRows(HR1_ID, [REGULAR.A])
      await first.svc.db
        .insert(teamMembers)
        .values({ teamId: LEFT.A, userId: HR1_ID, leftAt: new Date() })

      await run(first, HR1_ID)
      expect(await roleOf(HR1_ID)).toBe('SENIOR')
    })

    it('is allowed with one archived regular team and two archived DROP teams', async () => {
      const teamIds = [REGULAR.A, DROP.A, DROP.B]
      await joinRows(HR1_ID, teamIds)
      for (const id of teamIds) await archiveTeam(id)

      await run(first, HR1_ID)
      expect(await roleOf(HR1_ID)).toBe('SENIOR')
    })

    /** SPEC-M-1: the archive of a senior archives his team and leaves its memberships open. */
    describe.each([ADMIN, MANAGER])(
      'with a second regular team archived by $role with its senior',
      (actor) => {
        const asUsers = () => usersService(first)
        const asTeams = () => teamsService(first)

        beforeEach(async () => {
          await joinRows(SENIOR_ID, [REGULAR.A])
          await joinRows(HR1_ID, [REGULAR.A, REGULAR.B])
          await joinRows(HR2_ID, [REGULAR.A, REGULAR.B])
          await asUsers().archive(SENIOR_ID, actor.id, actor)
        })

        it('is refused, so the unarchive of that senior makes no senior of two live teams', async () => {
          await expect(run(first, HR1_ID)).rejects.toMatchObject(ON_ANOTHER)
          expect(await roleOf(HR1_ID)).toBe('HR')

          await asUsers().unarchive(SENIOR_ID, actor.id, actor)
          expect(await liveTeams(HR1_ID)).toEqual([REGULAR.A, REGULAR.B])
          expect(await roleOf(HR1_ID)).toBe('HR')
        })

        it('is allowed after unarchive, removal and a new archive', async () => {
          await asUsers().unarchive(SENIOR_ID, actor.id, actor)
          await asTeams().removeMember(REGULAR.A, HR1_ID, actor)
          await asUsers().archive(SENIOR_ID, actor.id, actor)

          await run(first, HR1_ID)
          expect(await activeTeams(HR1_ID)).toEqual([REGULAR.B])
        })
      },
    )

    // A MANAGER writes to a live team only (`assertManagerOwnsTeam`): he unarchives first, as above.
    describe('the archived team left without an unarchive', () => {
      beforeEach(async () => {
        await joinRows(SENIOR_ID, [REGULAR.A])
        await joinRows(HR1_ID, [REGULAR.A, REGULAR.B])
        await joinRows(HR2_ID, [REGULAR.A])
        await usersService(first).archive(SENIOR_ID, ADMIN_ID, ADMIN)
      })
      const ways: Array<[string, (actor: SessionUser) => Promise<unknown>]> = [
        ['removal', (actor) => teamsService(first).removeMember(REGULAR.A, HR1_ID, actor)],
        [
          'a new HR list of its senior',
          (actor) =>
            usersService(first).adminUpdateUser(SENIOR_ID, { hrIds: [HR2_ID] }, actor.id, actor),
        ],
      ]

      it.each(ways)('%s by an ADMIN: the change of role is allowed', async (_name, leave) => {
        await leave(ADMIN)

        await run(first, HR1_ID)
        await usersService(first).unarchive(SENIOR_ID, ADMIN_ID, ADMIN)
        expect(await roleOf(HR1_ID)).toBe('SENIOR')
        expect(await liveTeams(HR1_ID)).toEqual([REGULAR.B])
      })

      it.each(ways)('%s by the MANAGER of the team is refused', async (_name, leave) => {
        await expect(leave(MANAGER)).rejects.toMatchObject({
          status: 403,
          response: { code: 'MANAGER_TEAM_OUT_OF_SCOPE' },
        })
        expect(await activeTeams(HR1_ID)).toEqual([REGULAR.A, REGULAR.B])
      })
    })

    it('the only HR of the archived team: removal is refused, the HR list of its senior frees him', async () => {
      await joinRows(SENIOR_ID, [REGULAR.A])
      await joinRows(HR1_ID, [REGULAR.A, REGULAR.B])
      await usersService(first).archive(SENIOR_ID, ADMIN_ID, ADMIN)
      await expect(
        teamsService(first).removeMember(REGULAR.A, HR1_ID, ADMIN),
      ).rejects.toMatchObject({ status: 400, response: { code: 'HR_REQUIRED_MINIMUM_ONE' } })

      await usersService(first).adminUpdateUser(SENIOR_ID, { hrIds: [HR2_ID] }, ADMIN_ID, ADMIN)
      await run(first, HR1_ID)
      expect(await activeTeams(HR1_ID)).toEqual([REGULAR.B])
    })

    it('still lets a SENIOR who is on two regular teams be saved as a SENIOR', async () => {
      await joinRows(SENIOR_ID, [REGULAR.A, REGULAR.B])

      await run(first, SENIOR_ID)
      expect(await roleOf(SENIOR_ID)).toBe('SENIOR')
    })

    it('waits for a change away from SENIOR and is then refused, not applied on a stale role', async () => {
      await joinRows(SENIOR_ID, [REGULAR.A])
      const result = await race(
        (c) =>
          usersService(c).adminUpdateUser(
            SENIOR_ID,
            { role: 'HR', monthlySalary: 1000 },
            ADMIN_ID,
            ADMIN,
          ),
        (c) => run(c, SENIOR_ID),
      )

      expect(result.winner).toMatchObject({ status: 'fulfilled' })
      expect(result.loser).toMatchObject({ status: 'rejected', reason: ROLE_CHANGED })
      expect(result.blocked).toBe(true)
      expect(await roleOf(SENIOR_ID)).toBe('HR')
    }, 20_000)

    /** Every path that gives an existing HR an active membership of a regular team. */
    const hrJoins: Array<{
      name: string
      join: (client: Client) => Promise<unknown>
      refusal?: object
    }> = [
      { name: 'add', join: (c) => teamsService(c).addMember(REGULAR.B, HR1_ID, ADMIN) },
      {
        name: 'team create',
        join: (c) => teamsService(c).create('I16901 new', SENIOR_ID, [HR2_ID, HR1_ID], ADMIN),
      },
      {
        name: 'senior rejoin',
        join: (c) =>
          rejoinService(c).rejoinTeam(SENIOR_ID, { teamMode: 'CREATE_NEW', hrIds: [HR1_ID] }),
      },
      {
        name: 'user create',
        join: (c) =>
          usersService(c).createUser({
            email: `${EMAIL_PREFIX}created@test.spec`,
            displayName: 'I16901 created',
            role: 'SENIOR',
            technicalRoles: SENIOR_TECHNICAL_ROLES,
            hrIds: [HR1_ID],
            actorRole: 'ADMIN',
            actorId: ADMIN_ID,
          }),
      },
      {
        name: 'edit of the HR list of a senior',
        join: (c) =>
          usersService(c).adminUpdateUser(SENIOR2_ID, { hrIds: [HR1_ID] }, ADMIN_ID, ADMIN),
        refusal: { status: 400, response: { code: 'TEAM_HR_MEMBER_MUST_BE_HR' } },
      },
    ]

    it.each(hrJoins)(
      'after the $name of an HR to a second team: waits and is refused',
      async ({ join }) => {
        await joinRows(HR1_ID, [REGULAR.A])
        await joinRows(SENIOR2_ID, [LEFT.A])
        const result = await race(join, (c) => run(c, HR1_ID))

        expect(result.winner).toMatchObject({ status: 'fulfilled' })
        expect(result.loser).toMatchObject({ status: 'rejected', reason: ON_ANOTHER })
        expect(result.blocked).toBe(true)
        expect(await roleOf(HR1_ID)).toBe('HR')
        expect(await activeTeams(HR1_ID)).toHaveLength(2)
        expect(first.deadlocks + second.deadlocks).toBe(0)
      },
      20_000,
    )

    it.each(hrJoins)(
      'before the $name of an HR to a second team: the join waits and is refused',
      async ({ join, refusal = ROLE_CHANGED }) => {
        await joinRows(HR1_ID, [REGULAR.A])
        await joinRows(SENIOR2_ID, [LEFT.A])
        const result = await race((c) => run(c, HR1_ID), join)

        expect(result.winner).toMatchObject({ status: 'fulfilled' })
        expect(result.loser).toMatchObject({ status: 'rejected', reason: refusal })
        expect(result.blocked).toBe(true)
        expect(await roleOf(HR1_ID)).toBe('SENIOR')
        expect(await activeTeams(HR1_ID)).toEqual([REGULAR.A])
        expect(first.deadlocks + second.deadlocks).toBe(0)
      },
      20_000,
    )
  })

  // The first edit adds HR1 to the team of HR2, so HR1 is on two regular teams when the second runs.
  it('two HRs made a SENIOR at once, each in the HR list of the other: the second is refused', async () => {
    await joinRows(HR1_ID, [REGULAR.A])
    await joinRows(HR2_ID, [REGULAR.B])
    const make = (c: Client, user: string, hrIds: string[]) =>
      usersService(c).adminUpdateUser(user, { role: 'SENIOR', hrIds }, ADMIN_ID, ADMIN)
    const result = await race(
      (c) => make(c, HR2_ID, [HR1_ID]),
      (c) => make(c, HR1_ID, [HR2_ID]),
    )

    expect(result.winner).toMatchObject({ status: 'fulfilled' })
    expect(result.loser).toMatchObject({ status: 'rejected', reason: ON_ANOTHER })
    expect(first.deadlocks + second.deadlocks).toBe(0)
  }, 20_000)

  // CR-L-3: `users.email` is a unique key, so its UPDATE needs `FOR UPDATE`, and a MANAGER edit takes it
  // too. An edit that raised a weaker lock later would hold its locks while it waits for the KEY SHARE
  // of a foreign key. The session below holds one; the edit must wait for it with nothing in hand.
  it.each([
    {
      name: 'an e-mail change with an HR list',
      run: (c: Client) =>
        usersService(c).adminUpdateUser(
          SENIOR_ID,
          { email: `${EMAIL_PREFIX}new@test.spec`, hrIds: [HR1_ID] },
          ADMIN_ID,
          ADMIN,
        ),
      target: SENIOR_ID,
      free: [SENIOR_ID, HR1_ID],
    },
    {
      name: 'an e-mail change with a change of role to SENIOR',
      run: (c: Client) =>
        usersService(c).adminUpdateUser(
          HR1_ID,
          { email: `${EMAIL_PREFIX}new@test.spec`, role: 'SENIOR' },
          ADMIN_ID,
          ADMIN,
        ),
      target: HR1_ID,
      free: [HR1_ID],
    },
    {
      name: 'an HR list by a MANAGER',
      run: (c: Client) =>
        usersService(c).adminUpdateUser(SENIOR_ID, { hrIds: [HR1_ID] }, MANAGER_ID, MANAGER),
      target: SENIOR_ID,
      free: [SENIOR_ID, HR1_ID],
    },
  ])(
    '$name takes its strongest lock on the user at once',
    async ({ run, target, free }) => {
      await joinRows(SENIOR_ID, [REGULAR.A])
      const session = await first.pool.connect()
      try {
        await session.query('BEGIN')
        await session.query('SELECT 1 FROM users WHERE id = $1 FOR KEY SHARE', [target])
        const edit = run(second)
        expect(await blocksOnLock(edit)).toBe(true)
        const unlocked = []
        for (const id of free) {
          const { rows } = await session.query(
            'SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE SKIP LOCKED',
            [id],
          )
          unlocked.push(...rows.map((r: { id: string }) => r.id))
        }
        expect(unlocked).toEqual(free)
        await session.query('ROLLBACK')
        await edit
      } finally {
        // A failed expectation leaves the transaction open: end it, or the edit never returns.
        await session.query('ROLLBACK')
        session.release()
      }
    },
    20_000,
  )

  // One lock order for all: a create that held its senior while it waited for a lower HR id would close
  // a cycle with an edit of that senior (holds the HR, waits for him) behind a role change of the HR.
  it.each([
    {
      name: 'team create',
      join: (c: Client) => teamsService(c).create('I16901 new', SENIOR2_ID, [HR1_ID], ADMIN),
    },
    {
      name: 'senior rejoin',
      join: (c: Client) =>
        rejoinService(c).rejoinTeam(SENIOR2_ID, { teamMode: 'CREATE_NEW', hrIds: [HR1_ID] }),
    },
  ])(
    '$name waits for an HR of a lower id without holding its senior',
    async ({ join }) => {
      const gate = makeGate()
      first.park = gate.pass
      const roleChange = usersService(first).changeRole(HR1_ID, 'SENIOR', ADMIN_ID, ADMIN)
      await Promise.race([gate.reached, roleChange.then(() => undefined)])
      const joining = join(second)
      const blocked = await blocksOnLock(joining)
      const senior = await observer
        .query(`SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE NOWAIT`, [SENIOR2_ID])
        .then(
          () => 'free',
          () => 'held',
        )
      gate.release()
      const [, joined] = await Promise.allSettled([roleChange, joining])

      expect(HR1_ID < SENIOR2_ID).toBe(true)
      expect(blocked).toBe(true)
      expect(senior).toBe('free')
      expect(joined).toMatchObject({ status: 'rejected', reason: ROLE_CHANGED })
    },
    20_000,
  )

  // SR-M-3: an HR of a DROP team made a SENIOR is its second active senior.
  describe('a DROP team with two active seniors', () => {
    beforeEach(async () => {
      await joinRows(SENIOR_ID, [DROP.A])
      await joinRows(HR1_ID, [DROP.A])
      await joinRows(HR2_ID, [DROP.A])
      await usersService(first).changeRole(HR1_ID, 'SENIOR', ADMIN_ID, ADMIN)
      await first.svc.db.delete(teamAuditLog).where(eq(teamAuditLog.targetId, DROP.A))
      await first.svc.db
        .delete(jobDirtyWork)
        .where(inArray(jobDirtyWork.entityId, [SENIOR_ID, HR1_ID]))
    })

    const removals = async () => {
      const rows = await first.svc.db
        .select({ actorId: teamAuditLog.actorId, changes: teamAuditLog.changes })
        .from(teamAuditLog)
        .where(
          and(eq(teamAuditLog.targetId, DROP.A), eq(teamAuditLog.action, 'team_member_removed')),
        )
      return rows
        .map((r) => ({ actorId: r.actorId, ...(r.changes as Record<string, { before: unknown }>) }))
        .map((r) => ({
          actorId: r.actorId,
          userId: (r as unknown as { userId: { before: string } }).userId.before,
          role: (r as unknown as { role: { before: string } }).role.before,
        }))
        .sort((a, b) => a.userId.localeCompare(b.userId))
    }
    const dirtyOf = async (ids: string[]) =>
      (
        await first.svc.db
          .select({ id: jobDirtyWork.entityId })
          .from(jobDirtyWork)
          .where(inArray(jobDirtyWork.entityId, ids))
      )
        .map((r) => r.id)
        .sort()

    it('its archive detaches both, with an audit row and a dirty mark each', async () => {
      await first.svc.db.transaction((tx) => teamsService(first).archiveDropTeam(DROP.A, tx))

      expect(await activeMembers(DROP.A)).toEqual([DROP_A_ID, HR2_ID])
      expect(await getHrScope(first.svc, HR2_ID)).toEqual({ seniorIds: [], dropIds: [] })
      expect(await removals()).toEqual(
        [SENIOR_ID, HR1_ID].map((id) => ({ actorId: null, userId: id, role: 'SENIOR' })),
      )
      expect(await dirtyOf([SENIOR_ID, HR1_ID])).toEqual([SENIOR_ID, HR1_ID])
    })

    it('a rotation detaches both and leaves the new senior alone', async () => {
      await teamsService(first).rotateSenior(DROP.A, SENIOR2_ID, ADMIN)

      expect(await activeMembers(DROP.A)).toEqual([DROP_A_ID, HR2_ID, SENIOR2_ID])
      expect(await removals()).toEqual(
        [SENIOR_ID, HR1_ID].map((id) => ({ actorId: ADMIN_ID, userId: id, role: 'SENIOR' })),
      )
      expect(await dirtyOf([SENIOR_ID, HR1_ID, SENIOR2_ID])).toEqual([
        SENIOR_ID,
        HR1_ID,
        SENIOR2_ID,
      ])
    })
  })

  describe('the HR minimum of a team', () => {
    const session = (id: string) => ({ id, role: 'HR' }) as SessionUser
    const leave = (client: Client, id: string, as = session(id)) =>
      teamsService(client).removeMember(REGULAR.A, id, as)

    beforeEach(async () => {
      await joinRows(SENIOR_ID, [REGULAR.A])
      await joinRows(HR1_ID, [REGULAR.A])
      await joinRows(HR2_ID, [REGULAR.A])
    })

    it('two HRs who leave at one time: the second gets 400 and stays', async () => {
      const result = await race(
        (client) => leave(client, HR1_ID),
        (client) => leave(client, HR2_ID),
      )
      expect(result).toMatchObject({
        blocked: true,
        winner: { status: 'fulfilled' },
        loser: {
          status: 'rejected',
          reason: { status: 400, response: { code: 'HR_REQUIRED_MINIMUM_ONE' } },
        },
      })
      expect(await activeMembers(REGULAR.A)).toEqual([SENIOR_ID, HR2_ID].sort())
      expect([first.deadlocks, second.deadlocks]).toEqual([0, 0])
    })

    it('one HR removed twice at one time: the second gets 404, the other HR stays', async () => {
      const result = await race(
        (client) => leave(client, HR1_ID, ADMIN),
        (client) => leave(client, HR1_ID, ADMIN),
      )
      expect(result).toMatchObject({
        winner: { status: 'fulfilled' },
        loser: {
          status: 'rejected',
          reason: { status: 404, response: { code: 'TEAM_MEMBER_NOT_FOUND' } },
        },
      })
      expect(await activeMembers(REGULAR.A)).toEqual([SENIOR_ID, HR2_ID].sort())
    })
  })
})
