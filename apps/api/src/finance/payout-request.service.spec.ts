/**
 * Unit coverage for PayoutRequestService.createPayoutRequest with a db double:
 * the role gate, share selection (SENIOR snapshot vs DROP snapshot/user/default),
 * USDT conversion + decimal aggregation, every validation error code, the stale
 * NBU-rate refusal and the exact shape of the three writes (payout_request,
 * income link, placeholder PAYOUT row).
 */
import { ForbiddenException, HttpException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { userAuditLog } from '../database/schema'
import type { NbuCurrencyService } from './nbu-currency.service'
import type { PayoutRequestReadService } from './payout-request-read.service'
import { PayoutRequestService } from './payout-request.service'
import { resolveSoleAdmin } from './sole-admin'

// S2 (OD-6): the payout recipient is the sole admin's personal USDT wallet.
vi.mock('./sole-admin', () => ({ resolveSoleAdmin: vi.fn() }))

function user(role: SessionUser['role'], id = `${role.toLowerCase()}-id`): SessionUser {
  return {
    id,
    role,
    displayName: `Test ${role}`,
    email: `${id}@test.com`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
    locale: 'en',
  }
}

function income(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1',
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    amount: '1000',
    currency: 'USDT',
    projectId: 'proj-1',
    seniorSharePercent: 26,
    dropSharePercent: null,
    txDate: new Date('2026-03-10T00:00:00.000Z'),
    createdAt: new Date('2026-03-11T00:00:00.000Z'),
    ...overrides,
  }
}

interface Setup {
  rows?: unknown[]
  wallet?: string | null
  rate?: { usdUah: string; eurUah: string; stale?: boolean; rateDate?: string }
  dropUser?: { dropSharePercent: number | null } | null
  /** Projects of the batch that have a drop (PR 5b mixed-currency guard). */
  dropProjects?: string[]
  /** The unlocked pre-read the day rates are priced from (defaults to `rows`). */
  preRows?: unknown[]
  /** Day (YYYYMMDD) → its rate; a day missing here is priced at the live rate. */
  dayRates?: Record<string, { usdUah: string; eurUah: string; stale?: boolean; rateDate?: string }>
}

function setup(opts: Setup = {}) {
  const rows = opts.rows ?? [income()]
  // Mixed case on purpose: the request stores the wallet lowercased.
  const wallet = opts.wallet === undefined ? '0xAdminWALLET' : opts.wallet
  const rate = opts.rate ?? { usdUah: '40', eurUah: '44' }

  const forMock = vi.fn(async () => rows)
  const selectWhere = vi.fn((_cond: unknown) => ({ for: forMock }))
  const select = vi.fn(() => ({ from: vi.fn(() => ({ where: selectWhere })) }))

  const requestValues = vi.fn(() => ({
    returning: vi.fn(async () => [{ id: 'new-req' }]),
  }))
  const payoutValues = vi.fn(async () => [])
  const insert = vi.fn((table: unknown) => {
    void table
    return insert.mock.calls.length === 1 ? { values: requestValues } : { values: payoutValues }
  })
  const updateWhere = vi.fn(async (_cond: unknown) => [])
  const updateSet = vi.fn(() => ({ where: updateWhere }))
  const update = vi.fn(() => ({ set: updateSet }))
  const soleAdmin = vi.mocked(resolveSoleAdmin)
  soleAdmin.mockReset()
  soleAdmin.mockResolvedValue({ id: 'admin-1', walletUsdtErc20: wallet })
  const projectsFindMany = vi.fn(async (_args: { where: unknown; columns?: unknown }) =>
    (opts.dropProjects ?? []).map((id) => ({ id })),
  )
  const dbtx = {
    select,
    insert,
    update,
    query: {
      projects: { findMany: projectsFindMany },
    },
  }

  const userFindFirst = vi.fn(async (_args: { where: unknown }) => opts.dropUser ?? null)
  const transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(dbtx))
  const preReadWhere = vi.fn(async (_cond: unknown) => opts.preRows ?? rows)
  const preRead = vi.fn((_projection: object) => ({
    from: vi.fn(() => ({ where: preReadWhere })),
  }))
  const db = {
    db: { transaction, select: preRead, query: { users: { findFirst: userFindFirst } } },
  } as unknown as DatabaseService
  const getRates = vi.fn(async () => rate)
  const getRatesForDays = vi.fn(
    async (days: readonly string[], live: unknown) =>
      new Map(days.map((d) => [d, opts.dayRates?.[d] ?? live])),
  )
  const nbu = { getRates, getRatesForDays } as unknown as NbuCurrencyService
  const findPayoutRequest = vi.fn(async () => ({ id: 'read-back' }))
  const payoutRead = { findPayoutRequest } as unknown as PayoutRequestReadService

  return {
    svc: new PayoutRequestService(db, payoutRead, nbu),
    database: db,
    requestValues,
    payoutValues,
    updateSet,
    update,
    insert,
    select,
    forMock,
    transaction,
    userFindFirst,
    selectWhere,
    updateWhere,
    getRates,
    getRatesForDays,
    preReadWhere,
    preRead,
    findPayoutRequest,
    soleAdmin,
    dbtx,
    projectsFindMany,
  }
}

