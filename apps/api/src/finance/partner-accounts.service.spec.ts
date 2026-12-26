// Manager-role plan PR 9a (AC 3): who reads whose partner account. The figures are
// `partner-account.spec.ts`; the real guard chain is `partner-accounts.rbac.integration.spec.ts`.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { users } from '../database/schema'

const m = vi.hoisted(() => ({
  buildPartnerAccount: vi.fn(),
  partnerAccountDeps: vi.fn(),
  readPartnerAccount: vi.fn(),
  computeInHand: vi.fn(),
  readUncountedProfitRows: vi.fn(),
}))
vi.mock('./partner-account', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./partner-account')>()),
  buildPartnerAccount: m.buildPartnerAccount,
  partnerAccountDeps: m.partnerAccountDeps,
  readPartnerAccount: m.readPartnerAccount,
}))
vi.mock('./profit-layer-sql', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./profit-layer-sql')>()),
  readUncountedProfitRows: m.readUncountedProfitRows,
}))
vi.mock('./holding', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./holding')>()),
  computeInHand: m.computeInHand,
}))

import { PartnerAccountsService } from './partner-accounts.service'

const LIVE = { usdUah: '40', usdtUah: '40', eurUah: '50', date: '2026-12-09' }
const ID_M1 = '00000000-0000-4000-8000-0000000000a1'
const ID_M2 = '00000000-0000-4000-8000-0000000000a2'
const ID_OWNER = '00000000-0000-4000-8000-0000000000b1'
const UNCOUNTED = {
  transactionId: '00000000-0000-4000-8000-0000000000c1',
  type: 'DROP_INCOME',
  managerId: ID_M1,
  projectName: null,
  periodMonth: '2026-12',
  amount: '100.000000',
  currency: 'USD',
  reason: 'NO_SHARES' as const,
}

function account(userId: string, extra: Record<string, unknown> = {}) {
  return {
    userId,
    displayName: `P ${userId.slice(-2)}`,
    legacy: 0,
    earned: 10,
    inHand: 4,
    balance: 6,
    negative: false,
    stale: false,
    archived: false,
    drilldown: [],
    legacyBreakdown: null,
    ...extra,
  }
}

function viewer(role: SessionUser['role'], id = ID_M1): SessionUser {
  return { id, role } as SessionUser
}

function build(selects: unknown[][] = []) {
  const wheres: unknown[] = []
  const selections: unknown[] = []
  const queue = [...selects]
  const db = {
    select: (columns: unknown) => {
      selections.push(columns)
      return {
        from: () => ({
          where: (w: unknown) => {
            wheres.push(w)
            return { orderBy: () => Promise.resolve(queue.shift() ?? []) }
          },
        }),
      }
    },
  }
  const nbu = { getRates: vi.fn().mockResolvedValue(LIVE) }
  const svc = new PartnerAccountsService({ db } as never, nbu as never)
  return { svc, db, nbu, wheres, selections }
}

beforeEach(() => {
  vi.clearAllMocks()
  m.partnerAccountDeps.mockReturnValue('DEPS')
  m.readUncountedProfitRows.mockResolvedValue([])
})

describe('PartnerAccountsService.getOne — who reads whose account', () => {
  // SR-M-1: ACCOUNTANT is retired (#1529); a stale session with it is refused all the same.
  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'ACCOUNTANT'] as SessionUser['role'][])(
    '%s is refused with FORBIDDEN_INSUFFICIENT_ROLE before any read',
    async (role) => {
      const { svc, nbu } = build()
      await expect(svc.getOne(viewer(role), ID_M1)).rejects.toMatchObject({
        response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE', statusCode: 403 },
      })
      expect(m.readPartnerAccount).not.toHaveBeenCalled()
      expect(nbu.getRates).not.toHaveBeenCalled()
    },
  )

  it('a MANAGER reading a foreign id is refused before the target is looked up', async () => {
    const { svc } = build()
    await expect(svc.getOne(viewer('MANAGER', ID_M1), ID_M2)).rejects.toMatchObject({
      response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE', statusCode: 403 },
    })
    expect(m.readPartnerAccount).not.toHaveBeenCalled()
  })

  it('a MANAGER reads his own account, without the late legacy rows', async () => {
    m.readPartnerAccount.mockResolvedValueOnce(account(ID_M1))
    const { svc, db, nbu } = build()
    await expect(svc.getOne(viewer('MANAGER', ID_M1), ID_M1)).resolves.toEqual(account(ID_M1))
    expect(m.readPartnerAccount).toHaveBeenCalledWith(db, { nbu, live: LIVE }, ID_M1, {
      includeLateRows: false,
    })
  })

  it('an ADMIN reads any account, with the late legacy rows; the answer is parsed', async () => {
    m.readPartnerAccount.mockResolvedValueOnce({ ...account(ID_M2), secret: 'x' })
    const { svc } = build()
    const r = await svc.getOne(viewer('ADMIN', ID_OWNER), ID_M2)
    expect(r).toEqual(account(ID_M2))
    expect(m.readPartnerAccount.mock.calls[0]![3]).toEqual({ includeLateRows: true })
  })
})

