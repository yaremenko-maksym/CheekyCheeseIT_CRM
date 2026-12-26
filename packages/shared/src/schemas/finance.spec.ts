/**
 * finance.spec.ts — unit tests for financeSummarySchema.dropBalances
 * covering the new dropSharePercent + pendingCount fields added in
 * feat/drop-balances-panel.
 *
 * MED-3 note: dropSharePercent is now z.number() (non-nullable). The backend
 * applies DEFAULT_DROP_SHARE_PERCENT before responding, so null never reaches
 * the client. The «accepts null» test has been replaced with a rejection test.
 */
import { describe, expect, it } from 'vitest'
import {
  confirmPayoutSchema,
  createPayoutRequestSchema,
  extractOnChainTxHash,
  financeSummarySchema,
  incomeComplianceOverviewSchema,
  incomeComplianceProjectSchema,
  incomeComplianceReceiverSchema,
  manualConfirmPayoutSchema,
  payPayoutRequestSchema,
  transactionSchema,
} from './finance'

describe('createPayoutRequestSchema — optional payout business date', () => {
  const transactionIds = ['00000000-0000-4000-8000-000000000001']

  it('accepts an omitted or valid YYYY-MM-DD txDate', () => {
    expect(createPayoutRequestSchema.safeParse({ transactionIds }).success).toBe(true)
    expect(
      createPayoutRequestSchema.safeParse({ transactionIds, txDate: '2026-10-05' }).success,
    ).toBe(true)
  })

  it('rejects a malformed txDate', () => {
    expect(
      createPayoutRequestSchema.safeParse({ transactionIds, txDate: '05.10.2026' }).success,
    ).toBe(false)
  })

  it('rejects a syntactically valid but non-existent calendar date', () => {
    expect(
      createPayoutRequestSchema.safeParse({ transactionIds, txDate: '2026-02-31' }).success,
    ).toBe(false)
  })
})

describe('finance payment schemas — optional business date', () => {
  const validDate = '2026-10-05'
  const invalidDate = '05.10.2026'
  const uuid = '00000000-0000-4000-8000-000000000001'
  const hash = `0x${'a'.repeat(64)}`

  it.each([
    ['payPayoutRequest', payPayoutRequestSchema, { txHash: hash }],
    ['manualConfirmPayout', manualConfirmPayoutSchema, { method: 'CASH' }],
    ['confirmPayout', confirmPayoutSchema, { recipientAdminId: uuid, method: 'CASH' }],
  ] as const)('%s accepts YYYY-MM-DD and rejects another date format', (_name, schema, base) => {
    expect(schema.safeParse({ ...base, txDate: validDate }).success).toBe(true)
    expect(schema.safeParse({ ...base, txDate: invalidDate }).success).toBe(false)
    expect(schema.safeParse({ ...base, txDate: '2026-02-31' }).success).toBe(false)
  })
})

const baseSummary = {
  totalIncome: 50000,
  totalExpenses: 12000,
  totalSalaries: 5000,
  netBalance: 33000,
  adminBalances: [],
  monthly: [],
}

