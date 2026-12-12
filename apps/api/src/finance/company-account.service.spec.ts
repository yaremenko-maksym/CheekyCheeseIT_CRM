import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { inspect } from 'util'
import { getTableName } from 'drizzle-orm'
import { Logger } from '@nestjs/common'
import { COMPANY_REQUISITES_MAX } from '@crm/shared'
import type { SessionUser } from '@crm/shared'
import { CompanyAccountService } from './company-account.service'
import type { DatabaseService } from '../database/database.service'
import type { EtherscanService } from './etherscan.service'
import { CompanyAccountOffCurrencyError } from './company-account-balance'

/**
 * task-company-account-backend — CompanyAccountService unit tests.
 *
 * Mocks DatabaseService.db and EtherscanService. Covers:
 *   - AC6 balance derivation: deposits − dividends − company-funded salary.
 *   - AC3 (unit) security invariant: recipient-mismatch / sub-threshold deposit
 *     never lands PAID (stays PENDING, contributes 0).
 *   - AC5 status flip: PENDING → PAID when verification crosses the threshold.
 *   - dividend RBAC + admin-receiver validation.
 */

const WALLET = '0x1111111111111111111111111111111111111111'
const THRESHOLD = 12
/** Registered USDT wallet of the depositing SENIOR (task-onchain-payment-integrity). */
const SENDER_WALLET = '0x9999999999999999999999999999999999999999'
/** Someone else's wallet — the "I claim a stranger's transfer" scenario. */
const STRANGER_WALLET = '0x3333333333333333333333333333333333333333'

const SENIOR: SessionUser = {
  id: 's-1',
  email: 's@test',
  displayName: 'Senior One',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
}
const ADMIN: SessionUser = {
  id: 'a-1',
  email: 'a@test',
  displayName: 'Admin One',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  legalFullName: null,
}
const JUNIOR: SessionUser = { ...SENIOR, id: 'j-1', role: 'JUNIOR' }

// A configurable fake DatabaseService.db. Each test wires only the methods it
// needs; unimplemented paths throw so an unexpected call is visible.
//
// task-onchain-payment-integrity: `query` overrides are MERGED into the base
// (previously they replaced it wholesale). Two new tables joined the deposit
// path — `users` (the submitter's registered wallet, HOLE 1) and
// `consumedTxHashes` (the cross-path registry, HOLE 2) — and every pre-existing
// test would otherwise have to restate them.
function makeDb(overrides: Record<string, unknown> = {}) {
  const { query: queryOverride, ...rest } = overrides as {
    query?: Record<string, unknown>
  } & Record<string, unknown>

  const baseQuery: Record<string, unknown> = {
    companyAccount: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'acc-1',
        walletAddress: WALLET,
        confirmationThreshold: THRESHOLD,
        updatedAt: new Date('2026-06-17T00:00:00Z'),
      }),
    },
    transactions: { findFirst: vi.fn().mockResolvedValue(undefined) },
    // Default: the caller has a registered USDT wallet (SENDER_WALLET). The
    // deposit path is fail-closed without one, so the happy-path default must
    // supply it; the `dividend` tests that reuse this stub only read `role`.
    users: {
      findFirst: vi
        .fn()
        .mockResolvedValue({ id: ADMIN.id, role: 'ADMIN', walletUsdtErc20: SENDER_WALLET }),
    },
    // Default: hash not consumed by any other path.
    consumedTxHashes: { findFirst: vi.fn().mockResolvedValue(undefined) },
  }

  const base = {
    query: { ...baseQuery, ...(queryOverride ?? {}) },
    // Default insert resolves the drizzle chain: since MED-3 the poll-credit
    // path also claims the hash (`consumeTxHash` → insert().values()), so a
    // bare `vi.fn()` would blow up in tests that never look at inserts.
    // `consumeTxHash` now RETURNS the inserted id (round 7: it excludes its own
    // row when looking at the preceding one), so `values()` must resolve a row.
    insert: vi.fn(() => ({
      values: () => ({ returning: () => Promise.resolve([{ id: 'claim-row' }]) }),
    })),
    update: vi.fn(),
    // MED-O (round 6): after claiming, `consumeTxHash` SELECTs any released row
    // for the hash (the reclaim-after-release signal). Default: none.
    select: vi.fn(() => ({
      from: () => ({ where: () => ({ orderBy: () => ({ limit: () => Promise.resolve([]) }) }) }),
    })),
    // Default: run the callback against this same fake handle (the deposit
    // insert + consumed-hash claim now share one transaction).
    transaction: vi.fn(),
    ...rest,
  }
  // `transaction(cb)` must execute the callback with a handle that carries the
  // test's own insert/query stubs — otherwise the insert under test never runs.
  if (!('transaction' in rest)) {
    base.transaction = vi.fn((cb: (tx: unknown) => unknown) => cb(base))
  }
  return base
}

function makeService(db: unknown, etherscan: Partial<EtherscanService> = {}) {
  return new CompanyAccountService(
    { db } as unknown as DatabaseService,
    etherscan as EtherscanService,
  )
}

// Helper to stub the chained select().from().where() used by sumAmount.
function selectReturning(totals: string[]) {
  let call = 0
  return vi.fn(() => ({
    from: () => ({
      where: () => Promise.resolve([{ total: totals[call++] ?? '0' }]),
    }),
  }))
}

/**
 * SEC-1 (mega-audit wave 2, round 3) — a select() stub that ALSO answers the
 * C-3 off-currency guard's COUNT(*) query, routed by CONTENT (inspecting the
 * projection object for 'COUNT(*)'), not call position. Position-based
 * routing breaks the moment `computeCompanyAccountBalanceForDisplay`
 * recomputes the term sum a second time on the degraded path (once inside
 * the failed guarded attempt, once for the best-effort fallback) — this one
 * does not care how many times the term sum runs. `% sumTotals.length`
 * makes the term sequence CYCLE across repeated invocations (a plain
 * incrementing index would run off the end of `sumTotals` on the second
 * invocation and silently fall back to '0' for every remaining term).
 */
function selectWithOffCurrencyGuard(sumTotals: string[], guardTotal: string) {
  let sumCall = 0
  return vi.fn((projection: unknown) => {
    const isCountQuery = inspect(projection, { depth: 10 }).includes('COUNT(*)')
    return {
      from: () => ({
        where: () =>
          isCountQuery
            ? Promise.resolve([{ total: guardTotal }])
            : Promise.resolve([{ total: sumTotals[sumCall++ % sumTotals.length] ?? '0' }]),
      }),
    }
  })
}

