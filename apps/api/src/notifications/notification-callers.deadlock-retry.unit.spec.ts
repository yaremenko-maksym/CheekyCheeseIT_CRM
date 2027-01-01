/**
 * `emitInTx` lets a deadlock out of the notification's savepoint, so every caller must run its WHOLE
 * transaction again (owner decision 2026-12-19). One case per caller that had no retry before. The
 * callers that had one are covered by their own `*deadlock-retry*` specs, the two health alerts by
 * `job-source-health-streak.spec`, and the real lock cycles by
 * `notification-deadlock-retry.realdb.integration.spec`.
 */
import { describe, expect, it, vi, type Mock } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { EmployeeContractsService } from '../contracts/employee-contracts.service'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
import { InterviewsService } from '../interviews/interviews.service'
import { ProjectMembersService } from '../projects/project-members.service'
import { addTeamMember } from '../teams/team-membership.util'

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const HR = { id: 'hr-1', role: 'HR', displayName: 'H', archivedAt: null }

/** The shape drizzle-orm surfaces: the SQLSTATE lives on `.cause`. */
const deadlock = () =>
  Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED }),
  })

const finds = (row: unknown) => ({ findFirst: async () => row })

type Call = (transaction: Mock) => Promise<unknown>

const addToTeam =
  (existing: unknown): Call =>
  (transaction) =>
    addTeamMember(
      {
        db: {
          query: {
            teams: finds({ id: 'team-1', name: 'Alpha', members: [] }),
            users: finds(HR),
            teamMembers: finds(existing),
          },
          transaction,
        } as never,
        teamAuditLogService: {} as never,
        notifications: {} as never,
      },
      'team-1',
      HR.id,
      ADMIN,
    )

const card = {
  id: 'card-1',
  seniorId: 'senior-1',
  stage: 'HIRED',
  companyName: 'Acme',
  senior: { displayName: 'S' },
  hr: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}

/** What the second attempt of the transaction returns, and the call. */
const CALLERS: [string, unknown, Call][] = [
  ['addTeamMember, a new member', undefined, addToTeam(undefined)],
  ['addTeamMember, a member who left', undefined, addToTeam({ id: 'm-1', leftAt: new Date(0) })],
  [
    'ProjectMembersService.addMember',
    undefined,
    (transaction) =>
      new ProjectMembersService(
        {
          db: {
            query: {
              projects: finds({ id: 'p-1', seniorId: 'senior-1', companyName: 'A', members: [] }),
              users: finds(HR),
              projectMembers: finds(undefined),
            },
            transaction,
          },
        } as never,
        {
          assertHrCanManageProject: async () => undefined,
          assertManagerMayStaff: async () => undefined,
        } as never,
        {} as never,
      ).addMember('p-1', HR.id, ADMIN),
  ],
  [
    'EmployeeContractsService.markReady',
    { id: 'contract-1', status: 'READY_TO_SIGN' },
    (transaction) =>
      new EmployeeContractsService(
        {
          db: {
            query: {
              employeeContracts: finds({ id: 'contract-1', userId: HR.id, status: 'DRAFT' }),
              users: finds(HR),
            },
            transaction,
          },
        } as never,
        {} as never,
        {} as never,
      ).markReady(HR.id, ADMIN),
  ],
  [
    'InterviewsService.move',
    { updated: card, createdProjectId: 'p-1' },
    (transaction) =>
      new InterviewsService(
        {
          db: {
            query: { interviews: finds(card) },
            // The first transaction only reads the caller's role; the move is the next one.
            transaction: vi.fn().mockResolvedValueOnce([]).mockImplementation(transaction),
          },
        } as never,
        {} as never,
        { assertUpdateAccess: async () => undefined } as never,
      ).move('card-1', { stage: 'HIRED', position: 0 }, ADMIN),
  ],
]

describe.each(CALLERS)('%s', (_name, result, call) => {
  it('a deadlock on the first attempt opens a fresh transaction, which commits', async () => {
    const transaction = vi.fn().mockRejectedValueOnce(deadlock()).mockResolvedValueOnce(result)
    await expect(call(transaction)).resolves.not.toThrow()
    expect(transaction).toHaveBeenCalledTimes(2)
  })
})