describe('financeSummarySchema.dropBalances — new fields', () => {
  it('parses a drop balance entry with dropSharePercent and pendingCount', () => {
    const result = financeSummarySchema.parse({
      ...baseSummary,
      dropBalances: [
        {
          userId: 'a0000000-0000-4000-8000-000000000007',
          displayName: 'Drop User',
          balance: 1250.5,
          dropSharePercent: 7,
          pendingCount: 2,
        },
      ],
    })
    const entry = result.dropBalances[0]!
    expect(entry.dropSharePercent).toBe(7)
    expect(entry.pendingCount).toBe(2)
    expect(entry.balance).toBe(1250.5)
  })

  it('rejects null dropSharePercent (MED-3: backend always sends a number)', () => {
    // Backend applies DEFAULT_DROP_SHARE_PERCENT fallback before responding,
    // so the client schema should reject null to keep the contract honest.
    expect(() =>
      financeSummarySchema.parse({
        ...baseSummary,
        dropBalances: [
          {
            userId: 'a0000000-0000-4000-8000-000000000007',
            displayName: 'Drop User',
            balance: 0,
            dropSharePercent: null,
            pendingCount: 0,
          },
        ],
      }),
    ).toThrow()
  })

  it('accepts zero balance with pendingCount=0', () => {
    const result = financeSummarySchema.parse({
      ...baseSummary,
      dropBalances: [
        {
          userId: 'a0000000-0000-4000-8000-000000000007',
          displayName: 'Drop User',
          balance: 0,
          dropSharePercent: 5,
          pendingCount: 0,
        },
      ],
    })
    expect(result.dropBalances[0]!.balance).toBe(0)
    expect(result.dropBalances[0]!.pendingCount).toBe(0)
  })

  it('rejects dropSharePercent > 100', () => {
    expect(() =>
      financeSummarySchema.parse({
        ...baseSummary,
        dropBalances: [
          {
            userId: 'a0000000-0000-4000-8000-000000000007',
            displayName: 'Drop User',
            balance: 0,
            dropSharePercent: 101,
            pendingCount: 0,
          },
        ],
      }),
    ).toThrow()
  })

  it('rejects negative pendingCount', () => {
    expect(() =>
      financeSummarySchema.parse({
        ...baseSummary,
        dropBalances: [
          {
            userId: 'a0000000-0000-4000-8000-000000000007',
            displayName: 'Drop User',
            balance: 0,
            dropSharePercent: 5,
            pendingCount: -1,
          },
        ],
      }),
    ).toThrow()
  })

  it('defaults to empty array when dropBalances is omitted', () => {
    const result = financeSummarySchema.parse(baseSummary)
    expect(result.dropBalances).toEqual([])
  })

  it('accepts multiple drop balance entries', () => {
    const result = financeSummarySchema.parse({
      ...baseSummary,
      dropBalances: [
        {
          userId: 'a0000000-0000-4000-8000-000000000007',
          displayName: 'Drop User',
          balance: 300,
          dropSharePercent: 5,
          pendingCount: 1,
        },
        {
          userId: 'a0000000-0000-4000-8000-000000000008',
          displayName: 'Drop User 2',
          balance: -100,
          dropSharePercent: 10,
          pendingCount: 3,
        },
      ],
    })
    expect(result.dropBalances).toHaveLength(2)
    expect(result.dropBalances[1]!.dropSharePercent).toBe(10)
    expect(result.dropBalances[1]!.pendingCount).toBe(3)
  })
})

// ── income compliance overview — accrued fields, security-review PR #531
// (LOW-2): `.default()` is an INPUT-side (`.parse()`) tolerance, not a
// producer-contract change. Pin the default VALUE itself — a mutant flipping
// `.default(false)` to `.default(true)` is otherwise unobserved (nothing else
// in the codebase constructs one of these objects without the field).

const baseProject = {
  projectId: '00000000-0000-4000-8000-000000000001',
  name: 'P',
  companyName: 'C',
  submitted: false,
  pendingValidation: false,
}

describe('incomeComplianceProjectSchema.accrued — default (security-review PR #531 LOW-2)', () => {
  it('defaults to false when omitted', () => {
    const result = incomeComplianceProjectSchema.parse(baseProject)
    expect(result.accrued).toBe(false)
  })

  it('accepts an explicit true', () => {
    const result = incomeComplianceProjectSchema.parse({ ...baseProject, accrued: true })
    expect(result.accrued).toBe(true)
  })
})

describe('incomeComplianceReceiverSchema.accruedCount — default (security-review PR #531 LOW-2)', () => {
  const baseReceiver = {
    userId: '00000000-0000-4000-8000-000000000002',
    displayName: 'R',
    role: 'SENIOR' as const,
    expected: 1,
    submitted: 0,
    pendingCount: 0,
    missingProjects: [],
  }

  it('defaults to 0 when omitted', () => {
    const result = incomeComplianceReceiverSchema.parse(baseReceiver)
    expect(result.accruedCount).toBe(0)
  })

  it('accepts an explicit count', () => {
    const result = incomeComplianceReceiverSchema.parse({ ...baseReceiver, accruedCount: 3 })
    expect(result.accruedCount).toBe(3)
  })
})