function render(cond: unknown): { sql: string; params: unknown[] } {
  return new PgDialect().sqlToQuery(cond as SQL)
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p
  } catch (e) {
    return (e as HttpException).getResponse
      ? ((e as HttpException).getResponse() as { code?: string }).code
      : undefined
  }
  return undefined
}

describe('PayoutRequestService.createPayoutRequest', () => {
  // SR-809-H-1: several tests below pin the clock beside their fixture dates
  // (see the comment on the happy path). Restoring real timers here rather than
  // in each body keeps the long test bodies readable, and is a no-op for the
  // tests that never fake time.
  afterEach(() => {
    vi.useRealTimers()
  })

  it('rejects every role except SENIOR and DROP before touching anything', async () => {
    for (const role of ['ADMIN', 'JUNIOR', 'HR'] as const) {
      const s = setup()
      await expect(s.svc.createPayoutRequest(['tx-1'], user(role))).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      expect(s.getRates).not.toHaveBeenCalled()
      expect(s.transaction).not.toHaveBeenCalled()
    }
  })

  it('refuses a session under "log in as" with 403 before anything is read, and records the attempt (backlog 216)', async () => {
    const s = setup()
    const auditValues = vi.fn(async (_row: unknown) => [])
    const auditInsert = vi.fn((_table: unknown) => ({ values: auditValues }))
    Object.assign(s.database.db, { insert: auditInsert })

    const error: unknown = await s.svc
      .createPayoutRequest(['tx-1'], { ...user('SENIOR', 'sen-1'), impersonatorId: 'admin-1' })
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(HttpException)
    expect((error as HttpException).getStatus()).toBe(403)
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'PAYOUT_REQUEST_IMPERSONATION',
    })
    expect(auditInsert).toHaveBeenCalledExactlyOnceWith(userAuditLog)
    expect(auditValues).toHaveBeenCalledWith({
      actorId: 'admin-1',
      targetId: 'sen-1',
      action: 'impersonation_denied',
      changes: {
        code: { before: null, after: 'PAYOUT_REQUEST_IMPERSONATION' },
        path: { before: null, after: 'POST /payout-requests' },
      },
    })
    expect(s.preRead).not.toHaveBeenCalled()
    expect(s.getRates).not.toHaveBeenCalled()
    expect(s.transaction).not.toHaveBeenCalled()
  })

  // SR-809-H-1: the clock is pinned beside the fixture dates. These tests are
  // about the "a payout cannot predate its income" bound, and they ran against
  // real time with March-2026 literals — so once the 31-day backdating window
  // existed a SENIOR fixture failed for an unrelated reason (the window), and
  // would otherwise have drifted in and out of passing as the calendar moved.
  // Pinning keeps each one testing the bound it was written for, permanently.
  it('SENIOR happy path: shares, writes and read-back', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-25T12:00:00.000Z'))
    // A stored period unlike its txDate month: the PAYOUT copies the income's period (AC 2).
    const s = setup({
      rows: [income({ amount: '1000', seniorSharePercent: 26, periodMonth: '2026-02' })],
    })
    const out = await s.svc.createPayoutRequest(['tx-1'], user('SENIOR', 'sen-1'), '2026-03-20')

    expect(out).toEqual({ id: 'read-back' })
    expect(s.findPayoutRequest).toHaveBeenCalledWith(
      'new-req',
      expect.objectContaining({ id: 'sen-1' }),
    )
    expect(s.userFindFirst).not.toHaveBeenCalled()
    // company keeps 1 - 26% = 74% of 1000
    expect(s.requestValues).toHaveBeenCalledWith({
      seniorId: 'sen-1',
      incomeAmount: '1000.000000',
      payableAmount: '740.000000',
      contractAddress: '0xadminwallet',
      status: 'PENDING',
    })
    expect(s.updateSet).toHaveBeenCalledWith({
      payoutRequestId: 'new-req',
      status: 'PENDING_PAYMENT',
      updatedAt: expect.any(Date),
    })
    expect(s.payoutValues).toHaveBeenCalledWith({
      type: 'PAYOUT',
      status: 'PENDING_PAYMENT',
      amount: '740.000000',
      currency: 'USDT',
      senderId: 'sen-1',
      receiverLabel: 'CheekyCheeseIT',
      payoutRequestId: 'new-req',
      projectId: 'proj-1',
      txDate: new Date('2026-03-20T00:00:00.000Z'),
      periodMonth: '2026-02',
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
      createdBy: 'sen-1',
    })
  })

  // Manager-role plan PR 7a (AC 2): a batch never mixes income of both sides of the cutoff.
  it('refuses a batch with 2026-11 and 2026-12 income (400), writing nothing', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-25T12:00:00.000Z'))
    const s = setup({
      rows: [
        income({ id: 'a', periodMonth: '2026-11' }),
        income({ id: 'b', periodMonth: '2026-12' }),
      ],
    })
    expect(await codeOf(s.svc.createPayoutRequest(['a', 'b'], user('SENIOR'), '2027-01-20'))).toBe(
      'FINANCE_PAYOUT_MIXED_CUTOFF_PERIODS',
    )
    expect(s.insert).not.toHaveBeenCalled()
  })

  // PR 7a (design §4.4a): the PAYOUT copies the batch's manager snapshot from the incomes.
  it('stamps the PAYOUT with the manager snapshot every income of the batch carries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-25T12:00:00.000Z'))
    const manager = {
      managerId: 'mgr-1',
      managerSharePercent: 20,
      managerSharePercentSource: 'PROJECT',
    }
    const s = setup({
      rows: [
        income({ id: 'a', periodMonth: '2026-12', ...manager }),
        income({ id: 'b', periodMonth: '2027-01', ...manager }),
      ],
    })
    await s.svc.createPayoutRequest(['a', 'b'], user('SENIOR', 'sen-1'), '2027-01-20')
    expect(s.payoutValues).toHaveBeenCalledWith(expect.objectContaining(manager))
  })

  it('an empty batch (a direct call past the DTO) stamps the PAYOUT with its own Kyiv month', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-25T12:00:00.000Z'))
    const s = setup({ rows: [] })
    await s.svc.createPayoutRequest([], user('SENIOR', 'sen-1'), '2026-03-20')
    expect(s.payoutValues).toHaveBeenCalledWith(
      expect.objectContaining({ periodMonth: '2026-03', payoutRequestId: 'new-req' }),
    )
  })

  it('SENIOR without a snapshot keeps the legacy 26%, not the 40% user default', async () => {
    const s = setup({ rows: [income({ seniorSharePercent: null })] })
    await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    expect(s.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ incomeAmount: '1000.000000', payableAmount: '740.000000' }),
    )
  })

  it('SENIOR snapshot of 0 is honoured (not treated as missing)', async () => {
    const s = setup({ rows: [income({ seniorSharePercent: 0 })] })
    await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    expect(s.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ payableAmount: '1000.000000' }),
    )
  })

  it('DROP uses the per-income dropSharePercent snapshot over the user default', async () => {
    const s = setup({
      rows: [income({ type: 'DROP_INCOME', dropSharePercent: 10, seniorSharePercent: 26 })],
      dropUser: { dropSharePercent: 20 },
    })
    await s.svc.createPayoutRequest(['tx-1'], user('DROP', 'drop-1'))
    expect(s.userFindFirst).toHaveBeenCalledTimes(1)
    expect(s.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ seniorId: 'drop-1', payableAmount: '900.000000' }),
    )
  })

  it('DROP without snapshot falls back to the user-level dropSharePercent', async () => {
    const s = setup({
      rows: [income({ type: 'DROP_INCOME', dropSharePercent: null })],
      dropUser: { dropSharePercent: 20 },
    })
    await s.svc.createPayoutRequest(['tx-1'], user('DROP'))
    expect(s.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ payableAmount: '800.000000' }),
    )
  })

  it('DROP without snapshot and without a user default falls back to 5%', async () => {
    const missingUser = setup({
      rows: [income({ type: 'DROP_INCOME', dropSharePercent: null })],
      dropUser: null,
    })
    await missingUser.svc.createPayoutRequest(['tx-1'], user('DROP'))
    expect(missingUser.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ payableAmount: '950.000000' }),
    )
    const nullShare = setup({
      rows: [income({ type: 'DROP_INCOME', dropSharePercent: null })],
      dropUser: { dropSharePercent: null },
    })
    await nullShare.svc.createPayoutRequest(['tx-1'], user('DROP'))
    expect(nullShare.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ payableAmount: '950.000000' }),
    )
  })

  it('converts EUR and UAH to USDT and sums income and company share separately', async () => {
    const s = setup({
      rate: { usdUah: '40', eurUah: '44' },
      rows: [
        income({ id: 'a', amount: '100', currency: 'EUR', seniorSharePercent: 50 }),
        income({ id: 'b', amount: '4000', currency: 'UAH', seniorSharePercent: 50 }),
        income({ id: 'c', amount: '10.5', currency: 'USD', seniorSharePercent: 50 }),
      ],
    })
    await s.svc.createPayoutRequest(['a', 'b', 'c'], user('SENIOR'))
    // EUR 100 -> 110 USDT, UAH 4000 -> 100 USDT, USD 10.5 -> 10.5 USDT; company keeps half
    expect(s.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ incomeAmount: '220.500000', payableAmount: '110.250000' }),
    )
  })

  it('refuses a batch whose size differs from the locked set', async () => {
    const s = setup({ rows: [income()] })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1', 'tx-2'], user('SENIOR')))).toBe(
      'FINANCE_PAYOUT_TRANSACTIONS_UNAVAILABLE',
    )
    expect(s.insert).not.toHaveBeenCalled()
    expect(s.findPayoutRequest).not.toHaveBeenCalled()
  })

  // SR-809-H-1 Scenario 3, at THIS call site. The chosen date lands on the
  // PAYOUT row, and `invoice-creation.service` stamps the invoice from it — a
  // legal document — so an unbounded client value was printable as fact. Pins
  // that the policy call passes the caller's role and the EXECUTED flow: without
  // it the mutation gate leaves `flow: 'EXECUTED'` and the whole options object
  // alive, nothing having observed the difference between EXECUTED and no flow.
  it('refuses a future payout date — the work it settles has already been delivered', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-25T12:00:00.000Z'))
    const s = setup({ rows: [income({ txDate: new Date('2026-03-10T08:00:00.000Z') })] })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR'), '2026-03-26'))).toBe(
      'FINANCE_TX_DATE_IN_FUTURE',
    )
    expect(s.insert).not.toHaveBeenCalled()
  })

  it('refuses a payout date older than the backdating window — a SENIOR is never exempt', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-25T12:00:00.000Z'))
    const s = setup({ rows: [income({ txDate: new Date('2025-11-01T08:00:00.000Z') })] })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR'), '2025-12-01'))).toBe(
      'FINANCE_TX_DATE_TOO_OLD',
    )
    expect(s.insert).not.toHaveBeenCalled()
  })

  it('refuses a payout date before the latest source income date, allows the same day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-12T12:00:00.000Z'))
    const before = setup({ rows: [income({ txDate: new Date('2026-03-10T08:00:00.000Z') })] })
    expect(
      await codeOf(before.svc.createPayoutRequest(['tx-1'], user('SENIOR'), '2026-03-09')),
    ).toBe('FINANCE_PAYOUT_DATE_BEFORE_INCOME')
    expect(before.insert).not.toHaveBeenCalled()
    const same = setup({ rows: [income({ txDate: new Date('2026-03-10T08:00:00.000Z') })] })
    await same.svc.createPayoutRequest(['tx-1'], user('SENIOR'), '2026-03-10')
    expect(same.insert).toHaveBeenCalled()
  })

  // Backlog 338: a NULL-txDate income floors on the KYIV day of createdAt.
  it('a NULL-txDate income floors on the Kyiv day of createdAt in the 21:00-24:00 UTC window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-18T12:00:00.000Z'))
    const rows = () => [income({ txDate: null, createdAt: new Date('2026-03-15T22:30:00.000Z') })]
    const before = setup({ rows: rows() })
    expect(
      await codeOf(before.svc.createPayoutRequest(['tx-1'], user('SENIOR'), '2026-03-15')),
    ).toBe('FINANCE_PAYOUT_DATE_BEFORE_INCOME')
    const onDay = setup({ rows: rows() })
    await onDay.svc.createPayoutRequest(['tx-1'], user('SENIOR'), '2026-03-16')
    expect(onDay.insert).toHaveBeenCalled()
  })

  it('uses the latest of several source dates and falls back to createdAt without txDate', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-18T12:00:00.000Z'))
    const s = setup({
      rows: [
        income({ id: 'a', txDate: new Date('2026-03-01T00:00:00.000Z') }),
        income({ id: 'b', txDate: null, createdAt: new Date('2026-03-15T10:00:00.000Z') }),
        income({ id: 'c', txDate: new Date('2026-03-05T00:00:00.000Z') }),
      ],
    })
    expect(
      await codeOf(s.svc.createPayoutRequest(['a', 'b', 'c'], user('SENIOR'), '2026-03-14')),
    ).toBe('FINANCE_PAYOUT_DATE_BEFORE_INCOME')
    const ok = setup({
      rows: [
        income({ id: 'a', txDate: new Date('2026-03-01T00:00:00.000Z') }),
        income({ id: 'b', txDate: null, createdAt: new Date('2026-03-15T10:00:00.000Z') }),
      ],
    })
    await ok.svc.createPayoutRequest(['a', 'b'], user('SENIOR'), '2026-03-15')
    expect(ok.insert).toHaveBeenCalled()
  })

  // SR-809-M-1 (PR #868): an omitted date resolves to "now", and "now" is still
  // bound by the latest source date — omission is not a way around the check.
  it('without a payout date the effective date (now) is still bound by the source date', async () => {
    const s = setup({ rows: [income({ txDate: new Date('2999-01-01T00:00:00.000Z') })] })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR')))).toBe(
      'FINANCE_PAYOUT_DATE_BEFORE_INCOME',
    )
    expect(s.payoutValues).not.toHaveBeenCalled()
  })

  it('without a payout date, the row uses the current instant when UTC and Kyiv share a day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-25T12:00:00.000Z'))
    try {
      const s = setup({ rows: [income({ txDate: new Date('2020-01-01T00:00:00.000Z') })] })
      await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
      const call = s.payoutValues.mock.calls[0] as unknown as [{ txDate: Date }]
      expect(call[0].txDate.toISOString()).toBe('2026-03-25T12:00:00.000Z')
    } finally {
      vi.useRealTimers()
    }
  })

  it('DROP batches must be single-project; SENIOR batches may span projects', async () => {
    const rows = [
      income({ id: 'a', type: 'DROP_INCOME', projectId: 'p1' }),
      income({ id: 'b', type: 'DROP_INCOME', projectId: 'p2' }),
    ]
    const drop = setup({ rows, dropUser: { dropSharePercent: 5 } })
    expect(await codeOf(drop.svc.createPayoutRequest(['a', 'b'], user('DROP')))).toBe(
      'FINANCE_PAYOUT_SINGLE_PROJECT_ONLY',
    )
    expect(drop.insert).not.toHaveBeenCalled()
    const sameProject = setup({
      rows: [
        income({ id: 'a', type: 'DROP_INCOME', projectId: 'p1' }),
        income({ id: 'b', type: 'DROP_INCOME', projectId: 'p1' }),
      ],
    })
    await sameProject.svc.createPayoutRequest(['a', 'b'], user('DROP'))
    expect(sameProject.insert).toHaveBeenCalled()
    const senior = setup({
      rows: [income({ id: 'a', projectId: 'p1' }), income({ id: 'b', projectId: 'p2' })],
    })
    await senior.svc.createPayoutRequest(['a', 'b'], user('SENIOR'))
    expect(senior.payoutValues).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1' }))
  })

  // Manager-role plan PR 5b (AC 4): the drop payout splits a mixed-% batch by native amounts.
  describe('mixed share snapshots across currencies (PR 5b)', () => {
    const snap = { seniorSharePercent: 26, dropSharePercent: 10 }
    const mixedRows = (currency = 'EUR') => [
      income({ id: 'a', ...snap, projectId: 'proj-1' }),
      income({ id: 'b', ...snap, seniorSharePercent: 30, currency, projectId: 'proj-2' }),
    ]

    it('refuses a batch the drop payout would split, when it touches a drop project', async () => {
      const s = setup({ rows: mixedRows(), dropProjects: ['proj-2'] })
      expect(await codeOf(s.svc.createPayoutRequest(['a', 'b'], user('SENIOR')))).toBe(
        'FINANCE_PAYOUT_MIXED_SHARE_CURRENCIES',
      )
      expect(s.insert).not.toHaveBeenCalled()
      const where = render(s.projectsFindMany.mock.calls[0]![0].where)
      expect(where.sql).toContain('"projects"."drop_id" is not null')
      expect(where.params).toEqual(['proj-1', 'proj-2'])
      // Only the id is read: the guard needs a count, not project data.
      expect(s.projectsFindMany.mock.calls[0]![0].columns).toEqual({ id: true })
    })

    it('accepts a SENIOR batch across non-drop projects in two currencies (SPEC-M-1)', async () => {
      const s = setup({ rows: mixedRows() })
      await s.svc.createPayoutRequest(['a', 'b'], user('SENIOR'))
      expect(s.projectsFindMany).toHaveBeenCalledOnce()
      expect(s.insert).toHaveBeenCalled()
    })

    it('one currency class (USD = USDT) is never refused and reads no project', async () => {
      const s = setup({ rows: mixedRows('USD'), dropProjects: ['proj-2'] })
      await s.svc.createPayoutRequest(['a', 'b'], user('SENIOR'))
      expect(s.projectsFindMany).not.toHaveBeenCalled()
      expect(s.insert).toHaveBeenCalled()
    })

    it('incomes without a project read no project and are not refused', async () => {
      const rows = mixedRows().map((r) => ({ ...r, projectId: null }))
      const s = setup({ rows, dropProjects: ['proj-2'] })
      await s.svc.createPayoutRequest(['a', 'b'], user('SENIOR'))
      expect(s.projectsFindMany).not.toHaveBeenCalled()
      expect(s.insert).toHaveBeenCalled()
    })

    it('equal percents with different sources across currencies are two groups (CR-M-1)', async () => {
      const rows = [
        income({ id: 'a', ...snap, seniorSharePercentSource: 'PROJECT', projectId: 'proj-1' }),
        income({
          id: 'b',
          ...snap,
          seniorSharePercentSource: 'TEAM',
          currency: 'UAH',
          projectId: 'proj-1',
        }),
      ]
      const s = setup({ rows, dropProjects: ['proj-1'] })
      expect(await codeOf(s.svc.createPayoutRequest(['a', 'b'], user('SENIOR')))).toBe(
        'FINANCE_PAYOUT_MIXED_SHARE_CURRENCIES',
      )
    })
  })

  // AC 2 (SPEC-M-3): a SENIOR_INCOME on a project without a drop, as createSeniorIncome stamps it
  // (senior% 30, drop% 0), pays the company gross × (1 − senior% − drop%), money-exact. 30, not
  // the legacy 26 fallback (LEGACY_SNAPSHOT_SENIOR_SHARE_PERCENT, also the caller's own share): the payable must
  // come from the row snapshot.
  it('AC 2: a non-drop SENIOR_INCOME pays the company gross × (1 − senior%)', async () => {
    const s = setup({
      rows: [income({ amount: '1000.01', seniorSharePercent: 30, dropSharePercent: 0 })],
    })
    await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    const values = s.requestValues.mock.calls[0] as unknown as [Record<string, string>]
    // 1000.01 × (1 − 0.30 − 0) = 700.007
    expect(values[0]).toMatchObject({ incomeAmount: '1000.010000', payableAmount: '700.007000' })
  })

  it('refuses with 400 FINANCE_ADMIN_WALLET_NOT_SET when the admin wallet is missing or blank', async () => {
    for (const wallet of [null, '']) {
      const s = setup({ wallet })
      const p = s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
      await expect(p).rejects.toMatchObject({ status: 400 })
      expect(await codeOf(p)).toBe('FINANCE_ADMIN_WALLET_NOT_SET')
      expect(s.insert).not.toHaveBeenCalled()
      expect(s.update).not.toHaveBeenCalled()
    }
  })

  it('resolves the sole admin inside the write transaction (no company account read)', async () => {
    const s = setup()
    await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    expect(s.soleAdmin).toHaveBeenCalledTimes(1)
    expect(s.soleAdmin).toHaveBeenCalledWith(s.dbtx)
  })

  it('propagates FINANCE_SOLE_ADMIN_REQUIRED and writes nothing', async () => {
    const s = setup()
    s.soleAdmin.mockRejectedValue(new HttpException({ code: 'FINANCE_SOLE_ADMIN_REQUIRED' }, 409))
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR')))).toBe(
      'FINANCE_SOLE_ADMIN_REQUIRED',
    )
    expect(s.insert).not.toHaveBeenCalled()
  })

  it('refuses a cross-currency batch on a stale rate with no rate date, before any write', async () => {
    const s = setup({
      rate: { usdUah: '40', eurUah: '44', stale: true },
      rows: [income({ currency: 'EUR' })],
    })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR')))).toBe(
      'FINANCE_NBU_RATE_UNAVAILABLE',
    )
    expect(s.insert).not.toHaveBeenCalled()
    expect(s.update).not.toHaveBeenCalled()
  })

  it('accepts a stale rate that carries a real publication date, and non-stale rates', async () => {
    const withDate = setup({
      rate: { usdUah: '40', eurUah: '44', stale: true, rateDate: '2026-03-06' },
      rows: [income({ currency: 'UAH', amount: '400', seniorSharePercent: 0 })],
    })
    await withDate.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    expect(withDate.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ incomeAmount: '10.000000' }),
    )
    const fresh = setup({
      rate: { usdUah: '40', eurUah: '44', stale: false },
      rows: [income({ currency: 'EUR' })],
    })
    await fresh.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    expect(fresh.insert).toHaveBeenCalled()
  })

  it('USDT/USD-only batches go through on a stale rate with no date', async () => {
    const s = setup({
      rate: { usdUah: '40', eurUah: '44', stale: true },
      rows: [income({ currency: 'USDT' }), income({ id: 'tx-2', currency: 'USD' })],
    })
    await s.svc.createPayoutRequest(['tx-1', 'tx-2'], user('SENIOR'))
    expect(s.insert).toHaveBeenCalled()
  })

  it('fetches the NBU snapshot once, before opening the transaction', async () => {
    const s = setup()
    const order: string[] = []
    s.getRates.mockImplementation(async () => {
      order.push('rates')
      return { usdUah: '40', eurUah: '44' }
    })
    s.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      order.push('transaction')
      return fn({
        select: s.select,
        insert: s.insert,
        update: s.update,
        query: {},
      })
    })
    await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    expect(order).toEqual(['rates', 'transaction'])
    expect(s.getRates).toHaveBeenCalledTimes(1)
  })

  // Manager-role plan PR 7b part 3 (AC 9): each income converts at the NBU rate of its own
  // business day. Today's rate (40 / 44) would give income 100 + 110 = 210.
  it('AC 9: converts each income at its own day rate, prefetched in one batch', async () => {
    const s = setup({
      rows: [
        income({ id: 'a', currency: 'UAH', amount: '4000', seniorSharePercent: 25 }),
        income({
          id: 'b',
          currency: 'EUR',
          amount: '100',
          seniorSharePercent: 25,
          txDate: new Date('2026-03-12T00:00:00.000Z'),
        }),
      ],
      dayRates: {
        '20260310': { usdUah: '80', eurUah: '90', stale: false, rateDate: '2026-03-10' },
        '20260312': { usdUah: '40', eurUah: '50', stale: false, rateDate: '2026-03-12' },
      },
    })
    await s.svc.createPayoutRequest(['a', 'b'], user('SENIOR'))
    // income: 4000 / 80 = 50, 100 × 50 / 40 = 125 → 175; payable 75 %: 37.5 + 93.75 = 131.25.
    expect(s.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ incomeAmount: '175.000000', payableAmount: '131.250000' }),
    )
    expect(s.getRatesForDays).toHaveBeenCalledTimes(1)
    expect(s.getRatesForDays).toHaveBeenCalledWith(
      ['20260310', '20260312'],
      expect.objectContaining({ usdUah: '40', eurUah: '44' }),
    )
  })

  it('AC 9: refuses a day priced by a stand-in (stale, no rate date) even on a fresh live rate', async () => {
    const s = setup({
      rows: [income({ currency: 'UAH' })],
      dayRates: { '20260310': { usdUah: '40', eurUah: '44', stale: true } },
    })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR')))).toBe(
      'FINANCE_NBU_RATE_UNAVAILABLE',
    )
    expect(s.insert).not.toHaveBeenCalled()
  })

  it('AC 9: refuses a locked row whose day was not prefetched, without asking NBU under the lock', async () => {
    const s = setup({
      preRows: [income({ currency: 'USDT' })],
      rows: [income({ currency: 'UAH' })],
    })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR')))).toBe(
      'FINANCE_NBU_RATE_UNAVAILABLE',
    )
    expect(s.getRatesForDays).not.toHaveBeenCalled()
    expect(s.insert).not.toHaveBeenCalled()
  })

  it('AC 9: a USDT/USD batch asks NBU for no day and stays byte-exact', async () => {
    const s = setup({
      rows: [
        income({ amount: '1000.01', seniorSharePercent: 30 }),
        income({ id: 'tx-2', currency: 'USD', amount: '10', seniorSharePercent: 30 }),
      ],
    })
    await s.svc.createPayoutRequest(['tx-1', 'tx-2'], user('SENIOR'))
    expect(s.getRatesForDays).not.toHaveBeenCalled()
    expect(s.requestValues).toHaveBeenCalledWith(
      expect.objectContaining({ incomeAmount: '1010.010000', payableAmount: '707.007000' }),
    )
  })

  // PR #1606 SO-5: the pre-read prices only rows the lock would accept — an already-paid-out,
  // soft-deleted, unvalidated or other-type income costs no rate fetch.
  it('pre-reads only the batchable candidates, with the lock predicate, before the transaction', async () => {
    const s = setup()
    await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    const { sql: text, params } = render(s.preReadWhere.mock.calls[0]![0])
    expect(text).toContain('"id" in')
    expect(text).toContain('"type" =')
    expect(text).toContain('"status" =')
    expect(text).toContain('"receiver_id" =')
    expect(text).toContain('"payout_request_id" is null')
    expect(text).toContain('"deleted_at" is null')
    expect(params).toEqual(['tx-1', 'SENIOR_INCOME', 'VALIDATED', 'senior-id'])
    expect(s.selectWhere.mock.calls[0]![0]).toBe(s.preReadWhere.mock.calls[0]![0])
    // the day batch needs exactly the id, the currency and the business day
    expect(Object.keys(s.preRead.mock.calls[0]![0]).sort()).toEqual(['currency', 'id', 'txDate'])
    expect(s.preReadWhere.mock.invocationCallOrder[0]).toBeLessThan(
      s.transaction.mock.invocationCallOrder[0]!,
    )
  })

  it('SO-5: an already-paid-out or deleted UAH income the predicate drops costs no rate fetch', async () => {
    const s = setup({ rows: [], preRows: [] })
    expect(await codeOf(s.svc.createPayoutRequest(['tx-1'], user('SENIOR')))).toBe(
      'FINANCE_PAYOUT_TRANSACTIONS_UNAVAILABLE',
    )
    expect(s.getRatesForDays).not.toHaveBeenCalled()
    expect(s.insert).not.toHaveBeenCalled()
  })

  it('AC 9: the pre-read fails loud, naming itself, on a NULL txDate it must price', async () => {
    const s = setup({ preRows: [income({ id: 'tx-null', currency: 'UAH', txDate: null })] })
    await expect(s.svc.createPayoutRequest(['tx-null'], user('SENIOR'))).rejects.toThrow(
      'createPayoutRequest: transaction tx-null has a NULL tx_date',
    )
    expect(s.transaction).not.toHaveBeenCalled()
  })

  it('locks the candidate rows FOR UPDATE and links exactly the locked ids', async () => {
    const s = setup({ rows: [income({ id: 'locked-1' }), income({ id: 'locked-2' })] })
    await s.svc.createPayoutRequest(['x', 'y'], user('SENIOR'))
    expect(s.forMock).toHaveBeenCalledWith('update')
    expect(s.update).toHaveBeenCalledTimes(1)
  })

  it('stores a null projectId on the PAYOUT row when the first income has none', async () => {
    const s = setup({ rows: [income({ projectId: null })] })
    await s.svc.createPayoutRequest(['tx-1'], user('SENIOR'))
    expect(s.payoutValues).toHaveBeenCalledWith(expect.objectContaining({ projectId: null }))
  })
})

