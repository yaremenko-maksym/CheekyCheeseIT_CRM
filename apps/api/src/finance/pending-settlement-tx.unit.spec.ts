/**
 * Characterization of the `db.transaction` body of
 * `PendingSettlementService.settleByAdmin` (giant decomposition, L4 prereq).
 *
 * The money-movement core is: claim (conditional PENDING -> PAID on
 * pending_obligations) -> amount-changed re-check -> in-place flip of the
 * source IOU -> closing link. S2: there is no company lock or balance gate any
 * more; when the payer was defaulted to the sole ADMIN, that ADMIN is re-read
 * inside the transaction BEFORE the claim. The ORDER is load-bearing: a loser of
 * a double-settle must bail at the claim before any money write.
 *
 * The integration/realdb specs cover this against Postgres but graceful-skip
 * without DATABASE_URL, so the unit mutation gate cannot see them. This spec
 * pins the observable behaviour through a RECORDING db-double: every statement
 * inside the transaction is appended to one ordered event log, WHERE clauses are
 * compiled with the real PgDialect to exact SQL + params.
 *
 * Needs real Postgres (stays integration-only): actual advisory-lock
 * contention, row-lock re-evaluation of the claim under concurrency, and
 * rollback of the claim when a later step throws. The double pins that those
 * calls are MADE, in order, with the right arguments; it cannot model what the
 * database does with them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { pendingObligations, transactions } from '../database/schema'
import { PendingSettlementService } from './pending-settlement.service'
import type { InvoicesService } from '../invoices/invoices.service'
import type { NbuCurrencyService } from './nbu-currency.service'

type Event =
  | { kind: 'update'; table: unknown; set: Record<string, unknown>; where: unknown; ret: unknown }
  | { kind: 'lock'; dbtx: unknown }
  | { kind: 'balance'; dbtx: unknown }
  | { kind: 'sole'; dbtx: unknown }

const h = vi.hoisted(() => ({
  events: [] as unknown[],
  balance: 1_000_000,
  /** Ids the sole-admin resolver returns, one per call; empty -> 'adm-1'. */
  soleIds: [] as string[],
}))

// S2: the default payer is the sole active ADMIN (pre-read, then re-checked in the tx).
vi.mock('./sole-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sole-admin')>()),
  resolveSoleAdmin: vi.fn(async (dbtx: unknown) => {
    h.events.push({ kind: 'sole', dbtx })
    return { id: h.soleIds.shift() ?? 'adm-1', walletUsdtErc20: null }
  }),
}))

// Tripwire (S2): settle must never reach these; a 'lock' / 'balance' event is a regression.
vi.mock('./company-account-balance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./company-account-balance')>()
  return {
    ...actual,
    lockCompanyAccount: vi.fn(async (dbtx: unknown) => {
      h.events.push({ kind: 'lock', dbtx })
    }),
    computeCompanyAccountBalanceFromLedger: vi.fn(async (dbtx: unknown) => {
      h.events.push({ kind: 'balance', dbtx })
      return h.balance
    }),
  }
})

const dialect = new PgDialect()
const compile = (q: unknown) => {
  const { sql, params } = dialect.sqlToQuery(q as SQL)
  return { sql, params }
}

const SENIOR_ID = '11111111-1111-4111-8111-111111111111'
const DROP_ID = '22222222-2222-4222-8222-222222222222'
const OB_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SRC_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const ADMIN_ID = 'adm-1'
const NOW = new Date('2026-08-01T10:00:00.000Z')

const settlerAdmin: SessionUser = {
  id: 'settler-1',
  role: 'ADMIN',
  displayName: 'Settler',
  email: 'a@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const obligationRow = (o: Record<string, unknown> = {}) => ({
  id: OB_ID,
  creditorUserId: SENIOR_ID,
  debtorType: 'COMPANY' as const,
  debtorUserId: null,
  sourceTransactionId: SRC_ID,
  closingTransactionId: null,
  amount: '560',
  currency: 'USDT' as const,
  status: 'PENDING' as const,
  createdAt: new Date('2026-05-30T12:00:00Z'),
  updatedAt: new Date('2026-05-30T12:00:00Z'),
  ...o,
})