describe('incomeComplianceOverviewSchema.totals.accruedProjects — default (security-review PR #531 LOW-2)', () => {
  const baseTotals = {
    expectedProjects: 1,
    submittedProjects: 0,
    laggingReceivers: 1,
    completeReceivers: 0,
    pendingProjects: 0,
  }

  it('defaults to 0 when omitted', () => {
    const result = incomeComplianceOverviewSchema.parse({
      month: '2026-08',
      totals: baseTotals,
      receivers: [],
    })
    expect(result.totals.accruedProjects).toBe(0)
  })

  it('accepts an explicit count', () => {
    const result = incomeComplianceOverviewSchema.parse({
      month: '2026-08',
      totals: { ...baseTotals, accruedProjects: 5 },
      receivers: [],
    })
    expect(result.totals.accruedProjects).toBe(5)
  })
})

// ── transactionSchema.receiptExternalUrl — read-DTO hardening ────────────────

describe('transactionSchema.receiptExternalUrl', () => {
  const baseTx = {
    id: 'a0000000-0000-4000-8000-000000000001',
    type: 'SENIOR_INCOME',
    status: 'VALIDATED',
    amount: '1000.00',
    currency: 'USDT',
    senderId: null,
    senderLabel: null,
    senderName: null,
    receiverId: null,
    receiverLabel: null,
    receiverName: null,
    projectId: null,
    projectName: null,
    payoutRequestId: null,
    seniorSharePercent: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    txFromAddress: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    txDate: null,
    createdBy: 'a0000000-0000-4000-8000-000000000002',
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
  }

  /**
   * task-paid-salary-amount-edit (COPY-M-6) — the dialog picks its text from
   * this value, so both spellings are a contract: blank either one and the
   * operator is either told to save again where that does nothing, or sent to
   * a manual check where a re-save would have fixed it.
   */
  it('carries exactly the two invoice-repair outcomes, spelled out', () => {
    for (const outcome of ['SELF_REPAIRABLE', 'MANUAL_CHECK'] as const) {
      expect(
        transactionSchema.parse({ ...baseTx, invoiceReissueIncomplete: outcome })
          .invoiceReissueIncomplete,
      ).toBe(outcome)
    }
  })

  it('rejects any other outcome, and stays absent on an ordinary read', () => {
    expect(() =>
      transactionSchema.parse({ ...baseTx, invoiceReissueIncomplete: 'SOMETHING_ELSE' }),
    ).toThrow()
    expect(transactionSchema.parse(baseTx).invoiceReissueIncomplete).toBeUndefined()
  })

  it('accepts null receiptExternalUrl', () => {
    expect(() => transactionSchema.parse({ ...baseTx, receiptExternalUrl: null })).not.toThrow()
  })

  it('accepts a valid HTTPS URL', () => {
    expect(() =>
      transactionSchema.parse({
        ...baseTx,
        receiptExternalUrl: 'https://etherscan.io/tx/0xabc123',
      }),
    ).not.toThrow()
  })

  it('rejects a plain string that is not a URL (prevents unsafe href)', () => {
    expect(() => transactionSchema.parse({ ...baseTx, receiptExternalUrl: 'not-a-url' })).toThrow()
  })

  it('rejects an empty string (not a URL)', () => {
    expect(() => transactionSchema.parse({ ...baseTx, receiptExternalUrl: '' })).toThrow()
  })

  // MED-2: scheme allow-list — javascript:/data: must be rejected even if .url() passes
  it('MED-2: rejects javascript: scheme (XSS via href)', () => {
    expect(() =>
      transactionSchema.parse({ ...baseTx, receiptExternalUrl: 'javascript:alert(1)' }),
    ).toThrow()
  })

  it('MED-2: rejects data: URI', () => {
    expect(() =>
      transactionSchema.parse({
        ...baseTx,
        receiptExternalUrl: 'data:text/html,<script>alert(1)</script>',
      }),
    ).toThrow()
  })

  it('MED-2: accepts valid http:// URL', () => {
    expect(() =>
      transactionSchema.parse({ ...baseTx, receiptExternalUrl: 'http://etherscan.io/tx/0xabc' }),
    ).not.toThrow()
  })

  it('MED-2: accepts valid https:// URL', () => {
    expect(() =>
      transactionSchema.parse({
        ...baseTx,
        receiptExternalUrl: 'https://etherscan.io/tx/0xabc123def456',
      }),
    ).not.toThrow()
  })
})