describe('PayoutRequestService.createPayoutRequest predicates', () => {
  it('locks SENIOR_INCOME rows for a SENIOR with the full candidate predicate', async () => {
    const s = setup()
    await s.svc.createPayoutRequest(['tx-a'], user('SENIOR', 'sen-1'))
    const { sql: text, params } = render(s.selectWhere.mock.calls[0]![0])
    expect(params).toEqual(['tx-a', 'SENIOR_INCOME', 'VALIDATED', 'sen-1'])
    expect(text).toContain('"payout_request_id" is null')
    expect(text).toContain('"deleted_at" is null')
  })

  it('locks DROP_INCOME rows for a DROP and reads the user default by id', async () => {
    const s = setup({ rows: [income({ type: 'DROP_INCOME' })], dropUser: { dropSharePercent: 5 } })
    await s.svc.createPayoutRequest(['tx-a'], user('DROP', 'drop-1'))
    expect(render(s.selectWhere.mock.calls[0]![0]).params).toEqual([
      'tx-a',
      'DROP_INCOME',
      'VALIDATED',
      'drop-1',
    ])
    const lookup = render(s.userFindFirst.mock.calls[0]![0].where)
    expect(lookup.params).toEqual(['drop-1'])
  })

  it('links exactly the locked ids, not the caller-supplied ones', async () => {
    const s = setup({ rows: [income({ id: 'locked-1' }), income({ id: 'locked-2' })] })
    await s.svc.createPayoutRequest(['req-1', 'req-2'], user('SENIOR'))
    expect(render(s.updateWhere.mock.calls[0]![0]).params).toEqual(['locked-1', 'locked-2'])
  })
})
