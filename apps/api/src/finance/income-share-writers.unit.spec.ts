/**
 * Manager-role plan PR 5b. Per income writer:
 * - AC 1: an income of a period after the cutoff carries `seniorSharePercent` and
 *   `dropSharePercent` (0 when there is no such cut); a legacy-period income keeps the columns
 *   its writer wrote before.
 * - AC 2: gross × (1 − senior% − drop%) = gross − the IOUs, money-exact, for every writer: the
 *   USDT path books them at declaration; a drop-project income books them at payout (sized by
 *   applyDropProjectPayout from the stamped row); a non-drop income has no IOU path.
 * - AC 3: on a drop project, createAdminIncome refuses (it books no drop cut).
 * - Owner decision 2026-12-03: senior% is 0 on a manager-owned project.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTableName } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { MONEY_SCALE, roundShareAmount } from '@crm/shared'
import { AdminIncomeService } from './admin-income.service'
import { bookAdminObligations } from './admin-obligations.util'
import { PayoutRequestService } from './payout-request.service'
import { applyDropProjectPayout, type PaidIncomeTx } from './payout-settlement-drop.util'
import { SeniorDropIncomeService } from './senior-drop-income.service'

vi.mock('./manager-share-snapshot.util', () => ({
  NO_MANAGER: { managerId: null, managerSharePercent: null, managerSharePercentSource: null },
  resolveManagerShareSnapshot: vi.fn(async () => ({})),
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: vi.fn(async () => ({ claimed: true, reclaimedAfterRelease: false })),
  findConsumedTxHash: vi.fn(async () => null),
}))
vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: vi.fn(async () => undefined),
}))
// Company-account S2: createPayoutRequest resolves the recipient through the sole ADMIN.
vi.mock('./sole-admin', () => ({
  resolveSoleAdmin: vi.fn(async () => ({ id: 'admin-1', walletUsdtErc20: '0xAdmin' })),
}))
vi.mock('./admin-obligations.util', () => ({
  bookAdminObligations: vi.fn(async () => ({
    seniorAmount: null,
    dropAmount: null,
    retainedAmount: 0,
  })),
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
    locale: 'uk',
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

/**
 * `users` answers each read with the next row of `users`, in call order. `locked` answers the
 * transaction's `select … for('share')` reads (the named-receiver re-check), in call order.
 */
