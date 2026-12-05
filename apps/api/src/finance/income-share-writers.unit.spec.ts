/**
 * Manager-role plan PR 5b. Per income writer:
 * - AC 1: an income of a period after the cutoff carries `seniorSharePercent` and
 *   `dropSharePercent` (0 when there is no such cut); a legacy-period income keeps the columns
 *   its writer wrote before.
 * - AC 2: gross × (1 − senior% − drop%) = gross − the IOUs the path books (USDT path).
 * - AC 3: on a drop project, createAdminIncome refuses (it books no drop cut).
 * - Owner decision 2026-12-03: senior% is 0 on a manager-owned project.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTableName } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { COMPANY_ACCOUNT_RECEIVER, MONEY_SCALE, roundShareAmount } from '@crm/shared'
import { AdminIncomeService } from './admin-income.service'
import { bookCompanyObligations } from './company-obligations.util'
import { SeniorDropIncomeService } from './senior-drop-income.service'

vi.mock('./manager-share-snapshot.util', () => ({
  resolveManagerShareSnapshot: vi.fn(async () => ({})),
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: vi.fn(async () => ({ claimed: true, reclaimedAfterRelease: false })),
}))
vi.mock('./receipt.util', () => ({ assertReceiptDocumentBindable: vi.fn(async () => undefined) }))
vi.mock('./company-obligations.util', () => ({
  bookCompanyObligations: vi.fn(async () => undefined),
}))

const PROJECT_ID = 'f0000000-0000-4000-8000-000000000002'
const KEY = 'f0000000-0000-4000-8000-000000000003'
const NEW_PERIOD = new Date('2026-12-15T10:00:00Z')
const LEGACY_PERIOD = new Date('2026-11-20T10:00:00Z')

function session(role: SessionUser['role'], id: string): SessionUser {
  return {
    id,
    role,
    displayName: `Test ${role}`,
    email: `${id}@test.spec`,
    avatarUrl: null,
    seniorSharePercent: 0,
  }
}
const ADMIN = session('ADMIN', 'admin-1')
const SENIOR = session('SENIOR', 'senior-1')
const DROP = session('DROP', 'drop-1')

const SENIOR_ROW = { id: SENIOR.id, role: 'SENIOR', archivedAt: null, seniorSharePercent: 26 }
const DROP_ROW = { id: DROP.id, role: 'DROP', archivedAt: null, dropSharePercent: 10 }

function project(overrides: Record<string, unknown> = {}) {
  return {
    id: PROJECT_ID,
    status: 'ACTIVE',
    paymentType: 'FOP',
    companyName: 'Share Snapshot Co',
    seniorId: SENIOR.id,
    dropId: DROP.id,
    managerId: null,
    seniorSharePercentOverride: null,
    dropSharePercentOverride: null,
    ...overrides,
  }
}

/** `users` answers each read with the next row of `users`, in call order. */
function makeDb(projectRow: Record<string, unknown>, users: unknown[]) {
  const inserted: Array<Record<string, unknown>> = []
  const insert = (table: unknown) => ({
    values: (row: Record<string, unknown>) => {
      const withId = { id: 'new-tx-id', ...row }
      if (getTableName(table as never) === 'transactions') inserted.push(withId)
      return { returning: async () => [withId] }
    },
  })
  const queue = [...users]
  const db = {
    db: {
      insert,
      transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb({ insert }),
      query: {
        transactions: { findFirst: vi.fn(async () => undefined) },
        projects: { findFirst: vi.fn(async () => projectRow) },
        users: { findFirst: vi.fn(async () => queue.shift()) },
        teamMembers: { findMany: vi.fn(async () => []) },
      },
    },
  }
  return { db, inserted }
}

const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
const RECEIPT = 'https://drive.google.com/file/d/1abc/view'
const EXPLORER = `https://etherscan.io/tx/0x${'cd'.repeat(32)}`

async function seniorIncome(p: Record<string, unknown>, users: unknown[]) {
  const { db, inserted } = makeDb(p, users)
  await new SeniorDropIncomeService(db as never, lifecycle as never).createSeniorIncome(
    {
      projectId: PROJECT_ID,
      amount: 100,
      currency: 'USD',
      idempotencyKey: KEY,
      receiptExternalUrl: RECEIPT,
    },
    SENIOR,
  )
  return inserted[0]!
}

