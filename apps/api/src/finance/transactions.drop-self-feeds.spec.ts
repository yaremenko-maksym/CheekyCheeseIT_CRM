/**
 * Unit tests for the drop self-view feeds added in task-drop-2-backend:
 *   - TransactionsService.getDropSelfIncomes  (GET /finance/drop/me/incomes)
 *   - TransactionsService.getDropSelfPayments (GET /finance/drop/me/payments)
 *
 * Coverage:
 *  RBAC (self-only): every non-DROP role → 403 on both feeds.
 *  Incomes: status mapping (DB → FE) for BOTH income models (task-drop-sees-
 *    own-obligations: DROP_INCOME declared vs DROP_PENDING_PAYOUT/PAYOUT_DROP
 *    obligation, discriminated by `model`), companyName resolution
 *    (senderLabel → project.companyName → '' for declared;
 *    project.companyName → '' for obligation — `senderLabel` on an obligation
 *    row is always the literal 'COMPANY' marker, never a real company name),
 *    status filter, from/to date-window filter, pagination (page/limit slice
 *    + total before slice), createdAt ISO.
 *  Payments: status mapping (PENDING_PAYMENT→pending, PAID→confirmed,
 *    REJECTED→failed), txHash present/absent, amount parse, ISO createdAt.
 *
 * Pure stub for DatabaseService — no Postgres. The DB-level self-scope
 * (receiverId/senderId WHERE clauses) is pinned by the real-DB integration
 * spec (drop.rbac.integration.spec.ts). Most tests below use a stub whose
 * `findMany` ignores the `where` argument and just returns canned rows — they
 * target the in-memory mapping / filter / pagination logic.
 *
 * ONE exception (mutation-gate MED-2, security-review PR #523 round 1): the
 * `WHERE type IN (...)` type-scope literal at the `inArray(...)` call site is
 * itself a Drizzle SQL fragment built against the REAL `transactions` table
 * (only the query EXECUTOR is stubbed, not the query-builder), so a mocked
 * `findMany` that ignores its `where` argument structurally cannot observe a
 * mutation of that literal — and the real-DB integration spec cannot either,
 * because Stryker's mutation run excludes every `*.integration.spec.ts` file
 * from discovery (see apps/api/vitest.config.mts `isIntegrationRun`/
 * `INTEGRATION_SPEC_EXCLUDE_GLOB` — integration specs never even parse on a
 * non-integration run, mutated or not). The "DB-level type scope" describe
 * block below captures the real `where` AST instead and walks it (mirrors
 * `collectUuids` in finance-hygiene.unit.spec.ts) to assert on the type list
 * directly — this is what actually kills that class of mutant.
 */
import { describe, expect, it } from 'vitest'
import type { DropIncomesQuery, SessionUser } from '@crm/shared'
import { dropIncomesQuerySchema } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { collectParamValues } from './__test-helpers__/drizzle-where-introspection'

function user(role: SessionUser['role'], id = `${role.toLowerCase()}-1`): SessionUser {
  return {
    id,
    role,
    displayName: `Test ${role}`,
    email: `${id}@test.com`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
    locale: 'uk',
  }
}

const DROP_ID = 'drop-A'

type IncomeRow = {
  id: string
  type: string
  status: string
  amount: string
  currency: string
  senderLabel: string | null
  receiverId: string | null
  txHash?: string | null
  txDate: Date
  createdAt: Date
  project?: { companyName: string } | null
  // task-drop-sees-own-obligations (security-review PR #523 round 1, MED-4).
  companyNameSnapshot?: string | null
}

/** TransactionsService whose `transactions.findMany` returns the supplied rows. */
function makeSvc(rows: unknown[]) {
  const dbStub = {
    db: {
      query: {
        transactions: {
          findMany: () => Promise.resolve(rows),
        },
      },
    },
  }
  return makeTransactionsService({ db: dbStub as never })
}

/**
 * TransactionsService whose `transactions.findMany` CAPTURES the real
 * `where` AST it was called with (mutation-gate MED-2 — see file header).
 * `getWhere()` returns whatever was captured by the LAST call.
 */
function makeSvcCapturingWhere(rows: unknown[]): {
  svc: ReturnType<typeof makeTransactionsService>
  getWhere: () => unknown
} {
  let capturedWhere: unknown
  const dbStub = {
    db: {
      query: {
        transactions: {
          findMany: (args?: { where?: unknown }) => {
            capturedWhere = args?.where
            return Promise.resolve(rows)
          },
        },
      },
    },
  }
  return { svc: makeTransactionsService({ db: dbStub as never }), getWhere: () => capturedWhere }
}