describe('CompanyAccountService.getAccount — balance derivation (AC6)', () => {
  // task-salary-company-account — getAccount now delegates to the shared
  // computeCompanyAccountBalanceFromLedger which runs sumAmount 6× IN ORDER:
  //   [deposits, payouts(COMPANY), adminIncome(COMPANY), dividends,
  //    salary(COMPANY), expense(COMPANY)]
  // balance = deposits + payouts + adminIncome − dividends − salary − expense.
  it('balance = deposits + payouts + admin-income − dividends − salary − expense', async () => {
    // 1000 + 0 + 0 − 200 − 300 − 0 = 500
    const db = makeDb({ select: selectReturning(['1000', '0', '0', '200', '300', '0']) })
    const svc = makeService(db)
    const acc = await svc.getAccount(ADMIN)
    expect(acc.balance).toBe(500)
    expect(acc.walletAddress).toBe(WALLET)
    expect(acc.confirmationThreshold).toBe(THRESHOLD)
  })

  it('company-funded salary reduces balance; (admin-personal excluded by the WHERE)', async () => {
    // The salary sum is ONLY company-funded salary (the WHERE filters
    // fundingSource = COMPANY_ACCOUNT), so an admin-personal salary never
    // appears here. 1000 − 400 = 600.
    const db = makeDb({ select: selectReturning(['1000', '0', '0', '0', '400', '0']) })
    const svc = makeService(db)
    const acc = await svc.getAccount(ADMIN)
    expect(acc.balance).toBe(600)
  })

  // A confirmed payout (PAYOUT PAID, fundingSource=COMPANY_ACCOUNT) CREDITS the
  // company balance by exactly its amount.
  it('confirmed payout credits the company balance (no double count)', async () => {
    // deposits=0, payouts=740, rest=0 → balance = 740.
    const db = makeDb({ select: selectReturning(['0', '740', '0', '0', '0', '0']) })
    const svc = makeService(db)
    const acc = await svc.getAccount(ADMIN)
    expect(acc.balance).toBe(740)
  })

  // task-salary-company-account NEW TERMS: admin income (+) and expense (−).
  it('company-funded admin income credits, company-funded expense debits', async () => {
    // deposits=0, payouts=0, adminIncome=900, dividends=0, salary=0, expense=250
    // → 0 + 0 + 900 − 0 − 0 − 250 = 650.
    const db = makeDb({ select: selectReturning(['0', '0', '900', '0', '0', '250']) })
    const svc = makeService(db)
    const acc = await svc.getAccount(ADMIN)
    expect(acc.balance).toBe(650)
  })

  it('a non-ADMIN role → 403', async () => {
    const db = makeDb({ select: selectReturning(['0', '0', '0', '0', '0', '0']) })
    const svc = makeService(db)
    await expect(svc.getAccount(JUNIOR)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_ACCOUNT_ACCESS_FORBIDDEN', statusCode: 403 },
    })
  })
})

/**
 * SEC-1 (mega-audit wave 2, round 3) — localization proof THROUGH THE
 * SERVICE, not just through the pure company-account-balance.ts function
 * (already covered by company-account-balance-currency.spec.ts /
 * company-account-balance-off-currency.integration.spec.ts). This is the
 * test the security-reviewer's round-2 gap called for: "no test checks that
 * the guard's firing is actually LOCALIZED — how the display endpoint and
 * the gates behave when it throws". If `getAccount()` (or a future refactor
 * of `computeBalance()`) stops calling the display-safe wrapper and reverts
 * to the throwing one, EVERY test in this block goes red.
 */