function makeDb(projectRow: Record<string, unknown>, users: unknown[], locked: unknown[] = []) {
  const inserted: Array<Record<string, unknown>> = []
  const insert = (table: unknown) => ({
    values: (row: Record<string, unknown>) => {
      const withId = { id: 'new-tx-id', ...row }
      if (getTableName(table as never) === 'transactions') inserted.push(withId)
      return { returning: async () => [withId] }
    },
  })
  const queue = [...users]
  const lockedQueue = [...locked]
  // Only the named-receiver re-check is queued; every other lock reads a live row.
  const select = (fields: Record<string, unknown>) => ({
    from: () => ({
      where: () => ({
        for: async () => [
          'id' in fields || 'managerId' in fields ? lockedQueue.shift() : { status: 'ACTIVE' },
        ],
      }),
    }),
  })
  const db = {
    db: {
      insert,
      transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb({ insert, select }),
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

async function seniorIncome(p: Record<string, unknown>, users: unknown[], amount = 100) {
  const { db, inserted } = makeDb(p, users)
  await new SeniorDropIncomeService(db as never, lifecycle as never).createSeniorIncome(
    {
      projectId: PROJECT_ID,
      amount,
      currency: 'USD',
      idempotencyKey: KEY,
      receiptExternalUrl: RECEIPT,
    },
    SENIOR,
  )
  return inserted[0]!
}

async function dropIncome(p: Record<string, unknown>, users: unknown[], amount = 100) {
  const { db, inserted } = makeDb(p, users)
  await new SeniorDropIncomeService(db as never, lifecycle as never).createDropIncome(
    {
      projectId: PROJECT_ID,
      amount,
      currency: 'USD',
      idempotencyKey: KEY,
      receiptExternalUrl: RECEIPT,
    },
    DROP,
  )
  return inserted[0]!
}

async function adminIncome(p: Record<string, unknown>, amount = 100) {
  const { db, inserted } = makeDb({ ...p, seniorId: ADMIN.id }, [])
  await new AdminIncomeService(db as never, lifecycle as never).createAdminIncome(
    {
      projectId: PROJECT_ID,
      amount,
      currency: 'EUR',
      idempotencyKey: KEY,
      receiptExternalUrl: RECEIPT,
    },
    ADMIN,
  )
  return inserted[0]!
}

// S2 (company-account removal): the receiver is always a person; the caller names himself.
const ADMIN_RECEIVER_ROW = { id: ADMIN.id, role: 'ADMIN', archivedAt: null, adminUntil: null }

async function usdtIncome(p: Record<string, unknown>, users: unknown[], amount = 1000.01) {
  const row: Record<string, unknown> = { ...p, paymentType: 'USDT' }
  const { db, inserted } = makeDb(
    row,
    [ADMIN_RECEIVER_ROW, ...users],
    [ADMIN_RECEIVER_ROW, { managerId: row['managerId'] ?? null, status: row['status'] }],
  )
  await new AdminIncomeService(db as never, lifecycle as never).declareUsdtProjectIncome(
    {
      projectId: PROJECT_ID,
      amount,
      receiverId: ADMIN.id,
      idempotencyKey: KEY,
      receiptExternalUrl: EXPLORER,
    },
    ADMIN,
  )
  return inserted[0]!
}

const booked = () => vi.mocked(bookAdminObligations).mock.calls[0]![1]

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

describe('AC 2: the company keeps gross × (1 − senior% − drop%), money-exact, per writer', () => {
  const GROSS = 1000.01
  const scaled = (n: number) => Math.round(n * MONEY_SCALE)
  const expected = (senior: number, drop: number) => scaled((GROSS * (100 - senior - drop)) / 100)

  /** Pays the stamped row through the real drop-project payout and returns the company's take. */
  async function companyTakeAtPayout(row: Record<string, unknown>, seniorRow: unknown) {
    vi.mocked(bookAdminObligations).mockClear()
    const users = [DROP_ROW, seniorRow]
    const dbtx = {
      query: {
        projects: { findFirst: vi.fn(async () => project()) },
        users: { findFirst: vi.fn(async () => users.shift()) },
      },
    }
    await applyDropProjectPayout(
      dbtx as never,
      {} as never,
      // No payer, so nothing was kept before paying: payable = the gross.
      {
        incomeAmount: String(row['amount']),
        payableAmount: String(row['amount']),
        seniorId: null,
      },
      [{ ...row, id: 'inc-1', projectId: PROJECT_ID } as unknown as PaidIncomeTx],
      ADMIN,
      'req-1',
      undefined,
    )
    const call = booked()
    const gross = call.incomeAmount
    const ious =
      roundShareAmount(gross, call.senior?.shareSnapshot.value ?? 0) +
      roundShareAmount(gross, call.drop?.shareSnapshot.value ?? 0)
    return scaled(gross) - scaled(ious)
  }

  /** Bundles the stamped row through the real createPayoutRequest; returns its `payableAmount`. */
  async function payableAtPayoutRequest(row: Record<string, unknown>): Promise<unknown> {
    const locked = { createdAt: NEW_PERIOD, ...row, id: 'inc-1', status: 'VALIDATED' }
    const requestValues = vi.fn((_values: Record<string, unknown>) => ({
      returning: async () => [{ id: 'req-1' }],
    }))
    const dbtx = {
      select: () => ({ from: () => ({ where: () => ({ for: async () => [locked] }) }) }),
      insert: vi
        .fn()
        .mockReturnValueOnce({ values: requestValues })
        .mockReturnValue({ values: async () => [] }),
      update: () => ({ set: () => ({ where: async () => [] }) }),
      query: {
        projects: { findMany: async () => [] },
      },
    }
    const db = {
      db: {
        // PR 7b part 3 (AC 9): the pre-read of the candidates' days, before the transaction.
        select: () => ({ from: () => ({ where: async () => [locked] }) }),
        transaction: async (fn: (tx: unknown) => unknown) => fn(dbtx),
      },
    }
    await new PayoutRequestService(
      db as never,
      { findPayoutRequest: async () => ({ id: 'req-1' }) } as never,
      { getRates: async () => ({ usdUah: '40', eurUah: '44' }) } as never,
    ).createPayoutRequest(['inc-1'], SENIOR)
    return requestValues.mock.calls[0]![0]['payableAmount']
  }

  it('createSeniorIncome on a drop project: the payout books 26% + 10% from the row', async () => {
    const row = await seniorIncome(project(), [SENIOR_ROW, DROP_ROW], GROSS)
    expect(await companyTakeAtPayout(row, SENIOR_ROW)).toBe(expected(26, 10))
  })

  it('createDropIncome: the payout books 10% + 26% from the row', async () => {
    const row = await dropIncome(project(), [DROP_ROW, SENIOR_ROW], GROSS)
    expect(await companyTakeAtPayout(row, SENIOR_ROW)).toBe(expected(26, 10))
  })

  it('createSeniorIncome on a non-drop project: drop% 0, the company keeps gross × (1 − 30%)', async () => {
    // 30, not the 26 default: the payable must come from the row snapshot, not a fallback.
    const row = await seniorIncome(
      project({ dropId: null }),
      [{ ...SENIOR_ROW, seniorSharePercent: 30 }],
      GROSS,
    )
    expect(row).toMatchObject({ seniorSharePercent: 30, dropSharePercent: 0 })
    // 1000.01 × 0.70 = 700.007, as the real createPayoutRequest prices the stamped row.
    expect(await payableAtPayoutRequest(row)).toBe('700.007000')
    expect(scaled(700.007)).toBe(expected(30, 0))
  })

  it('createAdminIncome on a non-drop project: both cuts 0, no IOU, the company keeps gross', async () => {
    const row = await adminIncome(project({ dropId: null }), GROSS)
    expect(row).toMatchObject({ seniorSharePercent: 0, dropSharePercent: 0 })
    expect(bookAdminObligations).not.toHaveBeenCalled()
    // The writer records the whole declared gross as the company's income.
    expect(Number(row['amount'])).toBe(1000.01)
  })
})
