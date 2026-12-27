/**
 * Shared double of the `salary-month-gap*.unit.spec.ts` family: a TransactionsService over a fake
 * db that CAPTURES the real query arguments (see the mutation-gate note in
 * `salary-month-gap.unit.spec.ts`), plus the employee fixtures.
 *
 * It does not model the tables behind `resolveJuniorSalaryAttribution`: a spec that runs the accrual
 * mocks that module itself (`vi.mock` is hoisted per spec file).
 */
import type { SessionUser } from '@crm/shared'
import { makeTransactionsService } from './make-transactions-service'
import { salaryMonthInitializations, transactions } from '../../database/schema'

export function user(role: SessionUser['role'], id = `${role.toLowerCase()}-1`): SessionUser {
  return {
    id,
    role,
    displayName: `Test ${role}`,
    email: `${id}@test.com`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
  } as SessionUser // cast: the fixture carries no `locale`
}

type AnyRow = Record<string, unknown>

const LONG_AGO = new Date('2020-01-01T00:00:00Z')

export interface StubData {
  // Already correctly SQL-scoped (active, non-archived HR) — the
  // resolver's OWN archival/role SQL filter is pinned separately in
  // salary-archived-receiver.cron.unit.spec.ts (compiled WHERE inspection); this
  // stub tests the JS layer ON TOP of that (monthlySalary truthiness).
  hrEmployees?: AnyRow[]
  // Already correctly SQL-scoped (isNull(leftAt)) active project memberships.
  activeMembers?: AnyRow[]
  // Every membership of those juniors, ended ones included. Default: joined long before.
  memberships?: { userId: string; joinedAt: Date; leftAt: Date | null }[]
  // Existing non-deleted SALARY rows for the target month (receiverId only —
  // matches the `.select({ receiverId: ... })` projection).
  existingSalaryReceiverIds?: string[]
  admin?: AnyRow | undefined
  // Receiver ids whose durable initialization marker already exists. Marker
  // claim returns no row, so createMonthlySalaries performs no salary insert.
  conflictReceiverIds?: string[]
  // Simulate the defensive edge where INSERT ... RETURNING unexpectedly
  // produces no row after a successful marker claim.
  missingInsertedReceiverIds?: string[]
}

