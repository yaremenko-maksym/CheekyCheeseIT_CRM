/**
 * Team writes decide on the rows they lock. REAL DB.
 *
 * A raw session changes a row and keeps its transaction open, the service call starts, and the spec
 * waits until Postgres reports the call queued behind that session (or the call is over). Then the
 * change commits: the call must answer on the committed rows.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run teams.locked-decisions.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray, or } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import * as schema from '../database/schema'
import {
  jobDirtyWork,
  projectMembers,
  projects,
  teamAuditLog,
  teamMembers,
  teams,
  users,
} from '../database/schema'
import { DatabaseService } from '../database/database.service'
import type { Refusal } from '../common/testing/capture-rejection'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { TeamAuditLogService } from './team-audit-log.service'
import { createTeam } from './team-create.util'
import { addTeamMembers, lockJoiningUsers } from './team-members-write.util'
import { TeamsService } from './teams.service'

const APP = 'crm-teams-locked-decisions'
const uid = (n: number) => `20270000-0000-4000-aa00-00000000000${n.toString(16)}`
const tid = (n: number) => `20270000-0000-4000-cc00-00000000000${n}`
const [ADMIN_ID, HR1_ID, HR2_ID, JUNIOR_ID, DROP_ID, MANAGER_ID, MANAGER2_ID] = [
  uid(1),
  uid(2),
  uid(3),
  uid(4),
  uid(5),
  uid(6),
  uid(7),
]
/** On no team and created by the MANAGER: exclusively his. */
const [SENIOR_ID, FREE_HR_ID, FREE_JUNIOR_ID] = [uid(8), uid(9), uid(10)]
const USER_IDS = [
  ADMIN_ID,
  HR1_ID,
  HR2_ID,
  JUNIOR_ID,
  DROP_ID,
  MANAGER_ID,
  MANAGER2_ID,
  SENIOR_ID,
  FREE_HR_ID,
  FREE_JUNIOR_ID,
]
const [TEAM_ID, DROP_TEAM_ID] = [tid(1), tid(2)]
const TEAM_IDS = [TEAM_ID, DROP_TEAM_ID]
const CREATED_TEAM = 'Locked created team'
const PROJECT_ID = '20270000-0000-4000-bb00-000000000001'

const as = (id: string, role: string) => ({ id, role }) as SessionUser
const ADMIN = as(ADMIN_ID, 'ADMIN')
const HR1 = as(HR1_ID, 'HR')
const MANAGER = as(MANAGER_ID, 'MANAGER')

let pool: Pool
let raw: Pool
let svc: DatabaseService
let race: ReturnType<typeof lockRace>

/** `gate` parks a transaction right before its audit record, all its earlier locks held. */
function service(gate?: () => Promise<void>): TeamsService {
  const audit = new TeamAuditLogService(svc)
  const gated = Object.create(audit) as TeamAuditLogService
  gated.record = async (...args: Parameters<TeamAuditLogService['record']>) => {
    await gate?.()
    return audit.record(...args)
  }
  return new TeamsService(
    svc,
    { cancelShareProposalsInTx: async () => undefined } as never, // nobody here has a share proposal
    gated,
    {
      emitInTx: async (tx: unknown, emit: (sp: unknown) => Promise<void>) => emit(tx),
      createManyInTx: async () => undefined,
    } as never,
  )
}

/** 'ok', or the code (the exception name when it has none) of the refusal. */
const answerOf = (call: Promise<unknown>): Promise<string> =>
  call.then(
    () => 'ok',
    (err: Error & NonNullable<Refusal>) => err.response?.code ?? err.name,
  )

/**
 * Runs `call` while `statement` is applied and not committed, then commits it. `first` is what came
 * first: the answer, or 'queued' behind the raw session.
 */
async function runAgainst(
  statement: string,
  params: unknown[],
  call: () => Promise<unknown>,
): Promise<{ first: string; answer: string }> {
  const client = await raw.connect()
  try {
    await client.query('BEGIN')
    await client.query(statement, params)
    const answer = answerOf(call())
    const first = await Promise.race([answer, race.untilQueued(1).then(() => 'queued')])
    await client.query('COMMIT')
    return { first, answer: await answer }
  } finally {
    client.release()
  }
}