// ── Drop self-view DTOs (task-drop-2-backend) ───────────────────────────────
import {
  dropIncomeDtoSchema,
  dropIncomesQuerySchema,
  dropPaymentDtoSchema,
  dropProjectDtoSchema,
  dropSelfSummarySchema,
  paginatedDropIncomesSchema,
} from './finance'

// task-drop-sees-own-obligations, security-review round 2 (PR #523): the
// `.min(0)` boundary on `pendingObligationCount` (and its sibling
// `pendingIncomesCount`, same shape) had ZERO direct schema-level test
// coverage — every consumer spec only ever constructs VALID DTOs (0, 1, 2,
// …), so the mutation gate's survivor here was genuine: a mutant relaxing
// `.min(0)` to accept negative counts, or a mutant that dropped the `.int()`
// constraint, would never have been observed by anything in this repo.
describe('dropSelfSummarySchema', () => {
  const base = {
    balance: 0,
    dropSharePercent: 5,
    pendingIncomesCount: 0,
    debtToCompany: 0,
    pendingObligationAmount: 0,
    pendingObligationCount: 0,
  }

  it('accepts the all-zero baseline shape', () => {
    expect(() => dropSelfSummarySchema.parse(base)).not.toThrow()
  })

  it('keeps the optional SO-1 stale flag (PR #1606)', () => {
    expect(dropSelfSummarySchema.parse({ ...base, stale: true }).stale).toBe(true)
    expect(dropSelfSummarySchema.parse(base).stale).toBeUndefined()
  })

  it('rejects a negative pendingObligationCount (kills the .min(0) mutant)', () => {
    expect(() => dropSelfSummarySchema.parse({ ...base, pendingObligationCount: -1 })).toThrow()
  })

  it('rejects a non-integer pendingObligationCount', () => {
    expect(() => dropSelfSummarySchema.parse({ ...base, pendingObligationCount: 1.5 })).toThrow()
  })

  it('accepts pendingObligationCount at the boundary (0) and just above it (1)', () => {
    expect(
      dropSelfSummarySchema.parse({ ...base, pendingObligationCount: 0 }).pendingObligationCount,
    ).toBe(0)
    expect(
      dropSelfSummarySchema.parse({ ...base, pendingObligationCount: 1 }).pendingObligationCount,
    ).toBe(1)
  })

  it('rejects a negative pendingIncomesCount (same .min(0) shape, sibling field)', () => {
    expect(() => dropSelfSummarySchema.parse({ ...base, pendingIncomesCount: -1 })).toThrow()
  })

  it('allows pendingObligationAmount and debtToCompany to be negative (unbounded numbers, not counts)', () => {
    // Unlike the *Count fields, these are money figures with no z.number().min()
    // — a defensive check that the schema does NOT accidentally over-constrain
    // them the way the counts are constrained.
    expect(() =>
      dropSelfSummarySchema.parse({ ...base, pendingObligationAmount: -5, debtToCompany: -5 }),
    ).not.toThrow()
  })
})

