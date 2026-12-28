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
 * - #1982: the percentages are read on the income's own transaction, on every attempt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpStatus } from '@nestjs/common'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { MONEY_SCALE, roundShareAmount } from '@crm/shared'
import { apiError } from '../common/api-error'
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

type Row = Record<string, unknown>
/** What a read sees: the project row, the `users` rows and the teams of every member. */
interface World {
  project: Row
  users: Row[]
  teams?: Row[]
}

/** The first value a `where` compares with: the id for a by-id read. */
const firstParam = ({ where }: { where: unknown }) =>
  new PgDialect().sqlToQuery(where as never).params[0]

const reads = (world: World) => ({
  world,
  projects: { findFirst: vi.fn(async (_query: { where: unknown }) => world.project) },
  users: {
    findFirst: vi.fn(async (query: { where: unknown }) =>
      world.users.find((user) => user['id'] === firstParam(query)),
    ),
  },
  teamMembers: { findMany: vi.fn(async () => (world.teams ?? []).map((team) => ({ team }))) },
})

/**
 * `locked` answers the transaction's `select … for('share')` reads (the named-receiver re-check), in
 * call order. `attempts` is what each transaction sees on its own handle, in order (default: what the
 * pool sees); every one but the last dies of a deadlock at its insert.
 */
function makeDb(pool: World, locked: unknown[] = [], attempts: World[] = [pool]) {
  const inserted: Row[] = []
  // Only the named-receiver re-check is queued; a whole-row lock is a read of the attempt's project,
  // any other lock reads a live row and the project.
  const makeSelect = (handle: ReturnType<typeof reads>) => {
    const lockedQueue = [...locked]
    return (fields?: Row) => ({
      from: () => ({
        where: (where: unknown) => ({
          for: async () => {
            if (!fields) return [await handle.projects.findFirst({ where })]
            return [
              'id' in fields || 'managerId' in fields ? lockedQueue.shift() : handle.world.project,
            ]
          },
        }),
      }),
    })
  }
  const makeInsert = (dies: boolean) => (table: unknown) => ({
    values: (row: Row) => {
      const withId = { id: 'new-tx-id', ...row }
      if (!dies && getTableName(table as never) === 'transactions') inserted.push(withId)
      return {
        returning: async () => {
          if (dies) throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
          return [withId]
        },
      }
    },
  })
  const replay = vi.fn(async (): Promise<Row | undefined> => undefined)
  const poolReads = reads(pool)
  const handles = attempts.map(reads)
  /** Per attempt: the share reads that reached the pool while the transaction was open. */
  const poolReadsInside: number[] = []
  const countPoolReads = () =>
    poolReads.projects.findFirst.mock.calls.length +
    poolReads.users.findFirst.mock.calls.length +
    poolReads.teamMembers.findMany.mock.calls.length
  const transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
    const attempt = poolReadsInside.length
    const before = countPoolReads()
    try {
      return await cb({
        insert: makeInsert(attempt < attempts.length - 1),
        select: makeSelect(handles[attempt]!),
        query: handles[attempt],
      })
    } finally {
      poolReadsInside.push(countPoolReads() - before)
    }
  })
  const db = { db: { transaction, query: { transactions: { findFirst: replay }, ...poolReads } } }
  return { db, inserted, replay, handles, poolReadsInside }
}

const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
const RECEIPT = 'https://drive.google.com/file/d/1abc/view'
const EXPLORER = `https://etherscan.io/tx/0x${'cd'.repeat(32)}`

const declareSenior = (db: unknown, amount = 100) =>
  new SeniorDropIncomeService(db as never, lifecycle as never).createSeniorIncome(
    {
      projectId: PROJECT_ID,
      amount,
      currency: 'USD',
      idempotencyKey: KEY,
      receiptExternalUrl: RECEIPT,
    },
    SENIOR,
  )

async function seniorIncome(p: Row, users: Row[], amount = 100) {
  const { db, inserted } = makeDb({ project: p, users })
  await declareSenior(db, amount)
  return inserted[0]!
}