// `collectParamValues` — see ./__test-helpers__/drizzle-where-introspection.ts
// (extracted there, security-review PR #523 round 2 MED-7, once
// transactions.drop-self-summary.spec.ts needed the exact same walker for
// its own WHERE-capturing test — a single source of truth for BOTH specs
// instead of two copies drifting apart).

function q(overrides: Partial<DropIncomesQuery> = {}): DropIncomesQuery {
  return dropIncomesQuerySchema.parse(overrides)
}

const forbiddenRoles: SessionUser['role'][] = ['SENIOR', 'JUNIOR', 'HR', 'ADMIN']

// ── getDropSelfIncomes ───────────────────────────────────────────────────────

describe('getDropSelfIncomes — RBAC (self-only)', () => {
  for (const role of forbiddenRoles) {
    it(`throws ForbiddenException for role ${role}`, async () => {
      const svc = makeSvc([])
      await expect(svc.getDropSelfIncomes(user(role), q())).rejects.toMatchObject({
        response: { code: 'FINANCE_DROP_INCOMES_FORBIDDEN', statusCode: 403 },
      })
    })
  }

  it('DROP → resolves a paginated envelope', async () => {
    const svc = makeSvc([])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res).toEqual({ items: [], total: 0, page: 1, limit: 20 })
  })
})

// task-drop-sees-own-obligations — mutation-gate MED-2 (security-review PR
// #523 round 1): closes the surviving mutant on the `inArray(transactions.type,
// [...])` type-scope literal — see the file header for why the mocked-row
// tests above cannot observe it and the real-DB integration spec cannot
// either under Stryker.
describe('getDropSelfIncomes — DB-level type scope (§AC3, mutation-gate MED-2)', () => {
  it('WHERE clause binds exactly the three drop income types — nothing more, nothing less', async () => {
    const { svc, getWhere } = makeSvcCapturingWhere([])
    await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    const bound = collectParamValues(getWhere())

    // The receiverId (a UUID) is ALSO a bound Param on this WHERE — filter it
    // out so the type-scope assertion below is exact, not just "contains".
    const boundTypeStrings = bound.filter(
      (v): v is string => typeof v === 'string' && v !== user('DROP', DROP_ID).id,
    )
    expect(boundTypeStrings.sort()).toEqual(
      ['DROP_INCOME', 'DROP_PENDING_PAYOUT', 'PAYOUT_DROP'].sort(),
    )
  })
})

function income(overrides: Partial<IncomeRow> = {}): IncomeRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'DROP_INCOME',
    status: 'PENDING',
    amount: '1000',
    currency: 'USDT',
    senderLabel: 'TechCorp',
    receiverId: DROP_ID,
    txDate: new Date('2026-08-01T00:00:00.000Z'),
    createdAt: new Date('2026-06-12T10:00:00.000Z'),
    project: { companyName: 'TechCorp Project' },
    ...overrides,
  }
}