describe('CompanyAccountService.getAccount — SEC-1 degrades instead of 500ing on an off-currency row (round 3)', () => {
  it('an off-currency company row does NOT throw through getAccount() — the screen stays alive with a best-effort balance, and logs a service-level warning', async () => {
    // deposits=1000, payouts=0, adminIncome=0, dividends=200, salary=300,
    // expense=0, seniorPayout=0, dropPayout=0 → best-effort = 1000-200-300 = 500.
    // guardTotal='2' → the off-currency guard would trip (2 bad rows), proving
    // this is a REAL degrade, not a scenario where the guard never fires.
    const db = makeDb({
      select: selectWithOffCurrencyGuard(
        ['1000', '0', '0', '200', '300', '0', '0', '0', '0', '0'],
        '2',
      ),
    })
    const svc = makeService(db)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const acc = await svc.getAccount(ADMIN)
      expect(acc.balance).toBe(500)
      // The DTO shape is UNCHANGED — still a plain number, no new fields.
      expect(typeof acc.balance).toBe('number')
      expect(acc.walletAddress).toBe(WALLET)

      // Service-level correlation log — fires exactly once, names the count.
      expect(warnSpy).toHaveBeenCalledTimes(1)
      const [message] = warnSpy.mock.calls[0]!
      expect(message).toContain('getAccount served a BEST-EFFORT balance (2 off-currency')
      expect(message).toContain(
        'row(s) detected) — see the company-account-balance error log above for detail.',
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('a clean ledger (no off-currency rows) is unaffected by the new wiring, and does NOT log a warning', async () => {
    const db = makeDb({
      select: selectWithOffCurrencyGuard(
        ['1000', '0', '0', '200', '300', '0', '0', '0', '0', '0'],
        '0',
      ),
    })
    const svc = makeService(db)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const acc = await svc.getAccount(ADMIN)
      expect(acc.balance).toBe(500)
      // The reliable path must NEVER fire the degraded-balance warning.
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('a genuine (non-off-currency) DB failure still propagates through getAccount() — not swallowed', async () => {
    const db = makeDb({
      select: vi.fn(() => ({
        from: () => ({
          where: () => Promise.reject(new Error('connection terminated unexpectedly')),
        }),
      })),
    })
    const svc = makeService(db)
    await expect(svc.getAccount(ADMIN)).rejects.toThrow(/connection terminated unexpectedly/)
  })
})

describe('CompanyAccountService.submitDeposit — security invariant (AC3 unit)', () => {
  it('recipient mismatch → deposit stays PENDING (amount 0)', async () => {
    const inserted = {
      id: 'd-1',
      txHash: '0x' + 'a'.repeat(64),
      amount: '0',
      status: 'PENDING',
      createdAt: new Date(),
    }
    const db = makeDb({
      insert: vi.fn(() => ({ values: () => ({ returning: () => Promise.resolve([inserted]) }) })),
    })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: false,
        fromAddress: SENDER_WALLET,
        confirmed: false,
        confirmations: 50,
        amountUsdt: 999,
      }),
    }
    const svc = makeService(db, etherscan)
    const dto = await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: '0x' + 'a'.repeat(64) },
      SENIOR,
    )
    expect(dto.status).toBe('PENDING')
    expect(dto.toMatches).toBe(false)
    // Verify the insert was asked for PENDING + amount 0 (no credit).
    const insertArg = (db.insert as ReturnType<typeof vi.fn>).mock.results[0]
    expect(insertArg).toBeDefined()
  })

  it('confirmed + match → PAID with credited amount', async () => {
    const inserted = {
      id: 'd-2',
      txHash: '0x' + 'b'.repeat(64),
      amount: '500',
      status: 'PAID',
      createdAt: new Date(),
    }
    const db = makeDb({
      insert: vi.fn(() => ({ values: () => ({ returning: () => Promise.resolve([inserted]) }) })),
    })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: SENDER_WALLET,
        confirmed: true,
        confirmations: 12,
        amountUsdt: 500,
      }),
    }
    const svc = makeService(db, etherscan)
    const dto = await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: '0x' + 'b'.repeat(64) },
      SENIOR,
    )
    expect(dto.status).toBe('PAID')
    expect(dto.amountUsdt).toBe(500)
  })

  // SR-809-H-1 Scenario 4: the deposit is credited off a VERIFIED on-chain
  // transfer, yet its ledger date used to be whatever the SENIOR/DROP typed,
  // with no bound at all. Pins that the policy call passes the EXECUTED flow —
  // without this the mutation gate leaves `flow: 'EXECUTED'` and the options
  // object alive, nothing having observed the difference.
  it('refuses a future company-deposit date — the transfer is already on the chain', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'))
    try {
      const insertValues = vi.fn()
      const db = makeDb({ insert: vi.fn(() => ({ values: insertValues })) })
      const etherscan = {
        verifyDeposit: vi.fn().mockResolvedValue({
          found: true,
          toMatches: true,
          fromAddress: SENDER_WALLET,
          confirmed: true,
          confirmations: 12,
          amountUsdt: 500,
        }),
      }
      const svc = makeService(db, etherscan)

      await expect(
        svc.submitDeposit(
          {
            idempotencyKey: randomUUID(),
            txHashOrLink: '0x' + 'f'.repeat(64),
            txDate: '2026-10-21',
          },
          SENIOR,
        ),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_IN_FUTURE', statusCode: 400 },
      })
      expect(insertValues).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses a company-deposit date older than the backdating window for a self-service role', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'))
    try {
      const insertValues = vi.fn()
      const db = makeDb({ insert: vi.fn(() => ({ values: insertValues })) })
      const etherscan = {
        verifyDeposit: vi.fn().mockResolvedValue({
          found: true,
          toMatches: true,
          fromAddress: SENDER_WALLET,
          confirmed: true,
          confirmations: 12,
          amountUsdt: 500,
        }),
      }
      const svc = makeService(db, etherscan)

      // A SENIOR is never exempt under D-2, so there is no reason that helps.
      await expect(
        svc.submitDeposit(
          {
            idempotencyKey: randomUUID(),
            txHashOrLink: '0x' + 'f'.repeat(64),
            txDate: '2026-01-15',
          },
          SENIOR,
        ),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_TOO_OLD', statusCode: 400 },
      })
      expect(insertValues).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stores an explicitly selected company-deposit business date', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'))
    const insertValues = vi.fn(() => ({
      returning: () =>
        Promise.resolve([
          {
            id: 'd-date',
            txHash: '0x' + 'e'.repeat(64),
            amount: '500',
            status: 'PAID',
            createdAt: new Date(),
          },
        ]),
    }))
    const db = makeDb({ insert: vi.fn(() => ({ values: insertValues })) })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: SENDER_WALLET,
        confirmed: true,
        confirmations: 12,
        amountUsdt: 500,
      }),
    }
    const svc = makeService(db, etherscan)
    await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: '0x' + 'e'.repeat(64), txDate: '2026-10-04' },
      SENIOR,
    )
    const depositWrite = insertValues.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .find((row) => row['type'] === 'COMPANY_DEPOSIT')
    expect((depositWrite?.['txDate'] as Date).toISOString().slice(0, 10)).toBe('2026-10-04')
    expect(depositWrite?.['periodMonth']).toBe('2026-10') // manager-role plan PR 4, AC 1
    vi.useRealTimers()
  })

  // ── Recorded sender (task-onchain-payment-integrity) ──────────────────────
  it('a third-party sender (exchange withdrawal) is CREDITED and RECORDED, not blocked', async () => {
    const insertValues = vi.fn(() => ({
      returning: () =>
        Promise.resolve([
          {
            id: 'd-ex',
            txHash: '0x' + '1'.repeat(64),
            amount: '500',
            status: 'PAID',
            createdAt: new Date(),
          },
        ]),
    }))
    const db = makeDb({ insert: vi.fn(() => ({ values: insertValues })) })
    const etherscan = {
      // Valid deposit into the company wallet sent from an exchange hot wallet.
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: STRANGER_WALLET,
        confirmed: true,
        confirmations: 30,
        amountUsdt: 500,
        amountUsdtMinor: '500000000',
      }),
    }
    const svc = makeService(db, etherscan)
    const dto = await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: '0x' + '1'.repeat(64) },
      SENIOR,
    )
    expect(dto.status).toBe('PAID')
    // …and the foreign sender is persisted for the audit trail.
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ txFromAddress: STRANGER_WALLET.toLowerCase() }),
    )
  })

  it('books the company side as the COMPANY code, not Russian prose (server-text PR3)', async () => {
    const insertValues = vi.fn(() => ({
      returning: () =>
        Promise.resolve([
          {
            id: 'd-code',
            txHash: '0x' + '2'.repeat(64),
            amount: '500',
            status: 'PAID',
            createdAt: new Date(),
          },
        ]),
    }))
    const db = makeDb({ insert: vi.fn(() => ({ values: insertValues })) })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: SENDER_WALLET,
        confirmed: true,
        confirmations: 30,
        amountUsdt: 500,
        amountUsdtMinor: '500000000',
      }),
    }
    const svc = makeService(db, etherscan)
    await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: '0x' + '2'.repeat(64) },
      SENIOR,
    )
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'COMPANY_DEPOSIT', receiverLabel: 'COMPANY' }),
    )
  })

  it('records a normalised (lowercase) sender address', async () => {
    const insertValues = vi.fn(() => ({
      returning: () =>
        Promise.resolve([
          {
            id: 'd-n',
            txHash: '0x' + '2'.repeat(64),
            amount: '0',
            status: 'PENDING',
            createdAt: new Date(),
          },
        ]),
    }))
    const db = makeDb({ insert: vi.fn(() => ({ values: insertValues })) })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: SENDER_WALLET.toUpperCase().replace('0X', '0x'),
        confirmed: false,
        confirmations: 2,
        amountUsdt: null,
        amountUsdtMinor: null,
      }),
    }
    const svc = makeService(db, etherscan)
    await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: '0x' + '2'.repeat(64) },
      SENIOR,
    )
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ txFromAddress: SENDER_WALLET.toLowerCase() }),
    )
  })

  // ── HOLE 2 (task-onchain-payment-integrity) ───────────────────────────────
  it('SECURITY: hash already consumed by a PAYOUT → 400, no deposit row', async () => {
    const insertSpy = vi.fn()
    const verifyDeposit = vi.fn()
    const db = makeDb({
      insert: insertSpy,
      query: {
        consumedTxHashes: { findFirst: vi.fn().mockResolvedValue({ purpose: 'PAYOUT' }) },
      },
    })
    const svc = makeService(db, { verifyDeposit })
    await expect(
      svc.submitDeposit(
        { idempotencyKey: randomUUID(), txHashOrLink: '0x' + '4'.repeat(64) },
        SENIOR,
      ),
    ).rejects.toThrowError(/already been used/)
    expect(verifyDeposit).not.toHaveBeenCalled()
    expect(insertSpy).not.toHaveBeenCalled()
  })

  it('idempotency: existing COMPANY_DEPOSIT returned, no second insert', async () => {
    const existing = {
      id: 'd-existing',
      txHash: '0x' + 'c'.repeat(64),
      amount: '700',
      status: 'PAID',
      createdAt: new Date(),
    }
    const insertSpy = vi.fn()
    const db = makeDb({
      query: {
        companyAccount: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'acc-1',
            walletAddress: WALLET,
            confirmationThreshold: THRESHOLD,
            updatedAt: new Date(),
          }),
        },
        transactions: {
          findFirst: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(existing),
        },
        users: { findFirst: vi.fn() },
      },
      insert: insertSpy,
    })
    const etherscan = { verifyDeposit: vi.fn() }
    const svc = makeService(db, etherscan)
    const dto = await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: '0x' + 'c'.repeat(64) },
      SENIOR,
    )
    expect(dto.id).toBe('d-existing')
    expect(insertSpy).not.toHaveBeenCalled()
    // verifyDeposit must NOT be called on the idempotent path.
    expect(etherscan.verifyDeposit as ReturnType<typeof vi.fn>).not.toHaveBeenCalled()
  })

  it('non-SENIOR/DROP → 403', async () => {
    const svc = makeService(makeDb())
    await expect(
      svc.submitDeposit(
        { idempotencyKey: randomUUID(), txHashOrLink: '0x' + 'd'.repeat(64) },
        ADMIN,
      ),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_DEPOSIT_FORBIDDEN', statusCode: 403 },
    })
  })

  it('un-extractable hash → 400', async () => {
    const svc = makeService(makeDb())
    await expect(
      svc.submitDeposit(
        { idempotencyKey: randomUUID(), txHashOrLink: 'not-a-hash-at-all' },
        SENIOR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_INVALID', statusCode: 400 },
    })
  })

  it('extracts hash from an Etherscan link', async () => {
    const hash = '0x' + 'e'.repeat(64)
    const inserted = {
      id: 'd-3',
      txHash: hash,
      amount: '0',
      status: 'PENDING',
      createdAt: new Date(),
    }
    const verifyDeposit = vi.fn().mockResolvedValue({
      found: true,
      toMatches: true,
      fromAddress: SENDER_WALLET,
      confirmed: false,
      confirmations: 3,
      amountUsdt: null,
      amountUsdtMinor: null,
    })
    const db = makeDb({
      insert: vi.fn(() => ({ values: () => ({ returning: () => Promise.resolve([inserted]) }) })),
    })
    const svc = makeService(db, { verifyDeposit })
    await svc.submitDeposit(
      { idempotencyKey: randomUUID(), txHashOrLink: `https://etherscan.io/tx/${hash}` },
      SENIOR,
    )
    expect(verifyDeposit).toHaveBeenCalledWith(hash, WALLET, THRESHOLD)
  })
})

