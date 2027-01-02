/**
 * Owner decision 2026-12-26: a pending senior-share proposal does not outlive its ground. A person who
 * stops being a SENIOR loses the pending proposals of their projects; archiving a project or a person
 * cancels theirs. The real services on real Postgres; the races hold real row locks
 * (`test/lock-race.ts`). The person-level half of the role change: `users/role-change-share-proposal`.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())`; a set-but-unusable DATABASE_URL fails
 * `beforeAll` loudly.
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'
import { captureRejection } from '../common/testing/capture-rejection'
import { DatabaseService } from '../database/database.service'
import {
  approvals,
  jobDirtyWork,
  notifications,
  projectAuditLog,
  projectFinanceSettings,
  projectMembers,
  projects,
  teamAuditLog,
  teamMembers,
  teams,
  transactions,
  userAuditLog,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { HrAccessService } from '../common/hr-access.service'
import { withPeriodMonth } from '../finance/period-month.util'
import { NotificationsService } from '../notifications/notifications.service'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { TeamsService } from '../teams/teams.service'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { TosService } from '../tos/tos.service'
import { AuditLogService } from '../users/audit-log.service'
import { SENIOR_SHARE_SUBJECT_TYPE } from '../users/user-profile.service'
import { UsersAccessService } from '../users/users-access.service'
import { UsersService } from '../users/users.service'
import { PROJECT_SENIOR_SHARE_SUBJECT_TYPE, ProjectAccessService } from './project-access.service'
import { ProjectArchiveService } from './project-archive.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { ProjectReadService } from './project-read.service'
import { ProjectShareChangeService } from './project-share-change.service'
import { ProjectsService } from './projects.service'

const APP_NAME = 'share-proposal-cancel'
const ACTIVE = 40
const PROPOSED = 35

const id = (n: number) => `5c5b0000-0000-4000-aa00-${String(n).padStart(12, '0')}`
const ADMIN_ID = id(1)
const OPERATOR_ID = id(2)
const SENIOR_ID = id(3)
const OTHER_ID = id(4)
const DROP_ID = id(5)
const ADMIN_SENIOR_ID = id(6)
const MANAGER_ID = id(7)
const OTHER_MANAGER_ID = id(8)
const JUNIOR_ID = id(9)
const HR_ID = id(10)
const USER_IDS = [
  ADMIN_ID,
  OPERATOR_ID,
  SENIOR_ID,
  OTHER_ID,
  DROP_ID,
  ADMIN_SENIOR_ID,
  MANAGER_ID,
  OTHER_MANAGER_ID,
  JUNIOR_ID,
  HR_ID,
]

const P1 = id(11)
const P2 = id(12)
/** Archived in the fixture; its senior is SENIOR. */
const P_OLD = id(13)
const P_OTHER = id(14)
/** Drop projects: their senior is OTHER, who stays when the drop is archived. */
const P_DROP = id(15)
const P_DROP2 = id(16)
const P_ADMIN = id(17)
const PROJECT_IDS = [P1, P2, P_OLD, P_OTHER, P_DROP, P_DROP2, P_ADMIN]
const SENIOR_OF: Record<string, string> = {
  [P1]: SENIOR_ID,
  [P2]: SENIOR_ID,
  [P_OLD]: SENIOR_ID,
  [P_OTHER]: OTHER_ID,
  [P_DROP]: OTHER_ID,
  [P_DROP2]: OTHER_ID,
  [P_ADMIN]: ADMIN_SENIOR_ID,
}
const TEAM_ID = id(21)
const DROP_TEAM_ID = id(22)
/** A second regular team, created only by the cases that need it. */
const TEAM_2_ID = id(23)
const TEAM_IDS = [TEAM_ID, DROP_TEAM_ID, TEAM_2_ID]

const session = (userId: string, role: SessionUser['role'], impersonatorId?: string) =>
  ({
    id: userId,
    email: `spc-${userId.slice(-2)}@test.spec`,
    role,
    ...(impersonatorId && { impersonatorId }),
  }) as unknown as SessionUser
const admin = session(ADMIN_ID, 'ADMIN')
const senior = session(SENIOR_ID, 'SENIOR')

function build(pool: Pool) {
  const db = Object.create(DatabaseService.prototype) as DatabaseService
  Object.assign(db, { pool, db: drizzle(pool, { schema }) })
  const notify = new NotificationsService(db, { record: () => undefined } as never)
  const approvalsService = buildApprovalsService(db, { notifications: notify })
  const projectAudit = new ProjectAuditLogService(db)
  const teamAudit = new TeamAuditLogService(db)
  const read = new ProjectReadService(
    db,
    new ProjectAccessService(db, approvalsService),
    approvalsService,
  )
  const share = new ProjectShareChangeService(db, approvalsService, read, projectAudit, notify)
  const teamsService = new TeamsService(db, {} as never, teamAudit, notify)
  const usersService = new UsersService(
    db,
    new UsersAccessService(db),
    new AuditLogService(db),
    new TosService(db),
    teamAudit,
    projectAudit,
    teamsService,
    {} as never,
    approvalsService,
    notify,
    share,
  )
  ;(teamsService as unknown as { usersService: UsersService }).usersService = usersService
  return {
    db: db.db,
    approvals: approvalsService,
    share,
    usersService,
    teamsService,
    archive: new ProjectArchiveService(db, projectAudit, usersService, read, share),
    projectsService: new ProjectsService(
      db,
      projectAudit,
      usersService,
      new HrAccessService(db),
      approvalsService,
      notify,
    ),
  }
}