describe('getDropSelfIncomes — status mapping', () => {
  const cases: Array<[string, string]> = [
    ['PENDING', 'pending'],
    ['VALIDATED', 'validated'],
    ['PAID', 'paid'],
    ['REJECTED', 'rejected'],
  ]
  for (const [db, fe] of cases) {
    it(`maps DB ${db} → ${fe}`, async () => {
      const svc = makeSvc([income({ status: db })])
      const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
      expect(res.items[0]!.status).toBe(fe)
    })
  }

  it('maps an unexpected DB status defensively to pending (never leaks the enum)', async () => {
    const svc = makeSvc([income({ status: 'LOCKED' })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.status).toBe('pending')
  })
})

describe('getDropSelfIncomes — companyName resolution', () => {
  it('uses senderLabel when present', async () => {
    const svc = makeSvc([income({ senderLabel: 'AcmeCo', project: { companyName: 'Other' } })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.companyName).toBe('AcmeCo')
  })

  it('falls back to project.companyName when senderLabel is null', async () => {
    const svc = makeSvc([income({ senderLabel: null, project: { companyName: 'ProjectCo' } })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.companyName).toBe('ProjectCo')
  })

  it("falls back to '' when neither senderLabel nor project present", async () => {
    const svc = makeSvc([income({ senderLabel: null, project: null })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.companyName).toBe('')
  })
})

// task-drop-sees-own-obligations: the feed's second model — a company-booked
// IOU (DROP_PENDING_PAYOUT, later settled IN PLACE to PAYOUT_DROP). Same
// factory shape as `income()` but `senderLabel` is always the literal
// 'COMPANY' marker `bookAdminObligations` stamps — never a real company name.
// `companyNameSnapshot` defaults to matching `project.companyName` — the
// NORMAL post-migration shape every row `bookAdminObligations` books now
// carries (security-review PR #523 round 1, MED-4). Tests that need the
// LEGACY pre-migration shape (no snapshot yet) pass `companyNameSnapshot: null`
// explicitly.
function obligationRow(overrides: Partial<IncomeRow> = {}): IncomeRow {
  return {
    id: '00000000-0000-4000-8000-000000000002',
    type: 'DROP_PENDING_PAYOUT',
    status: 'PENDING_PAYMENT',
    amount: '800.48',
    currency: 'USDT',
    senderLabel: 'COMPANY',
    receiverId: DROP_ID,
    txDate: new Date('2026-08-01T00:00:00.000Z'),
    createdAt: new Date('2026-08-12T09:00:00.000Z'),
    project: { companyName: 'GamingTec' },
    companyNameSnapshot: 'GamingTec',
    ...overrides,
  }
}

describe('getDropSelfIncomes — model discriminator (§AC3)', () => {
  it('a DROP_INCOME row carries model="declared"', async () => {
    const svc = makeSvc([income()])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.model).toBe('declared')
  })

  it('a DROP_PENDING_PAYOUT row carries model="obligation"', async () => {
    const svc = makeSvc([obligationRow()])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.model).toBe('obligation')
  })

  it('a settled PAYOUT_DROP row ALSO carries model="obligation" (same row, flipped in place)', async () => {
    const svc = makeSvc([obligationRow({ type: 'PAYOUT_DROP', status: 'PAID' })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.model).toBe('obligation')
    expect(res.items[0]!.status).toBe('paid')
  })

  it('BOTH models are returned together, each keeping its own discriminator (§AC3)', async () => {
    const svc = makeSvc([income(), obligationRow()])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.total).toBe(2)
    const models = res.items.map((i) => i.model).sort()
    expect(models).toEqual(['declared', 'obligation'])
  })

  // §AC4: exact-cent parity with the booked amount — no rounding drift.
  it('obligation amount matches the booked figure to the cent (§AC4)', async () => {
    const svc = makeSvc([obligationRow({ amount: '800.48' })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.amount).toBe(800.48)
  })
})

describe('getDropSelfIncomes — obligation status mapping', () => {
  const cases: Array<[string, string]> = [
    ['PENDING_PAYMENT', 'pending'],
    ['REJECTED', 'rejected'],
  ]
  for (const [db, fe] of cases) {
    it(`DROP_PENDING_PAYOUT maps DB ${db} → ${fe}`, async () => {
      const svc = makeSvc([obligationRow({ status: db })])
      const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
      expect(res.items[0]!.status).toBe(fe)
    })
  }

  it('a row that waits for a payment is `pending` with `awaitsPayout`, in both models', async () => {
    const svc = makeSvc([
      obligationRow({ status: 'PENDING_PAYMENT' }),
      income({ status: 'PENDING_PAYMENT' }),
      income({ status: 'PENDING' }),
    ])
    const { items } = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(items).toMatchObject([
      { status: 'pending', awaitsPayout: true, model: 'obligation' },
      { status: 'pending', awaitsPayout: true, model: 'declared' },
      { status: 'pending', awaitsPayout: false, model: 'declared' },
    ])
  })

  it.each([
    ['pending', [{ model: 'declared', awaitsPayout: false }]],
    [
      'pending_payment',
      [
        { model: 'obligation', awaitsPayout: true },
        { model: 'declared', awaitsPayout: true },
      ],
    ],
  ] as const)('the filter %s gives the rows of that step', async (status, rows) => {
    const svc = makeSvc([
      obligationRow({ status: 'PENDING_PAYMENT' }),
      income({ status: 'PENDING_PAYMENT' }),
      income({ status: 'PENDING' }),
    ])
    const { items, total } = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q({ status }))
    expect(items).toMatchObject(rows)
    expect(total).toBe(rows.length)
  })

  it('PAYOUT_DROP maps DB PAID → paid', async () => {
    const svc = makeSvc([obligationRow({ type: 'PAYOUT_DROP', status: 'PAID' })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.status).toBe('paid')
  })

  it('an obligation row never resolves to "validated" (declared-only state)', async () => {
    // Defensive: even an unexpected DB status on an obligation row must never
    // surface the DROP_INCOME-only 'validated' state.
    const svc = makeSvc([obligationRow({ status: 'VALIDATED' })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.status).not.toBe('validated')
  })

  it("companyName NEVER uses the 'COMPANY' senderLabel marker", async () => {
    const svc = makeSvc([
      obligationRow({ senderLabel: 'COMPANY', companyNameSnapshot: 'GamingTec' }),
    ])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.companyName).not.toBe('COMPANY')
    expect(res.items[0]!.companyName).toBe('GamingTec')
  })

  // task-drop-sees-own-obligations (security-review PR #523 round 1, MED-4):
  // companyNameSnapshot is frozen at booking time — a LATER project rename
  // must never rewrite what a drop reads as the history of money already
  // booked under the old name. Simulates exactly that: the snapshot and the
  // (renamed) live project disagree, and the snapshot must win.
  it('companyName uses the FROZEN companyNameSnapshot, not the live (renamed) project name', async () => {
    const svc = makeSvc([
      obligationRow({
        companyNameSnapshot: 'GamingTec (old name)',
        project: { companyName: 'GamingTec Rebrand LLC' },
      }),
    ])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.companyName).toBe('GamingTec (old name)')
  })

  it('companyName falls back to the live project join when companyNameSnapshot is NULL (legacy pre-migration row)', async () => {
    const svc = makeSvc([
      obligationRow({ companyNameSnapshot: null, project: { companyName: 'LegacyRowCo' } }),
    ])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.companyName).toBe('LegacyRowCo')
  })

  it("companyName falls back to '' when BOTH the snapshot and the project link are gone", async () => {
    const svc = makeSvc([obligationRow({ companyNameSnapshot: null, project: null })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.companyName).toBe('')
  })
})

describe('getDropSelfIncomes — mapping fields', () => {
  it('parses amount to number, currency passthrough, createdAt ISO', async () => {
    const svc = makeSvc([income({ amount: '1500.50', currency: 'USD' })])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q())
    expect(res.items[0]!.amount).toBe(1500.5)
    expect(res.items[0]!.currency).toBe('USD')
    expect(res.items[0]!.createdAt).toBe('2026-06-12T10:00:00.000Z')
  })
})

describe('getDropSelfIncomes — status filter', () => {
  it('returns only rows matching the requested mapped status', async () => {
    const svc = makeSvc([
      income({ id: '00000000-0000-4000-8000-00000000000a', status: 'PENDING' }),
      income({ id: '00000000-0000-4000-8000-00000000000b', status: 'VALIDATED' }),
      income({ id: '00000000-0000-4000-8000-00000000000c', status: 'VALIDATED' }),
    ])
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q({ status: 'validated' }))
    expect(res.total).toBe(2)
    expect(res.items.every((i) => i.status === 'validated')).toBe(true)
  })
})

