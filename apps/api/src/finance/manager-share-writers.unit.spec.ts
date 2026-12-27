/**
 * Manager-role plan PR 5a (AC 2): every income writer stamps the manager share snapshot onto the
 * row it inserts — `managerId`, `managerSharePercent`, `managerSharePercentSource` — resolved from
 * the income's project at write time. The resolution itself is pinned by
 * `manager-share-snapshot.util.spec.ts`; this file pins, per writer, that the resolver is asked
 * about the income's own project and that its answer lands on the inserted row unchanged.
 *
 * The four writers: SeniorDropIncomeService.createSeniorIncome / createDropIncome and
 * AdminIncomeService.createAdminIncome / declareUsdtProjectIncome.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getTableName } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { AdminIncomeService } from './admin-income.service'
import { SeniorDropIncomeService } from './senior-drop-income.service'

const snapshotMock = vi.hoisted(() => vi.fn())

vi.mock('./manager-share-snapshot.util', () => ({ resolveManagerShareSnapshot: snapshotMock }))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: vi.fn(async () => ({ claimed: true, reclaimedAfterRelease: false })),
  findConsumedTxHash: vi.fn(async () => null),
}))
vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: vi.fn(async () => undefined),
}))
vi.mock('./admin-obligations.util', () => ({
  bookAdminObligations: vi.fn(async () => undefined),
}))

const MANAGER_ID = 'f0000000-0000-4000-8000-000000000001'
const PROJECT_ID = 'f0000000-0000-4000-8000-000000000002'
const KEY = 'f0000000-0000-4000-8000-000000000003'
const SNAPSHOT = {
  managerId: MANAGER_ID,
  managerSharePercent: 35,
  managerSharePercentSource: 'TEAM',
}

function session(role: SessionUser['role'], id: string): SessionUser {
  return {
    id,
    role,
    displayName: `Test ${role}`,
    email: `${id}@test.spec`,
    avatarUrl: null,
    seniorSharePercent: 0,
    locale: 'uk',
  }
}
const ADMIN = session('ADMIN', 'admin-1')
const SENIOR = session('SENIOR', 'senior-1')
const DROP = session('DROP', 'drop-1')

function project(overrides: Record<string, unknown> = {}) {
  return {
    id: PROJECT_ID,
    status: 'ACTIVE',
    paymentType: 'FOP',
    companyName: 'Manager Share Co',
    seniorId: SENIOR.id,
    dropId: DROP.id,
    seniorSharePercentOverride: null,
    dropSharePercentOverride: null,
    managerId: MANAGER_ID,
    managerSharePercentOverride: null,
    ...overrides,
  }
}

/** The executor the last `db.transaction` callback was handed. */
let lastTx: unknown

/** `locked`: what the transaction's `select … for('share')` reads return, in call order. */
function makeDb(
  projectRow: Record<string, unknown>,
  user: Record<string, unknown> | undefined,
  locked: unknown[] = [],
) {
  const lockedQueue = [...locked]
  // Only the named-receiver re-check is queued; a whole-row lock reads the project, any other a live row.
  const select = (fields?: Record<string, unknown>) => ({
    from: () => ({
      where: () => ({
        for: async () => {
          if (!fields) return [projectRow]
          return [
            'id' in fields || 'managerId' in fields ? lockedQueue.shift() : { status: 'ACTIVE' },
          ]
        },
      }),
    }),
  })
  const inserted: Array<Record<string, unknown>> = []
  const insert = (table: unknown) => ({
    values: (row: Record<string, unknown>) => {
      const withId = { id: 'new-tx-id', ...row }
      if (getTableName(table as never) === 'transactions') inserted.push(withId)
      return { returning: async () => [withId] }
    },
  })
  const db = {
    db: {
      insert,
      transaction: async (cb: (tx: unknown) => Promise<unknown>) => {
        // A distinct executor per transaction, so the spec can tell which one the resolver got.
        lastTx = { insert, select, query: db.db.query }
        return cb(lastTx)
      },
      query: {
        transactions: { findFirst: vi.fn(async () => undefined) },
        projects: { findFirst: vi.fn(async () => projectRow) },
        users: { findFirst: vi.fn(async () => user) },
        documents: { findFirst: vi.fn(async () => undefined) },
        teamMembers: { findMany: vi.fn(async () => []) },
      },
    },
  }
  return { db, inserted }
}