const answerAfter = async (...args: Parameters<typeof runAgainst>): Promise<string> =>
  (await runAgainst(...args)).answer

async function wipe(): Promise<void> {
  await svc.db.delete(projects).where(eq(projects.id, PROJECT_ID)) // cascades to its members
  await svc.db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, TEAM_IDS))
  await svc.db.delete(teamMembers).where(inArray(teamMembers.userId, USER_IDS))
  await svc.db.delete(teams).where(or(inArray(teams.id, TEAM_IDS), eq(teams.name, CREATED_TEAM)))
  await svc.db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, USER_IDS))
  await svc.db.delete(users).where(inArray(users.id, USER_IDS))
}

async function activeMembers(teamId: string): Promise<string[]> {
  const rows = await svc.db.select().from(teamMembers).where(eq(teamMembers.teamId, teamId))
  return rows
    .filter((m) => m.leftAt === null)
    .map((m) => m.userId)
    .sort()
}
const teamRow = (id: string) => svc.db.query.teams.findFirst({ where: eq(teams.id, id) })
const auditRows = (id: string) =>
  svc.db.select().from(teamAuditLog).where(eq(teamAuditLog.targetId, id))

describe.skipIf(!hasDatabaseUrl())('team writes decide on the locked rows (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'team_members', column: 'left_at' },
      { table: 'teams', column: 'manager_id' },
    ])
    const connectionString = process.env['DATABASE_URL']
    pool = new Pool({ connectionString, application_name: APP })
    raw = new Pool({ connectionString })
    svc = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(svc, { pool, db: drizzle(pool, { schema }) })
    race = lockRace(raw, APP)
  })

  beforeEach(async () => {
    await wipe()
    const user = (id: string, role: typeof users.$inferInsert.role, name: string) => ({
      id,
      role,
      email: `locked-decisions-${name}@test.spec`,
      displayName: `Locked ${name}`,
      googleId: `g-${id}`,
    })
    await svc.db
      .insert(users)
      .values([
        user(ADMIN_ID, 'ADMIN', 'admin'),
        user(HR1_ID, 'HR', 'hr1'),
        user(HR2_ID, 'HR', 'hr2'),
        user(JUNIOR_ID, 'JUNIOR', 'junior'),
        user(DROP_ID, 'DROP', 'drop'),
        user(MANAGER_ID, 'MANAGER', 'manager'),
        user(MANAGER2_ID, 'MANAGER', 'manager2'),
      ])
    await svc.db
      .insert(users)
      .values(
        [
          user(SENIOR_ID, 'SENIOR', 'senior'),
          user(FREE_HR_ID, 'HR', 'free-hr'),
          user(FREE_JUNIOR_ID, 'JUNIOR', 'free-junior'),
        ].map((free) => ({ ...free, createdById: MANAGER_ID })),
      )
    await svc.db.insert(teams).values([
      { id: TEAM_ID, name: 'Locked team', managerId: MANAGER_ID, seniorSharePercentOverride: 30 },
      { id: DROP_TEAM_ID, name: 'Locked drop team', type: 'DROP', managerId: MANAGER_ID },
    ])
    await svc.db.insert(teamMembers).values([
      { teamId: TEAM_ID, userId: HR1_ID },
      { teamId: TEAM_ID, userId: HR2_ID },
      { teamId: TEAM_ID, userId: JUNIOR_ID },
      { teamId: TEAM_ID, userId: DROP_ID },
      { teamId: DROP_TEAM_ID, userId: DROP_ID },
    ])
  })

  afterAll(async () => {
    if (svc) await wipe()
    await pool?.end()
    await raw?.end()
  })

  describe('removeMember', () => {
    it('two HRs removed at the same time: one stays', async () => {
      let arrive!: () => void
      let release!: () => void
      const parked = new Promise<void>((r) => (arrive = r))
      const open = new Promise<void>((r) => (release = r))
      const first = answerOf(
        service(async () => {
          arrive()
          await open
        }).removeMember(TEAM_ID, HR1_ID, ADMIN),
      )
      await parked
      const second = answerOf(service().removeMember(TEAM_ID, HR2_ID, ADMIN))
      await Promise.race([second, race.untilQueued(1)])
      release()

      expect([await first, await second]).toEqual(['ok', 'HR_REQUIRED_MINIMUM_ONE'])
      expect(await activeMembers(TEAM_ID)).toContain(HR2_ID)
    })

    it('the other HR changed role meanwhile: the last HR stays', async () => {
      const answer = await answerAfter(
        `UPDATE users SET role = 'JUNIOR' WHERE id = $1`,
        [HR2_ID],
        () => service().removeMember(TEAM_ID, HR1_ID, ADMIN),
      )
      expect(answer).toBe('HR_REQUIRED_MINIMUM_ONE')
      expect(await activeMembers(TEAM_ID)).toContain(HR1_ID)
      expect(await auditRows(TEAM_ID)).toEqual([])
    })

    it('another member became an HR meanwhile: an HR may leave', async () => {
      await svc.db.delete(teamMembers).where(eq(teamMembers.userId, HR2_ID))
      const answer = await answerAfter(
        `WITH hr AS (UPDATE users SET role = 'HR' WHERE id = $1)
         UPDATE teams SET notes = 'held' WHERE id = $2`,
        [JUNIOR_ID, TEAM_ID],
        () => service().removeMember(TEAM_ID, HR1_ID, ADMIN),
      )
      expect(answer).toBe('ok')
      expect(await activeMembers(TEAM_ID)).not.toContain(HR1_ID)
    })

    it('a member who became a SENIOR meanwhile is refused as a SENIOR', async () => {
      const answer = await answerAfter(
        `UPDATE users SET role = 'SENIOR' WHERE id = $1`,
        [JUNIOR_ID],
        () => service().removeMember(TEAM_ID, JUNIOR_ID, ADMIN),
      )
      expect(answer).toBe('TEAM_CANNOT_REMOVE_SENIOR')
      expect(await activeMembers(TEAM_ID)).toContain(JUNIOR_ID)
      expect(await auditRows(TEAM_ID)).toEqual([])
    })

    it('a MANAGER whose team was handed over meanwhile is refused', async () => {
      const answer = await answerAfter(
        `UPDATE teams SET manager_id = $2 WHERE id = $1`,
        [TEAM_ID, MANAGER2_ID],
        () => service().removeMember(TEAM_ID, JUNIOR_ID, MANAGER),
      )
      expect(answer).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
      expect(await activeMembers(TEAM_ID)).toContain(JUNIOR_ID)
    })
  })

  describe('archiveDropTeam', () => {
    it('a team with no active drop handed over meanwhile: out of the scope of the MANAGER', async () => {
      await svc.db.delete(teamMembers).where(eq(teamMembers.teamId, DROP_TEAM_ID))
      const answer = await answerAfter(
        `UPDATE teams SET manager_id = $2 WHERE id = $1`,
        [DROP_TEAM_ID, MANAGER2_ID],
        () => service().archive(DROP_TEAM_ID, MANAGER),
      )
      expect(answer).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
      expect((await teamRow(DROP_TEAM_ID))?.archivedAt).toBeNull()
    })

    it.each(['a member', 'the senior'])(
      'a project the drop is %s of handed over meanwhile: out of the scope of the MANAGER',
      async (tie) => {
        await svc.db.insert(projects).values({
          id: PROJECT_ID,
          name: 'Locked project',
          companyName: 'Locked',
          domain: 'OTHER',
          seniorId: tie === 'the senior' ? DROP_ID : ADMIN_ID,
          managerId: MANAGER_ID,
          status: 'ACTIVE',
          startDate: new Date('2026-01-01'),
          rate: 1000,
        })
        if (tie === 'a member') {
          await svc.db.insert(projectMembers).values({ projectId: PROJECT_ID, userId: DROP_ID })
        }
        const answer = await answerAfter(
          `UPDATE projects SET manager_id = $2 WHERE id = $1`,
          [PROJECT_ID, MANAGER2_ID],
          () => service().archive(DROP_TEAM_ID, MANAGER),
        )
        expect(answer).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
        expect((await teamRow(DROP_TEAM_ID))?.archivedAt).toBeNull()
      },
    )

    it.each([
      ['a regular team', 'SENIOR'],
      ['another drop team', 'DROP'],
    ] as const)('%s of the drop handed over meanwhile: out of scope', async (_l, type) => {
      await svc.db.update(teams).set({ type }).where(eq(teams.id, TEAM_ID))
      const answer = await answerAfter(
        `UPDATE teams SET manager_id = $2 WHERE id = $1`,
        [TEAM_ID, MANAGER2_ID],
        () =>
          svc.db.transaction((tx) =>
            service().archiveDropTeam(DROP_TEAM_ID, tx, DROP_ID, {
              id: MANAGER_ID,
              role: 'MANAGER',
            }),
          ),
      )
      expect(answer).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
      expect((await teamRow(DROP_TEAM_ID))?.archivedAt).toBeNull()
    })
  })

  describe('update', () => {
    const rename = (actor: SessionUser, extra?: Parameters<TeamsService['update']>[4]) => () =>
      service().update(TEAM_ID, 'Renamed', undefined, actor, extra)

    it('a share override changed meanwhile is not written back by an HR', async () => {
      const answer = await answerAfter(
        `UPDATE teams SET senior_share_percent_override = 45 WHERE id = $1`,
        [TEAM_ID],
        rename(HR1, { seniorSharePercentOverride: 30 }),
      )
      expect(answer).toBe('TEAM_SENIOR_SHARE_OVERRIDE_TEAM_LEVEL_FORBIDDEN')
      expect(await teamRow(TEAM_ID)).toMatchObject({
        name: 'Locked team',
        seniorSharePercentOverride: 45,
      })
    })

    it('the audit row of an ADMIN names the override it replaced', async () => {
      const answer = await answerAfter(
        `UPDATE teams SET senior_share_percent_override = 45 WHERE id = $1`,
        [TEAM_ID],
        rename(ADMIN, { seniorSharePercentOverride: 50 }),
      )
      expect(answer).toBe('ok')
      expect((await auditRows(TEAM_ID)).map((r) => r.changes)).toEqual([
        { seniorSharePercentOverride: { before: 45, after: 50 } },
      ])
    })

    it('a team handed over meanwhile is out of the scope of the MANAGER', async () => {
      const answer = await answerAfter(
        `UPDATE teams SET manager_id = $2 WHERE id = $1`,
        [TEAM_ID, MANAGER2_ID],
        rename(MANAGER),
      )
      expect(answer).toBe('MANAGER_TEAM_OUT_OF_SCOPE')
      expect((await teamRow(TEAM_ID))?.name).toBe('Locked team')
    })

    it('a chosen manager archived meanwhile is refused with the usual code', async () => {
      const answer = await answerAfter(
        `UPDATE users SET archived_at = now() WHERE id = $1`,
        [MANAGER2_ID],
        rename(ADMIN, { managerId: MANAGER2_ID }),
      )
      expect(answer).toBe('MANAGER_ASSIGN_NOT_A_MANAGER')
      expect((await teamRow(TEAM_ID))?.managerId).toBe(MANAGER_ID)
    })
  })

  const writes = {
    update: (user: SessionUser, teamId = TEAM_ID) =>
      service().update(teamId, 'Renamed', undefined, user),
    removeMember: (user: SessionUser, teamId = TEAM_ID) =>
      service().removeMember(teamId, teamId === TEAM_ID ? JUNIOR_ID : DROP_ID, user),
    archive: (user: SessionUser) => service().archive(DROP_TEAM_ID, user),
    create: (user: SessionUser) => service().create(CREATED_TEAM, SENIOR_ID, [FREE_HR_ID], user),
    addMember: (user: SessionUser, teamId = TEAM_ID, userId = FREE_JUNIOR_ID) =>
      service().addMember(teamId, userId, user),
    rotateSenior: (user: SessionUser) => service().rotateSenior(DROP_TEAM_ID, SENIOR_ID, user),
  }
  type Write = keyof typeof writes
  const everyWrite = Object.keys(writes) as Write[]
  const joins = ['create', 'addMember', 'rotateSenior'] as const

  async function expectNothingWritten(
    members = [HR1_ID, HR2_ID, JUNIOR_ID, DROP_ID],
  ): Promise<void> {
    expect(await teamRow(TEAM_ID)).toMatchObject({ name: 'Locked team' })
    expect(await teamRow(DROP_TEAM_ID)).toMatchObject({ archivedAt: null })
    expect(await activeMembers(TEAM_ID)).toEqual(members)
    expect(await activeMembers(DROP_TEAM_ID)).toEqual([DROP_ID])
    expect(await svc.db.select().from(teams).where(eq(teams.name, CREATED_TEAM))).toEqual([])
    expect([...(await auditRows(TEAM_ID)), ...(await auditRows(DROP_TEAM_ID))]).toEqual([])
  }

  const AS_MANAGER = { ...MANAGER, impersonatorId: ADMIN_ID } as SessionUser

  describe.each(everyWrite)('%s: the session user is read under the lock', (write) => {
    it.each([
      ['demoted', ADMIN, ADMIN_ID, `role = 'JUNIOR'`, 'ForbiddenException'],
      ['archived', ADMIN, ADMIN_ID, `archived_at = now()`, 'FORBIDDEN_INSUFFICIENT_ROLE'],
      [
        'demoted under impersonation',
        AS_MANAGER,
        MANAGER_ID,
        `role = 'JUNIOR'`,
        'ForbiddenException',
      ],
      [
        'the ADMIN behind an impersonation demoted',
        AS_MANAGER,
        ADMIN_ID,
        `role = 'JUNIOR'`,
        'FORBIDDEN_INSUFFICIENT_ROLE',
      ],
      [
        'the ADMIN behind an impersonation archived',
        AS_MANAGER,
        ADMIN_ID,
        `archived_at = now()`,
        'FORBIDDEN_INSUFFICIENT_ROLE',
      ],
    ])('%s meanwhile: refused, nothing written', async (_l, user, changedId, change, refused) => {
      const answer = await answerAfter(
        `UPDATE users SET ${change} WHERE id = $1`,
        [changedId],
        () => writes[write](user),
      )
      expect(answer).toBe(refused)
      await expectNothingWritten()
    })
  })

  // The same calls without a race, so that a refusal above is the race's.
  it.each(joins.flatMap((join) => [ADMIN, MANAGER, AS_MANAGER].map((by) => [join, by] as const)))(
    '%s by an unchanged session user %o is done',
    async (join, by) => {
      expect(await answerOf(writes[join](by))).toBe('ok')
    },
  )

  it.each([
    ['create', 'MANAGER'],
    ['addMember', 'MANAGER'],
    ['addMember', 'HR'],
    ['rotateSenior', 'MANAGER'],
  ] as const)('%s by an ADMIN who became a %s meanwhile: a conflict', async (join, role) => {
    const answer = await answerAfter(
      `UPDATE users SET role = $2 WHERE id = $1`,
      [ADMIN_ID, role],
      () => writes[join](ADMIN),
    )
    expect(answer).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
    await expectNothingWritten()
  })

  describe('a MANAGER whose person is tied to another manager meanwhile is refused', () => {
    const HAND_OVER_TEAM = `UPDATE teams SET manager_id = $2 WHERE id = $1`
    const HAND_OVER_PROJECT = `UPDATE projects SET manager_id = $2 WHERE id = $1`
    const onTeam = (userId: string) =>
      svc.db.insert(teamMembers).values({ teamId: TEAM_ID, userId })
    const seniorOnProject = () =>
      svc.db.insert(projects).values({
        id: PROJECT_ID,
        name: 'Locked project',
        companyName: 'Locked',
        domain: 'OTHER',
        seniorId: SENIOR_ID,
        managerId: MANAGER_ID,
        status: 'ACTIVE',
        startDate: new Date('2026-01-01'),
        rate: 1000,
      })

    it.each<[string, () => Promise<unknown>, string, string, () => Promise<unknown>]>([
      [
        'create: the team of an HR',
        () => onTeam(FREE_HR_ID),
        HAND_OVER_TEAM,
        TEAM_ID,
        () => writes.create(MANAGER),
      ],
      [
        'create: the project of the senior',
        seniorOnProject,
        HAND_OVER_PROJECT,
        PROJECT_ID,
        () => writes.create(MANAGER),
      ],
      [
        'addMember: the other team of a junior',
        () => onTeam(FREE_JUNIOR_ID),
        HAND_OVER_TEAM,
        TEAM_ID,
        () => writes.addMember(MANAGER, DROP_TEAM_ID),
      ],
      [
        'addMember: the regular team of a drop who joins a drop team',
        () => svc.db.delete(teamMembers).where(eq(teamMembers.teamId, DROP_TEAM_ID)),
        HAND_OVER_TEAM,
        TEAM_ID,
        () => writes.addMember(MANAGER, DROP_TEAM_ID, DROP_ID),
      ],
      [
        'rotateSenior: the project of the senior',
        seniorOnProject,
        HAND_OVER_PROJECT,
        PROJECT_ID,
        () => writes.rotateSenior(MANAGER),
      ],
    ])('%s', async (_l, arrange, statement, tieId, call) => {
      await arrange()
      const before = await svc.db.select().from(teamMembers).orderBy(teamMembers.id)
      const answer = await answerAfter(statement, [tieId, MANAGER2_ID], call)
      expect(answer).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect(await svc.db.select().from(teamMembers).orderBy(teamMembers.id)).toEqual(before)
    })

    it('create: an HR who joins a team of another manager', async () => {
      await svc.db.update(teams).set({ managerId: MANAGER2_ID }).where(eq(teams.id, TEAM_ID))
      let answer!: Promise<string>
      await svc.db.transaction(async (tx) => {
        await lockJoiningUsers(tx, { HR: [FREE_HR_ID] })
        await addTeamMembers(tx, [{ teamId: TEAM_ID, userId: FREE_HR_ID }])
        answer = answerOf(writes.create(MANAGER))
        await Promise.race([answer, race.untilQueued(1)])
      })
      expect(await answer).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect(await svc.db.select().from(teams).where(eq(teams.name, CREATED_TEAM))).toEqual([])
    })

    // A project insert by an ADMIN or an HR locks the people it names by its foreign keys only.
    const NEW_PROJECT = `INSERT INTO projects
        (id, name, company_name, domain, senior_id, manager_id, status, start_date, rate)
      VALUES ('${PROJECT_ID}', 'Locked project', 'Locked', 'OTHER', $1, $2, 'ACTIVE', now(), 1000)`
    const NEW_PROJECT_MEMBER = `INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)`
    const newTies = [
      ['a project of the senior', async () => undefined, NEW_PROJECT, [SENIOR_ID, MANAGER2_ID]],
      [
        'a project membership of an HR',
        () => raw.query(NEW_PROJECT, [ADMIN_ID, MANAGER2_ID]),
        NEW_PROJECT_MEMBER,
        [PROJECT_ID, FREE_HR_ID],
      ],
    ] as const

    it.each(newTies)(
      'create: %s inserted first is waited for',
      async (_l, arrange, statement, params) => {
        await arrange()
        expect(await runAgainst(statement, [...params], () => writes.create(MANAGER))).toEqual({
          first: 'queued',
          answer: 'MANAGER_USER_NOT_EXCLUSIVE',
        })
        await expectNothingWritten()
      },
    )

    it.each(newTies)(
      'create first: %s waits until the team is committed',
      async (_l, arrange, statement, params) => {
        await arrange()
        let release!: () => void
        const open = new Promise<void>((r) => (release = r))
        const parked = Object.create(svc.db) as typeof svc.db
        const reached = new Promise<void>((arrive) => {
          parked.transaction = (run, config) =>
            svc.db.transaction(async (tx) => {
              const result = await run(tx)
              arrive()
              await open
              return result
            }, config)
        })
        const create = answerOf(createTeam(parked, CREATED_TEAM, SENIOR_ID, [FREE_HR_ID], MANAGER))
        await Promise.race([reached, create])
        const insert = pool.query(statement, [...params]).then(() => 'inserted')
        const first = await Promise.race([insert, race.untilQueued(1).then(() => 'queued')])
        release()
        expect([first, await create, await insert]).toEqual(['queued', 'ok', 'inserted'])
      },
    )
  })

  // `addMember` reads the membership of the pair before its transaction.
  describe('addMember: the membership changed after it was read', () => {
    const pair = [TEAM_ID, FREE_JUNIOR_ID]
    const LEFT_ROW = `INSERT INTO team_members (team_id, user_id, left_at) VALUES ($1, $2, '2026-01-02')`
    const APPEARED = `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`
    const changes = [
      ['appeared', [], APPEARED, 'TEAM_USER_ALREADY_MEMBER', 1],
      ['appeared beside a left one', [LEFT_ROW], APPEARED, 'TEAM_USER_ALREADY_MEMBER', 2],
      [
        'was reactivated',
        [LEFT_ROW],
        `UPDATE team_members SET left_at = NULL WHERE team_id = $1 AND user_id = $2`,
        'TEAM_USER_ALREADY_MEMBER',
        1,
      ],
      [
        'was reactivated and ended again',
        [LEFT_ROW],
        `UPDATE team_members SET left_at = now() WHERE team_id = $1 AND user_id = $2`,
        'ok',
        1,
      ],
      [
        'appeared and ended',
        [],
        `WITH held AS (SELECT id FROM users WHERE id = $2 FOR UPDATE)
         INSERT INTO team_members (team_id, user_id, left_at) SELECT $1, id, now() FROM held`,
        'ok',
        2,
      ],
    ] as const

    it.each(changes.flatMap((c) => [HR1, MANAGER].map((by) => [c[0], by.role, by, c] as const)))(
      '%s, added by %s: one active membership',
      async (_l, _role, by, [, seed, statement, answer, rowCount]) => {
        for (const row of seed) await raw.query(row, pair)
        const run = await runAgainst(statement, pair, () => writes.addMember(by))
        expect(run).toEqual({ first: 'queued', answer })
        const rows = await svc.db
          .select()
          .from(teamMembers)
          .where(eq(teamMembers.userId, FREE_JUNIOR_ID))
        expect(rows).toHaveLength(rowCount)
        expect(rows.filter((m) => m.leftAt === null)).toHaveLength(1)
      },
    )

    it('ended, not committed yet: he is a member at the read, 400 at once', async () => {
      await raw.query(APPEARED, pair)
      const { first } = await runAgainst(
        `UPDATE team_members SET left_at = now() WHERE team_id = $1 AND user_id = $2`,
        pair,
        () => writes.addMember(HR1),
      )
      expect(first).toBe('TEAM_USER_ALREADY_MEMBER')
      expect(await activeMembers(TEAM_ID)).not.toContain(FREE_JUNIOR_ID)
    })
  })

  it.each(['update', 'removeMember', 'addMember'] as const)(
    '%s by an HR whose membership ended meanwhile: refused, nothing written',
    async (write) => {
      const answer = await answerAfter(
        `WITH gone AS (UPDATE team_members SET left_at = now() WHERE team_id = $1 AND user_id = $2)
         UPDATE teams SET notes = 'held' WHERE id = $1`,
        [TEAM_ID, HR1_ID],
        () => writes[write](HR1),
      )
      expect(answer).toBe('ForbiddenException')
      await expectNothingWritten([HR2_ID, JUNIOR_ID, DROP_ID])
    },
  )

  it.each([
    ['update', 'ForbiddenException', () => writes.update(HR1, DROP_TEAM_ID)],
    ['removeMember', 'ForbiddenException', () => writes.removeMember(HR1, DROP_TEAM_ID)],
    ['archive', 'MANAGER_ARCHIVE_OUT_OF_SCOPE', () => writes.archive(MANAGER)],
    ['create', 'MANAGER_USER_NOT_EXCLUSIVE', () => writes.create(MANAGER)],
    ['addMember', 'ForbiddenException', () => writes.addMember(HR1, DROP_TEAM_ID)],
    ['rotateSenior', 'MANAGER_USER_NOT_EXCLUSIVE', () => writes.rotateSenior(MANAGER)],
  ])('a refused %s waits for no locked row', async (_l, code, call) => {
    // The drop is in a team of another manager too, so his archive is out of scope.
    await svc.db.update(teams).set({ managerId: MANAGER2_ID }).where(eq(teams.id, TEAM_ID))
    await svc.db.update(users).set({ createdById: MANAGER2_ID }).where(eq(users.id, SENIOR_ID))
    const { first } = await runAgainst(
      `SELECT 1 FROM teams t, users u WHERE t.id = ANY($1) AND u.id = ANY($2) FOR UPDATE`,
      [TEAM_IDS, USER_IDS],
      call,
    )
    expect(first).toBe(code)
    await expectNothingWritten()
  })
})