/**
 * CR-809-M-6 — the from/to window used to be asserted here, through a stub
 * whose `findMany` ignores its `where` argument. That worked while the window
 * was a JS filter applied to the rows the stub returned; the window is now part
 * of the SQL predicate, so a stub that ignores `where` structurally cannot
 * observe it — every case would return every canned row and "pass" by being
 * blind. Keeping them would have been worse than deleting them: four green
 * tests asserting a filter that no longer runs.
 *
 * The coverage moved, it was not dropped:
 *   - the predicate itself (which column, which comparison, which bound values,
 *     and that an absent `from`/`to` binds nothing) — `drop-self.service.spec.ts`,
 *     via the compiled SQL text and params;
 *   - the inclusive EDGES, including the 23:59:59.999 extension of the `to` day
 *     that MED review finding code-review-2 added, and the business-date key
 *     itself — `drop-self-business-date.integration.spec.ts`, against real
 *     Postgres, which is where a boundary belongs: it is a property of the
 *     comparison the database performs, not of a JS `<=`.
 *
 * The status filter and pagination below still run in memory and are still
 * asserted here.
 */

describe('getDropSelfIncomes — pagination', () => {
  const rows = Array.from({ length: 25 }, (_, i) =>
    income({
      id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
      // distinct createdAt so ordering by the DB (here: input order) is stable
      createdAt: new Date(2026, 5, 1, 0, i, 0),
    }),
  )

  it('page 1 limit 10 → 10 items, total = 25', async () => {
    const svc = makeSvc(rows)
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q({ page: 1, limit: 10 }))
    expect(res.items).toHaveLength(10)
    expect(res.total).toBe(25)
    expect(res.page).toBe(1)
    expect(res.limit).toBe(10)
  })

  it('page 3 limit 10 → last 5 items', async () => {
    const svc = makeSvc(rows)
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q({ page: 3, limit: 10 }))
    expect(res.items).toHaveLength(5)
    expect(res.total).toBe(25)
  })

  it('page beyond range → empty items, total unchanged', async () => {
    const svc = makeSvc(rows)
    const res = await svc.getDropSelfIncomes(user('DROP', DROP_ID), q({ page: 99, limit: 10 }))
    expect(res.items).toHaveLength(0)
    expect(res.total).toBe(25)
  })
})