export function makeService(data: StubData = {}): {
  svc: TransactionsService
  insertedValues: Record<string, unknown>[]
  auditValues: Record<string, unknown>[]
  getProjectMembersArgs: () => { where: unknown; with: unknown } | undefined
  getMembershipDatesWhere: () => unknown
  getSelectColumns: () => Record<string, unknown> | undefined
  getExistingRowsWhere: () => unknown
  getMarkerSelectColumns: () => Record<string, unknown> | undefined
  getMarkerRowsWhere: () => unknown
  getMarkerConflictArgs: () => Record<string, unknown> | undefined
  getMarkerReturningProjection: () => Record<string, unknown> | undefined
  getAutomaticFindFirstArgs: () => { where: unknown; columns?: Record<string, unknown> } | undefined
  getTransactionReturningProjection: () => Record<string, unknown> | undefined
  getSelectCallCount: () => number
} {
  const insertedValues: Record<string, unknown>[] = []
  const auditValues: Record<string, unknown>[] = []
  let insertedRowCounter = 0
  const initializedReceiverIds = new Set(data.conflictReceiverIds ?? [])
  const automaticReceiverIds = new Set(data.existingSalaryReceiverIds ?? [])
  const missingInsertedReceiverIds = new Set(data.missingInsertedReceiverIds ?? [])
  let claimedReceiverId: string | undefined
  let markerConflictArgs: Record<string, unknown> | undefined
  let markerReturningProjection: Record<string, unknown> | undefined
  let automaticFindFirstArgs: { where: unknown; columns?: Record<string, unknown> } | undefined
  let transactionReturningProjection: Record<string, unknown> | undefined

  const membershipDates = () =>
    data.memberships ??
    (data.activeMembers ?? []).map((m) => ({
      userId: (m['user'] as { id: string } | null)?.id,
      joinedAt: LONG_AGO,
      leftAt: null,
    }))

  const dbtx = {
    query: {
      transactions: {
        findFirst: (args: { where: unknown; columns?: Record<string, unknown> }) => {
          automaticFindFirstArgs = args
          return Promise.resolve(
            claimedReceiverId && automaticReceiverIds.has(claimedReceiverId)
              ? { id: `existing-${claimedReceiverId}` }
              : undefined,
          )
        },
      },
      users: {
        findMany: async () => (data.hrEmployees ?? []).filter((u) => u.id === claimedReceiverId),
      },
      projectMembers: {
        findMany: async (args: { with?: unknown }) =>
          args.with
            ? (data.activeMembers ?? []).filter(
                (m) => (m['user'] as { id: string } | null)?.id === claimedReceiverId,
              )
            : membershipDates().filter((m) => m.userId === claimedReceiverId),
      },
    },
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        if (table === salaryMonthInitializations) {
          const receiverId = values['receiverId'] as string
          claimedReceiverId = receiverId
          return {
            onConflictDoNothing: (args: Record<string, unknown>) => {
              markerConflictArgs = args
              return {
                returning: async (projection: Record<string, unknown>) => {
                  markerReturningProjection = projection
                  if (initializedReceiverIds.has(receiverId)) return []
                  initializedReceiverIds.add(receiverId)
                  return [{ id: `marker-${receiverId}` }]
                },
              }
            },
          }
        }
        if (table === transactions) {
          insertedValues.push(values)
          const receiverId = values['receiverId'] as string
          automaticReceiverIds.add(receiverId)
          return {
            returning: async (projection: Record<string, unknown> | undefined) => {
              transactionReturningProjection = projection
              if (missingInsertedReceiverIds.has(receiverId)) return []
              const row: Record<string, unknown> = {}
              if (projection && 'id' in projection) row['id'] = `fake-tx-${++insertedRowCounter}`
              return [row]
            },
          }
        }
        throw new Error('unexpected insert table in salary transaction')
      },
    }),
  }

  let projectMembersArgs: { where: unknown; with: unknown } | undefined
  let membershipDatesWhere: unknown
  let selectColumns: Record<string, unknown> | undefined
  let existingRowsWhere: unknown
  let markerSelectColumns: Record<string, unknown> | undefined
  let markerRowsWhere: unknown
  let selectCallCount = 0

  const dbStub = {
    db: {
      query: {
        // `notifyTransactionAdded` re-reads the new row; no row = nobody to notify.
        transactions: { findFirst: async () => undefined },
        users: {
          findMany: () =>
            Promise.resolve((data.hrEmployees ?? []).map((e) => ({ createdAt: LONG_AGO, ...e }))),
          findFirst: () => Promise.resolve(data.admin ?? { id: 'admin-1', role: 'ADMIN' }),
        },
        projectMembers: {
          findMany: (args: { where: unknown; with: unknown }) => {
            if (!args.with) {
              membershipDatesWhere = args.where
              return Promise.resolve(membershipDates())
            }
            projectMembersArgs = args
            return Promise.resolve(data.activeMembers ?? [])
          },
        },
      },
      select: (columns: Record<string, unknown>) => {
        selectCallCount += 1
        return {
          from: (table: unknown) => ({
            where: (whereArg: unknown) => {
              if (table === transactions) {
                selectColumns = columns
                existingRowsWhere = whereArg
                return Promise.resolve(
                  [...automaticReceiverIds].map((receiverId) => ({ receiverId })),
                )
              }
              if (table === salaryMonthInitializations) {
                markerSelectColumns = columns
                markerRowsWhere = whereArg
                return Promise.resolve(
                  [...initializedReceiverIds].map((receiverId) => ({ receiverId })),
                )
              }
              throw new Error('unexpected select table')
            },
          }),
        }
      },
      insert: () => ({
        values: (values: Record<string, unknown>) => {
          auditValues.push(values)
          return Promise.resolve([])
        },
      }),
      transaction: (cb: (tx: typeof dbtx) => Promise<unknown>) => cb(dbtx),
    },
  }
  return {
    svc: makeTransactionsService({ db: dbStub as never }),
    insertedValues,
    auditValues,
    getProjectMembersArgs: () => projectMembersArgs,
    getMembershipDatesWhere: () => membershipDatesWhere,
    getSelectCallCount: () => selectCallCount,
    getSelectColumns: () => selectColumns,
    getExistingRowsWhere: () => existingRowsWhere,
    getMarkerSelectColumns: () => markerSelectColumns,
    getMarkerRowsWhere: () => markerRowsWhere,
    getMarkerConflictArgs: () => markerConflictArgs,
    getMarkerReturningProjection: () => markerReturningProjection,
    getAutomaticFindFirstArgs: () => automaticFindFirstArgs,
    getTransactionReturningProjection: () => transactionReturningProjection,
  }
}

export function hrEmployee(overrides: Partial<AnyRow> = {}): AnyRow {
  return {
    id: 'hr-1',
    email: 'hr-1@test.spec',
    displayName: 'HR One',
    role: 'HR',
    monthlySalary: '1500',
    archivedAt: null,
    ...overrides,
  }
}

export function juniorMember(
  user: AnyRow,
  project: AnyRow = { id: 'proj-1', name: 'Proj One', financeSettings: null },
): AnyRow {
  // SR-H-1 (task-project-draft-status): `resolveJuniorSalaryPopulation` now
  // skips a membership whose project is not ACTIVE. Every fixture in this
  // file predates that check and means "a confirmed, ordinary project" —
  // defaulting `status` here (merged so an explicit caller override, e.g. a
  // future DRAFT/REJECTED-specific test, still wins) keeps all of them
  // meaning what they already say instead of editing 9 call sites.
  return {
    leftAt: null,
    user: { createdAt: LONG_AGO, ...user },
    project: { status: 'ACTIVE', ...project },
  }
}

export const MONTH = '2099-12'
type TransactionsService = ReturnType<typeof makeTransactionsService>