const sourceRow = (o: Record<string, unknown> = {}) => ({
  id: SRC_ID,
  type: 'SENIOR_PENDING_PAYOUT',
  projectId: null,
  amount: '560',
  currency: 'USDT',
  senderId: null,
  senderLabel: 'COMPANY',
  receiverId: SENIOR_ID,
  status: 'PENDING_PAYMENT',
  payoutRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  seniorSharePercent: 26,
  dropSharePercent: null,
  dropCascadeOrigin: false,
  settledAmount: null as string | null,
  settledCurrency: null as string | null,
  fundingSource: null as string | null,
  txDate: null,
  createdAt: new Date('2026-05-30T12:00:00Z'),
  ...o,
})

interface Opts {
  obligation?: Record<string, unknown>
  source?: Record<string, unknown>
  /** What the claim `.returning()` yields; default = one row with the obligation amount. */
  claimRows?: Array<{ id: string; amount: string }>
  /** What the flip `.returning()` yields; default = the flipped row. */
  flipRows?: Array<Record<string, unknown>>
  /** The receipt on the source row when the flip locks it; default = none. */
  storedReceipt?: { receiptDocumentId: string | null; receiptExternalUrl: string | null }
  /** The named payer as the lock inside the transaction finds them; default = an active ADMIN. */
  lockedPayer?: { role: string; archivedAt: Date | null }
}

function build(opts: Opts = {}) {
  const obligation = obligationRow(opts.obligation)
  const source = sourceRow(opts.source)
  const receiptLocks: Array<{ where: unknown; strength: string }> = []
  /** Each lock of a named payer, with the number of statements that ran before it. */
  const payerLocks: Array<{ params: unknown[]; strength: string; after: number }> = []
  const dbtx: Record<string, unknown> = {}
  dbtx['select'] = (cols: Record<string, unknown>) => ({
    from: () => ({
      where: (where: unknown) => ({
        for: async (strength: string) => {
          if ('role' in cols) {
            payerLocks.push({ params: compile(where).params, strength, after: h.events.length })
            return [opts.lockedPayer ?? { role: 'ADMIN', archivedAt: null }]
          }
          receiptLocks.push({ where, strength })
          return opts.storedReceipt ? [opts.storedReceipt] : []
        },
      }),
    }),
  })
  dbtx['update'] = (table: unknown) => ({
    set: (set: Record<string, unknown>) => ({
      where: (where: unknown) => {
        const ev = { kind: 'update' as const, table, set, where, ret: undefined as unknown }
        h.events.push(ev)
        const run = (arg?: unknown): Promise<unknown[]> => {
          ev.ret = arg
          if (table === pendingObligations)
            return Promise.resolve(opts.claimRows ?? [{ id: OB_ID, amount: obligation.amount }])
          return Promise.resolve(
            opts.flipRows ?? [{ id: SRC_ID, type: set['type'], amount: '560', currency: 'USDT' }],
          )
        }
        return {
          returning: (arg?: unknown) => run(arg),
          then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
            Promise.resolve([]).then(res, rej),
        }
      },
    }),
  })
  const inserts: unknown[] = []
  dbtx['insert'] = () => ({
    values: async (v: unknown) => {
      inserts.push(v)
    },
  })
  const db = {
    db: {
      query: {
        pendingObligations: { findFirst: vi.fn(async () => obligation) },
        transactions: {
          findFirst: vi.fn(async () => source),
          // No senior batch linked.
          findMany: vi.fn(async () => []),
        },
        projects: { findFirst: vi.fn(async () => null) },
        // The payout was paid by someone else, so the IOU is not a retained share.
        payoutRequests: { findFirst: vi.fn(async () => ({ seniorId: 'other-payer' })) },
        users: {
          findFirst: vi.fn(async () => ({ id: ADMIN_ID, role: 'ADMIN', displayName: 'Admin P' })),
        },
      },
      transaction: async (cb: (tx: unknown) => Promise<void>) => cb(dbtx),
    },
  }
  const invoices = { autoCreateForSeniorPayout: vi.fn(async () => undefined) }
  const nbu = { getRates: vi.fn() }
  const svc = new PendingSettlementService(
    db as never,
    invoices as unknown as InvoicesService,
    nbu as unknown as NbuCurrencyService,
  )
  return { svc, dbtx, invoices, inserts, receiptLocks, payerLocks, events: h.events as Event[] }
}