describe('PartnerAccountsService.list — ADMIN only', () => {
  it.each(['MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'ACCOUNTANT'] as SessionUser['role'][])(
    '%s is refused with FORBIDDEN_INSUFFICIENT_ROLE before any read',
    async (role) => {
      const { svc, nbu, wheres } = build()
      await expect(svc.list(viewer(role))).rejects.toMatchObject({
        response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE', statusCode: 403 },
      })
      expect(nbu.getRates).not.toHaveBeenCalled()
      expect(wheres).toEqual([])
    },
  )

  it('every MANAGER gets an account with late rows; each owner gets his post-cutoff HOLDING', async () => {
    const managers = [
      { id: ID_M1, displayName: 'A', role: 'MANAGER', adminUntil: '2026-11-30', archivedAt: null },
      { id: ID_M2, displayName: 'B', role: 'MANAGER', adminUntil: null, archivedAt: null },
    ]
    m.buildPartnerAccount
      .mockResolvedValueOnce(account(ID_M1, { lateLegacyRows: [] }))
      .mockResolvedValueOnce(account(ID_M2, { lateLegacyRows: [] }))
    m.computeInHand.mockResolvedValueOnce({ usd: -42.5, stale: true })
    m.readUncountedProfitRows.mockResolvedValueOnce([UNCOUNTED])
    const { svc, db, nbu, wheres, selections } = build([
      managers,
      [{ id: ID_OWNER, displayName: 'Owner' }],
    ])

    const r = await svc.list(viewer('ADMIN', ID_OWNER))

    expect(r).toEqual({
      accounts: [account(ID_M1, { lateLegacyRows: [] }), account(ID_M2, { lateLegacyRows: [] })],
      owners: [{ userId: ID_OWNER, displayName: 'Owner', holdingAfterCutoff: -42.5, stale: true }],
      uncountedRows: [UNCOUNTED],
    })
    expect(m.readUncountedProfitRows).toHaveBeenCalledWith(db)
    expect(m.partnerAccountDeps).toHaveBeenCalledWith(db, { nbu, live: LIVE })
    expect(m.buildPartnerAccount.mock.calls).toEqual([
      [managers[0], 'DEPS', { includeLateRows: true }],
      [managers[1], 'DEPS', { includeLateRows: true }],
    ])
    expect(m.computeInHand).toHaveBeenCalledWith(db, ID_OWNER, { nbu, live: LIVE })

    const managersWhere = compileWhere(wheres[0])
    expect(managersWhere.params).toEqual(['MANAGER'])
    const ownersWhere = compileWhere(wheres[1])
    expect(ownersWhere.params).toEqual(['ADMIN'])
    expect(ownersWhere.sql).toContain('"admin_until" is null')
    expect(selections[1]).toEqual({ id: users.id, displayName: users.displayName })
  })

  // SO-1: one ambiguous legacy owner degrades that account only; the list still answers.
  it('an account with an ambiguous legacy owner is degraded; the other accounts are unaffected', async () => {
    const actual = await vi.importActual<typeof import('./partner-account')>('./partner-account')
    m.buildPartnerAccount.mockImplementation(actual.buildPartnerAccount)
    const legacyPartners = vi.fn(async () => [
      { id: ID_OWNER, role: 'ADMIN' as const, adminUntil: null },
      { id: 'second-admin', role: 'ADMIN' as const, adminUntil: null },
      { id: ID_M1, role: 'MANAGER' as const, adminUntil: '2026-11-30' },
    ])
    m.partnerAccountDeps.mockReturnValue({
      earnedRows: async () => [],
      rowRates: async () => new Map(),
      inHand: async () => ({ usd: 4, stale: false }),
      legacyHolding: vi.fn(),
      legacyPartners,
      live: LIVE,
    })
    m.computeInHand.mockResolvedValueOnce({ usd: 1, stale: false })
    const { svc } = build([
      [
        {
          id: ID_M1,
          displayName: 'A',
          role: 'MANAGER',
          adminUntil: '2026-11-30',
          archivedAt: null,
        },
        { id: ID_M2, displayName: 'B', role: 'MANAGER', adminUntil: null, archivedAt: null },
      ],
      [{ id: ID_OWNER, displayName: 'Owner' }],
    ])

    const r = await svc.list(viewer('ADMIN', ID_OWNER))

    expect(r.accounts).toEqual([
      expect.objectContaining({
        userId: ID_M1,
        legacy: null,
        balance: null,
        negative: false,
        archived: false,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
        lateLegacyRows: [],
      }),
      expect.objectContaining({ userId: ID_M2, legacy: 0, earned: 0, inHand: 4, balance: -4 }),
    ])
    expect(r.accounts[1]).not.toHaveProperty('legacyError')
    expect(r.owners).toEqual([
      { userId: ID_OWNER, displayName: 'Owner', holdingAfterCutoff: 1, stale: false },
    ])
    expect(legacyPartners).toHaveBeenCalledTimes(1)
  })

  it('no managers and no owners is an empty list, not an error', async () => {
    const { svc } = build()
    await expect(svc.list(viewer('ADMIN', ID_OWNER))).resolves.toEqual({
      accounts: [],
      owners: [],
      uncountedRows: [],
    })
  })
})
