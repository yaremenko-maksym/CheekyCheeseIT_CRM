/**
 * Drop role - phase 4-A. RBAC + filter / wire-shape tests for
 * `BalanceService.assertCan*` helpers and `BalanceService.getPendingObligations`
 * — the two surfaces the `PendingObligationsController` glues to
 * `/api/pending-obligations` — plus the controller itself: it pins a SENIOR
 * caller to their own creditor id whatever the query string says.
 */
import { describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import type { SessionUser } from '@crm/shared'
import { BalanceController, PendingObligationsController } from './balance.controller'
import { BalanceService } from './balance.service'

const adminUser: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'a@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const seniorA: SessionUser = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'SENIOR',
  displayName: 'Senior A',
  email: 'sa@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const seniorB: SessionUser = {
  id: '22222222-2222-4222-8222-222222222222',
  role: 'SENIOR',
  displayName: 'Senior B',
  email: 'sb@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const juniorUser: SessionUser = {
  id: 'junior-1',
  role: 'JUNIOR',
  displayName: 'Junior',
  email: 'j@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const hrUser: SessionUser = {
  id: 'hr-1',
  role: 'HR',
  displayName: 'HR',
  email: 'h@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const dropUser: SessionUser = {
  id: 'drop-1',
  role: 'DROP',
  displayName: 'Drop',
  email: 'd@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

interface ObligationRow {
  id: string
  creditorUserId: string
  debtorType: 'DROP' | 'TOV' | 'ADMIN'
  debtorUserId: string | null
  sourceTransactionId: string
  closingTransactionId: string | null
  amount: string
  currency: 'USDT' | 'USD' | 'EUR' | 'UAH'
  status: 'PENDING' | 'PAID' | 'CANCELLED'
  createdAt: Date
  updatedAt: Date
}

function makeService(obligations: ObligationRow[] = []): BalanceService {
  // The mock observes `where` for the filter-correctness tests by stashing
  // calls. For pure RBAC tests where the data is irrelevant we just return
  // the static list.
  const drizzleClient = {
    query: {
      transactions: { findMany: async () => [] },
      pendingObligations: {
        findMany: async () => obligations,
      },
    },
  }
  const db = { db: drizzleClient } as never
  const nbu = {
    getRates: async () => ({ usdUah: '40', usdtUah: '40', eurUah: '44', date: '' }),
  } as never
  return new BalanceService(db, nbu)
}

function makeObligation(overrides: Partial<ObligationRow> = {}): ObligationRow {
  const now = new Date('2026-05-30T00:00:00Z')
  return {
    id: 'oblig-1',
    creditorUserId: seniorA.id,
    debtorType: 'TOV',
    debtorUserId: null,
    sourceTransactionId: 'tx-source-1',
    closingTransactionId: null,
    amount: '500',
    currency: 'USDT',
    status: 'PENDING',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

// Phase 4 refactor: assertCanReadTOV removed (AC3) — TOV balance endpoint
// is gone. Tests deleted alongside the implementation.

// ── RBAC: assertCanReadAdminBalance ───────────────────────────────────────

describe('assertCanReadAdminBalance', () => {
  const svc = makeService()

  it('ADMIN can read own balance', () => {
    expect(() => svc.assertCanReadAdminBalance(adminUser, adminUser.id)).not.toThrow()
  })
  // SEC-13: Phase 4-B "any admin" behaviour reverted. ADMIN is scoped to own
  // balance only — reading a partner's breakdown is a data-leak. The /stats
  // page ONLY passes viewer.id as targetAdminId, so ADMIN sees only their own
  // share on that page.
  it("ADMIN cannot read another admin's balance → ForbiddenException", () => {
    expect(() => svc.assertCanReadAdminBalance(adminUser, 'other-admin')).toThrow(
      "Only that admin can see an admin's balance",
    )
  })
  it.each([seniorA, juniorUser, hrUser, dropUser])('%s forbidden', (user) => {
    expect(() => svc.assertCanReadAdminBalance(user, 'any-admin')).toThrow(
      "Only that admin can see an admin's balance",
    )
  })
})

// ── RBAC: assertCanReadSeniorBalance ──────────────────────────────────────

describe('assertCanReadSeniorBalance', () => {
  const svc = makeService()
  it('ADMIN can read any senior balance', () => {
    expect(() => svc.assertCanReadSeniorBalance(adminUser, seniorA.id)).not.toThrow()
  })

  it('SENIOR can read own balance', () => {
    expect(() => svc.assertCanReadSeniorBalance(seniorA, seniorA.id)).not.toThrow()
  })
  it("SENIOR can NOT read another senior's balance", () => {
    expect(() => svc.assertCanReadSeniorBalance(seniorA, seniorB.id)).toThrow(
      "can see a senior's balance",
    )
  })
  it.each([juniorUser, hrUser, dropUser])('%s forbidden', (user) => {
    expect(() => svc.assertCanReadSeniorBalance(user, seniorA.id)).toThrow(
      "can see a senior's balance",
    )
  })
})

// ── RBAC: assertCanListPendingObligations ─────────────────────────────────

describe('assertCanListPendingObligations', () => {
  const svc = makeService()
  it('ADMIN allowed', () => {
    expect(() => svc.assertCanListPendingObligations(adminUser)).not.toThrow()
  })

  it('SENIOR allowed (will be scoped to self by the controller)', () => {
    expect(() => svc.assertCanListPendingObligations(seniorA)).not.toThrow()
  })
  it.each([juniorUser, hrUser, dropUser])('%s forbidden', (user) => {
    expect(() => svc.assertCanListPendingObligations(user)).toThrow(
      'Only an admin or a senior can see pending obligations',
    )
  })
})

// ── Controller: the creditor filter each role reaches the service with ────

describe('PendingObligationsController.list — creditor filter', () => {
  function build() {
    const svc = makeService()
    const getPendingObligations = vi.spyOn(svc, 'getPendingObligations').mockResolvedValue([])
    return { controller: new PendingObligationsController(svc), getPendingObligations }
  }

  it("a SENIOR asking for another senior's obligations still gets only their own", async () => {
    const { controller, getPendingObligations } = build()
    await controller.list(seniorA, { creditorUserId: seniorB.id })
    expect(getPendingObligations).toHaveBeenCalledWith({ creditorUserId: seniorA.id })
  })

  it('a SENIOR with no creditor in the query is pinned to their own id', async () => {
    const { controller, getPendingObligations } = build()
    await controller.list(seniorA, { status: 'PENDING' })
    expect(getPendingObligations).toHaveBeenCalledWith({
      status: 'PENDING',
      creditorUserId: seniorA.id,
    })
  })

  it.each(['PENDING', 'PAID', 'CANCELLED'])('status %s reaches the service', async (status) => {
    const { controller, getPendingObligations } = build()
    await controller.list(adminUser, { status })
    expect(getPendingObligations).toHaveBeenCalledWith({ status })
  })

  it('an ADMIN passes an explicit creditor through, and lists all of them without one', async () => {
    const { controller, getPendingObligations } = build()
    await controller.list(adminUser, { creditorUserId: seniorB.id })
    await controller.list(adminUser, {})
    // Strict: an absent parameter must not become a key with `undefined`.
    expect(getPendingObligations.mock.calls).toStrictEqual([[{ creditorUserId: seniorB.id }], [{}]])
  })

  // The role answers before the query is looked at: a refused role never learns what a filter may be.
  it.each(
    [juniorUser, hrUser, dropUser].flatMap((user) => [
      { user, role: user.role, query: { creditorUserId: seniorA.id } },
      { user, role: user.role, query: { creditorUserId: [seniorA.id, seniorB.id] } },
    ]),
  )('$role is refused before the service is asked, query $query', async ({ user, query }) => {
    const { controller, getPendingObligations } = build()
    await expect(controller.list(user, query)).rejects.toThrow(
      'Only an admin or a senior can see pending obligations',
    )
    expect(getPendingObligations).not.toHaveBeenCalled()
  })

  // Through the global filter a ZodError is a 400. Repeated, the parameter arrives as an array.
  it.each([
    { creditorUserId: [seniorA.id, seniorB.id] },
    { 'creditorUserId[]': seniorB.id },
    { creditorUserId: 'not-a-uuid' },
    { status: ['PENDING', 'PAID'] },
    { status: 'OPEN' },
    { status: 'pending' },
    { status: '' },
  ])('a query it cannot read is refused, never answered: %j', async (query) => {
    const { controller, getPendingObligations } = build()
    await expect(controller.list(adminUser, query)).rejects.toBeInstanceOf(ZodError)
    await expect(controller.list(seniorA, query)).rejects.toBeInstanceOf(ZodError)
    expect(getPendingObligations).not.toHaveBeenCalled()
  })
})

describe('BalanceController: the currency parameter', () => {
  function build() {
    const svc = makeService()
    const admin = vi.spyOn(svc, 'getAdminBalance').mockResolvedValue({} as never)
    const senior = vi.spyOn(svc, 'getSeniorBalance').mockResolvedValue({} as never)
    const total = vi.spyOn(svc, 'getTotalEarned').mockResolvedValue({} as never)
    return { controller: new BalanceController(svc), admin, senior, total }
  }

  it.each([
    { currency: undefined, read: 'USD' },
    { currency: '', read: 'USD' },
    { currency: 'uah', read: 'UAH' },
  ])('$currency is read as $read', async ({ currency, read }) => {
    const { controller, admin, senior, total } = build()
    await controller.getAdmin(adminUser.id, adminUser, currency)
    await controller.getSenior(seniorA.id, adminUser, currency)
    await controller.getTotalEarned(seniorA.id, adminUser, currency)
    expect(admin).toHaveBeenCalledWith(adminUser.id, read)
    expect(senior).toHaveBeenCalledWith(seniorA.id, read)
    expect(total).toHaveBeenCalledWith(seniorA.id, read)
  })

  it.each([
    { why: 'repeated', currency: ['USD', 'UAH'] },
    { why: 'unknown', currency: 'GBP' },
  ])('$why, it is refused (a 400), not a crash and not a USD answer', async ({ currency }) => {
    const { controller, admin, senior, total } = build()
    await expect(controller.getAdmin(adminUser.id, adminUser, currency)).rejects.toBeInstanceOf(
      ZodError,
    )
    await expect(controller.getSenior(seniorA.id, adminUser, currency)).rejects.toBeInstanceOf(
      ZodError,
    )
    await expect(controller.getTotalEarned(seniorA.id, adminUser, currency)).rejects.toBeInstanceOf(
      ZodError,
    )
    for (const read of [admin, senior, total]) expect(read).not.toHaveBeenCalled()
  })

  // As for the obligations list: a refused role gets the 403, whatever the currency says.
  it.each([seniorB, juniorUser, hrUser, dropUser])(
    '$role is refused before the currency is parsed',
    async (caller) => {
      const { controller, admin, senior, total } = build()
      const unreadable = ['USD', 'UAH']
      const refused = (code: string) => ({ response: { statusCode: 403, code } })
      await expect(controller.getAdmin(adminUser.id, caller, unreadable)).rejects.toMatchObject(
        refused('FINANCE_ADMIN_BALANCE_FORBIDDEN'),
      )
      await expect(controller.getSenior(seniorA.id, caller, unreadable)).rejects.toMatchObject(
        refused('FINANCE_SENIOR_BALANCE_FORBIDDEN'),
      )
      await expect(controller.getTotalEarned(seniorA.id, caller, unreadable)).rejects.toMatchObject(
        refused('FINANCE_TOTAL_EARNED_FORBIDDEN'),
      )
      for (const read of [admin, senior, total]) expect(read).not.toHaveBeenCalled()
    },
  )
})

// ── Wire shape / filter contract ──────────────────────────────────────────

describe('getPendingObligations — wire contract', () => {
  it('returns empty list when no rows match', async () => {
    const svc = makeService([])
    const list = await svc.getPendingObligations()
    expect(list).toEqual([])
  })

  it('serializes dates as ISO strings', async () => {
    const svc = makeService([makeObligation()])
    const [row] = await svc.getPendingObligations()
    expect(row!.createdAt).toBe('2026-05-30T00:00:00.000Z')
    expect(row!.updatedAt).toBe('2026-05-30T00:00:00.000Z')
  })

  it('preserves numeric `amount` as a string (no float drift)', async () => {
    const svc = makeService([makeObligation({ amount: '1234.567890' })])
    const [row] = await svc.getPendingObligations()
    expect(row!.amount).toBe('1234.567890')
  })

  it('passes through debtorType=DROP + debtorUserId', async () => {
    const svc = makeService([makeObligation({ debtorType: 'DROP', debtorUserId: dropUser.id })])
    const [row] = await svc.getPendingObligations()
    expect(row!.debtorType).toBe('DROP')
    expect(row!.debtorUserId).toBe(dropUser.id)
  })

  it('passes through closing transaction id once PAID', async () => {
    const svc = makeService([
      makeObligation({ status: 'PAID', closingTransactionId: 'tx-close-1' }),
    ])
    const [row] = await svc.getPendingObligations()
    expect(row!.status).toBe('PAID')
    expect(row!.closingTransactionId).toBe('tx-close-1')
  })
})

// ── Multi-currency obligations (edge AC7) ─────────────────────────────────

describe('getPendingObligations — multi-currency support', () => {
  it('keeps currency mix intact (no auto-conversion at list time)', async () => {
    // Obligations are NOT converted in `getPendingObligations` — they carry
    // the original currency the obligation was created in. That choice keeps
    // the settlement-side UI honest: the senior must be paid the exact
    // amount/currency the obligation was raised for. Balance conversion is
    // only applied by the *balance* methods.
    const svc = makeService([
      makeObligation({ id: 'o-usdt', currency: 'USDT', amount: '500' }),
      makeObligation({ id: 'o-uah', currency: 'UAH', amount: '20000' }),
      makeObligation({ id: 'o-eur', currency: 'EUR', amount: '100' }),
    ])
    const list = await svc.getPendingObligations()
    expect(list).toHaveLength(3)
    expect(list.map((r) => r.currency).sort()).toEqual(['EUR', 'UAH', 'USDT'])
    expect(list.find((r) => r.currency === 'UAH')!.amount).toBe('20000')
  })
})
