import { beforeEach, describe, expect, it, vi } from 'vitest'

const scope = vi.hoisted(() => ({
  getManagerScope: vi.fn(),
  isExclusivelyMine: vi.fn(),
}))
vi.mock('../common/manager-scope', () => scope)

import {
  assertMayReadUserContract,
  assertMayWriteUserContract,
  assertNotManagerOnSignedSnapshot,
  contractUserFor,
  managerReadsUser,
  managerWritesUser,
} from './manager-contract-access'

const MANAGER = { id: 'mgr', role: 'MANAGER' as const }
const USER_ID = 'user-1'

function makeDb(rows: { role: string }[]) {
  const chain = {
    select: vi.fn().mockReturnThis(),
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(rows),
  }
  return { db: { db: { select: vi.fn(() => chain) } }, chain }
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: { response?: { code?: string; statusCode?: number } }) =>
      `${e.response?.statusCode} ${e.response?.code}`,
  )

beforeEach(() => {
  scope.getManagerScope.mockReset()
  scope.isExclusivelyMine.mockReset()
})

describe('managerReadsUser', () => {
  it('true for a user in his scope with a readable role', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set([USER_ID]) })
    const { db, chain } = makeDb([{ role: 'JUNIOR' }])
    expect(await managerReadsUser(db as never, MANAGER.id, USER_ID)).toBe(true)
    expect(scope.getManagerScope).toHaveBeenCalledWith(db, MANAGER.id)
    expect(db.db.select).toHaveBeenCalledWith({ role: expect.anything() })
    expect(chain.limit).toHaveBeenCalledWith(1)
  })

  it('false for a user outside his scope, without reading the role', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set(['someone-else']) })
    const { db } = makeDb([{ role: 'JUNIOR' }])
    expect(await managerReadsUser(db as never, MANAGER.id, USER_ID)).toBe(false)
    expect(db.db.select).not.toHaveBeenCalled()
  })

  it.each(['ADMIN', 'MANAGER', 'ACCOUNTANT'])('false for an in-scope %s', async (role) => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set([USER_ID]) })
    const { db } = makeDb([{ role }])
    expect(await managerReadsUser(db as never, MANAGER.id, USER_ID)).toBe(false)
  })

  it('false when the user row is gone', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set([USER_ID]) })
    const { db } = makeDb([])
    expect(await managerReadsUser(db as never, MANAGER.id, USER_ID)).toBe(false)
  })
})

describe('assertMayReadUserContract', () => {
  it('ADMIN passes without a scope read', async () => {
    const { db } = makeDb([])
    expect(
      await code(assertMayReadUserContract(db as never, { id: 'a', role: 'ADMIN' }, USER_ID)),
    ).toBe('resolved')
    expect(scope.getManagerScope).not.toHaveBeenCalled()
  })

  it('the user himself passes', async () => {
    const { db } = makeDb([])
    expect(
      await code(assertMayReadUserContract(db as never, { id: USER_ID, role: 'JUNIOR' }, USER_ID)),
    ).toBe('resolved')
  })

  it('a MANAGER reading an in-scope user passes', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set([USER_ID]) })
    const { db } = makeDb([{ role: 'SENIOR' }])
    expect(await code(assertMayReadUserContract(db as never, MANAGER, USER_ID))).toBe('resolved')
  })

  it('a MANAGER reading an out-of-scope user gets 403 CONTRACT_VIEW_SELF_ONLY', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set() })
    const { db } = makeDb([])
    expect(await code(assertMayReadUserContract(db as never, MANAGER, USER_ID))).toBe(
      '403 CONTRACT_VIEW_SELF_ONLY',
    )
  })

  it('another role reading someone else gets 403 without a scope read', async () => {
    const { db } = makeDb([])
    expect(
      await code(assertMayReadUserContract(db as never, { id: 'hr', role: 'HR' }, USER_ID)),
    ).toBe('403 CONTRACT_VIEW_SELF_ONLY')
    expect(scope.getManagerScope).not.toHaveBeenCalled()
  })
})

