/**
 * Manager-role plan PR 3, design §5: `getManagerScope` / `isExclusivelyMine` on a real DB.
 * Two managers and the owner: A has a team (with an HR in it) and projects, B has no team and
 * one project, the owner's project has no manager. A third manager C and an unmanaged team exist only
 * for `resolveTeamManagerId` (CR-M-1, PR #1551 round 1).
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DatabaseService } from '../database/database.service'
import { projectMembers, projects, teamMembers, teams, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  exclusivelyMineIds,
  getManagerScope,
  isExclusivelyMine,
  resolveTeamManagerId,
} from './manager-scope'

const ns = (n: number) => `d1e2f3a4-b5c6-4d7e-8f00-${String(n).padStart(12, '0')}`

const ADMIN = ns(1)
const MGR_A = ns(2)
const MGR_B = ns(3)
const SENIOR_A = ns(4) // in team A, senior of project A1 only
const SENIOR_SHARED = ns(5) // in team A, senior of B's project
const JUNIOR_A = ns(6) // active member of A1
const JUNIOR_LEFT = ns(7) // left A1
const JUNIOR_OWNER = ns(8) // member of A1 and of the owner's project
const DROP_A = ns(9) // drop of A1
const HR_A = ns(10) // HR in team A
const NEW_BY_A = ns(11) // no ties, created by A
const NEW_BY_B = ns(12) // no ties, created by B
const NEW_NONE = ns(13) // no ties, no creator
const ARCH_TEAM_MEMBER = ns(14) // only in A's archived team
const SENIOR_ARCH_PROJECT = ns(15) // senior of A's archived project only
const SENIOR_OWNER = ns(16) // senior of the owner's project
const SENIOR_B = ns(17) // senior of nothing; drop-free control
const JUNIOR_LEFT_TEAM = ns(18) // left team A, no other tie
const JUNIOR_ARCH_PROJECT = ns(19) // active member of A's archived project only
const MGR_C = ns(20) // manages team C only
const SENIOR_C = ns(21) // in team C
const SENIOR_UNMANAGED = ns(22) // in the unmanaged team only

const TEAM_A = ns(30)
const TEAM_A_ARCHIVED = ns(31)
const TEAM_C = ns(32)
const TEAM_UNMANAGED = ns(33)

const PROJ_A1 = ns(40)
const PROJ_A_ARCHIVED = ns(41)
const PROJ_B1 = ns(42)
const PROJ_OWNER = ns(43)

const allUserIds = [
  ADMIN,
  MGR_A,
  MGR_B,
  SENIOR_A,
  SENIOR_SHARED,
  JUNIOR_A,
  JUNIOR_LEFT,
  JUNIOR_OWNER,
  DROP_A,
  HR_A,
  NEW_BY_A,
  NEW_BY_B,
  NEW_NONE,
  ARCH_TEAM_MEMBER,
  SENIOR_ARCH_PROJECT,
  SENIOR_OWNER,
  SENIOR_B,
  JUNIOR_LEFT_TEAM,
  JUNIOR_ARCH_PROJECT,
  MGR_C,
  SENIOR_C,
  SENIOR_UNMANAGED,
]
const allTeamIds = [TEAM_A, TEAM_A_ARCHIVED, TEAM_C, TEAM_UNMANAGED]
const allProjectIds = [PROJ_A1, PROJ_A_ARCHIVED, PROJ_B1, PROJ_OWNER]

describe.skipIf(!hasDatabaseUrl())(
  'manager scope — real DB (getManagerScope / isExclusivelyMine)',
  () => {
    let pool: Pool
    let dbSvc: DatabaseService

    beforeAll(async () => {
      pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
      await pool.query('SELECT 1')
      dbSvc = Object.create(DatabaseService.prototype) as DatabaseService
      Object.assign(dbSvc, { pool, db: drizzle(pool, { schema }) })
      const db = dbSvc.db

      type R = 'ADMIN' | 'MANAGER' | 'SENIOR' | 'JUNIOR' | 'HR' | 'DROP'
      const user = (id: string, role: R, createdById: string | null = null) => ({
        id,
        email: `mgr-scope-${id}@test.spec`,
        displayName: `Manager scope ${role}`,
        role,
        googleId: `test-google-${id}`,
        createdById,
      })
      // creators first: createdById is a foreign key
      await db
        .insert(users)
        .values([user(ADMIN, 'ADMIN'), user(MGR_A, 'MANAGER'), user(MGR_B, 'MANAGER')])
      await db
        .insert(users)
        .values([
          user(SENIOR_A, 'SENIOR'),
          user(SENIOR_SHARED, 'SENIOR'),
          user(JUNIOR_A, 'JUNIOR'),
          user(JUNIOR_LEFT, 'JUNIOR'),
          user(JUNIOR_OWNER, 'JUNIOR'),
          user(DROP_A, 'DROP'),
          user(HR_A, 'HR'),
          user(NEW_BY_A, 'JUNIOR', MGR_A),
          user(NEW_BY_B, 'JUNIOR', MGR_B),
          user(NEW_NONE, 'JUNIOR'),
          user(ARCH_TEAM_MEMBER, 'SENIOR', MGR_A),
          user(SENIOR_ARCH_PROJECT, 'SENIOR'),
          user(SENIOR_OWNER, 'SENIOR'),
          user(SENIOR_B, 'SENIOR', MGR_B),
          user(JUNIOR_LEFT_TEAM, 'JUNIOR'),
          user(JUNIOR_ARCH_PROJECT, 'JUNIOR'),
          user(MGR_C, 'MANAGER'),
          user(SENIOR_C, 'SENIOR'),
          user(SENIOR_UNMANAGED, 'SENIOR'),
        ])
      await db.insert(teams).values([
        { id: TEAM_A, name: 'Manager scope — team A', managerId: MGR_A },
        {
          id: TEAM_A_ARCHIVED,
          name: 'Manager scope — archived team A',
          managerId: MGR_A,
          archivedAt: new Date(),
        },
        { id: TEAM_C, name: 'Manager scope — team C', managerId: MGR_C },
        { id: TEAM_UNMANAGED, name: 'Manager scope — unmanaged team', managerId: null },
      ])
      await db.insert(teamMembers).values([
        { teamId: TEAM_A, userId: SENIOR_A },
        { teamId: TEAM_A, userId: SENIOR_SHARED },
        { teamId: TEAM_A, userId: HR_A },
        // a MANAGER's own team row grants nothing; the scope comes from teams.managerId
        { teamId: TEAM_A, userId: MGR_A },
        { teamId: TEAM_A_ARCHIVED, userId: ARCH_TEAM_MEMBER },
        { teamId: TEAM_A, userId: JUNIOR_LEFT_TEAM, leftAt: new Date() },
        { teamId: TEAM_C, userId: SENIOR_C },
        { teamId: TEAM_UNMANAGED, userId: SENIOR_UNMANAGED },
      ])
      const project = (id: string, seniorId: string, managerId: string | null, extra = {}) => ({
        id,
        name: `Manager scope project ${id.slice(-2)}`,
        companyName: 'Spec Co',
        domain: 'AI',
        startDate: new Date('2026-11-01'),
        seniorId,
        rate: 1000,
        managerId,
        ...extra,
      })
      await db
        .insert(projects)
        .values([
          project(PROJ_A1, SENIOR_A, MGR_A, { dropId: DROP_A }),
          project(PROJ_A_ARCHIVED, SENIOR_ARCH_PROJECT, MGR_A, { archivedAt: new Date() }),
          project(PROJ_B1, SENIOR_SHARED, MGR_B),
          project(PROJ_OWNER, SENIOR_OWNER, null),
        ])
      await db.insert(projectMembers).values([
        { projectId: PROJ_A1, userId: JUNIOR_A },
        { projectId: PROJ_A1, userId: JUNIOR_LEFT, leftAt: new Date() },
        { projectId: PROJ_A1, userId: JUNIOR_OWNER },
        { projectId: PROJ_OWNER, userId: JUNIOR_OWNER },
        { projectId: PROJ_A_ARCHIVED, userId: JUNIOR_ARCH_PROJECT },
      ])
    })

    afterAll(async () => {
      const db = dbSvc?.db
      if (db) {
        await db.delete(projectMembers).where(inArray(projectMembers.projectId, allProjectIds))
        await db.delete(projects).where(inArray(projects.id, allProjectIds))
        await db.delete(teamMembers).where(inArray(teamMembers.teamId, allTeamIds))
        await db.delete(teams).where(inArray(teams.id, allTeamIds))
        await db.delete(users).where(inArray(users.id, allUserIds.slice(3)))
        await db.delete(users).where(inArray(users.id, allUserIds.slice(0, 3)))
      }
      await pool?.end()
    })

    describe('getManagerScope', () => {
      it('people = active members of my live teams ∪ senior, drop, active members of my live projects ∪ (owner Q7) the users I created with no live tie', async () => {
        const a = await getManagerScope(dbSvc, MGR_A)
        expect([...a.readableUserIds].sort()).toEqual(
          [
            SENIOR_A,
            SENIOR_SHARED,
            HR_A,
            JUNIOR_A,
            JUNIOR_OWNER,
            DROP_A,
            NEW_BY_A,
            // created by A, his only row is on A's archived team: no live tie (owner Q7)
            ARCH_TEAM_MEMBER,
          ].sort(),
        )
      })

      it('excludes a left project member, a left team member, an archived team, an archived project member, an archived project, the owner and himself', async () => {
        const a = await getManagerScope(dbSvc, MGR_A)
        for (const id of [
          JUNIOR_LEFT,
          JUNIOR_LEFT_TEAM,
          JUNIOR_ARCH_PROJECT,
          SENIOR_ARCH_PROJECT,
          SENIOR_OWNER,
          MGR_A,
          ADMIN,
        ]) {
          expect(a.readableUserIds.has(id)).toBe(false)
        }
      })

      it('a manager with no team sees his projects people and (owner Q7) the users he created with no tie', async () => {
        const b = await getManagerScope(dbSvc, MGR_B)
        expect([...b.readableUserIds].sort()).toEqual([SENIOR_SHARED, NEW_BY_B, SENIOR_B].sort())
      })

      it('a manager with nothing gets an empty set', async () => {
        const none = await getManagerScope(dbSvc, ADMIN)
        expect(none.readableUserIds.size).toBe(0)
      })
    })

    describe('isExclusivelyMine', () => {
      it.each([
        ['senior in my team, senior of my project only', SENIOR_A, true],
        ['junior on my project only', JUNIOR_A, true],
        ['drop of my project only', DROP_A, true],
        ['HR in my team only (team with both an HR and a manager)', HR_A, true],
        ['no ties, created by me', NEW_BY_A, true],
      ])('%s → mine', async (_l, userId, expected) => {
        expect(await isExclusivelyMine(dbSvc, MGR_A, userId)).toBe(expected)
      })

      it.each([
        ['shared: in my team, senior of the other manager project', SENIOR_SHARED],
        ['shared: on my project and on the owner project', JUNIOR_OWNER],
        ['no ties, created by the other manager', NEW_BY_B],
        ['no ties, no creator', NEW_NONE],
        ['an ADMIN', ADMIN],
        ['another MANAGER (even as a member of my team)', MGR_B],
        ['the owner project senior', SENIOR_OWNER],
        ['a left member, no other tie, no creator', JUNIOR_LEFT],
        ['an unknown id', ns(999)],
      ])('%s → not mine', async (_l, userId) => {
        expect(await isExclusivelyMine(dbSvc, MGR_A, userId)).toBe(false)
      })

      it('ties only in an archived team count as none: the creator decides', async () => {
        expect(await isExclusivelyMine(dbSvc, MGR_A, ARCH_TEAM_MEMBER)).toBe(true)
        expect(await isExclusivelyMine(dbSvc, MGR_B, ARCH_TEAM_MEMBER)).toBe(false)
      })

      it('a no-team manager owns the senior he created and has not placed yet', async () => {
        expect(await isExclusivelyMine(dbSvc, MGR_B, SENIOR_B)).toBe(true)
        expect(await isExclusivelyMine(dbSvc, MGR_A, SENIOR_B)).toBe(false)
      })

      it('MANAGER is never his own: himself → false', async () => {
        expect(await isExclusivelyMine(dbSvc, MGR_A, MGR_A)).toBe(false)
      })
    })

    describe('exclusivelyMineIds (CR-M-1: the batched form)', () => {
      it.each([
        ['MGR_A', MGR_A],
        ['MGR_B', MGR_B],
        ['MGR_C', MGR_C],
      ])(
        '%s: the batch answers exactly what isExclusivelyMine answers per user',
        async (_l, mgr) => {
          const asked = [...allUserIds, ns(999)]
          const perUser = new Set<string>()
          for (const id of asked) if (await isExclusivelyMine(dbSvc, mgr, id)) perUser.add(id)
          const batch = await exclusivelyMineIds(dbSvc, mgr, asked)
          expect([...batch].sort()).toEqual([...perUser].sort())
        },
      )

      it('own, shared and foreign seniors in one ask', async () => {
        const batch = await exclusivelyMineIds(dbSvc, MGR_A, [
          SENIOR_A,
          SENIOR_SHARED,
          SENIOR_OWNER,
        ])
        expect([...batch]).toEqual([SENIOR_A])
      })
    })

    describe('resolveTeamManagerId', () => {
      it('the one manager of the live teams the people are active members of', async () => {
        expect(await resolveTeamManagerId(dbSvc.db, [SENIOR_A, null])).toBe(MGR_A)
        expect(await resolveTeamManagerId(dbSvc.db, [SENIOR_A, HR_A])).toBe(MGR_A)
      })

      it('a managed and an unmanaged team: the managed one decides', async () => {
        expect(await resolveTeamManagerId(dbSvc.db, [SENIOR_A, SENIOR_UNMANAGED])).toBe(MGR_A)
      })

      it.each([
        ['an unmanaged team only', [SENIOR_UNMANAGED]],
        ['an archived managed team only', [ARCH_TEAM_MEMBER]],
        ['a member who left the managed team', [JUNIOR_LEFT_TEAM]],
        ['two different managers (ambiguous)', [SENIOR_A, SENIOR_C]],
        ['no team at all', [SENIOR_OWNER]],
        ['no ids', [null, undefined]],
      ])('%s → null', async (_l, ids) => {
        expect(await resolveTeamManagerId(dbSvc.db, ids)).toBeNull()
      })
    })
  },
)