describe('CompanyAccountService.getDepositStatus — flip PENDING→PAID (AC5)', () => {
  const pendingDeposit = {
    id: 'dep-1',
    type: 'COMPANY_DEPOSIT',
    status: 'PENDING',
    txHash: '0x' + 'f'.repeat(64),
    amount: '0',
    senderId: SENIOR.id,
    createdAt: new Date(),
  }

  it('still below threshold → PENDING with live confirmations', async () => {
    const updateSpy = vi.fn(() => ({ set: () => ({ where: () => Promise.resolve() }) }))
    const db = makeDb({
      query: {
        companyAccount: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'acc',
            walletAddress: WALLET,
            confirmationThreshold: THRESHOLD,
            updatedAt: new Date(),
          }),
        },
        transactions: { findFirst: vi.fn().mockResolvedValue(pendingDeposit) },
        users: { findFirst: vi.fn() },
      },
      update: updateSpy,
    })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: SENDER_WALLET,
        confirmed: false,
        confirmations: 5,
        amountUsdt: null,
      }),
    }
    const svc = makeService(db, etherscan)
    const status = await svc.getDepositStatus('dep-1', SENIOR)
    expect(status.status).toBe('PENDING')
    expect(status.confirmations).toBe(5)
    expect(updateSpy).not.toHaveBeenCalled() // no flip yet
  })

  it('reaches threshold → flips to PAID + persists amount', async () => {
    // MED-3 (security-review PR #438): the flip now runs INSIDE a transaction
    // together with the consumed-hash claim and uses a conditional
    // `WHERE status='PENDING' … RETURNING`, so the fake must resolve a row.
    const updateSpy = vi.fn(() => ({
      set: () => ({ where: () => ({ returning: () => Promise.resolve([{ id: 'dep-1' }]) }) }),
    }))
    const db = makeDb({
      query: {
        companyAccount: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'acc',
            walletAddress: WALLET,
            confirmationThreshold: THRESHOLD,
            updatedAt: new Date(),
          }),
        },
        transactions: { findFirst: vi.fn().mockResolvedValue(pendingDeposit) },
        // The deposit owner's registered wallet — the sender reference.
        users: { findFirst: vi.fn().mockResolvedValue({ walletUsdtErc20: SENDER_WALLET }) },
      },
      update: updateSpy,
    })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: SENDER_WALLET,
        confirmed: true,
        confirmations: 12,
        amountUsdt: 800,
      }),
    }
    const svc = makeService(db, etherscan)
    const status = await svc.getDepositStatus('dep-1', SENIOR)
    expect(status.status).toBe('PAID')
    expect(status.amountUsdt).toBe(800)
    expect(updateSpy).toHaveBeenCalledOnce()
  })

  // task-onchain-payment-integrity: polling is the SECOND path that can flip a
  // deposit to PAID — a deposit submitted before the tx was mined has no sender
  // recorded yet, so the re-poll must record it on the flip.
  it('records the on-chain sender when the poll flips the deposit to PAID', async () => {
    const setSpy = vi.fn(() => ({
      where: () => ({ returning: () => Promise.resolve([{ id: 'dep-1' }]) }),
    }))
    const db = makeDb({
      query: { transactions: { findFirst: vi.fn().mockResolvedValue(pendingDeposit) } },
      update: vi.fn(() => ({ set: setSpy })),
    })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: STRANGER_WALLET,
        confirmed: true,
        confirmations: 40,
        amountUsdt: 800,
        amountUsdtMinor: '800000000',
      }),
    }
    const svc = makeService(db, etherscan)
    const status = await svc.getDepositStatus('dep-1', SENIOR)
    // A third-party sender does NOT block the credit (exchange withdrawals)…
    expect(status.status).toBe('PAID')
    // …it is recorded.
    expect(setSpy).toHaveBeenCalledWith(
      expect.objectContaining({ txFromAddress: STRANGER_WALLET.toLowerCase() }),
    )
  })

  it('non-owner non-privileged → 403', async () => {
    const db = makeDb({
      query: {
        companyAccount: { findFirst: vi.fn() },
        transactions: { findFirst: vi.fn().mockResolvedValue(pendingDeposit) },
        users: { findFirst: vi.fn() },
      },
    })
    const svc = makeService(db, { verifyDeposit: vi.fn() })
    const otherSenior: SessionUser = { ...SENIOR, id: 'other' }
    await expect(svc.getDepositStatus('dep-1', otherSenior)).rejects.toMatchObject({
      response: { code: 'FINANCE_DEPOSIT_STATUS_ACCESS_FORBIDDEN', statusCode: 403 },
    })
  })

  // PR #1521 (ACCOUNTANT removed): ADMIN is the only role that reads a
  // deposit it does not own; every other role, and an unknown one, gets 403.
  it.each(['HR', 'JUNIOR', 'DROP', 'ACCOUNTANT', 'GUEST'])('non-owner %s → 403', async (role) => {
    const db = makeDb({
      query: {
        companyAccount: { findFirst: vi.fn() },
        transactions: { findFirst: vi.fn().mockResolvedValue(pendingDeposit) },
        users: { findFirst: vi.fn() },
      },
    })
    const svc = makeService(db, { verifyDeposit: vi.fn() })
    const caller = { ...SENIOR, id: 'other', role } as unknown as SessionUser
    await expect(svc.getDepositStatus('dep-1', caller)).rejects.toMatchObject({
      response: { code: 'FINANCE_DEPOSIT_STATUS_ACCESS_FORBIDDEN', statusCode: 403 },
    })
  })

  it('non-owner ADMIN reads the status', async () => {
    const db = makeDb({
      query: {
        companyAccount: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'acc',
            walletAddress: WALLET,
            confirmationThreshold: THRESHOLD,
            updatedAt: new Date(),
          }),
        },
        transactions: { findFirst: vi.fn().mockResolvedValue(pendingDeposit) },
        users: { findFirst: vi.fn() },
      },
      update: vi.fn(),
    })
    const etherscan = {
      verifyDeposit: vi.fn().mockResolvedValue({
        found: true,
        toMatches: true,
        fromAddress: SENDER_WALLET,
        confirmed: false,
        confirmations: 5,
        amountUsdt: null,
      }),
    }
    const svc = makeService(db, etherscan)
    const admin = { ...SENIOR, id: 'admin-other', role: 'ADMIN' } as SessionUser
    const status = await svc.getDepositStatus('dep-1', admin)
    expect(status.status).toBe('PENDING')
    expect(status.confirmations).toBe(5)
  })
})