const kinds = (events: Event[]) =>
  events.map((e) =>
    e.kind === 'update' ? (e.table === pendingObligations ? 'upd:obl' : 'upd:tx') : e.kind,
  )

/** Replace drizzle SQL objects in a SET payload with their compiled form. */
const normalise = (set: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(set).map(([k, v]) => [
      k,
      v && typeof v === 'object' && 'queryChunks' in (v as object) ? compile(v) : v,
    ]),
  )

const ADMIN_PERSONAL = {
  fundingSource: 'ADMIN_PERSONAL' as const,
  payerAdminId: ADMIN_ID,
  receiptExternalUrl:
    'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
}
const COMPANY = {
  fundingSource: 'COMPANY_ACCOUNT' as const,
  receiptExternalUrl:
    'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
}

describe('settleByAdmin — transaction body (L4 characterization)', () => {
  beforeEach(() => {
    h.events.length = 0
    h.balance = 1_000_000
    h.soleIds.length = 0
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('order', () => {
    it('COMPANY_ACCOUNT body, no payer: sole-admin pre-read -> in-tx re-check -> claim -> flip -> link; NO lock, NO balance', async () => {
      const { svc, dbtx, events } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin, COMPANY)
      expect(kinds(events)).toEqual(['sole', 'sole', 'upd:obl', 'upd:tx', 'upd:obl'])
      expect((events[1] as { dbtx: unknown }).dbtx).toBe(dbtx)
    })

    it('ADMIN_PERSONAL with an explicit payer: payer lock -> claim -> flip -> closing link, no sole-admin read', async () => {
      const { svc, events, payerLocks } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(kinds(events)).toEqual(['upd:obl', 'upd:tx', 'upd:obl'])
      expect(payerLocks).toEqual([{ params: [ADMIN_ID], strength: 'share', after: 0 }])
    })

    it('the sole ADMIN is re-resolved, not locked a second time', async () => {
      const { svc, payerLocks } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin, COMPANY)
      expect(payerLocks).toEqual([])
    })

    it.each([
      ['demoted', { role: 'SENIOR', archivedAt: null }, 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN'],
      ['archived', { role: 'ADMIN', archivedAt: NOW }, 'FINANCE_PAYER_ADMIN_ARCHIVED'],
    ])(
      'a named payer %s after the pre-read: refused before the claim, nothing written',
      async (_state, lockedPayer, code) => {
        const { svc, events, invoices, inserts } = build({ lockedPayer })
        await expect(svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)).rejects.toMatchObject({
          response: { code, statusCode: 400 },
        })
        expect(events).toEqual([])
        expect(invoices.autoCreateForSeniorPayout).not.toHaveBeenCalled()
        expect(inserts).toEqual([])
      },
    )

    it('legacy DROP-debtor obligation without funding never touches the company account', async () => {
      const { svc, events } = build({ obligation: { debtorType: 'DROP' } })
      await svc.settleByAdmin(OB_ID, settlerAdmin)
      expect(kinds(events)).toEqual(['sole', 'sole', 'upd:obl', 'upd:tx', 'upd:obl'])
    })

    it('legacy no-funding COMPANY obligation no longer debits the company (no lock, no gate)', async () => {
      const { svc, events } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin)
      expect(kinds(events)).toEqual(['sole', 'sole', 'upd:obl', 'upd:tx', 'upd:obl'])
    })

    it('the sole ADMIN changed between the pre-read and the tx: 409 before the claim, nothing written', async () => {
      h.soleIds.push('adm-1', 'adm-2')
      const { svc, events, invoices, inserts } = build()
      await expect(svc.settleByAdmin(OB_ID, settlerAdmin, COMPANY)).rejects.toMatchObject({
        response: { code: 'FINANCE_SOLE_ADMIN_REQUIRED', statusCode: 409 },
      })
      expect(kinds(events)).toEqual(['sole', 'sole'])
      expect(invoices.autoCreateForSeniorPayout).not.toHaveBeenCalled()
      expect(inserts).toHaveLength(0)
    })
  })

  describe('claim', () => {
    it('is a conditional PENDING -> PAID update keyed on the obligation id, returning {id, amount}', async () => {
      const { svc, events } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      const claim = events[0] as Extract<Event, { kind: 'update' }>
      expect(claim.table).toBe(pendingObligations)
      expect(claim.set).toStrictEqual({ status: 'PAID', updatedAt: NOW })
      expect(compile(claim.where)).toStrictEqual({
        sql: '("pending_obligations"."id" = $1 and "pending_obligations"."status" = $2)',
        params: [OB_ID, 'PENDING'],
      })
      expect(claim.ret).toStrictEqual({
        id: pendingObligations.id,
        amount: pendingObligations.amount,
      })
    })

    it('zero claimed rows (loser of a double-settle) aborts BEFORE any money write', async () => {
      const { svc, events, invoices, inserts } = build({ claimRows: [] })
      await expect(svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)).rejects.toMatchObject({
        response: { code: 'FINANCE_OBLIGATION_ALREADY_CLOSED', statusCode: 400 },
      })
      expect(kinds(events)).toEqual(['upd:obl'])
      expect(invoices.autoCreateForSeniorPayout).not.toHaveBeenCalled()
      expect(inserts).toHaveLength(0)
    })
  })

  describe('amount-changed re-check', () => {
    it('a claimed amount that differs from the pre-transaction snapshot aborts right after the claim', async () => {
      const { svc, events } = build({ claimRows: [{ id: OB_ID, amount: '561' }] })
      await expect(svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)).rejects.toMatchObject({
        response: { code: 'FINANCE_OBLIGATION_AMOUNT_CHANGED', statusCode: 400 },
      })
      expect(kinds(events)).toEqual(['upd:obl'])
    })

    it('compares at 6 decimals: a 0.000001 drift is a change', async () => {
      const { svc, events } = build({ claimRows: [{ id: OB_ID, amount: '560.000001' }] })
      await expect(svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)).rejects.toMatchObject({
        response: { code: 'FINANCE_OBLIGATION_AMOUNT_CHANGED' },
      })
      expect(kinds(events)).toEqual(['upd:obl'])
    })

    it('equal numerics in a different textual form are NOT a change', async () => {
      const { svc, events } = build({ claimRows: [{ id: OB_ID, amount: '560.000000' }] })
      await svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(kinds(events)).toEqual(['upd:obl', 'upd:tx', 'upd:obl'])
    })

    it('runs for a defaulted payer too (after the sole-admin re-check)', async () => {
      const { svc, events } = build({ claimRows: [{ id: OB_ID, amount: '1' }] })
      await expect(svc.settleByAdmin(OB_ID, settlerAdmin, COMPANY)).rejects.toMatchObject({
        response: { code: 'FINANCE_OBLIGATION_AMOUNT_CHANGED' },
      })
      expect(kinds(events)).toEqual(['sole', 'sole', 'upd:obl'])
    })
  })

  describe('S2: no company balance gate', () => {
    it('an empty company balance blocks nothing, with or without a COMPANY_ACCOUNT body', async () => {
      h.balance = 0
      const company = build()
      await company.svc.settleByAdmin(OB_ID, settlerAdmin, COMPANY)
      expect(kinds(company.events)).toEqual(['sole', 'sole', 'upd:obl', 'upd:tx', 'upd:obl'])

      h.events.length = 0
      const personal = build()
      await personal.svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(kinds(personal.events)).toEqual(['upd:obl', 'upd:tx', 'upd:obl'])
    })
  })

  describe('in-place flip of the source IOU', () => {
    it('senior, COMPANY_ACCOUNT body: exact SET and WHERE — paid personally by the sole ADMIN (S2)', async () => {
      const { svc, events } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin, COMPANY)
      const flip = events[3] as Extract<Event, { kind: 'update' }>
      expect(flip.table).toBe(transactions)
      expect(normalise(flip.set)).toStrictEqual({
        type: 'SENIOR_INCOME',
        status: 'PAID',
        currency: 'USDT',
        senderId: ADMIN_ID,
        senderLabel: 'Admin P',
        fundingSource: 'ADMIN_PERSONAL',
        receiptDocumentId: null,
        receiptExternalUrl:
          'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
        payoutRequestId: null,
        seniorSharePercent: null,
        seniorSharePercentSource: null,
        dropSharePercent: null,
        dropSharePercentSource: null,
        settledSharePercent: 26,
        settledAmount: { sql: 'coalesce("transactions"."settled_amount", 0) + $1', params: [560] },
        settledCurrency: 'USDT',
        notes: `Закриття зобов’язання сеньйора (${OB_ID})`,
        updatedAt: NOW,
        validatedBy: 'settler-1',
        validatedAt: NOW,
      })
      expect(compile(flip.where)).toStrictEqual({
        sql: '("transactions"."id" = $1 and "transactions"."status" = $2 and "transactions"."settled_amount" IS NOT DISTINCT FROM $3::numeric)',
        params: [SRC_ID, 'PENDING_PAYMENT', null],
      })
      expect(flip.ret).toBeUndefined()
    })

    it('senior ADMIN_PERSONAL: payer stamped as sender, ADMIN_PERSONAL marker (S2)', async () => {
      const { svc, events } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      const flip = events[1] as Extract<Event, { kind: 'update' }>
      expect(flip.set).toMatchObject({
        senderId: ADMIN_ID,
        senderLabel: 'Admin P',
        fundingSource: 'ADMIN_PERSONAL',
      })
    })

    it('where re-asserts the accumulator read before the transaction', async () => {
      const { svc, events } = build({
        source: {
          settledAmount: '100.000000',
          settledCurrency: 'USDT',
          fundingSource: 'ADMIN_PERSONAL',
          senderId: ADMIN_ID,
        },
      })
      await svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      const flip = events[1] as Extract<Event, { kind: 'update' }>
      expect(compile(flip.where).params).toStrictEqual([SRC_ID, 'PENDING_PAYMENT', '100.000000'])
      expect(normalise(flip.set)['settledAmount']).toStrictEqual({
        sql: 'coalesce("transactions"."settled_amount", 0) + $1',
        params: [460],
      })
    })

    it('impersonated operator is recorded as the validator (real operator wins)', async () => {
      const { svc, events } = build()
      await svc.settleByAdmin(OB_ID, { ...settlerAdmin, impersonatorId: 'real-op' }, ADMIN_PERSONAL)
      expect((events[1] as Extract<Event, { kind: 'update' }>).set).toMatchObject({
        validatedBy: 'real-op',
      })
    })

    it('selected txDate is written at UTC midnight; absent -> txDate key not written', async () => {
      const a = build()
      await a.svc.settleByAdmin(OB_ID, settlerAdmin, { ...ADMIN_PERSONAL, txDate: '2026-07-15' })
      expect((a.events[1] as Extract<Event, { kind: 'update' }>).set['txDate']).toStrictEqual(
        new Date('2026-07-15T00:00:00.000Z'),
      )
      h.events.length = 0
      const b = build()
      await b.svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect('txDate' in (b.events[1] as Extract<Event, { kind: 'update' }>).set).toBe(false)
    })

    // The bounds of the chosen date are checked before the transaction, against the source's date.
    it.each([
      { label: 'a source date', read: new Date('2026-07-01T00:00:00.000Z') },
      { label: 'no source date', read: null },
    ])('a selected txDate binds the flip to the date it was checked against: $label', async (c) => {
      const { svc, events } = build({ source: { txDate: c.read } })
      await svc.settleByAdmin(OB_ID, settlerAdmin, { ...ADMIN_PERSONAL, txDate: '2026-07-15' })
      const { sql, params } = compile((events[1] as Extract<Event, { kind: 'update' }>).where)
      expect(sql).toMatch(
        /date_trunc\('milliseconds', "transactions"\."tx_date"\) IS NOT DISTINCT FROM \$4\)$/,
      )
      expect(params[3]).toBe(c.read?.toISOString() ?? null)
    })

    it('no selected txDate: the row keeps its own date, so the flip does not bind it', async () => {
      const { svc, events } = build({ source: { txDate: new Date('2026-07-01T00:00:00.000Z') } })
      await svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      const { sql } = compile((events[1] as Extract<Event, { kind: 'update' }>).where)
      expect(sql).not.toContain('tx_date')
    })

    it('zero flipped rows after the source date moved: the answer names the edit', async () => {
      const { svc, dbtx, events, invoices, inserts } = build({ flipRows: [] })
      const fresh = { status: 'PENDING_PAYMENT', deletedAt: null, txDate: NOW }
      dbtx['select'] = (cols: Record<string, unknown>) => ({
        from: () => ({
          where: () =>
            Object.assign(Promise.resolve([fresh]), {
              for: async () => ('role' in cols ? [{ role: 'ADMIN', archivedAt: null }] : []),
            }),
        }),
      })
      await expect(
        svc.settleByAdmin(OB_ID, settlerAdmin, { ...ADMIN_PERSONAL, txDate: '2026-07-15' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', statusCode: 400 },
      })
      expect(kinds(events)).toEqual(['upd:obl', 'upd:tx'])
      expect(invoices.autoCreateForSeniorPayout).not.toHaveBeenCalled()
      expect(inserts).toHaveLength(0)
    })

    it('drop settle: PAYOUT_DROP with accumulating amount/original* stamped, no validator, drop share snapshot', async () => {
      const { svc, events } = build({
        source: {
          type: 'DROP_PENDING_PAYOUT',
          seniorSharePercent: null,
          dropSharePercent: 40,
          dropCascadeOrigin: false,
        },
        obligation: { creditorUserId: DROP_ID },
      })
      await svc.settleByAdmin(OB_ID, settlerAdmin, COMPANY)
      expect(kinds(events)).toEqual(['sole', 'sole', 'upd:obl', 'upd:tx', 'upd:obl'])
      const set = normalise((events[3] as Extract<Event, { kind: 'update' }>).set)
      const acc = { sql: 'coalesce("transactions"."settled_amount", 0) + $1', params: [560] }
      expect(set).toStrictEqual({
        type: 'PAYOUT_DROP',
        status: 'PAID',
        currency: 'USDT',
        amount: acc,
        originalAmount: '560',
        originalCurrency: 'USDT',
        exchangeRate: set['exchangeRate'],
        senderId: ADMIN_ID,
        senderLabel: 'Admin P',
        fundingSource: 'ADMIN_PERSONAL',
        receiptDocumentId: null,
        receiptExternalUrl:
          'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
        payoutRequestId: null,
        seniorSharePercent: null,
        seniorSharePercentSource: null,
        dropSharePercent: null,
        dropSharePercentSource: null,
        settledSharePercent: 40,
        settledAmount: acc,
        settledCurrency: 'USDT',
        notes: `Закриття зобов’язання дропа (${OB_ID})`,
        updatedAt: NOW,
      })
      expect(set['exchangeRate']).toBe('1.00000000')
    })

    it('zero flipped rows aborts: no closing link, no invoice, no audit', async () => {
      const { svc, events, invoices, inserts } = build({ flipRows: [] })
      await expect(svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)).rejects.toMatchObject({
        response: { code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING', statusCode: 400 },
      })
      expect(kinds(events)).toEqual(['upd:obl', 'upd:tx'])
      expect(invoices.autoCreateForSeniorPayout).not.toHaveBeenCalled()
      expect(inserts).toHaveLength(0)
    })
  })

  describe('closing link', () => {
    it('points the obligation at the SAME flipped source row, keyed on the obligation id', async () => {
      const { svc, events } = build()
      await svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      const link = events[2] as Extract<Event, { kind: 'update' }>
      expect(link.table).toBe(pendingObligations)
      expect(link.set).toStrictEqual({ closingTransactionId: SRC_ID, updatedAt: NOW })
      expect(compile(link.where)).toStrictEqual({
        sql: '"pending_obligations"."id" = $1',
        params: [OB_ID],
      })
      expect(link.ret).toBeUndefined()
    })
  })

  describe('result of the committed transaction', () => {
    it('returns the flipped row and triggers the invoice only for SENIOR_INCOME', async () => {
      const s = build()
      const res = await s.svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(res.created).toHaveLength(1)
      expect(res.created[0]?.id).toBe(SRC_ID)
      expect(s.invoices.autoCreateForSeniorPayout).toHaveBeenCalledWith(SRC_ID)
      expect(s.inserts).toHaveLength(1)

      h.events.length = 0
      const d = build({
        source: { type: 'DROP_PENDING_PAYOUT', seniorSharePercent: null, dropSharePercent: 40 },
      })
      await d.svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(d.invoices.autoCreateForSeniorPayout).not.toHaveBeenCalled()
    })

    it('a failed invoice leaves the settle done and is logged by id and error name only', async () => {
      const s = build()
      s.invoices.autoCreateForSeniorPayout.mockRejectedValueOnce(
        new TypeError('text that may quote a row'),
      )
      const res = await s.svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(res.created[0]?.id).toBe(SRC_ID)
      expect(s.inserts).toHaveLength(1)
      expect(Logger.prototype.error).toHaveBeenCalledExactlyOnceWith(
        `settleByAdmin: tx=${SRC_ID} is paid, its invoice or the notification about it failed (TypeError)`,
      )
    })

    it('the PAY entry records the receipt the flipped row carries (fix round 6, SO-4)', async () => {
      const url =
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090'
      const s = build({
        flipRows: [
          {
            id: SRC_ID,
            type: 'SENIOR_INCOME',
            amount: '560',
            currency: 'USDT',
            receiptDocumentId: null,
            receiptExternalUrl: url,
          },
        ],
      })
      await s.svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(s.inserts[0]).toMatchObject({
        action: 'PAY',
        metadata: { oldDocId: null, oldExtUrl: null, newDocId: null, newExtUrl: url },
      })
    })

    it('the PAY entry names the receipt the flip found on the row, not the one read before', async () => {
      const s = build({
        source: { receiptDocumentId: null, receiptExternalUrl: 'https://old' },
        storedReceipt: { receiptDocumentId: 'doc-attached', receiptExternalUrl: null },
        flipRows: [{ id: SRC_ID, type: 'SENIOR_INCOME', receiptExternalUrl: 'https://paid' }],
      })
      await s.svc.settleByAdmin(OB_ID, settlerAdmin, ADMIN_PERSONAL)
      expect(s.inserts[0]).toMatchObject({
        metadata: { oldDocId: 'doc-attached', oldExtUrl: null, newExtUrl: 'https://paid' },
      })
      expect(s.receiptLocks).toHaveLength(1)
      expect(compile(s.receiptLocks[0]!.where).params).toEqual([SRC_ID])
    })
  })
})