describe.skipIf(!hasDatabaseUrl())(
  'Pending share proposals end with their ground (real DB)',
  () => {
    let pool: Pool
    let raw: Pool
    let svc: ReturnType<typeof build>
    let db: DatabaseService['db']

    const propose = (projectId: string, value: number | null = PROPOSED, actor = admin) =>
      svc.share.proposeSeniorShareChange(
        projectId,
        SENIOR_OF[projectId]!,
        value,
        actor,
        'SPC',
        undefined,
      )
    const approve = (projectId = P1, as = senior) =>
      svc.share.approveSeniorShareChange(projectId, as)
    const proposePersonal = (userId = SENIOR_ID) =>
      svc.usersService.changeSalary(userId, { seniorSharePercent: PROPOSED }, ADMIN_ID, admin)
    const setUser = (userId: string, patch: Partial<typeof users.$inferInsert>) =>
      db.update(users).set(patch).where(eq(users.id, userId))
    const setProject = (projectId: string, patch: Partial<typeof projects.$inferInsert>) =>
      db.update(projects).set(patch).where(eq(projects.id, projectId))
    /** A proposal opened on a live project that was archived before the archive cancelled anything. */
    const stickOnArchived = async (projectId: string) => {
      await setProject(projectId, { archivedAt: null })
      await propose(projectId)
      await setProject(projectId, { archivedAt: new Date('2026-01-01') })
    }

    const project = async (projectId: string) =>
      (await db.query.projects.findFirst({ where: eq(projects.id, projectId) }))!
    const person = async (userId: string) =>
      (await db.query.users.findFirst({ where: eq(users.id, userId) }))!
    const statuses = async (subjectId: string, subjectType = PROJECT_SENIOR_SHARE_SUBJECT_TYPE) =>
      (
        await db
          .select({ status: approvals.status, superseded: approvals.supersededAt })
          .from(approvals)
          .where(and(eq(approvals.subjectType, subjectType), eq(approvals.subjectId, subjectId)))
          .orderBy(asc(approvals.createdAt))
      ).map((a) => `${a.status}${a.superseded ? '' : ' live'}`)
    const edits = (projectId: string) =>
      db
        .select({ actorId: projectAuditLog.actorId, changes: projectAuditLog.changes })
        .from(projectAuditLog)
        .where(
          and(
            eq(projectAuditLog.targetId, projectId),
            eq(projectAuditLog.action, 'project_edited'),
          ),
        )
    const cancelEntry = (actorId: string, before: number | null = PROPOSED) => ({
      actorId,
      changes: { pendingSeniorSharePercentOverride: { before, after: null } },
    })

    const expectCancelled = async (projectIds: string[], actorId = ADMIN_ID) => {
      for (const projectId of projectIds) {
        expect(await statuses(projectId)).toEqual(['CANCELLED'])
        expect(await project(projectId)).toMatchObject({
          pendingSeniorSharePercentOverride: null,
          seniorSharePercentOverride: ACTIVE,
        })
        expect(await edits(projectId)).toEqual([cancelEntry(actorId)])
      }
    }
    const expectPending = async (projectId: string) => {
      expect(await statuses(projectId)).toEqual(['PENDING live'])
      expect((await project(projectId)).pendingSeniorSharePercentOverride).toBe(PROPOSED)
      expect(await edits(projectId)).toEqual([])
    }
    /** Nothing of a refused proposal is stored. */
    const expectUntouched = async (projectId: string) => {
      expect(await statuses(projectId)).toEqual([])
      expect((await project(projectId)).pendingSeniorSharePercentOverride).toBeNull()
      const asked = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.subjectId, projectId))
      expect(asked).toEqual([])
    }

    async function clean(): Promise<void> {
      await db.delete(transactions).where(inArray(transactions.projectId, PROJECT_IDS))
      await db.delete(approvals).where(inArray(approvals.subjectId, [...PROJECT_IDS, ...USER_IDS]))
      await db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
      await db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
      await db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, TEAM_IDS))
      await db.delete(teams).where(inArray(teams.id, TEAM_IDS))
      await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, USER_IDS))
      await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, USER_IDS))
      await db.delete(users).where(inArray(users.id, USER_IDS))
    }

    beforeAll(async () => {
      await assertRealDbSchema([
        { table: 'projects', column: 'pending_senior_share_percent_override' },
        { table: 'users', column: 'pending_senior_share_percent' },
      ])
      pool = new Pool({ connectionString: process.env['DATABASE_URL'], application_name: APP_NAME })
      raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
      svc = build(pool)
      db = svc.db
    })

    beforeEach(async () => {
      await clean()
      const user = (userId: string, role: SessionUser['role']) => ({
        id: userId,
        email: `spc-${userId.slice(-2)}@test.spec`,
        displayName: `SPC ${role} ${userId.slice(-2)}`,
        role,
        seniorSharePercent: ACTIVE,
        monthlySalary: '1000',
        ...(role === 'SENIOR' && { technicalRoles: ['BACKEND_ENGINEER' as const] }),
      })
      await db
        .insert(users)
        .values([
          user(ADMIN_ID, 'ADMIN'),
          user(OPERATOR_ID, 'ADMIN'),
          user(SENIOR_ID, 'SENIOR'),
          user(OTHER_ID, 'SENIOR'),
          user(DROP_ID, 'DROP'),
          user(ADMIN_SENIOR_ID, 'ADMIN'),
          user(MANAGER_ID, 'MANAGER'),
          user(OTHER_MANAGER_ID, 'MANAGER'),
          user(JUNIOR_ID, 'JUNIOR'),
          user(HR_ID, 'HR'),
        ])
      await db.insert(teams).values([
        { id: TEAM_ID, name: 'SPC senior team', type: 'SENIOR' },
        { id: DROP_TEAM_ID, name: 'SPC drop team', type: 'DROP' },
      ])
      await db.insert(teamMembers).values([
        { teamId: TEAM_ID, userId: SENIOR_ID },
        { teamId: DROP_TEAM_ID, userId: DROP_ID },
      ])
      await db.insert(projects).values(
        PROJECT_IDS.map((projectId) => ({
          id: projectId,
          name: `SPC ${projectId.slice(-2)}`,
          companyName: 'SPC',
          domain: 'AI',
          startDate: new Date('2026-01-01'),
          rate: 5000,
          seniorId: SENIOR_OF[projectId]!,
          seniorSharePercentOverride: ACTIVE,
          dropId: projectId === P_DROP || projectId === P_DROP2 ? DROP_ID : null,
          archivedAt: projectId === P_OLD ? new Date('2026-01-01') : null,
        })),
      )
    })

    afterAll(async () => {
      if (db) await clean()
      await pool?.end()
      await raw?.end()
    })

    // ---------------------------------------------------------------------------------------------
    // Which proposal a decision answers
    // ---------------------------------------------------------------------------------------------

    const openId = async (subjectId: string, subjectType = PROJECT_SENIOR_SHARE_SUBJECT_TYPE) =>
      (await svc.approvals.listLive(subjectType, subjectId))[0]!.id
    const PROJECT_DECISIONS: [string, (approvalId: string) => Promise<unknown>][] = [
      ['approve', (seen) => svc.share.approveSeniorShareChange(P1, senior, seen)],
      ['reject', (seen) => svc.share.rejectSeniorShareChange(P1, 'No', senior, seen)],
      ['cancel', (seen) => svc.share.cancelSeniorShareChange(P1, admin, seen)],
    ]

    it('the pending block of a project and of a person names the open proposal', async () => {
      await propose(P1, 20)
      await propose(P1)
      await proposePersonal()
      const found = await svc.projectsService.findOne(P1, senior)
      const profile = await svc.usersService.buildProfileView(await person(ADMIN_ID), SENIOR_ID)

      expect(found.pendingSeniorShare).toMatchObject({
        percent: PROPOSED,
        approvalId: await openId(P1),
      })
      expect(profile.user.pendingSeniorShare).toMatchObject({
        percent: PROPOSED,
        approvalId: await openId(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE),
      })
    })

    describe.each(PROJECT_DECISIONS)(
      '%s of a project share names its proposal',
      (_name, decide) => {
        it('409 while a newer proposal is open, and that one stays open', async () => {
          await propose(P1, 20)
          const seen = await openId(P1)
          await propose(P1)

          const err = await captureRejection(() => decide(seen))

          expect(err).toMatchObject({
            status: 409,
            response: { code: 'APPROVAL_PROPOSAL_CHANGED' },
          })
          expect(await statuses(P1)).toEqual(['PENDING', 'PENDING live'])
          expect(await project(P1)).toMatchObject({
            pendingSeniorSharePercentOverride: PROPOSED,
            seniorSharePercentOverride: ACTIVE,
          })
          expect(await edits(P1)).toEqual([])
        })

        it('decides the proposal it names', async () => {
          await propose(P1)
          await decide(await openId(P1))
          expect((await project(P1)).pendingSeniorSharePercentOverride).toBeNull()
        })
      },
    )

    it.each(PROJECT_DECISIONS)(
      '%s that waits while its proposal is replaced leaves the new one open',
      async (_name, decide) => {
        const { untilQueued } = lockRace(raw, APP_NAME)
        await propose(P1)
        const seen = await openId(P1)
        const other = await raw.connect()
        try {
          await other.query('BEGIN')
          await other.query('UPDATE approvals SET superseded_at = now() WHERE id = $1', [seen])
          await other.query(
            `INSERT INTO approvals (subject_type, subject_id, approver_user_id, proposed_by_user_id)
             VALUES ($1, $2, $3, $4)`,
            [PROJECT_SENIOR_SHARE_SUBJECT_TYPE, P1, SENIOR_ID, ADMIN_ID],
          )
          const refusal = captureRejection(() => decide(seen))
          await untilQueued(1)
          await other.query('COMMIT')
          expect(await refusal).toMatchObject({
            response: { code: 'APPROVAL_NOT_FOUND_OR_CLOSED' },
          })
        } finally {
          other.release()
        }
        expect((await statuses(P1)).sort()).toEqual(['PENDING', 'PENDING live'])
        expect((await project(P1)).seniorSharePercentOverride).toBe(ACTIVE)
      },
    )

    const PERSONAL_DECISIONS: [string, (approvalId: string) => Promise<unknown>][] = [
      ['approve', (seen) => svc.usersService.approveSeniorShareChange(SENIOR_ID, senior, seen)],
      ['reject', (seen) => svc.usersService.rejectSeniorShareChange(SENIOR_ID, 'No', senior, seen)],
      ['cancel', (seen) => svc.usersService.cancelSeniorShareChange(SENIOR_ID, admin, seen)],
    ]

    describe.each(PERSONAL_DECISIONS)('%s of a base share names its proposal', (_name, decide) => {
      it('409 while a newer proposal is open, and that one stays open', async () => {
        await proposePersonal()
        const seen = await openId(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)
        await svc.usersService.changeSalary(SENIOR_ID, { seniorSharePercent: 20 }, ADMIN_ID, admin)

        const err = await captureRejection(() => decide(seen))

        expect(err).toMatchObject({ status: 409, response: { code: 'APPROVAL_PROPOSAL_CHANGED' } })
        expect(await statuses(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual([
          'PENDING',
          'PENDING live',
        ])
        expect(await person(SENIOR_ID)).toMatchObject({
          seniorSharePercent: ACTIVE,
          pendingSeniorSharePercent: 20,
        })
      })

      it('decides the proposal it names', async () => {
        await proposePersonal()
        await decide(await openId(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE))
        expect((await person(SENIOR_ID)).pendingSeniorSharePercent).toBeNull()
      })
    })

    // ---------------------------------------------------------------------------------------------
    // Who ends the proposal
    // ---------------------------------------------------------------------------------------------

    const ROLE_ROUTES = [
      {
        via: 'PATCH /users/:id',
        setRole: (role: 'JUNIOR' | 'HR' | 'SENIOR', as = admin, userId = SENIOR_ID) =>
          svc.usersService.adminUpdateUser(userId, { role }, as.id, as),
      },
      {
        via: 'PATCH /users/:id/role',
        setRole: (role: 'JUNIOR' | 'HR' | 'SENIOR', as = admin, userId = SENIOR_ID) =>
          svc.usersService.changeRole(userId, role, as.id, as),
      },
    ]

    describe.each(ROLE_ROUTES)('role change, $via', ({ setRole }) => {
      it.each(['JUNIOR', 'HR'] as const)(
        'SENIOR -> %s cancels the proposals of every project of the person, archived ones too',
        async (role) => {
          await propose(P1)
          await propose(P2)
          await stickOnArchived(P_OLD)
          await proposePersonal()
          await propose(P_OTHER)

          await setRole(role)

          expect((await person(SENIOR_ID)).role).toBe(role)
          await expectCancelled([P1, P2, P_OLD])
          expect(await statuses(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual(['CANCELLED'])
          await expectPending(P_OTHER)
        },
      )

      it('names the real operator under impersonation', async () => {
        await propose(P1)
        await setRole('JUNIOR', session(ADMIN_ID, 'ADMIN', OPERATOR_ID))
        await expectCancelled([P1], OPERATOR_ID)
      })

      it('with nothing pending it writes no entry, and an approved share stays', async () => {
        await propose(P1)
        await approve()
        const approved = await edits(P1)

        await setRole('JUNIOR')

        expect(await edits(P1)).toEqual(approved)
        expect(await edits(P2)).toEqual([])
        expect(await statuses(P1)).toEqual(['APPROVED live'])
        expect((await project(P1)).seniorSharePercentOverride).toBe(PROPOSED)
      })

      it('SENIOR -> SENIOR keeps the proposals', async () => {
        await propose(P1)
        await setRole('SENIOR')
        await expectPending(P1)
      })

      it('waits for the operator before it holds the person', async () => {
        const { untilQueued, whileHolding } = lockRace(raw, APP_NAME)
        await whileHolding(
          'SELECT id FROM users WHERE id = $1 FOR UPDATE',
          [OPERATOR_ID],
          async (release) => {
            const change = setRole('JUNIOR', session(ADMIN_ID, 'ADMIN', OPERATOR_ID))
            await untilQueued(1)
            // NOWAIT: an error here means the role change already holds the row.
            const free = await raw.query('SELECT id FROM users WHERE id = $1 FOR UPDATE NOWAIT', [
              SENIOR_ID,
            ])
            expect(free.rowCount).toBe(1)
            await release()
            await change
          },
        )
      })
    })

    describe('project archive', () => {
      it('cancels the proposal of that project alone', async () => {
        await propose(P1)
        await propose(P2)
        await svc.archive.archive(P1, admin)
        expect((await project(P1)).archivedAt).not.toBeNull()
        await expectCancelled([P1])
        await expectPending(P2)
      })

      it('writes the entry a manual cancel writes, naming the real operator', async () => {
        const impersonating = session(ADMIN_ID, 'ADMIN', OPERATOR_ID)
        await propose(P1)
        await svc.share.cancelSeniorShareChange(P1, impersonating)
        await propose(P2)
        await svc.archive.archive(P2, impersonating)

        expect(await edits(P2)).toEqual(await edits(P1))
        expect(await edits(P2)).toEqual([cancelEntry(OPERATOR_ID)])
        expect(await statuses(P2)).toEqual(await statuses(P1))
      })

      it('a proposal to clear the override is cancelled with an entry too', async () => {
        await propose(P1, null)
        await svc.archive.archive(P1, admin)
        expect(await statuses(P1)).toEqual(['CANCELLED'])
        expect(await edits(P1)).toEqual([cancelEntry(ADMIN_ID, null)])
      })

      it('with nothing pending it archives and writes no entry', async () => {
        await svc.archive.archive(P1, admin)
        expect((await project(P1)).archivedAt).not.toBeNull()
        expect(await edits(P1)).toEqual([])
      })

      it('a refused archive keeps the proposal', async () => {
        await stickOnArchived(P_OLD)
        expect(await captureRejection(() => svc.archive.archive(P_OLD, admin))).toMatchObject({
          response: { code: 'PROJECT_ALREADY_ARCHIVED' },
        })
        await expectPending(P_OLD)
      })

      it('the restored project does not get the proposal back', async () => {
        await propose(P1)
        await svc.archive.archive(P1, admin)
        await svc.archive.unarchive(P1, admin)
        expect((await project(P1)).archivedAt).toBeNull()
        await expectCancelled([P1])
        // A new one can be opened.
        await propose(P1)
        expect(await statuses(P1)).toEqual(['CANCELLED', 'PENDING live'])
      })
    })

    describe('person archive', () => {
      const PERSON_DOORS = [
        {
          door: 'DELETE /users/:id',
          archive: (as: SessionUser) => svc.usersService.archive(SENIOR_ID, as.id, as),
        },
        {
          door: 'team archive',
          archive: (as: SessionUser) => svc.teamsService.archive(TEAM_ID, as),
        },
      ]

      it.each(PERSON_DOORS)(
        '$door: a SENIOR loses the personal proposal and those of every project',
        async ({ archive }) => {
          await propose(P1)
          await propose(P2)
          await stickOnArchived(P_OLD)
          await proposePersonal()
          await propose(P_OTHER)

          await archive(session(ADMIN_ID, 'ADMIN', OPERATOR_ID))

          expect(await person(SENIOR_ID)).toMatchObject({
            archivedAt: expect.any(Date),
            pendingSeniorSharePercent: null,
            seniorSharePercent: ACTIVE,
          })
          expect(await statuses(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual(['CANCELLED'])
          await expectCancelled([P1, P2, P_OLD], OPERATOR_ID)
          expect((await project(P1)).archivedAt).not.toBeNull()
          await expectPending(P_OTHER)
        },
      )

      it.each(['JUNIOR', 'HR', 'MANAGER', 'DROP'] as const)(
        'a person who is a %s by now loses them too, and the live project stays live',
        async (role) => {
          await propose(P1)
          await proposePersonal()
          await setUser(SENIOR_ID, { role })
          await db.delete(teamMembers).where(eq(teamMembers.userId, SENIOR_ID))

          await svc.usersService.archive(SENIOR_ID, ADMIN_ID, admin)

          await expectCancelled([P1])
          expect(await statuses(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual(['CANCELLED'])
          expect((await person(SENIOR_ID)).pendingSeniorSharePercent).toBeNull()
          expect((await project(P1)).archivedAt).toBeNull()
        },
      )

      it('an archive without a named actor (an ADMIN senior) cancels and names nobody', async () => {
        await propose(P_ADMIN)
        await svc.usersService.archive(ADMIN_SENIOR_ID, null, session(ADMIN_SENIOR_ID, 'ADMIN'))
        expect(await statuses(P_ADMIN)).toEqual(['CANCELLED'])
        expect(await edits(P_ADMIN)).toMatchObject([{ actorId: null }])
      })

      it('with nothing pending it writes no entry', async () => {
        await svc.usersService.archive(SENIOR_ID, ADMIN_ID, admin)
        expect(await edits(P1)).toEqual([])
      })

      it('the restored person does not get the proposals back', async () => {
        await propose(P1)
        await proposePersonal()
        await svc.usersService.archive(SENIOR_ID, ADMIN_ID, admin)
        await svc.usersService.unarchive(SENIOR_ID, ADMIN_ID, admin)

        expect(await person(SENIOR_ID)).toMatchObject({
          archivedAt: null,
          pendingSeniorSharePercent: null,
        })
        expect(await statuses(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual(['CANCELLED'])
        await expectCancelled([P1])
      })
    })

    const DROP_DOORS = [
      {
        door: 'DELETE /users/drops/:id',
        archive: (as: SessionUser) => svc.usersService.archiveDrop(DROP_ID, as),
      },
      {
        door: 'DELETE /users/:id',
        archive: (as: SessionUser) => svc.usersService.archive(DROP_ID, as.id, as),
      },
      {
        door: 'drop-team archive',
        archive: (as: SessionUser) => svc.teamsService.archive(DROP_TEAM_ID, as),
      },
    ]

    describe('drop archive', () => {
      it.each(DROP_DOORS)(
        '$door cancels the proposals of the projects it archives',
        async ({ archive }) => {
          await propose(P_DROP)
          await propose(P_DROP2)
          await propose(P_OTHER)

          await archive(session(ADMIN_ID, 'ADMIN', OPERATOR_ID))

          expect((await person(DROP_ID)).archivedAt).not.toBeNull()
          expect((await project(P_DROP)).archivedAt).not.toBeNull()
          await expectCancelled([P_DROP, P_DROP2], OPERATOR_ID)
          // The senior of the drop projects stays, and so do the proposals of the other projects.
          await expectPending(P_OTHER)
        },
      )

      it.each(DROP_DOORS)('$door: with nothing pending it writes no entry', async ({ archive }) => {
        await archive(admin)
        expect((await project(P_DROP)).archivedAt).not.toBeNull()
        expect(await edits(P_DROP)).toEqual([])
      })

      it.each(DROP_DOORS)(
        '$door cancels what is pending for the drop itself',
        async ({ archive }) => {
          await proposePersonal(OTHER_ID)
          await propose(P_OTHER)
          // No write path leads here; the archive must not depend on the role.
          await db
            .update(approvals)
            .set({ subjectId: DROP_ID, approverUserId: DROP_ID })
            .where(eq(approvals.subjectId, OTHER_ID))
          await setUser(DROP_ID, { pendingSeniorSharePercent: PROPOSED })
          await setProject(P_OTHER, { seniorId: DROP_ID })

          await archive(admin)

          expect(await statuses(DROP_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual(['CANCELLED'])
          expect((await person(DROP_ID)).pendingSeniorSharePercent).toBeNull()
          await expectCancelled([P_OTHER])
        },
      )

      it.each(DROP_DOORS.slice(0, 2))(
        '$door of a drop without a team: the live projects and their proposals stay',
        async ({ archive }) => {
          await db.delete(teamMembers).where(eq(teamMembers.userId, DROP_ID))
          await propose(P_DROP)
          await setProject(P_OTHER, { seniorId: DROP_ID, pendingSeniorSharePercentOverride: 1 })
          await db.insert(approvals).values({
            subjectType: PROJECT_SENIOR_SHARE_SUBJECT_TYPE,
            subjectId: P_OTHER,
            approverUserId: DROP_ID,
            proposedByUserId: ADMIN_ID,
          })

          await archive(admin)

          expect((await project(P_DROP)).archivedAt).toBeNull()
          await expectPending(P_DROP)
          expect(await statuses(P_OTHER)).toEqual(['CANCELLED'])
        },
      )
    })

    it('no cancellation touches a share, the finance settings or a transaction', async () => {
      await db
        .insert(projectFinanceSettings)
        .values(
          [P1, P_DROP].map((projectId) => ({ projectId, seniorSharePercentOverride: ACTIVE })),
        )
      await db.insert(transactions).values(
        [P1, P_DROP].map((projectId) =>
          withPeriodMonth({
            type: 'EXPENSE' as const,
            status: 'PAID' as const,
            amount: '100',
            currency: 'USDT' as const,
            projectId,
            createdBy: ADMIN_ID,
            txDate: new Date('2026-05-05'),
          }),
        ),
      )
      const money = async () => ({
        settings: await db
          .select()
          .from(projectFinanceSettings)
          .where(inArray(projectFinanceSettings.projectId, PROJECT_IDS))
          .orderBy(asc(projectFinanceSettings.projectId)),
        ledger: await db
          .select()
          .from(transactions)
          .where(inArray(transactions.projectId, PROJECT_IDS))
          .orderBy(asc(transactions.id)),
        overrides: await db
          .select({ id: projects.id, share: projects.seniorSharePercentOverride })
          .from(projects)
          .where(inArray(projects.id, PROJECT_IDS))
          .orderBy(asc(projects.id)),
        personal: await db
          .select({ id: users.id, share: users.seniorSharePercent })
          .from(users)
          .where(inArray(users.id, USER_IDS))
          .orderBy(asc(users.id)),
      })
      for (const projectId of [P1, P2, P_DROP]) await propose(projectId)
      await proposePersonal()
      const before = await money()

      await svc.archive.archive(P1, admin)
      await svc.usersService.archiveDrop(DROP_ID, admin)
      await svc.usersService.changeRole(SENIOR_ID, 'JUNIOR', ADMIN_ID, admin)
      await svc.usersService.archive(SENIOR_ID, ADMIN_ID, admin)

      expect(before.ledger).toHaveLength(2)
      expect(await money()).toEqual(before)
      await expectCancelled([P1, P2, P_DROP])
    })

    // ---------------------------------------------------------------------------------------------
    // Who may be asked
    // ---------------------------------------------------------------------------------------------

    describe('a new proposal is refused', () => {
      it.each([
        { why: 'the project is archived', on: P_OLD, code: 'PROJECT_ALREADY_ARCHIVED' },
        {
          why: 'the approver is archived',
          on: P1,
          patch: { archivedAt: new Date() },
          code: 'ENTITLEMENT_TARGET_ARCHIVED',
        },
        {
          why: 'the approver is no senior any more',
          on: P1,
          patch: { role: 'JUNIOR' as const },
          code: 'USER_NOT_SENIOR_OR_ADMIN',
        },
      ])('$why', async ({ on, patch, code }) => {
        if (patch) await setUser(SENIOR_ID, patch)
        expect(await captureRejection(() => propose(on))).toMatchObject({
          status: 400,
          response: { code },
        })
        await expectUntouched(on)
      })

      it('an ADMIN edits an archived project: the share is refused through the edit too', async () => {
        const edit = () =>
          svc.projectsService.update(P_OLD, { seniorSharePercentOverride: PROPOSED }, admin)
        expect(await captureRejection(edit)).toMatchObject({
          response: { code: 'PROJECT_ALREADY_ARCHIVED' },
        })
        await expectUntouched(P_OLD)
      })

      it('not for an ADMIN senior', async () => {
        await propose(P_ADMIN)
        await expectPending(P_ADMIN)
      })
    })

    // Opened before the proposal ended with its ground, so it is still there to answer.
    describe('an open proposal is not approved', () => {
      it.each([
        { why: 'the project is archived', on: P_OLD, code: 'PROJECT_ALREADY_ARCHIVED' },
        {
          why: 'the approver is archived',
          on: P1,
          patch: { archivedAt: new Date() },
          code: 'ENTITLEMENT_TARGET_ARCHIVED',
        },
        {
          why: 'the approver is no senior any more',
          on: P1,
          patch: { role: 'JUNIOR' as const },
          code: 'USER_NOT_SENIOR_OR_ADMIN',
        },
      ])('$why: refused, nothing moves', async ({ on, patch, code }) => {
        await db
          .insert(projectFinanceSettings)
          .values({ projectId: on, seniorSharePercentOverride: ACTIVE })
        if (on === P_OLD) await stickOnArchived(on)
        else await propose(on)
        if (patch) await setUser(SENIOR_ID, patch)
        const settings = () =>
          db.select().from(projectFinanceSettings).where(eq(projectFinanceSettings.projectId, on))
        const before = { project: await project(on), settings: await settings() }

        // The session still says SENIOR.
        expect(await captureRejection(() => approve(on))).toMatchObject({
          status: 400,
          response: { code },
        })

        await expectPending(on)
        expect({ project: await project(on), settings: await settings() }).toEqual(before)
        expect(before.settings).toHaveLength(1)
      })

      it('not for an ADMIN senior', async () => {
        await propose(P_ADMIN)
        await approve(P_ADMIN, session(ADMIN_SENIOR_ID, 'ADMIN'))
        expect(await statuses(P_ADMIN)).toEqual(['APPROVED live'])
        expect((await project(P_ADMIN)).seniorSharePercentOverride).toBe(PROPOSED)
      })
    })

    // ---------------------------------------------------------------------------------------------
    // Races: `first` queues for the held row before `second`; both have started by then.
    // ---------------------------------------------------------------------------------------------

    describe('races', () => {
      const settle = (p: Promise<unknown>) =>
        p.then(
          () => 'ok',
          (e: { response?: { code?: string }; code?: string }) =>
            e.response?.code ?? e.code ?? String(e),
        )
      async function race(
        held: { table: 'users' | 'projects' | 'approvals' | 'teams'; id: string },
        first: () => Promise<unknown>,
        second: () => Promise<unknown>,
      ): Promise<string[]> {
        const { untilQueued, whileHolding } = lockRace(raw, APP_NAME)
        const key = held.table === 'approvals' ? 'subject_id' : 'id'
        let started: Promise<string>[] = []
        await whileHolding(
          `SELECT id FROM ${held.table} WHERE ${key} = $1 FOR UPDATE`,
          [held.id],
          async (release) => {
            const a = settle(first())
            await untilQueued(1)
            const b = settle(second())
            await untilQueued(2)
            started = [a, b]
            await release()
          },
        )
        return Promise.all(started)
      }
      /** `first` queues for the held row; `meanwhile` commits before it goes on. */
      async function overtake(
        heldId: string,
        first: () => Promise<unknown>,
        meanwhile: () => Promise<unknown>,
        table: 'projects' | 'team_members' = 'projects',
      ): Promise<string> {
        const { untilQueued, whileHolding } = lockRace(raw, APP_NAME)
        let started: Promise<string> | undefined
        await whileHolding(
          `SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`,
          [heldId],
          async (release) => {
            started = settle(first())
            await untilQueued(1)
            await meanwhile()
            await release()
          },
        )
        return started!
      }
      const onSenior = { table: 'users' as const, id: SENIOR_ID }
      const expectApproved = async (projectId: string) => {
        expect(await statuses(projectId)).toEqual(['APPROVED live'])
        expect(await project(projectId)).toMatchObject({
          pendingSeniorSharePercentOverride: null,
          seniorSharePercentOverride: PROPOSED,
        })
        // The approval's own entry only: nothing was cancelled.
        expect(await edits(projectId)).toHaveLength(1)
      }

      describe.each(ROLE_ROUTES)('role change, $via', ({ setRole }) => {
        const demote = () => setRole('JUNIOR')

        it('role change before propose: refused', async () => {
          expect(await race(onSenior, demote, () => propose(P1))).toEqual([
            'ok',
            'USER_NOT_SENIOR_OR_ADMIN',
          ])
          await expectUntouched(P1)
        })

        it('propose before role change: opened, then cancelled', async () => {
          expect(await race(onSenior, () => propose(P1), demote)).toEqual(['ok', 'ok'])
          await expectCancelled([P1])
        })

        it('role change before approve: cancelled, the approve finds nothing', async () => {
          await propose(P1)
          expect(await race(onSenior, demote, () => approve())).toEqual([
            'ok',
            'APPROVAL_NOT_FOUND_OR_CLOSED',
          ])
          await expectCancelled([P1])
        })

        it('approve before role change: applied, nothing left to cancel', async () => {
          await propose(P1)
          expect(await race(onSenior, () => approve(), demote)).toEqual(['ok', 'ok'])
          await expectApproved(P1)
          expect((await person(SENIOR_ID)).role).toBe('JUNIOR')
        })
      })

      describe('project archive', () => {
        const archive = () => svc.archive.archive(P1, admin)
        const onProject = { table: 'projects' as const, id: P1 }

        it('archive before propose: refused', async () => {
          expect(await race(onProject, archive, () => propose(P1))).toEqual([
            'ok',
            'PROJECT_ALREADY_ARCHIVED',
          ])
          await expectUntouched(P1)
        })

        it('propose before archive: the archive starts again and cancels it', async () => {
          expect(await race(onProject, () => propose(P1), archive)).toEqual(['ok', 'ok'])
          await expectCancelled([P1])
          expect((await project(P1)).archivedAt).not.toBeNull()
        })
      })

      // Both need the open approval row: whoever gets it second reads what the first one decided.
      describe.each([
        {
          what: 'project archive',
          id: P1,
          as: senior,
          archive: () => svc.archive.archive(P1, admin),
        },
        {
          what: 'person archive',
          id: P1,
          as: senior,
          archive: () => svc.usersService.archive(SENIOR_ID, ADMIN_ID, admin),
        },
        {
          what: 'drop-team archive',
          id: P_DROP,
          as: session(OTHER_ID, 'SENIOR'),
          archive: () => svc.teamsService.archive(DROP_TEAM_ID, admin),
        },
      ])('$what against a decision', ({ id: projectId, as, archive }) => {
        const onApproval = { table: 'approvals' as const, id: projectId }
        const expectRejected = async () => {
          expect(await statuses(projectId)).toEqual(['REJECTED live'])
          expect(await project(projectId)).toMatchObject({
            pendingSeniorSharePercentOverride: null,
            seniorSharePercentOverride: ACTIVE,
          })
          expect(await edits(projectId)).toEqual([])
        }

        describe.each([
          {
            name: 'approve',
            decide: () => approve(projectId, as),
            expectDecided: () => expectApproved(projectId),
          },
          {
            name: 'reject',
            decide: () => svc.share.rejectSeniorShareChange(projectId, 'Too low', as),
            expectDecided: expectRejected,
          },
          {
            name: 'manual cancel',
            decide: () => svc.share.cancelSeniorShareChange(projectId, admin),
            expectDecided: () => expectCancelled([projectId]),
          },
        ])('$name', ({ decide, expectDecided }) => {
          it('archive first: cancelled once, the decision finds nothing', async () => {
            await propose(projectId)
            expect(await race(onApproval, archive, decide)).toEqual([
              'ok',
              'APPROVAL_NOT_FOUND_OR_CLOSED',
            ])
            await expectCancelled([projectId])
            expect((await project(projectId)).archivedAt).not.toBeNull()
          })

          it('decision first: it stands, nothing left to cancel', async () => {
            await propose(projectId)
            expect(await race(onApproval, decide, archive)).toEqual(['ok', 'ok'])
            await expectDecided()
            expect((await project(projectId)).archivedAt).not.toBeNull()
          })
        })
      })

      // An ADMIN senior: the archive leaves their projects live, so only the person's row can refuse.
      describe('person archive', () => {
        const onPerson = { table: 'users' as const, id: ADMIN_SENIOR_ID }
        const archive = () =>
          svc.usersService.archive(ADMIN_SENIOR_ID, null, session(ADMIN_SENIOR_ID, 'ADMIN'))

        it('archive before propose: refused', async () => {
          expect(await race(onPerson, archive, () => propose(P_ADMIN))).toEqual([
            'ok',
            'ENTITLEMENT_TARGET_ARCHIVED',
          ])
          await expectUntouched(P_ADMIN)
        })

        it('propose before archive: opened, then cancelled', async () => {
          expect(await race(onPerson, () => propose(P_ADMIN), archive)).toEqual(['ok', 'ok'])
          expect(await statuses(P_ADMIN)).toEqual(['CANCELLED'])
          expect((await project(P_ADMIN)).pendingSeniorSharePercentOverride).toBeNull()
        })

        describe('the personal proposal of a SENIOR', () => {
          const fire = () => svc.usersService.archive(SENIOR_ID, ADMIN_ID, admin)

          it('archive before propose: refused', async () => {
            expect(await race(onSenior, fire, () => proposePersonal())).toEqual([
              'ok',
              'ENTITLEMENT_TARGET_ARCHIVED',
            ])
            expect(await statuses(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual([])
            expect((await person(SENIOR_ID)).pendingSeniorSharePercent).toBeNull()
          })

          it('propose before archive: opened, then cancelled', async () => {
            expect(await race(onSenior, () => proposePersonal(), fire)).toEqual(['ok', 'ok'])
            expect(await statuses(SENIOR_ID, SENIOR_SHARE_SUBJECT_TYPE)).toEqual(['CANCELLED'])
            expect(await person(SENIOR_ID)).toMatchObject({
              archivedAt: expect.any(Date),
              pendingSeniorSharePercent: null,
              seniorSharePercent: ACTIVE,
            })
          })
        })
      })

      // The proposal is for the senior, whom the drop archive does not lock: only the project row and
      // the second reading of the proposals stand between the two.
      describe('drop-team archive', () => {
        const onDropProject = { table: 'projects' as const, id: P_DROP }
        const archive = () => svc.teamsService.archive(DROP_TEAM_ID, admin)

        it('archive before propose: refused', async () => {
          expect(await race(onDropProject, archive, () => propose(P_DROP))).toEqual([
            'ok',
            'PROJECT_ALREADY_ARCHIVED',
          ])
          await expectUntouched(P_DROP)
        })

        it('propose before archive: the archive starts again and cancels it', async () => {
          expect(await race(onDropProject, () => propose(P_DROP), archive)).toEqual(['ok', 'ok'])
          await expectCancelled([P_DROP])
        })

        // What it archives is what it cancelled: the projects of the drop can change while it waits.
        it.each(DROP_DOORS)(
          '$door, a project restored meanwhile: archived and its new proposal cancelled',
          async ({ archive: fire }) => {
            await setProject(P_OLD, { dropId: DROP_ID })

            const result = await overtake(
              P_DROP,
              () => fire(admin),
              async () => {
                await svc.archive.unarchive(P_OLD, admin)
                await propose(P_OLD)
              },
            )

            expect(result).toBe('ok')
            expect((await project(P_OLD)).archivedAt).not.toBeNull()
            await expectCancelled([P_OLD])
          },
        )

        it.each(DROP_DOORS)(
          '$door, a project that left the drop meanwhile: it stays live and keeps its proposal',
          async ({ archive: fire }) => {
            await propose(P_DROP)
            await propose(P_DROP2)

            const result = await overtake(
              P_DROP,
              () => fire(admin),
              () => setProject(P_DROP2, { dropId: null }),
            )

            expect(result).toBe('ok')
            await expectCancelled([P_DROP])
            expect((await project(P_DROP2)).archivedAt).toBeNull()
            await expectPending(P_DROP2)
          },
        )
      })

      describe('drop archive by a MANAGER: the scope is checked again on the locked rows', () => {
        const manager = session(MANAGER_ID, 'MANAGER')
        const mine = { managerId: MANAGER_ID }

        beforeEach(async () => {
          await db
            .update(teams)
            .set(mine)
            .where(inArray(teams.id, [TEAM_ID, DROP_TEAM_ID]))
          await db.update(projects).set(mine).where(eq(projects.dropId, DROP_ID))
          // A regular team of the same manager: archiving the person ends this membership.
          await db.insert(teamMembers).values({ teamId: TEAM_ID, userId: DROP_ID })
          await propose(P_DROP)
        })

        const expectNothingWritten = async () => {
          expect((await person(DROP_ID)).archivedAt).toBeNull()
          expect((await project(P_DROP)).archivedAt).toBeNull()
          expect((await project(P_DROP2)).archivedAt).toBeNull()
          await expectPending(P_DROP)
          const liveTeams = await db
            .select({ id: teams.id })
            .from(teams)
            .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
            .where(
              and(
                eq(teamMembers.userId, DROP_ID),
                isNull(teamMembers.leftAt),
                isNull(teams.archivedAt),
              ),
            )
            .orderBy(asc(teams.id))
          expect(liveTeams).toEqual([{ id: TEAM_ID }, { id: DROP_TEAM_ID }])
          expect(
            await db.select().from(userAuditLog).where(eq(userAuditLog.targetId, DROP_ID)),
          ).toEqual([])
          expect(
            await db
              .select()
              .from(teamAuditLog)
              .where(inArray(teamAuditLog.targetId, [TEAM_ID, DROP_TEAM_ID])),
          ).toEqual([])
        }

        it.each(DROP_DOORS)(
          '$door, a project given to another manager meanwhile: refused, nothing written',
          async ({ archive: fire }) => {
            const result = await overtake(
              P_DROP,
              () => fire(manager),
              () => svc.projectsService.update(P_DROP2, { managerId: OTHER_MANAGER_ID }, admin),
            )

            expect(result).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
            expect((await project(P_DROP2)).managerId).toBe(OTHER_MANAGER_ID)
            await expectNothingWritten()
          },
        )

        // Held on the regular membership: closed after the first check, before the projects are read.
        it.each(DROP_DOORS.slice(0, 2))(
          '$door, a project of another manager restored meanwhile: refused, nothing written',
          async ({ archive: fire }) => {
            await setProject(P_OLD, { dropId: DROP_ID, managerId: OTHER_MANAGER_ID })
            const [membership] = await db
              .select({ id: teamMembers.id })
              .from(teamMembers)
              .where(and(eq(teamMembers.teamId, TEAM_ID), eq(teamMembers.userId, DROP_ID)))

            const result = await overtake(
              membership!.id,
              () => fire(manager),
              () => svc.archive.unarchive(P_OLD, admin),
              'team_members',
            )

            expect(result).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
            expect((await project(P_OLD)).archivedAt).toBeNull()
            await expectNothingWritten()
          },
        )

        it.each(DROP_DOORS)('$door, the scope unchanged: archived', async ({ archive: fire }) => {
          await fire(manager)

          expect((await person(DROP_ID)).archivedAt).not.toBeNull()
          expect((await project(P_DROP2)).archivedAt).not.toBeNull()
          await expectCancelled([P_DROP], MANAGER_ID)
        })
      })

      describe('an HR or a DROP archived by a MANAGER: the scope holds on the locked teams they leave', () => {
        const manager = session(MANAGER_ID, 'MANAGER')
        const mine = { managerId: MANAGER_ID }
        const regular = [TEAM_ID, TEAM_2_ID]
        const give = (teamId = TEAM_ID) =>
          svc.teamsService.update(teamId, 'SPC given team', undefined, admin, {
            managerId: OTHER_MANAGER_ID,
          })
        const LEAVERS = [
          {
            who: 'an HR',
            userId: HR_ID,
            dropTeam: false,
            fire: (as: SessionUser) => svc.usersService.archive(HR_ID, as.id, as),
          },
          ...DROP_DOORS.slice(0, 2).flatMap(({ door, archive: fire }) =>
            [true, false].map((dropTeam) => ({
              who: `a DROP ${dropTeam ? 'with' : 'without'} a drop team, ${door}`,
              userId: DROP_ID,
              dropTeam,
              fire,
            })),
          ),
        ]
        type Leaver = (typeof LEAVERS)[number]

        const arrange = async ({ userId, dropTeam }: Leaver) => {
          await db.insert(teams).values({ id: TEAM_2_ID, name: 'SPC second team', type: 'SENIOR' })
          await db.update(teams).set(mine).where(inArray(teams.id, TEAM_IDS))
          await db.update(projects).set(mine).where(eq(projects.dropId, DROP_ID))
          await db.insert(teamMembers).values(regular.map((teamId) => ({ teamId, userId })))
          if (!dropTeam) await db.delete(teamMembers).where(eq(teamMembers.teamId, DROP_TEAM_ID))
        }
        const openTeams = async (userId: string) =>
          (
            await db
              .select({ teamId: teamMembers.teamId })
              .from(teamMembers)
              .where(and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt)))
              .orderBy(asc(teamMembers.teamId))
          ).map((row) => row.teamId)
        const removals = (userId: string) =>
          db
            .select({ targetId: teamAuditLog.targetId, actorId: teamAuditLog.actorId })
            .from(teamAuditLog)
            .where(
              and(
                eq(teamAuditLog.action, 'team_member_removed'),
                sql`${teamAuditLog.changes}->'userId'->>'before' = ${userId}`,
              ),
            )
            .orderBy(asc(teamAuditLog.targetId))
        const expectNothingWritten = async ({ userId, dropTeam }: Leaver) => {
          expect((await person(userId)).archivedAt).toBeNull()
          expect(await openTeams(userId)).toEqual(dropTeam ? TEAM_IDS : regular)
          expect(await removals(userId)).toEqual([])
          expect((await project(P_DROP)).archivedAt).toBeNull()
          expect(
            await db.select().from(userAuditLog).where(eq(userAuditLog.targetId, userId)),
          ).toEqual([])
        }
        const expectArchived = async ({ userId, dropTeam }: Leaver, actorId: string) => {
          expect((await person(userId)).archivedAt).not.toBeNull()
          expect(await openTeams(userId)).toEqual(dropTeam ? [DROP_TEAM_ID] : [])
          expect(await removals(userId)).toEqual(regular.map((targetId) => ({ targetId, actorId })))
          expect((await project(P_DROP)).archivedAt === null).toBe(!dropTeam)
          expect(
            await db
              .select({ action: userAuditLog.action, actorId: userAuditLog.actorId })
              .from(userAuditLog)
              .where(eq(userAuditLog.targetId, userId)),
          ).toEqual([{ action: 'user_archived', actorId }])
        }

        it.each(LEAVERS)(
          '$who, a team given to another manager first: refused, nothing written',
          async (leaver) => {
            await arrange(leaver)

            const result = await race({ table: 'teams', id: TEAM_ID }, give, () =>
              leaver.fire(manager),
            )

            expect(result).toEqual(['ok', 'MANAGER_ARCHIVE_OUT_OF_SCOPE'])
            await expectNothingWritten(leaver)
          },
        )

        it.each(LEAVERS)(
          '$who, a team archived first: refused, nothing written',
          async (leaver) => {
            await arrange(leaver)

            const result = await race(
              { table: 'teams', id: TEAM_ID },
              () => svc.teamsService.archive(TEAM_ID, admin),
              () => leaver.fire(manager),
            )

            expect(result).toEqual(['ok', 'MANAGER_ARCHIVE_OUT_OF_SCOPE'])
            await expectNothingWritten(leaver)
          },
        )

        // Held on the second team: the archive already has the first one, so the change queues for it.
        it.each(LEAVERS)(
          '$who, the archive holds the team: another manager waits for it',
          async (leaver) => {
            await arrange(leaver)

            const result = await race(
              { table: 'teams', id: TEAM_2_ID },
              () => leaver.fire(manager),
              give,
            )

            expect(result).toEqual(['ok', 'ok'])
            await expectArchived(leaver, MANAGER_ID)
          },
        )

        it.each(LEAVERS)('$who, the scope unchanged: archived', async (leaver) => {
          await arrange(leaver)
          await leaver.fire(manager)
          await expectArchived(leaver, MANAGER_ID)
        })

        it.each(LEAVERS)('$who, by an ADMIN: archived whoever manages the team', async (leaver) => {
          await arrange(leaver)

          const result = await race({ table: 'teams', id: TEAM_ID }, give, () => leaver.fire(admin))

          expect(result).toEqual(['ok', 'ok'])
          await expectArchived(leaver, ADMIN_ID)
        })

        describe('an HR on a drop team too: the archive closes that membership as well', () => {
          const hr = { ...LEAVERS[0]!, dropTeam: true }

          beforeEach(async () => {
            await arrange(hr)
            await db.insert(teamMembers).values({ teamId: DROP_TEAM_ID, userId: HR_ID })
          })

          it.each([
            { change: 'given to another manager', fire: () => give(DROP_TEAM_ID) },
            { change: 'archived', fire: () => svc.teamsService.archive(DROP_TEAM_ID, admin) },
          ])('$change first: refused, nothing written', async ({ fire }) => {
            const result = await race({ table: 'teams', id: DROP_TEAM_ID }, fire, () =>
              hr.fire(manager),
            )

            expect(result).toEqual(['ok', 'MANAGER_ARCHIVE_OUT_OF_SCOPE'])
            expect((await person(HR_ID)).archivedAt).toBeNull()
            expect(await openTeams(HR_ID)).toEqual(TEAM_IDS)
            expect(await removals(HR_ID)).toEqual([])
          })

          it('the archive holds it: another manager waits for it', async () => {
            const result = await race(
              { table: 'teams', id: TEAM_2_ID },
              () => hr.fire(manager),
              () => give(DROP_TEAM_ID),
            )

            expect(result).toEqual(['ok', 'ok'])
            expect((await person(HR_ID)).archivedAt).not.toBeNull()
            expect(await openTeams(HR_ID)).toEqual([])
          })
        })

        // The drop's archive takes team, then proposal; the senior's takes proposal, then team.
        it('a DROP and the senior of his project archived together: a retry, never an error', async () => {
          const drop = LEAVERS[1]!
          await arrange(drop)
          await setProject(P_DROP, { seniorId: SENIOR_ID })
          await propose(P_DROP)

          const [dropResult, seniorResult] = await race(
            { table: 'teams', id: TEAM_2_ID },
            () => drop.fire(manager),
            () => svc.usersService.archive(SENIOR_ID, ADMIN_ID, admin),
          )

          expect(seniorResult).toBe('ok')
          // Whichever is the victim starts again; a drop who lost then finds the team archived.
          expect(['ok', 'MANAGER_ARCHIVE_OUT_OF_SCOPE']).toContain(dropResult)
          expect((await person(DROP_ID)).archivedAt !== null).toBe(dropResult === 'ok')
        })
      })

      describe('DELETE /users/:id by a MANAGER: the scope is checked again on the locked rows', () => {
        const manager = session(MANAGER_ID, 'MANAGER')
        const mine = { managerId: MANAGER_ID }
        const give = (projectId: string) =>
          svc.projectsService.update(projectId, { managerId: OTHER_MANAGER_ID }, admin)

        beforeEach(async () => {
          await db.update(teams).set(mine).where(eq(teams.id, TEAM_ID))
          await db
            .update(projects)
            .set(mine)
            .where(inArray(projects.id, [P1, P2]))
        })

        describe('a SENIOR', () => {
          const fire = (as: SessionUser) => svc.usersService.archive(SENIOR_ID, as.id, as)
          const team = async () =>
            (await db.query.teams.findFirst({ where: eq(teams.id, TEAM_ID) }))!
          const expectNothingWritten = async () => {
            expect((await person(SENIOR_ID)).archivedAt).toBeNull()
            expect((await team()).archivedAt).toBeNull()
            expect((await project(P1)).archivedAt).toBeNull()
            expect((await project(P2)).archivedAt).toBeNull()
            expect(
              await db.select().from(userAuditLog).where(eq(userAuditLog.targetId, SENIOR_ID)),
            ).toEqual([])
            expect(
              await db
                .select()
                .from(teamAuditLog)
                .where(
                  and(eq(teamAuditLog.targetId, TEAM_ID), eq(teamAuditLog.action, 'team_archived')),
                ),
            ).toEqual([])
          }
          const expectAllArchived = async () => {
            expect((await person(SENIOR_ID)).archivedAt).not.toBeNull()
            expect((await team()).archivedAt).not.toBeNull()
            expect((await project(P1)).archivedAt).not.toBeNull()
            expect((await project(P2)).archivedAt).not.toBeNull()
          }

          it('a project given to another manager meanwhile: refused, nothing written', async () => {
            await propose(P1)

            const result = await overtake(
              P1,
              () => fire(manager),
              () => give(P2),
            )

            expect(result).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
            expect((await project(P2)).managerId).toBe(OTHER_MANAGER_ID)
            await expectNothingWritten()
            await expectPending(P1)
          })

          // A direct write: the restore route waits for the senior's row, which the archive holds.
          it('a project of another manager live again meanwhile: refused, nothing written', async () => {
            await propose(P1)
            await setProject(P_OLD, { managerId: OTHER_MANAGER_ID })

            const result = await overtake(
              P1,
              () => fire(manager),
              () => setProject(P_OLD, { archivedAt: null }),
            )

            expect(result).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
            expect((await project(P_OLD)).archivedAt).toBeNull()
            await expectNothingWritten()
            await expectPending(P1)
          })

          it('without projects, the team given to another manager meanwhile: refused, nothing written', async () => {
            await db
              .update(projects)
              .set({ seniorId: OTHER_ID })
              .where(inArray(projects.id, [P1, P2]))

            const result = await race(
              { table: 'teams', id: TEAM_ID },
              () =>
                svc.teamsService.update(TEAM_ID, 'SPC senior team', undefined, admin, {
                  managerId: OTHER_MANAGER_ID,
                }),
              () => fire(manager),
            )

            expect(result).toEqual(['ok', 'MANAGER_ARCHIVE_OUT_OF_SCOPE'])
            expect((await team()).managerId).toBe(OTHER_MANAGER_ID)
            await expectNothingWritten()
          })

          it('a project archived meanwhile: the archive starts again and takes the rest', async () => {
            await propose(P1)

            const result = await overtake(
              P1,
              () => fire(manager),
              () => svc.archive.archive(P2, admin),
            )

            expect(result).toBe('ok')
            await expectAllArchived()
            const archivedBy = await db
              .select({ actorId: projectAuditLog.actorId })
              .from(projectAuditLog)
              .where(
                and(
                  eq(projectAuditLog.targetId, P2),
                  eq(projectAuditLog.action, 'project_archived'),
                ),
              )
            expect(archivedBy).toEqual([{ actorId: ADMIN_ID }])
            await expectCancelled([P1], MANAGER_ID)
          })

          it('the scope unchanged: archived', async () => {
            await propose(P1)
            await fire(manager)
            await expectAllArchived()
            await expectCancelled([P1], MANAGER_ID)
          })

          it('an ADMIN archives him whoever manages his projects', async () => {
            await propose(P1)

            const result = await overtake(
              P1,
              () => fire(admin),
              () => give(P2),
            )

            expect(result).toBe('ok')
            await expectAllArchived()
          })
        })

        describe('a JUNIOR', () => {
          const fire = () => svc.usersService.archive(JUNIOR_ID, MANAGER_ID, manager)
          const memberships = () =>
            db
              .select({ leftAt: projectMembers.leftAt })
              .from(projectMembers)
              .where(eq(projectMembers.userId, JUNIOR_ID))

          beforeEach(async () => {
            await db.insert(projectMembers).values({ projectId: P1, userId: JUNIOR_ID })
          })

          it('his project given to another manager meanwhile: refused, nothing written', async () => {
            expect(await race({ table: 'projects', id: P1 }, () => give(P1), fire)).toEqual([
              'ok',
              'MANAGER_ARCHIVE_OUT_OF_SCOPE',
            ])
            expect((await person(JUNIOR_ID)).archivedAt).toBeNull()
            expect(await memberships()).toEqual([{ leftAt: null }])
          })

          it('the scope unchanged: archived', async () => {
            await fire()
            expect((await person(JUNIOR_ID)).archivedAt).not.toBeNull()
            expect(await memberships()).toEqual([{ leftAt: expect.any(Date) }])
          })
        })
      })
    })
  },
)