describe('dropIncomeDtoSchema', () => {
  const base = {
    id: 'a0000000-0000-4000-8000-000000000010',
    companyName: 'TechCorp',
    amount: 1500,
    currency: 'USDT',
    createdAt: '2026-06-12T10:00:00.000Z',
    txDate: null,
    status: 'validated',
    model: 'declared',
  }

  it('parses a valid income row', () => {
    const r = dropIncomeDtoSchema.parse(base)
    expect(r.companyName).toBe('TechCorp')
    expect(r.status).toBe('validated')
    expect(r.model).toBe('declared')
  })

  it.each(['pending', 'validated', 'paid', 'rejected'])('accepts status %s', (status) => {
    expect(dropIncomeDtoSchema.parse({ ...base, status }).status).toBe(status)
  })

  it('`pending_payment` is a filter value, not a status of a row', () => {
    expect(dropIncomesQuerySchema.parse({ status: 'pending_payment' }).status).toBe(
      'pending_payment',
    )
    expect(dropIncomesQuerySchema.safeParse({ status: 'PENDING_PAYMENT' }).success).toBe(false)
    expect(dropIncomeDtoSchema.safeParse({ ...base, status: 'pending_payment' }).success).toBe(
      false,
    )
  })

  it('`awaitsPayout` is optional', () => {
    expect(dropIncomeDtoSchema.parse(base).awaitsPayout).toBeUndefined()
    expect(dropIncomeDtoSchema.parse({ ...base, awaitsPayout: true }).awaitsPayout).toBe(true)
  })

  // task-drop-sees-own-obligations: the feed now covers the company-booked
  // obligation model (DROP_PENDING_PAYOUT/PAYOUT_DROP) alongside the old
  // self-declared DROP_INCOME model — discriminated by `model`.
  it.each(['declared', 'obligation'])('accepts model %s', (model) => {
    expect(dropIncomeDtoSchema.parse({ ...base, model }).model).toBe(model)
  })

  it('rejects an unknown model', () => {
    expect(() => dropIncomeDtoSchema.parse({ ...base, model: 'DROP_PENDING_PAYOUT' })).toThrow()
  })

  it('rejects a DB-internal status that must never reach the FE', () => {
    expect(() => dropIncomeDtoSchema.parse({ ...base, status: 'PENDING_PAYMENT' })).toThrow()
  })

  it('rejects a non-uuid id', () => {
    expect(() => dropIncomeDtoSchema.parse({ ...base, id: 'not-a-uuid' })).toThrow()
  })
})

describe('paginatedDropIncomesSchema', () => {
  it('parses an envelope with items + pagination meta', () => {
    const r = paginatedDropIncomesSchema.parse({
      items: [
        {
          id: 'a0000000-0000-4000-8000-000000000011',
          companyName: 'StartupA',
          amount: 800,
          currency: 'USDT',
          createdAt: '2026-06-10T10:00:00.000Z',
          txDate: null,
          status: 'pending',
          model: 'obligation',
        },
      ],
      total: 42,
      page: 2,
      limit: 20,
    })
    expect(r.items).toHaveLength(1)
    expect(r.total).toBe(42)
    expect(r.page).toBe(2)
    expect(r.items[0]?.model).toBe('obligation')
  })

  it('rejects a non-positive page', () => {
    expect(() =>
      paginatedDropIncomesSchema.parse({ items: [], total: 0, page: 0, limit: 20 }),
    ).toThrow()
  })
})

describe('dropIncomesQuerySchema', () => {
  it('applies default page=1 limit=20 when omitted', () => {
    const r = dropIncomesQuerySchema.parse({})
    expect(r.page).toBe(1)
    expect(r.limit).toBe(20)
  })

  it('coerces string page/limit (query params arrive as strings)', () => {
    const r = dropIncomesQuerySchema.parse({ page: '3', limit: '50' })
    expect(r.page).toBe(3)
    expect(r.limit).toBe(50)
  })

  it('caps limit at 100', () => {
    expect(() => dropIncomesQuerySchema.parse({ limit: '500' })).toThrow()
  })

  // SR-M-1 — from/to are calendar dates, rejected at the boundary.
  //
  // While the window was a JS filter a malformed bound was inert: `Date.parse`
  // gave NaN, every NaN comparison was false, and the endpoint answered 200.
  // Now the bound reaches `pg` as a parameter and an Invalid Date serializes to
  // a string Postgres refuses, turning that 200 into a 500. These cases are the
  // boundary that keeps it a 400.
  it.each(['oops', '2026-13-01', '01-06-2026', '2026-06-01T10:00:00Z', ''])(
    'rejects a malformed `from` (%s)',
    (from) => {
      expect(() => dropIncomesQuerySchema.parse({ from })).toThrow()
    },
  )

  it.each(['oops', '2026-06-31', ''])('rejects a malformed `to` (%s)', (to) => {
    expect(() => dropIncomesQuerySchema.parse({ to })).toThrow()
  })

  it('accepts a well-formed YYYY-MM-DD window', () => {
    const r = dropIncomesQuerySchema.parse({ from: '2026-06-01', to: '2026-06-30' })
    expect(r.from).toBe('2026-06-01')
    expect(r.to).toBe('2026-06-30')
  })

  it('still allows both bounds to be absent', () => {
    const r = dropIncomesQuerySchema.parse({})
    expect(r.from).toBeUndefined()
    expect(r.to).toBeUndefined()
  })

  // task-drop-sees-own-obligations (security-review PR #523 round 1, LOW):
  // widened from a single DROP_INCOME literal to the three types the feed
  // can now actually return (declared + both obligation-lifecycle types).
  it.each(['DROP_INCOME', 'DROP_PENDING_PAYOUT', 'PAYOUT_DROP'])('accepts %s for type', (type) => {
    expect(dropIncomesQuerySchema.parse({ type }).type).toBe(type)
  })

  it('rejects a type outside the drop-income model (another role income type)', () => {
    expect(() => dropIncomesQuerySchema.parse({ type: 'SENIOR_INCOME' })).toThrow()
  })
})