const declareDrop = (db: unknown, amount = 100) =>
  new SeniorDropIncomeService(db as never, lifecycle as never).createDropIncome(
    {
      projectId: PROJECT_ID,
      amount,
      currency: 'USD',
      idempotencyKey: KEY,
      receiptExternalUrl: RECEIPT,
    },
    DROP,
  )

async function dropIncome(p: Row, users: Row[], amount = 100) {
  const { db, inserted } = makeDb({ project: p, users })
  await declareDrop(db, amount)
  return inserted[0]!
}

async function adminIncome(p: Record<string, unknown>, amount = 100) {
  const { db, inserted } = makeDb({ project: { ...p, seniorId: ADMIN.id }, users: [] })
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

const declareUsdt = (db: unknown, amount = 1000.01) =>
  new AdminIncomeService(db as never, lifecycle as never).declareUsdtProjectIncome(
    {
      projectId: PROJECT_ID,
      amount,
      receiverId: ADMIN.id,
      idempotencyKey: KEY,
      receiptExternalUrl: EXPLORER,
    },
    ADMIN,
  )

/** `makeDb` of a USDT project whose income names the calling ADMIN as the receiver. */
function makeUsdtDb(pool: World, attempts?: World[]) {
  const asUsdt = (world: World): World => ({
    ...world,
    project: { ...world.project, paymentType: 'USDT' },
    users: [ADMIN_RECEIVER_ROW, ...world.users],
  })
  const world = asUsdt(pool)
  return makeDb(world, [ADMIN_RECEIVER_ROW, world.project], attempts?.map(asUsdt))
}

async function usdtIncome(p: Row, users: Row[], amount?: number) {
  const { db, inserted } = makeUsdtDb({ project: p, users })
  await declareUsdt(db, amount)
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

describe('the percentages are read on the transaction of the income (#1982)', () => {
  const BEFORE: World = { project: project(), users: [SENIOR_ROW, DROP_ROW] }
  const users = (senior: number, drop: number) => [
    { ...SENIOR_ROW, seniorSharePercent: senior },
    { ...DROP_ROW, dropSharePercent: drop },
  ]
  const WRITERS = [
    ['createSeniorIncome', makeDb, declareSenior],
    ['createDropIncome', makeDb, declareDrop],
    [
      'declareUsdtProjectIncome',
      (pool: World, _locked?: unknown[], attempts?: World[]) => makeUsdtDb(pool, attempts),
      declareUsdt,
    ],
  ] as const
  const CHANGES: Array<[what: string, now: World, booked: Row]> = [
    [
      'the user defaults',
      { project: project(), users: users(33, 12) },
      {
        seniorSharePercent: 33,
        seniorSharePercentSource: 'USER_DEFAULT',
        dropSharePercent: 12,
        dropSharePercentSource: 'USER_DEFAULT',
      },
    ],
    [
      'the project overrides',
      {
        project: project({ seniorSharePercentOverride: 41, dropSharePercentOverride: 7 }),
        users: users(33, 12),
      },
      {
        seniorSharePercent: 41,
        seniorSharePercentSource: 'PROJECT',
        dropSharePercent: 7,
        dropSharePercentSource: 'PROJECT',
      },
    ],
    [
      'the team override of the senior',
      {
        project: project(),
        users: users(33, 12),
        teams: [{ id: 'team-1', archivedAt: null, seniorSharePercentOverride: 37 }],
      },
      { seniorSharePercent: 37, seniorSharePercentSource: 'TEAM', dropSharePercent: 12 },
    ],
    [
      'the project became manager-owned',
      { project: project({ managerId: SENIOR.id }), users: users(33, 12) },
      { seniorSharePercent: 0, seniorSharePercentSource: null, dropSharePercent: 12 },
    ],
  ]

  describe.each(WRITERS)('%s', (_name, make, declare) => {
    it.each(CHANGES)('books what the transaction reads: %s', async (_what, now, expected) => {
      const h = make(BEFORE, [], [now])
      await declare(h.db)
      expect(h.inserted[0]).toMatchObject(expected)
      expect(h.poolReadsInside).toEqual([0])
      const [handle] = h.handles
      expect(handle!.projects.findFirst.mock.calls.map(([query]) => firstParam(query))).toEqual([
        PROJECT_ID,
      ])
    })

    it('reads them again on the attempt after a deadlock', async () => {
      const h = make(BEFORE, [], [BEFORE, { project: project(), users: users(33, 12) }])
      await declare(h.db)
      expect(h.inserted).toHaveLength(1)
      expect(h.inserted[0]).toMatchObject({ seniorSharePercent: 33, dropSharePercent: 12 })
      expect(h.poolReadsInside).toEqual([0, 0])
    })
  })

  it('the USDT obligations carry the percentages of the income', async () => {
    const h = makeUsdtDb(BEFORE, [{ project: project(), users: users(33, 12) }])
    await declareUsdt(h.db)
    expect(booked().senior).toEqual({
      id: SENIOR.id,
      role: 'SENIOR',
      shareSnapshot: { value: 33, source: 'USER_DEFAULT' },
    })
    expect(booked().drop).toEqual({
      id: DROP.id,
      shareSnapshot: { value: 12, source: 'USER_DEFAULT' },
    })
  })

  it.each([
    ['senior', { seniorId: 'senior-2' }, ['senior-2', 33], [DROP.id, 10]],
    ['drop', { dropId: 'drop-2' }, [SENIOR.id, 26], ['drop-2', 12]],
  ])('the USDT obligations go to the new %s of the project', async (_who, change, senior, drop) => {
    const people = [
      ...BEFORE.users,
      { ...SENIOR_ROW, id: 'senior-2', seniorSharePercent: 33 },
      { ...DROP_ROW, id: 'drop-2', dropSharePercent: 12 },
    ]
    const h = makeUsdtDb(BEFORE, [{ project: project(change), users: people }])
    await declareUsdt(h.db)
    expect([booked().senior?.id, booked().senior?.shareSnapshot.value]).toEqual(senior)
    expect([booked().drop?.id, booked().drop?.shareSnapshot.value]).toEqual(drop)
  })

  describe('declareUsdtProjectIncome: the shares passed 100 since the first check', () => {
    const over = () => makeUsdtDb(BEFORE, [{ project: project(), users: users(95, 6) }])

    it('refuses with the same code and writes nothing', async () => {
      const h = over()
      await expect(declareUsdt(h.db)).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_SHARES_SUM_EXCEEDS_100' },
      })
      expect(h.inserted).toEqual([])
      expect(bookAdminObligations).not.toHaveBeenCalled()
    })

    it('answers with the income already booked under the same key', async () => {
      const h = over()
      const stored = {
        id: 'winner',
        type: 'ADMIN_INCOME',
        amount: '1000.01',
        currency: 'USDT',
        projectId: PROJECT_ID,
        receiverId: ADMIN.id,
        createdBy: ADMIN.id,
        fundingSource: null,
        notes: null,
        receiptDocumentId: null,
        receiptExternalUrl: EXPLORER,
        txDate: NEW_PERIOD,
      }
      h.replay.mockResolvedValueOnce(undefined).mockResolvedValueOnce(stored)
      await expect(declareUsdt(h.db)).resolves.toEqual({ id: 'winner' })
      expect(h.inserted).toEqual([])
    })

    // The first lookup runs before the transaction. A refusal inside it asks again: a twin may have
    // booked this income first, and that is what made the refusal true.
    it.each([
      ['another refusal', apiError('PROJECT_NOT_ACTIVE', HttpStatus.BAD_REQUEST), 2],
      ['a failure that is no refusal', new Error('connection lost'), 1],
    ])('with no such income keeps %s from the transaction', async (_what, failure, lookups) => {
      const h = makeUsdtDb(BEFORE)
      h.db.db.transaction.mockRejectedValueOnce(failure)
      await expect(declareUsdt(h.db)).rejects.toBe(failure)
      // One lookup before the transaction, one more only after a refusal.
      expect(h.replay).toHaveBeenCalledTimes(lookups)
    })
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