async function dropIncome(p: Record<string, unknown>, users: unknown[]) {
  const { db, inserted } = makeDb(p, users)
  await new SeniorDropIncomeService(db as never, lifecycle as never).createDropIncome(
    {
      projectId: PROJECT_ID,
      amount: 100,
      currency: 'USD',
      idempotencyKey: KEY,
      receiptExternalUrl: RECEIPT,
    },
    DROP,
  )
  return inserted[0]!
}

async function adminIncome(p: Record<string, unknown>) {
  const { db, inserted } = makeDb({ ...p, seniorId: ADMIN.id }, [])
  await new AdminIncomeService(db as never, {} as never, lifecycle as never).createAdminIncome(
    { projectId: PROJECT_ID, amount: 100, currency: 'EUR', receiptExternalUrl: RECEIPT },
    ADMIN,
  )
  return inserted[0]!
}

async function usdtIncome(p: Record<string, unknown>, users: unknown[], amount = 1000.01) {
  const { db, inserted } = makeDb({ ...p, paymentType: 'USDT' }, users)
  const onChainClaim = {
    recordUnclaimedCredit: vi.fn(async () => undefined),
    recordReclaimAfterRelease: vi.fn(async () => undefined),
  }
  await new AdminIncomeService(
    db as never,
    onChainClaim as never,
    lifecycle as never,
  ).declareUsdtProjectIncome(
    {
      projectId: PROJECT_ID,
      amount,
      receiverId: COMPANY_ACCOUNT_RECEIVER,
      idempotencyKey: KEY,
      receiptExternalUrl: EXPLORER,
    },
    ADMIN,
  )
  return inserted[0]!
}

const booked = () => vi.mocked(bookCompanyObligations).mock.calls[0]![1]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NEW_PERIOD)
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('createSeniorIncome', () => {
  it('a new-period income snapshots the senior% and the drop%', async () => {
    const row = await seniorIncome(project(), [SENIOR_ROW, DROP_ROW])
    expect(row).toMatchObject({
      periodMonth: '2026-12',
      seniorSharePercent: 26,
      seniorSharePercentSource: 'USER_DEFAULT',
      dropSharePercent: 10,
      dropSharePercentSource: 'USER_DEFAULT',
    })
  })

  it('takes the project drop override', async () => {
    const row = await seniorIncome(project({ dropSharePercentOverride: 7 }), [SENIOR_ROW, DROP_ROW])
    expect(row).toMatchObject({ dropSharePercent: 7, dropSharePercentSource: 'PROJECT' })
  })

  it('a project without a drop snapshots drop% 0', async () => {
    const row = await seniorIncome(project({ dropId: null }), [SENIOR_ROW])
    expect(row).toMatchObject({
      seniorSharePercent: 26,
      dropSharePercent: 0,
      dropSharePercentSource: null,
    })
  })

  it('a manager-owned project snapshots senior% 0', async () => {
    const row = await seniorIncome(project({ managerId: SENIOR.id }), [SENIOR_ROW, DROP_ROW])
    expect(row).toMatchObject({
      seniorSharePercent: 0,
      seniorSharePercentSource: null,
      dropSharePercent: 10,
    })
  })

  it('a legacy-period income keeps only the senior% and reads no drop', async () => {
    vi.setSystemTime(LEGACY_PERIOD)
    const row = await seniorIncome(project(), [SENIOR_ROW, DROP_ROW])
    expect(row).toMatchObject({ periodMonth: '2026-11', seniorSharePercent: 26 })
    expect(row).not.toHaveProperty('dropSharePercent')
  })
})

describe('createDropIncome', () => {
  it('a new-period income snapshots the drop% and the senior% the company owes', async () => {
    const row = await dropIncome(project(), [DROP_ROW, SENIOR_ROW])
    expect(row).toMatchObject({
      periodMonth: '2026-12',
      dropSharePercent: 10,
      dropSharePercentSource: 'USER_DEFAULT',
      seniorSharePercent: 26,
      seniorSharePercentSource: 'USER_DEFAULT',
    })
  })

  it('an ADMIN senior snapshots senior% 0', async () => {
    const row = await dropIncome(project({ seniorId: ADMIN.id }), [
      DROP_ROW,
      { id: ADMIN.id, role: 'ADMIN', seniorSharePercent: 26 },
    ])
    expect(row).toMatchObject({ seniorSharePercent: 0, seniorSharePercentSource: null })
  })

  it('a manager-owned project snapshots senior% 0', async () => {
    const row = await dropIncome(project({ seniorId: 'mgr-1', managerId: 'mgr-1' }), [
      DROP_ROW,
      { id: 'mgr-1', role: 'MANAGER', seniorSharePercent: 26 },
    ])
    expect(row).toMatchObject({ seniorSharePercent: 0, dropSharePercent: 10 })
  })

  it('a legacy-period income keeps only the drop%', async () => {
    vi.setSystemTime(LEGACY_PERIOD)
    const row = await dropIncome(project(), [DROP_ROW, SENIOR_ROW])
    expect(row).toMatchObject({ periodMonth: '2026-11', dropSharePercent: 10 })
    expect(row).not.toHaveProperty('seniorSharePercent')
  })
})