// ── getDropSelfPayments ──────────────────────────────────────────────────────

type PaymentRow = {
  id: string
  type: string
  status: string
  amount: string
  currency: string
  senderId: string | null
  txHash: string | null
  txDate: Date
  createdAt: Date
}

function payment(overrides: Partial<PaymentRow> = {}): PaymentRow {
  return {
    id: '00000000-0000-4000-8000-000000000201',
    type: 'PAYOUT',
    status: 'PENDING_PAYMENT',
    amount: '950',
    currency: 'USDT',
    senderId: DROP_ID,
    txHash: null,
    txDate: new Date('2026-08-01T00:00:00.000Z'),
    createdAt: new Date('2026-06-12T10:00:00.000Z'),
    ...overrides,
  }
}

describe('getDropSelfPayments — RBAC (self-only)', () => {
  for (const role of forbiddenRoles) {
    it(`throws ForbiddenException for role ${role}`, async () => {
      const svc = makeSvc([])
      await expect(svc.getDropSelfPayments(user(role))).rejects.toMatchObject({
        response: { code: 'FINANCE_DROP_PAYMENTS_FORBIDDEN', statusCode: 403 },
      })
    })
  }

  it('DROP → resolves an array', async () => {
    const svc = makeSvc([])
    const res = await svc.getDropSelfPayments(user('DROP', DROP_ID))
    expect(res).toEqual([])
  })
})

describe('getDropSelfPayments — status mapping', () => {
  const cases: Array<[string, string]> = [
    ['PENDING_PAYMENT', 'pending'],
    ['PAID', 'confirmed'],
    ['REJECTED', 'failed'],
    // Phase 4-B cash-payment gate: explicit case in mapDropPaymentStatus.
    // Fix: MED security finding — was previously falling through silent default.
    ['PENDING_CASH_CONFIRM', 'pending'],
  ]
  for (const [db, fe] of cases) {
    it(`maps DB ${db} → ${fe}`, async () => {
      const svc = makeSvc([payment({ status: db })])
      const res = await svc.getDropSelfPayments(user('DROP', DROP_ID))
      expect(res[0]!.status).toBe(fe)
    })
  }

  it('maps an unexpected DB status defensively to pending', async () => {
    const svc = makeSvc([payment({ status: 'LOCKED' })])
    const res = await svc.getDropSelfPayments(user('DROP', DROP_ID))
    expect(res[0]!.status).toBe('pending')
  })
})

describe('getDropSelfPayments — mapping fields', () => {
  it('omits txHash when null', async () => {
    const svc = makeSvc([payment({ txHash: null })])
    const res = await svc.getDropSelfPayments(user('DROP', DROP_ID))
    expect(res[0]!.txHash).toBeUndefined()
    expect('txHash' in res[0]!).toBe(false)
  })

  it('includes txHash when present', async () => {
    const svc = makeSvc([payment({ txHash: '0xabc123', status: 'PAID' })])
    const res = await svc.getDropSelfPayments(user('DROP', DROP_ID))
    expect(res[0]!.txHash).toBe('0xabc123')
  })

  it('parses amount, passes currency, ISO createdAt', async () => {
    const svc = makeSvc([payment({ amount: '2300.25', currency: 'USD' })])
    const res = await svc.getDropSelfPayments(user('DROP', DROP_ID))
    expect(res[0]!.amount).toBe(2300.25)
    expect(res[0]!.currency).toBe('USD')
    expect(res[0]!.createdAt).toBe('2026-06-12T10:00:00.000Z')
  })
})