describe('assertMayWriteUserContract', () => {
  it('ADMIN passes without a scope read', async () => {
    const { db } = makeDb([])
    expect(
      await code(assertMayWriteUserContract(db as never, { id: 'a', role: 'ADMIN' }, USER_ID)),
    ).toBe('resolved')
    expect(scope.isExclusivelyMine).not.toHaveBeenCalled()
  })

  it('a MANAGER writing an exclusively-his user passes', async () => {
    scope.isExclusivelyMine.mockResolvedValue(true)
    const { db } = makeDb([])
    expect(await code(assertMayWriteUserContract(db as never, MANAGER, USER_ID))).toBe('resolved')
    expect(scope.isExclusivelyMine).toHaveBeenCalledWith(db, MANAGER.id, USER_ID)
  })

  it('a MANAGER writing a user not exclusively his gets 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    scope.isExclusivelyMine.mockResolvedValue(false)
    const { db } = makeDb([])
    expect(await code(assertMayWriteUserContract(db as never, MANAGER, USER_ID))).toBe(
      '403 MANAGER_USER_NOT_EXCLUSIVE',
    )
  })

  it('the user himself (not ADMIN, not MANAGER) gets 403 FORBIDDEN_INSUFFICIENT_ROLE', async () => {
    const { db } = makeDb([])
    expect(
      await code(assertMayWriteUserContract(db as never, { id: USER_ID, role: 'SENIOR' }, USER_ID)),
    ).toBe('403 FORBIDDEN_INSUFFICIENT_ROLE')
  })
})

describe('managerWritesUser', () => {
  it('true for a MANAGER and an exclusively-his user', async () => {
    scope.isExclusivelyMine.mockResolvedValue(true)
    const { db } = makeDb([])
    expect(await managerWritesUser(db as never, MANAGER, USER_ID)).toBe(true)
    expect(scope.isExclusivelyMine).toHaveBeenCalledWith(db, MANAGER.id, USER_ID)
  })

  it('false for a MANAGER and a user not exclusively his', async () => {
    scope.isExclusivelyMine.mockResolvedValue(false)
    const { db } = makeDb([])
    expect(await managerWritesUser(db as never, MANAGER, USER_ID)).toBe(false)
  })

  it('false for an ADMIN, without a scope read', async () => {
    const { db } = makeDb([])
    expect(await managerWritesUser(db as never, { id: 'a', role: 'ADMIN' }, USER_ID)).toBe(false)
    expect(scope.isExclusivelyMine).not.toHaveBeenCalled()
  })
})

describe('contractUserFor', () => {
  const user = {
    displayName: 'Name',
    legalFullName: 'Legal Name',
    email: 'u@test.com',
    role: 'JUNIOR' as const,
    phone: '+380',
    registrationAddress: 'Kyiv',
    seniorSharePercent: 26,
    dropSharePercent: 5,
    salaryCurrency: 'USD' as const,
    walletUsdtErc20: '0xWALLET',
    walletUsdtLabel: 'label',
    bankUahRecipient: 'Recipient',
    bankUahIban: 'UA00IBAN',
    bankUahRnokpp: '1234567890',
    bankUahBankName: 'Bank',
    paymentMethod: 'USDT_ERC20' as const,
    monthlySalary: '800.00',
    id: 'u-1',
  }

  it('a MANAGER gets requisites and salary withheld, the shown fields kept', () => {
    expect(contractUserFor(user as never, MANAGER)).toEqual({
      ...user,
      walletUsdtErc20: null,
      walletUsdtLabel: null,
      bankUahRecipient: null,
      bankUahIban: null,
      bankUahRnokpp: null,
      bankUahBankName: null,
      paymentMethod: null,
      monthlySalary: null,
    })
  })

  it.each(['ADMIN', 'JUNIOR', 'HR'] as const)('%s gets the user as is', (role) => {
    expect(contractUserFor(user as never, { id: 'v', role })).toBe(user)
  })

  it('a MANAGER reading his own contract gets it as is', () => {
    expect(contractUserFor(user as never, { id: user.id, role: 'MANAGER' })).toBe(user)
  })
})

describe('assertNotManagerOnSignedSnapshot', () => {
  it('refuses a MANAGER with 403 CONTRACT_VIEW_SELF_ONLY', async () => {
    expect(
      await code(Promise.resolve().then(() => assertNotManagerOnSignedSnapshot(MANAGER, USER_ID))),
    ).toBe('403 CONTRACT_VIEW_SELF_ONLY')
  })

  it.each(['ADMIN', 'JUNIOR'] as const)('lets %s through', (role) => {
    expect(() => assertNotManagerOnSignedSnapshot({ id: 'v', role }, USER_ID)).not.toThrow()
  })

  it('lets a MANAGER read his own signed contract', () => {
    expect(() => assertNotManagerOnSignedSnapshot(MANAGER, MANAGER.id)).not.toThrow()
  })
})