describe('dropProjectDtoSchema', () => {
  const base = {
    id: 'a0000000-0000-4000-8000-000000000012',
    companyName: 'TechCorp',
    seniorDisplayName: 'Oleksiy Kovalenko',
    incomesCount: 12,
    status: 'active',
  }

  it('parses a valid drop-project row with real senior display name', () => {
    const r = dropProjectDtoSchema.parse(base)
    expect(r.seniorDisplayName).toBe('Oleksiy Kovalenko')
    expect(r.incomesCount).toBe(12)
    expect(r.status).toBe('active')
  })

  it('accepts status closed', () => {
    expect(dropProjectDtoSchema.parse({ ...base, status: 'closed' }).status).toBe('closed')
  })

  it('rejects an unknown status', () => {
    expect(() => dropProjectDtoSchema.parse({ ...base, status: 'archived' })).toThrow()
  })

  it('rejects a negative incomesCount', () => {
    expect(() => dropProjectDtoSchema.parse({ ...base, incomesCount: -1 })).toThrow()
  })
})

describe('dropPaymentDtoSchema', () => {
  const base = {
    id: 'a0000000-0000-4000-8000-000000000013',
    amount: 950,
    currency: 'USDT',
    status: 'pending',
    createdAt: '2026-06-12T10:00:00.000Z',
    txDate: null,
  }

  it('parses a payment without txHash (txHash optional)', () => {
    const r = dropPaymentDtoSchema.parse(base)
    expect(r.txHash).toBeUndefined()
    expect(r.status).toBe('pending')
  })

  it('parses a payment with txHash', () => {
    const r = dropPaymentDtoSchema.parse({ ...base, txHash: '0xabc123', status: 'confirmed' })
    expect(r.txHash).toBe('0xabc123')
    expect(r.status).toBe('confirmed')
  })

  it.each(['pending', 'confirmed', 'failed'])('accepts payment status %s', (status) => {
    expect(dropPaymentDtoSchema.parse({ ...base, status }).status).toBe(status)
  })

  it('rejects an income-style status on a payment', () => {
    expect(() => dropPaymentDtoSchema.parse({ ...base, status: 'validated' })).toThrow()
  })
})

/**
 * CR-809-M-6 — `txDate` on the two DROP self-feed DTOs.
 *
 * It is a REQUIRED, nullable key rather than an optional one, deliberately: the
 * feeds are ordered and windowed on the business date, so a producer that
 * silently omits it would hand the client a list sorted by a date the client
 * cannot see — which is the defect being fixed. `null` is the honest value for
 * every row predating #809; omission is not.
 */