const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
const RECEIPT = 'https://drive.google.com/file/d/1abc/view'
const EXPLORER = `https://etherscan.io/tx/0x${'cd'.repeat(32)}`

const WRITERS = [
  {
    name: 'createSeniorIncome',
    type: 'SENIOR_INCOME',
    run: async (p: Record<string, unknown>) => {
      const { db, inserted } = makeDb(p, {
        id: SENIOR.id,
        archivedAt: null,
        seniorSharePercent: 26,
      })
      const svc = new SeniorDropIncomeService(db as never, lifecycle as never)
      await svc.createSeniorIncome(
        {
          projectId: PROJECT_ID,
          amount: 100,
          currency: 'USD',
          idempotencyKey: KEY,
          receiptExternalUrl: RECEIPT,
        },
        SENIOR,
      )
      return inserted
    },
  },
  {
    name: 'createDropIncome',
    type: 'DROP_INCOME',
    run: async (p: Record<string, unknown>) => {
      const { db, inserted } = makeDb(p, { id: DROP.id, archivedAt: null, dropSharePercent: 10 })
      const svc = new SeniorDropIncomeService(db as never, lifecycle as never)
      await svc.createDropIncome(
        {
          projectId: PROJECT_ID,
          amount: 100,
          currency: 'USD',
          idempotencyKey: KEY,
          receiptExternalUrl: RECEIPT,
        },
        DROP,
      )
      return inserted
    },
  },
  {
    name: 'createAdminIncome',
    type: 'ADMIN_INCOME',
    run: async (p: Record<string, unknown>) => {
      // PR 5b (AC 3): createAdminIncome refuses a project with a drop.
      const { db, inserted } = makeDb({ ...p, seniorId: ADMIN.id, dropId: null }, undefined)
      const svc = new AdminIncomeService(db as never, lifecycle as never)
      await svc.createAdminIncome(
        {
          projectId: PROJECT_ID,
          amount: 100,
          currency: 'EUR',
          idempotencyKey: KEY,
          receiptExternalUrl: RECEIPT,
        },
        ADMIN,
      )
      return inserted
    },
  },
  {
    name: 'declareUsdtProjectIncome',
    type: 'ADMIN_INCOME',
    run: async (p: Record<string, unknown>) => {
      // S2 (company-account removal): the receiver is always a person; the caller names himself.
      const receiver = { id: ADMIN.id, role: 'ADMIN', archivedAt: null, adminUntil: null }
      const { db, inserted } = makeDb(
        { ...p, paymentType: 'USDT', seniorId: null, dropId: null },
        receiver,
        [receiver, { managerId: p['managerId'] ?? null, status: p['status'] }],
      )
      const svc = new AdminIncomeService(db as never, lifecycle as never)
      await svc.declareUsdtProjectIncome(
        {
          projectId: PROJECT_ID,
          amount: 100,
          receiverId: ADMIN.id,
          idempotencyKey: KEY,
          receiptExternalUrl: EXPLORER,
        },
        ADMIN,
      )
      return inserted
    },
  },
] as const

beforeEach(() => {
  lastTx = undefined
  snapshotMock.mockReset()
  snapshotMock.mockResolvedValue(SNAPSHOT)
})

describe.each(WRITERS)('$name stamps the manager share snapshot (PR 5a, AC 2)', (writer) => {
  it('asks the resolver about the income project and writes its answer onto the row', async () => {
    const p = project()
    const inserted = await writer.run(p)
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toMatchObject({ type: writer.type, projectId: PROJECT_ID, ...SNAPSHOT })
    expect(snapshotMock).toHaveBeenCalledTimes(1)
    // CR-L-2 / SR-L-1 (#1578): resolved on the insert's own transaction, by project id.
    expect(lastTx).toBeDefined()
    expect(snapshotMock.mock.calls[0]![0]).toBe(lastTx)
    expect(snapshotMock.mock.calls[0]![1]).toBe(PROJECT_ID)
  })

  it('a project without a manager writes the three columns as null', async () => {
    snapshotMock.mockResolvedValue({
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
    const inserted = await writer.run(project({ managerId: null }))
    expect(inserted[0]).toMatchObject({
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })
})