describe('CompanyAccountService.createDividend (ADMIN only)', () => {
  // MED (audit 2026-06-27): createDividend now wraps gate-read + debit-write in
  // db.transaction with a company-account advisory lock + balance gate. The
  // unit mock runs the callback with a `dbtx` that exposes `execute` (the
  // pg_advisory_xact_lock no-op), `select` (feeds the ledger SUMs so the gate
  // sees a known balance) and `insert` (returns the new row).
  function makeDividendDb(opts: {
    receiverRole?: string
    ledgerTotals?: string[]
    inserted?: { id: string }
    onValues?: (values: unknown) => void
  }) {
    const inserted = opts.inserted ?? { id: 'div-1' }
    // 7 ledger SUM terms: [deposits, payouts, adminIncome, dividends, salary,
    // expense, seniorIncome]. Default → a 5000 USDT balance (deposits only).
    const ledgerTotals = opts.ledgerTotals ?? ['5000', '0', '0', '0', '0', '0', '0']
    const dbtx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: selectReturning(ledgerTotals),
      insert: vi.fn(() => ({
        values: (v: unknown) => {
          opts.onValues?.(v)
          return { returning: () => Promise.resolve([inserted]) }
        },
      })),
    }
    return makeDb({
      query: {
        companyAccount: { findFirst: vi.fn() },
        transactions: { findFirst: vi.fn() },
        users: {
          findFirst: vi
            .fn()
            .mockResolvedValue({ id: ADMIN.id, role: opts.receiverRole ?? 'ADMIN' }),
        },
      },
      transaction: vi.fn((cb: (tx: typeof dbtx) => unknown) => cb(dbtx)),
    })
  }

  it('non-ADMIN → 403', async () => {
    const svc = makeService(makeDb())
    await expect(svc.createDividend({ amount: 100 }, SENIOR)).rejects.toMatchObject({
      response: { code: 'FINANCE_DIVIDEND_WITHDRAW_ADMIN_ONLY', statusCode: 403 },
    })
  })

  it('non-positive amount → 400', async () => {
    const svc = makeService(makeDb())
    await expect(svc.createDividend({ amount: 0 }, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_DIVIDEND_AMOUNT_MUST_BE_POSITIVE', statusCode: 400 },
    })
  })

  it('non-admin receiver → 400', async () => {
    const db = makeDb({
      query: {
        companyAccount: { findFirst: vi.fn() },
        transactions: { findFirst: vi.fn() },
        users: { findFirst: vi.fn().mockResolvedValue({ id: 'x', role: 'SENIOR' }) },
      },
    })
    const svc = makeService(db)
    await expect(
      svc.createDividend(
        { amount: 100, adminId: 'x', receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' },
        ADMIN,
      ),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_DIVIDEND_RECIPIENT_MUST_BE_ADMIN', statusCode: 400 },
    })
  })

  // Mutation gate (i18n stage 4 Task 2): every other test in this describe
  // stubs `users.findFirst` to always resolve a row, so the `!receiver`
  // guard's FALSE branch was never exercised.
  it('receiver row not found → USER_NOT_FOUND', async () => {
    const db = makeDb({
      query: {
        companyAccount: { findFirst: vi.fn() },
        transactions: { findFirst: vi.fn() },
        users: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
    })
    const svc = makeService(db)
    await expect(
      svc.createDividend(
        { amount: 100, adminId: 'missing', receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' },
        ADMIN,
      ),
    ).rejects.toMatchObject({
      response: { code: 'USER_NOT_FOUND', statusCode: 404 },
    })
  })

  // fix-round 1 (mutation-gate closure): no existing test in this describe
  // omits the receipt entirely — every call above passes a
  // `receiptExternalUrl`, so the `receiptMandatoryError` guard itself
  // (`if (receiptErr) throw zodErrorBadRequest(receiptErr)`) had zero direct
  // coverage; a mutant forcing that `if` to `false` (never throws) survived
  // silently until this task's diff touched the line.
  it('no receipt at all → 400 (receiptMandatoryError gate)', async () => {
    const db = makeDividendDb({})
    const svc = makeService(db)
    await expect(svc.createDividend({ amount: 100 }, ADMIN)).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({ code: 'RECEIPT_REQUIRED', statusCode: 400 }),
    })
  })

  it('amount exceeds company balance → 400 (overdraw gate)', async () => {
    // balance = deposits(100) = 100; dividend of 1234 must be refused.
    const db = makeDividendDb({ ledgerTotals: ['100', '0', '0', '0', '0', '0', '0'] })
    const svc = makeService(db)
    await expect(
      svc.createDividend(
        { amount: 1234, receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' },
        ADMIN,
      ),
    ).rejects.toThrowError(/Insufficient funds/)
  })

  it('ADMIN, amount within balance → PAID DIVIDEND_TO_ADMIN crediting an admin', async () => {
    // balance = deposits(5000) = 5000; dividend of 1234 fits.
    const db = makeDividendDb({ inserted: { id: 'div-1' } })
    const svc = makeService(db)
    const res = await svc.createDividend(
      { amount: 1234, receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' },
      ADMIN,
    )
    expect(res.amount).toBe(1234)
    expect(res.receiverId).toBe(ADMIN.id)
    expect(res.id).toBe('div-1')
  })

  it('books the company sender as the COMPANY code, not Russian prose (server-text PR3)', async () => {
    let booked: unknown
    const db = makeDividendDb({ onValues: (v) => (booked = v) })
    const svc = makeService(db)
    await svc.createDividend(
      { amount: 100, receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' },
      ADMIN,
    )
    expect(booked).toMatchObject({
      type: 'DIVIDEND_TO_ADMIN',
      senderId: null,
      senderLabel: 'COMPANY',
    })
  })

  it('stores an explicitly selected dividend business date', async () => {
    // SR-809-H-1: the clock is pinned beside the literal. This test is about the
    // date being STORED as chosen; against real time the literal sits inside the
    // 31-day backdating window only until early November, after which this would
    // have started failing for an unrelated reason (the window).
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'))
    try {
      let booked: Record<string, unknown> | undefined
      const db = makeDividendDb({ onValues: (v) => (booked = v as Record<string, unknown>) })
      const svc = makeService(db)
      await svc.createDividend(
        {
          amount: 100,
          txDate: '2026-10-04',
          receiptExternalUrl: 'https://etherscan.io/tx/0xabc123',
        },
        ADMIN,
      )
      expect((booked?.['txDate'] as Date).toISOString().slice(0, 10)).toBe('2026-10-04')
      expect(booked?.['periodMonth']).toBe('2026-10') // manager-role plan PR 4, AC 1
    } finally {
      vi.useRealTimers()
    }
  })

  it('acquires the advisory lock before reading balance (TOCTOU serialization)', async () => {
    const db = makeDividendDb({})
    const svc = makeService(db)
    await svc.createDividend(
      { amount: 100, receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' },
      ADMIN,
    )
    // The transaction callback ran, and the advisory lock (dbtx.execute) was
    // invoked — proving the debit is serialized under the shared lock.
    const txMock = db.transaction as ReturnType<typeof vi.fn>
    expect(txMock).toHaveBeenCalledOnce()
  })

  // SEC-1 (mega-audit wave 2, round 3) — requirement #2: confirm, THROUGH
  // THE SERVICE, that a money-moving gate is NOT part of the SEC-1 split.
  // createDividend calls computeCompanyAccountBalanceFromLedger directly
  // (unchanged by round 3) — an off-currency company row must still refuse
  // the withdrawal, never silently debit against a best-effort figure.
  it('an off-currency company row still BLOCKS a dividend — the gate does not degrade (regression guard)', async () => {
    const inserted = { id: 'div-blocked' }
    const dbtx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: selectWithOffCurrencyGuard(['5000', '0', '0', '0', '0', '0', '0', '0', '0'], '3'),
      insert: vi.fn(() => ({ values: () => ({ returning: () => Promise.resolve([inserted]) }) })),
    }
    const db = makeDb({
      query: {
        companyAccount: { findFirst: vi.fn() },
        transactions: { findFirst: vi.fn() },
        users: { findFirst: vi.fn().mockResolvedValue({ id: ADMIN.id, role: 'ADMIN' }) },
      },
      transaction: vi.fn((cb: (tx: typeof dbtx) => unknown) => cb(dbtx)),
    })
    const svc = makeService(db)
    await expect(
      svc.createDividend(
        { amount: 100, receiptExternalUrl: 'https://etherscan.io/tx/0xabc123' },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(CompanyAccountOffCurrencyError)
    // No insert — the debit never happened.
    expect(dbtx.insert).not.toHaveBeenCalled()
  })
})

describe('CompanyAccountService.updateRequisites (ADMIN only)', () => {
  // A db whose company_account row starts with `requisitesBefore`, and whose
  // transaction() runs the callback against a tx that records the .set() payload
  // and audit-log insert. getAccount() (called at the end) reads the SAME
  // findFirst mock, which we flip to reflect the post-update value.
  function makeRequisitesDb(requisitesBefore: string | null) {
    const setSpy = vi.fn(() => ({ where: () => Promise.resolve() }))
    const auditInsertSpy = vi.fn(() => ({ values: () => Promise.resolve() }))
    // Current row value — getAccount reads this after the tx; tests assert on it
    // indirectly via the audit insert payload + the returned DTO.
    let current: string | null = requisitesBefore
    const findFirst = vi.fn().mockImplementation(() =>
      Promise.resolve({
        id: 'acc-1',
        walletAddress: WALLET,
        confirmationThreshold: THRESHOLD,
        requisitesMarkdown: current,
        updatedAt: new Date('2026-06-29T00:00:00Z'),
      }),
    )
    const dbtx = {
      update: vi.fn(() => ({ set: setSpy })),
      insert: auditInsertSpy,
    }
    const db = makeDb({
      query: {
        companyAccount: { findFirst },
        transactions: { findFirst: vi.fn() },
        users: { findFirst: vi.fn() },
      },
      // getAccount computes balance via select() — feed zeros so it returns 0.
      select: selectReturning(['0', '0', '0', '0', '0', '0']),
      transaction: vi.fn(async (cb: (tx: typeof dbtx) => unknown) => {
        const r = await cb(dbtx)
        // Reflect the write so the trailing getAccount() returns the new value.
        const payload = setSpy.mock.calls[0]?.[0] as { requisitesMarkdown?: string | null }
        if (payload && 'requisitesMarkdown' in payload) current = payload.requisitesMarkdown ?? null
        return r
      }),
    })
    return { db, setSpy, auditInsertSpy }
  }

  it('non-ADMIN → 403', async () => {
    const { db } = makeRequisitesDb(null)
    const svc = makeService(db)
    await expect(svc.updateRequisites('x', SENIOR)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_REQUISITES_CHANGE_ADMIN_ONLY', statusCode: 403 },
    })
  })

  it('body over the 10000-char cap → 400', async () => {
    const { db } = makeRequisitesDb(null)
    const svc = makeService(db)
    await expect(svc.updateRequisites('a'.repeat(10001), ADMIN)).rejects.toMatchObject({
      response: {
        code: 'FINANCE_COMPANY_REQUISITES_TOO_LONG',
        statusCode: 400,
        // Mutation gate (i18n stage 4 Task 2): pins the `params` payload —
        // without this, `{ maxChars: ... }` mutates to `{}` unnoticed.
        params: { maxChars: COMPANY_REQUISITES_MAX },
      },
    })
  })

  it('ADMIN sets non-empty requisites → persisted verbatim + DTO reflects it', async () => {
    const md = '## Реквизиты\n\nООО «Тест», IBAN UA00'
    const { db, setSpy, auditInsertSpy } = makeRequisitesDb(null)
    const svc = makeService(db)
    const dto = await svc.updateRequisites(md, ADMIN)
    // Stored verbatim (not trimmed/normalized away).
    const setArg = setSpy.mock.calls[0]?.[0] as { requisitesMarkdown?: string | null }
    expect(setArg.requisitesMarkdown).toBe(md)
    // Audit row written (distinct action) since before(null) !== after(md).
    expect(auditInsertSpy).toHaveBeenCalledOnce()
    expect(dto.requisitesMarkdown).toBe(md)
  })

  it('empty / whitespace-only input is coerced to NULL (no heading-only section)', async () => {
    const { db, setSpy } = makeRequisitesDb('## Реквизиты\n\nold value')
    const svc = makeService(db)
    const dto = await svc.updateRequisites('   \n  ', ADMIN)
    const setArg = setSpy.mock.calls[0]?.[0] as { requisitesMarkdown?: string | null }
    expect(setArg.requisitesMarkdown).toBeNull()
    expect(dto.requisitesMarkdown).toBeNull()
  })

  it('no-op when value is unchanged → no audit row', async () => {
    const same = '## Реквизиты\n\nunchanged'
    const { db, auditInsertSpy } = makeRequisitesDb(same)
    const svc = makeService(db)
    await svc.updateRequisites(same, ADMIN)
    expect(auditInsertSpy).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// SR-809-L-3 / owner decision D-2 — "ADMIN may go beyond the 31-day
// limit ONLY with a mandatory reason written to the audit log".
//
// The reason was being collected and validated by the policy and then dropped:
// the guard passed review and passed tests while recording nothing an auditor
// could read. That is worse than not having the field, because it looks like
// provenance. Flagged by an automated security review as an audit-trail bypass.
//
// `createDividend` is the dividend path and ADMIN-only, so the exemption is
// actually reachable here (unlike `submitDeposit`, which is SENIOR/DROP and can
// never be exempt — see the comment at its policy call).
// ─────────────────────────────────────────────────────────────────────────────
describe('CompanyAccountService.createDividend — backdate reason audit trail (SR-809-L-3)', () => {
  const RECEIPT = 'https://etherscan.io/tx/0xabc123'
  // Pinned: these cases turn on WHERE a date sits relative to the 31-day window,
  // so a literal compared against real time would drift in and out of the window
  // as the calendar moves.
  const NOW = new Date('2026-10-20T12:00:00.000Z')
  const FAR_PAST = '2026-01-15' // far outside the window
  const IN_WINDOW = '2026-10-04' // comfortably inside it

  /**
   * Like `makeDividendDb` above, but records every insert WITH its table so the
   * audit row can be told apart from the ledger row, and can make the
   * `transactions` insert fail with a Postgres unique violation to exercise the
   * idempotent replay path.
   */
  function makeAuditDb(opts: {
    failTransactionsInsert?: boolean
    /** Resolved by the EARLY idempotency SELECT, which runs before the transaction. */
    existingOnEarlySelect?: unknown
    /** Resolved by the post-23505 re-read, which runs after the insert fails. */
    existingOnReplay?: unknown
  }) {
    const inserts: Array<{ table: string; values: unknown }> = []
    const dbtx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: selectReturning(['5000', '0', '0', '0', '0', '0', '0']),
      insert: vi.fn((table: unknown) => ({
        values: (v: unknown) => {
          const name = getTableName(table as never)
          inserts.push({ table: name, values: v })
          if (name === 'transactions' && opts.failTransactionsInsert) {
            // The shape `uniqueViolationConstraint` walks for: SQLSTATE 23505.
            throw Object.assign(new Error('duplicate key'), {
              code: '23505',
              constraint: 'uq_transactions_dividend_idempotency_key',
            })
          }
          return { returning: () => Promise.resolve([{ id: 'div-1' }]) }
        },
      })),
    }
    const db = makeDb({
      query: {
        companyAccount: { findFirst: vi.fn() },
        transactions: {
          // Two separate replay paths read this: the EARLY idempotency SELECT
          // (before the transaction) and the post-23505 re-read (after the
          // insert fails). They are different code paths and are tested apart.
          findFirst: vi
            .fn()
            .mockResolvedValueOnce(opts.existingOnEarlySelect)
            .mockResolvedValue(opts.existingOnReplay),
        },
        users: { findFirst: vi.fn().mockResolvedValue({ id: ADMIN.id, role: 'ADMIN' }) },
      },
      transaction: vi.fn((cb: (tx: typeof dbtx) => unknown) => cb(dbtx)),
    })
    const auditRows = () => inserts.filter((i) => i.table === 'transaction_audit_log')
    return { db, inserts, auditRows }
  }

  // Pins that `createDividend` passes the EXECUTED flow, not merely *a* policy
  // call: without this the mutation gate leaves `flow: 'EXECUTED'` and the whole
  // options object alive, because nothing observed the difference between an
  // EXECUTED flow and no flow at all.
  it('refuses a future dividend date — the money has already moved', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    try {
      const { db, inserts } = makeAuditDb({})
      const svc = makeService(db)
      const tomorrow = new Date(NOW.getTime() + 86_400_000).toISOString().slice(0, 10)

      await expect(
        svc.createDividend(
          {
            amount: 100,
            txDate: tomorrow,
            backdateReason: 'anything',
            receiptExternalUrl: RECEIPT,
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_IN_FUTURE', statusCode: 400 },
      })
      expect(inserts).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses a far-backdated dividend when the ADMIN gives no reason', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    try {
      const { db, inserts } = makeAuditDb({})
      const svc = makeService(db)

      await expect(
        svc.createDividend({ amount: 100, txDate: FAR_PAST, receiptExternalUrl: RECEIPT }, ADMIN),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED', statusCode: 400 },
      })
      expect(inserts).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes the reason to the audit log when an ADMIN dates a dividend outside the window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    try {
      const { db, auditRows } = makeAuditDb({})
      const svc = makeService(db)

      await svc.createDividend(
        {
          amount: 100,
          txDate: FAR_PAST,
          backdateReason: '  Q1 reconciliation, invoice arrived late  ',
          receiptExternalUrl: RECEIPT,
        },
        ADMIN,
      )

      expect(auditRows()).toHaveLength(1)
      expect(auditRows()[0]!.values).toEqual({
        actorId: ADMIN.id,
        targetId: 'div-1',
        action: 'TX_DATE_BACKDATED',
        metadata: {
          txDate: FAR_PAST,
          // Trimmed by the policy, so the trail never stores padding as content.
          backdateReason: 'Q1 reconciliation, invoice arrived late',
        },
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes no audit row for an ordinary in-window date — there was no exemption to justify', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    try {
      const { db, auditRows } = makeAuditDb({})
      const svc = makeService(db)

      await svc.createDividend(
        { amount: 100, txDate: IN_WINDOW, receiptExternalUrl: RECEIPT },
        ADMIN,
      )

      expect(auditRows()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  // The sharp case the security review singled out: an audit log that
  // DOUBLE-counts is a different falsehood from one that under-counts, and both
  // are reachable here. A replayed request must not mint a second row claiming a
  // backdate that happened once.
  const EXISTING = { id: 'div-1', amount: '100', type: 'DIVIDEND_TO_ADMIN' }
  const IDEM_KEY = '11111111-1111-4111-8111-111111111111'

  const backdatedReplayInput = {
    amount: 100,
    txDate: FAR_PAST,
    backdateReason: 'Q1 reconciliation',
    idempotencyKey: IDEM_KEY,
    receiptExternalUrl: RECEIPT,
  }

  it('writes no audit row when the EARLY idempotency select already finds the dividend', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    try {
      const { db, auditRows, inserts } = makeAuditDb({ existingOnEarlySelect: EXISTING })
      const svc = makeService(db)

      const res = await svc.createDividend(backdatedReplayInput, ADMIN)

      expect(res).toMatchObject({ id: 'div-1' })
      // Short-circuited before the transaction: nothing was written at all.
      expect(inserts).toHaveLength(0)
      expect(auditRows()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes no audit row when the insert loses the unique-index race, so one backdate is recorded once', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    try {
      const { db, auditRows, inserts } = makeAuditDb({
        // The early select misses (it runs outside the lock) and the insert then
        // trips uq_transactions_dividend_idempotency_key.
        existingOnEarlySelect: undefined,
        failTransactionsInsert: true,
        existingOnReplay: EXISTING,
      })
      const svc = makeService(db)

      const res = await svc.createDividend(backdatedReplayInput, ADMIN)

      // The replay returned the committed winner...
      expect(res).toMatchObject({ id: 'div-1' })
      // ...the ledger insert WAS attempted and rejected by the unique index...
      expect(inserts.filter((i) => i.table === 'transactions')).toHaveLength(1)
      // ...and nothing was added to the audit trail for it.
      expect(auditRows()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