describe('createAdminIncome', () => {
  it('refuses a project with a drop (AC 3)', async () => {
    await expect(adminIncome(project())).rejects.toMatchObject({
      response: { code: 'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN' },
      status: 400,
    })
  })

  it('refuses a project with a drop in a legacy period too', async () => {
    vi.setSystemTime(LEGACY_PERIOD)
    await expect(adminIncome(project())).rejects.toMatchObject({
      response: { code: 'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN' },
    })
  })

  it('a new-period income snapshots both cuts as 0', async () => {
    const row = await adminIncome(project({ dropId: null }))
    expect(row).toMatchObject({
      type: 'ADMIN_INCOME',
      seniorSharePercent: 0,
      seniorSharePercentSource: null,
      dropSharePercent: 0,
      dropSharePercentSource: null,
    })
  })

  it('a legacy-period income writes no snapshot', async () => {
    vi.setSystemTime(LEGACY_PERIOD)
    const row = await adminIncome(project({ dropId: null }))
    expect(row).not.toHaveProperty('seniorSharePercent')
    expect(row).not.toHaveProperty('dropSharePercent')
  })
})

describe('declareUsdtProjectIncome', () => {
  it('snapshots the cuts it books, and the company keeps gross − IOUs (AC 1, AC 2)', async () => {
    const row = await usdtIncome(project(), [SENIOR_ROW, DROP_ROW])
    expect(row).toMatchObject({
      seniorSharePercent: 26,
      seniorSharePercentSource: 'USER_DEFAULT',
      dropSharePercent: 10,
      dropSharePercentSource: 'USER_DEFAULT',
    })
    const call = booked()
    expect(call.senior).toEqual({
      id: SENIOR.id,
      role: 'SENIOR',
      shareSnapshot: { value: 26, source: 'USER_DEFAULT' },
    })
    expect(call.drop).toEqual({ id: DROP.id, shareSnapshot: { value: 10, source: 'USER_DEFAULT' } })

    const gross = call.incomeAmount
    const ious =
      roundShareAmount(gross, row.seniorSharePercent as number) +
      roundShareAmount(gross, row.dropSharePercent as number)
    const scaled = (n: number) => Math.round(n * MONEY_SCALE)
    expect(scaled(gross) - scaled(ious)).toBe(scaled(gross * (1 - 0.26 - 0.1)))
  })

  it('a manager-owned project snapshots senior% 0 and books no senior IOU', async () => {
    const row = await usdtIncome(project({ seniorId: 'mgr-1', managerId: 'mgr-1' }), [
      { id: 'mgr-1', role: 'MANAGER', seniorSharePercent: 26 },
      DROP_ROW,
    ])
    expect(row).toMatchObject({ seniorSharePercent: 0, dropSharePercent: 10 })
    expect(booked().senior).toBeNull()
    expect(booked().drop).not.toBeNull()
  })

  it('an ADMIN senior snapshots senior% 0 and books no senior IOU', async () => {
    const row = await usdtIncome(project({ seniorId: ADMIN.id, dropId: null }), [
      { id: ADMIN.id, role: 'ADMIN', seniorSharePercent: 26 },
    ])
    expect(row).toMatchObject({ seniorSharePercent: 0, dropSharePercent: 0 })
    expect(booked().senior).toBeNull()
    expect(booked().drop).toBeNull()
  })

  it('a manager-owned legacy-period income books no senior IOU and writes no snapshot', async () => {
    vi.setSystemTime(LEGACY_PERIOD)
    const row = await usdtIncome(project({ seniorId: 'mgr-1', managerId: 'mgr-1' }), [
      { id: 'mgr-1', role: 'MANAGER', seniorSharePercent: 26 },
      DROP_ROW,
    ])
    expect(row).not.toHaveProperty('seniorSharePercent')
    expect(row).not.toHaveProperty('dropSharePercent')
    expect(booked().senior).toBeNull()
  })
})