describe('CR-809-M-6 — txDate on the DROP feed DTOs', () => {
  const income = {
    id: 'a0000000-0000-4000-8000-000000000014',
    companyName: 'TechCorp',
    amount: 1500,
    currency: 'USDT',
    createdAt: '2026-10-06T10:00:00.000Z',
    txDate: '2026-09-30T00:00:00.000Z',
    status: 'paid',
    model: 'declared',
  }
  const payment = {
    id: 'a0000000-0000-4000-8000-000000000015',
    amount: 950,
    currency: 'USDT',
    status: 'confirmed',
    createdAt: '2026-10-06T10:00:00.000Z',
    txDate: '2026-09-30T00:00:00.000Z',
  }

  it('carries a business date distinct from the creation date on an income', () => {
    const r = dropIncomeDtoSchema.parse(income)
    expect(r.txDate).toBe('2026-09-30T00:00:00.000Z')
    // The pair the finding describes: entered 6 Oct, dated 30 Sep.
    expect(r.createdAt).toBe('2026-10-06T10:00:00.000Z')
  })

  it('carries a business date distinct from the creation date on a payment', () => {
    expect(dropPaymentDtoSchema.parse(payment).txDate).toBe('2026-09-30T00:00:00.000Z')
  })

  it('accepts null for a row that predates custom dates', () => {
    expect(dropIncomeDtoSchema.parse({ ...income, txDate: null }).txDate).toBeNull()
    expect(dropPaymentDtoSchema.parse({ ...payment, txDate: null }).txDate).toBeNull()
  })

  it('rejects an OMITTED txDate on both — the key is required, not optional', () => {
    const { txDate: _incomeDate, ...incomeNoDate } = income
    const { txDate: _paymentDate, ...paymentNoDate } = payment
    expect(() => dropIncomeDtoSchema.parse(incomeNoDate)).toThrow()
    expect(() => dropPaymentDtoSchema.parse(paymentNoDate)).toThrow()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// HIGH-1 (security-review PR #438) — the manual-confirm write boundary.
//
// `txHash` used to be `z.string().max(255)`: ANY string passed, went straight
// into `payout_requests.tx_hash`, credited the company account, and — because
// the consumed-hash registry could not recognise a non-bare-hash value —
// escaped the "one transfer settles one thing" invariant. Validating the format
// here means a bad value never reaches the money path at all.
// ─────────────────────────────────────────────────────────────────────────────
describe('manualConfirmPayoutSchema.txHash — format is validated', () => {
  const HASH = '0x' + 'a'.repeat(64)

  it('accepts a bare hash', () => {
    expect(manualConfirmPayoutSchema.parse({ method: 'ADMIN_USDT', txHash: HASH }).txHash).toBe(
      HASH,
    )
  })

  it('accepts an explorer link (the format the deposit endpoint advertises)', () => {
    const link = `https://etherscan.io/tx/${HASH}`
    expect(manualConfirmPayoutSchema.parse({ method: 'ADMIN_USDT', txHash: link }).txHash).toBe(
      link,
    )
  })

  it('accepts omitted / null / empty (manual settlement without a hash)', () => {
    expect(() => manualConfirmPayoutSchema.parse({ method: 'CASH' })).not.toThrow()
    expect(() => manualConfirmPayoutSchema.parse({ method: 'CASH', txHash: null })).not.toThrow()
    expect(() => manualConfirmPayoutSchema.parse({ method: 'CASH', txHash: '' })).not.toThrow()
  })

  it('REJECTS a truncated hash (was accepted by the old `length >= 10` rule)', () => {
    expect(() =>
      manualConfirmPayoutSchema.parse({ method: 'ADMIN_USDT', txHash: '0xabcdef0123456789' }),
    ).toThrow()
  })

  it('REJECTS free text that merely looks long enough', () => {
    expect(() =>
      manualConfirmPayoutSchema.parse({
        method: 'ADMIN_USDT',
        txHash: 'paid by bank transfer on friday',
      }),
    ).toThrow()
  })
})

describe('extractOnChainTxHash — ONE rule for every money path', () => {
  const HASH = '0x' + 'ab'.repeat(32)

  it('extracts from a bare hash and from a link, always lowercase', () => {
    expect(extractOnChainTxHash(HASH)).toBe(HASH)
    const mixedCaseLink = `https://etherscan.io/tx/${HASH.toUpperCase().replace('0X', '0x')}`
    expect(extractOnChainTxHash(mixedCaseLink)).toBe(HASH)
  })

  it('returns null for synthetic markers and junk', () => {
    expect(extractOnChainTxHash('0xSIM' + 'b'.repeat(56))).toBeNull()
    expect(extractOnChainTxHash('0xMANUAL' + 'c'.repeat(52))).toBeNull()
    expect(extractOnChainTxHash('0x123')).toBeNull()
    expect(extractOnChainTxHash(null)).toBeNull()
  })
})
