/**
 * Manager-role plan PR 7b (AC 4, 7) at the AdminIncomeService seam: a MANAGER records an income
 * (FOP/GIG `createAdminIncome`, USDT `declareUsdtProjectIncome`) with himself or an active partner
 * (ADMIN, task-manager-finance-parity D-INCOME) as its receiver, never for the company pool, and
 * only on a live project of his own post-cutoff snapshot.
 * The real-DB proof is `manager-cash-income.rbac.integration.spec.ts`; this file is what the
 * mutation gate sees. The ADMIN paths are pinned in `admin-income.service.spec.ts`.
 */
import { ForbiddenException } from '@nestjs/common'
import { eq, getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { COMPANY_ACCOUNT_RECEIVER } from '@crm/shared'
import { projects } from '../database/schema'
import { AdminIncomeService } from './admin-income.service'
import { bookAdminObligations } from './admin-obligations.util'
import { resolveDropShare } from './drop-share-resolver'

const managerShareMock = vi.hoisted(() => vi.fn())
vi.mock('./manager-share-snapshot.util', () => ({ resolveManagerShareSnapshot: managerShareMock }))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: vi.fn(async () => ({ claimed: true, reclaimedAfterRelease: false })),
  findConsumedTxHash: vi.fn(async () => null),
}))
vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: vi.fn(),
}))
vi.mock('./admin-obligations.util', () => ({ bookAdminObligations: vi.fn() }))
vi.mock('./senior-share-snapshot.util', () => ({
  resolveSeniorShareSnapshot: vi.fn(async () => ({ value: 30, source: 'USER_DEFAULT' })),
}))
vi.mock('./drop-share-resolver', () => ({ resolveDropShare: vi.fn() }))

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
}
const MANAGER: SessionUser = { ...ADMIN, id: 'manager-1', role: 'MANAGER' }
const MANAGER_ROW = { id: MANAGER.id, role: 'MANAGER', archivedAt: null, seniorSharePercent: 0 }
const HASH = '0x' + 'cd'.repeat(32)
const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }
const NOT_ALLOWED = { response: { code: 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED' }, status: 403 }
const ACTIVE_ADMIN_ROW = { id: ADMIN.id, role: 'ADMIN', archivedAt: null, adminUntil: null }
const INTENT_MISMATCH = {
  status: 409,
  response: { code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT', reason: 'INTENT_MISMATCH' },
}
// The receivers a MANAGER may not name (D-INCOME): anything but himself or an active partner.
const REFUSED_RECEIVERS: Array<[string, Record<string, unknown> | undefined]> = [
  ['an archived ADMIN', { ...ACTIVE_ADMIN_ROW, archivedAt: new Date() }],
  ['a former partner (admin_until set)', { ...ACTIVE_ADMIN_ROW, adminUntil: '2026-11-30' }],
  ['a SENIOR', { id: 'senior-1', role: 'SENIOR', archivedAt: null, adminUntil: null }],
  ['a JUNIOR', { id: 'junior-1', role: 'JUNIOR', archivedAt: null, adminUntil: null }],
  ['another MANAGER', { id: 'manager-2', role: 'MANAGER', archivedAt: null, adminUntil: null }],
  ['an unknown user', undefined],
]

function make(
  opts: {
    paymentType?: string
    live?: unknown
    users?: unknown[]
    project?: Record<string, unknown> | null
    // Rows returned, in order, by `dbtx.select(...).from().where().for('share')` (the locked
    // named-receiver re-check: the receiver's users row, then what the project row overrides).
    locked?: unknown[][]
    // What changed on the project as read under the lock when no receiver is named.
    lockedProject?: Record<string, unknown>
    replay?: Record<string, unknown>
    // Answers, in order, of the idempotency-key lookups; overrides `replay` when given.
    replays?: Array<Record<string, unknown> | undefined>
  } = {},
) {
  const inserted: Record<string, unknown>[] = []
  const project = {
    id: 'p-1',
    seniorId: MANAGER.id,
    dropId: null,
    companyName: 'Co',
    paymentType: opts.paymentType ?? 'FOP',
    status: 'ACTIVE',
    managerId: MANAGER.id,
    archivedAt: null,
    ...opts.project,
  }
  const liveFindFirst = vi.fn(async () => ('live' in opts ? opts.live : project))
  const lockedQueue = [...(opts.locked ?? [])]
  const lockedFor = vi.fn(async (_strength: unknown) => lockedQueue.shift() ?? [])
  const locks: unknown[] = []
  const dbtx = {
    query: {
      projects: { findFirst: liveFindFirst },
      // The transaction reads the project's people again: each by its id.
      users: {
        findFirst: async ({ where }: { where: unknown }) => {
          const [id] = new PgDialect().sqlToQuery(where as never).params
          return opts.users?.find((user) => (user as { id?: string } | undefined)?.id === id)
        },
      },
    },
    select: (fields: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: (where: unknown) => ({
          for: async (strength: unknown) => {
            if ('id' in fields) return lockedFor(strength)
            if ('managerId' in fields) {
              return (await lockedFor(strength)).map((row) => ({ ...project, ...(row as object) }))
            }
            const { params } = new PgDialect().sqlToQuery(where as never)
            locks.push([getTableName(table as never), params, strength])
            return [{ role: 'MANAGER', ...project, ...opts.lockedProject }]
          },
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (getTableName(table as never) === 'transactions') inserted.push(row)
        return { returning: async () => [{ id: 'tx-1', ...row }] }
      },
    }),
  }
  const replayQueue = opts.replays ? [...opts.replays] : null
  const userQueue = [...(opts.users ?? [MANAGER_ROW])]
  const usersFindFirst = vi.fn(async () => userQueue.shift())
  const db = {
    db: {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx)),
      query: {
        projects: { findFirst: vi.fn(async () => (opts.project === null ? undefined : project)) },
        users: { findFirst: usersFindFirst },
        transactions: {
          findFirst: vi.fn(async () => (replayQueue ? replayQueue.shift() : opts.replay)),
        },
      },
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new AdminIncomeService(db as never, lifecycle as never)
  return {
    svc,
    inserted,
    liveFindFirst,
    usersFindFirst,
    lockedFor,
    locks,
    transaction: db.db.transaction,
  }
}

const snapshot = (managerId: string | null) => ({
  managerId,
  managerSharePercent: managerId ? 50 : null,
  managerSharePercentSource: managerId ? 'USER_DEFAULT' : null,
})

beforeEach(() => {
  managerShareMock.mockReset()
  managerShareMock.mockResolvedValue(snapshot(MANAGER.id))
})

describe('AdminIncomeService.createAdminIncome — MANAGER (PR 7b)', () => {
  const income = {
    projectId: 'p-1',
    amount: 100,
    currency: 'UAH',
    receiptExternalUrl: 'https://drive.google.com/file/x',
  }

  it.each([
    ['by default', {}],
    ['naming himself', { receiverId: MANAGER.id }],
    // SO2-1 (fix round 2): Zod `.uuid()` admits upper case; still his own, no named-party read.
    ['naming himself in upper case', { receiverId: MANAGER.id.toUpperCase() }],
  ])('credits himself %s, on a live project of his own snapshot', async (_label, extra) => {
    const h = make()
    await expect(h.svc.createAdminIncome({ ...income, ...extra }, MANAGER)).resolves.toEqual({
      id: 'tx-1',
    })
    // His scope, then the project rules.
    expect(h.liveFindFirst).toHaveBeenCalledTimes(2)
    expect(h.usersFindFirst).not.toHaveBeenCalled()
    expect(h.inserted).toHaveLength(1)
    expect(h.inserted[0]).toMatchObject({
      type: 'ADMIN_INCOME',
      receiverId: MANAGER.id,
      fundingSource: null,
      managerId: MANAGER.id,
    })
  })

  it.each([
    ['another senior', { seniorId: 'senior-2' }, 'FINANCE_INCOME_OWN_PROJECTS_ONLY'],
    ['the USDT payment type', { paymentType: 'USDT' }, 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE'],
    ['a drop', { dropId: 'drop-1' }, 'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN'],
  ])('refuses a project that got %s after the checks', async (_label, change, code) => {
    const h = make({
      live: { seniorId: MANAGER.id, dropId: null, paymentType: 'FOP', archivedAt: null, ...change },
    })
    const keyed = { ...income, idempotencyKey: 'a1a2a3a4-0000-4000-8000-000000000012' }
    await expect(h.svc.createAdminIncome(keyed, MANAGER)).rejects.toMatchObject({
      response: { code },
    })
    expect(h.inserted).toHaveLength(0)
  })

  // Company-account removal S2: the pool sentinel is no receiver any more (the schema takes a uuid
  // only). One that slipped past is a party he may not name: refused, nothing written (AC 1).
  it('refuses a stale company-pool receiver as a party he may not name, writes nothing', async () => {
    const pool = make()
    await expect(
      pool.svc.createAdminIncome({ ...income, receiverId: COMPANY_ACCOUNT_RECEIVER }, MANAGER),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(pool.inserted).toHaveLength(0)
  })

  // D-INCOME: a MANAGER may name an active partner (ADMIN, not archived, not demoted) as receiver.
  it('credits an active ADMIN he names, re-checked under lock', async () => {
    const h = make({
      users: [ACTIVE_ADMIN_ROW],
      locked: [[ACTIVE_ADMIN_ROW], [{ managerId: MANAGER.id, status: 'ACTIVE' }]],
    })
    await expect(
      h.svc.createAdminIncome({ ...income, receiverId: ADMIN.id }, MANAGER),
    ).resolves.toEqual({ id: 'tx-1' })
    expect(h.lockedFor).toHaveBeenCalledTimes(2)
    expect(h.lockedFor).toHaveBeenCalledWith('share')
    expect(h.inserted[0]).toMatchObject({
      type: 'ADMIN_INCOME',
      receiverId: ADMIN.id,
      fundingSource: null,
      managerId: MANAGER.id,
    })
  })

  it.each(REFUSED_RECEIVERS)(
    'refuses %s as receiver with NOT_ALLOWED and writes nothing',
    async (_label, row) => {
      const h = make({ users: [row] })
      await expect(
        h.svc.createAdminIncome({ ...income, receiverId: (row?.id as string) ?? 'ghost' }, MANAGER),
      ).rejects.toMatchObject(NOT_ALLOWED)
      expect(h.lockedFor).not.toHaveBeenCalled()
      expect(h.inserted).toHaveLength(0)
    },
  )

  it('replays his own income naming an ADMIN: same id, nothing written', async () => {
    const h = make({
      users: [ACTIVE_ADMIN_ROW],
      replay: {
        id: 'tx-old',
        createdBy: MANAGER.id,
        projectId: 'p-1',
        deletedAt: null,
        amount: '100',
        currency: 'UAH',
        receiverId: ADMIN.id,
        fundingSource: null,
        notes: null,
        receiptDocumentId: null,
        receiptExternalUrl: income.receiptExternalUrl,
      },
    })
    await expect(
      h.svc.createAdminIncome({ ...income, receiverId: ADMIN.id }, MANAGER),
    ).resolves.toEqual({ id: 'tx-old' })
    expect(h.lockedFor).not.toHaveBeenCalled()
    expect(h.inserted).toHaveLength(0)
  })

  it('refuses an ADMIN demoted between the pre-check and the lock (locked re-check)', async () => {
    const h = make({
      users: [ACTIVE_ADMIN_ROW],
      locked: [
        [{ ...ACTIVE_ADMIN_ROW, adminUntil: '2026-12-15' }],
        [{ managerId: MANAGER.id, status: 'ACTIVE' }],
      ],
    })
    await expect(
      h.svc.createAdminIncome({ ...income, receiverId: ADMIN.id }, MANAGER),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.inserted).toHaveLength(0)
  })

  it.each([
    ['another manager', snapshot('manager-2'), { archivedAt: null }],
    ['an archived project', snapshot(MANAGER.id), { archivedAt: new Date() }],
  ])('refuses the snapshot of %s and writes nothing', async (_label, share, live) => {
    managerShareMock.mockResolvedValue(share)
    const h = make({ live })
    await expect(h.svc.createAdminIncome(income, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.inserted).toHaveLength(0)
  })

  it('reads the project once for ADMIN: its rules, not the liveness', async () => {
    managerShareMock.mockResolvedValue(snapshot('manager-2'))
    const h = make({ live: undefined })
    // The ADMIN owns this project here.
    await h.svc.createAdminIncome(income, { ...ADMIN, id: MANAGER.id })
    expect(h.liveFindFirst).toHaveBeenCalledTimes(1)
    expect(h.liveFindFirst).toHaveBeenCalledWith({ where: eq(projects.id, 'p-1') })
    expect(h.inserted).toHaveLength(1)
  })
})

describe('AdminIncomeService.declareUsdtProjectIncome — MANAGER (PR 7b)', () => {
  const usdt = {
    projectId: 'p-1',
    amount: 100,
    idempotencyKey: 'a1a2a3a4-0000-4000-8000-000000000009',
    receiptExternalUrl: `https://etherscan.io/tx/${HASH}`,
  }

  it.each([
    ['', MANAGER.id],
    // SO2-1 (fix round 2): Zod `.uuid()` admits upper case; still the self path.
    [' (his id in upper case)', MANAGER.id.toUpperCase()],
  ])('credits himself personally without looking a receiver up%s', async (_label, receiverId) => {
    // The only user read is the project's senior (himself); a receiver lookup would take it.
    const h = make({ paymentType: 'USDT' })
    await expect(h.svc.declareUsdtProjectIncome({ ...usdt, receiverId }, MANAGER)).resolves.toEqual(
      { id: 'tx-1' },
    )
    expect(h.usersFindFirst).toHaveBeenCalledTimes(1)
    expect(h.inserted[0]).toMatchObject({
      type: 'ADMIN_INCOME',
      receiverId: MANAGER.id,
      fundingSource: null,
    })
  })

  it('refuses a project that stopped being paid in USDT after the check', async () => {
    const h = make({ paymentType: 'USDT', live: { paymentType: 'FOP', archivedAt: null } })
    await expect(
      h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: MANAGER.id }, MANAGER),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH' } })
    expect(h.inserted).toHaveLength(0)
  })

  it('refuses a stale company-pool receiver as a party he may not name, writes nothing', async () => {
    const pool = make({ paymentType: 'USDT' })
    await expect(
      pool.svc.declareUsdtProjectIncome({ ...usdt, receiverId: COMPANY_ACCOUNT_RECEIVER }, MANAGER),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(pool.inserted).toHaveLength(0)
  })

  // Fix round 1 (owner decision 2026-12-15, D2 override): the #1639 self-pin is gone; an active
  // partner he names is checked, then re-checked under lock, as on createAdminIncome.
  it('credits an active ADMIN he names, re-checked under lock', async () => {
    const h = make({
      paymentType: 'USDT',
      users: [ACTIVE_ADMIN_ROW, MANAGER_ROW],
      locked: [[ACTIVE_ADMIN_ROW], [{ managerId: MANAGER.id, status: 'ACTIVE' }]],
    })
    await expect(
      h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: ADMIN.id }, MANAGER),
    ).resolves.toEqual({ id: 'tx-1' })
    expect(h.lockedFor).toHaveBeenCalledTimes(2)
    expect(h.lockedFor).toHaveBeenCalledWith('share')
    expect(h.inserted[0]).toMatchObject({
      type: 'ADMIN_INCOME',
      receiverId: ADMIN.id,
      fundingSource: null,
      managerId: MANAGER.id,
    })
  })

  it.each(REFUSED_RECEIVERS)(
    'refuses %s as receiver with NOT_ALLOWED and writes nothing',
    async (_label, row) => {
      const h = make({ paymentType: 'USDT', users: [row] })
      await expect(
        h.svc.declareUsdtProjectIncome(
          { ...usdt, receiverId: (row?.id as string) ?? 'ghost' },
          MANAGER,
        ),
      ).rejects.toMatchObject(NOT_ALLOWED)
      expect(h.lockedFor).not.toHaveBeenCalled()
      expect(h.inserted).toHaveLength(0)
    },
  )

  it('refuses an ADMIN demoted between the pre-check and the lock (locked re-check)', async () => {
    const h = make({
      paymentType: 'USDT',
      users: [ACTIVE_ADMIN_ROW],
      locked: [
        [{ ...ACTIVE_ADMIN_ROW, archivedAt: new Date() }],
        [{ managerId: MANAGER.id, status: 'ACTIVE' }],
      ],
    })
    await expect(
      h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: ADMIN.id }, MANAGER),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.inserted).toHaveLength(0)
  })

  // The row a self-credited `usdt` stores.
  const stored = (extra: Record<string, unknown> = {}) => ({
    id: 'tx-old',
    createdBy: MANAGER.id,
    projectId: usdt.projectId,
    receiverId: MANAGER.id,
    fundingSource: null,
    amount: '100',
    currency: 'USDT',
    notes: null,
    receiptDocumentId: null,
    receiptExternalUrl: usdt.receiptExternalUrl,
    deletedAt: null,
    ...extra,
  })

  describe('replay compares the submission (backlog 530/531)', () => {
    it('the same submission replays: same id, no receiver lookup, nothing written', async () => {
      const h = make({ paymentType: 'USDT', replay: stored() })
      await expect(
        h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: MANAGER.id }, MANAGER),
      ).resolves.toEqual({ id: 'tx-old' })
      expect(h.usersFindFirst).not.toHaveBeenCalled()
      expect(h.inserted).toHaveLength(0)
    })

    it('his own row on a project he no longer manages is the scope 403', async () => {
      const h = make({
        paymentType: 'USDT',
        project: { managerId: 'manager-2' },
        replay: stored(),
      })
      await expect(
        h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: MANAGER.id }, MANAGER),
      ).rejects.toMatchObject(OUT_OF_SCOPE)
      expect(h.inserted).toHaveLength(0)
    })

    it('the same key naming another receiver is 409 INTENT_MISMATCH, nothing written', async () => {
      const h = make({ paymentType: 'USDT', replay: stored() })
      await expect(
        h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: ADMIN.id }, MANAGER),
      ).rejects.toMatchObject({
        ...INTENT_MISMATCH,
        response: { ...INTENT_MISMATCH.response, existingTransactionId: 'tx-old' },
      })
      expect(h.usersFindFirst).not.toHaveBeenCalled()
      expect(h.inserted).toHaveLength(0)
    })

    it('another user’s key is 403 before the submission is compared', async () => {
      const h = make({ paymentType: 'USDT', replay: stored({ createdBy: ADMIN.id }) })
      await expect(
        h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: ADMIN.id }, MANAGER),
      ).rejects.toBeInstanceOf(ForbiddenException)
    })
  })

  // G5: his own USDT project with a drop. Manager-owned (`seniorId === managerId`) owes no senior
  // cut; the drop IOU is booked at the resolved (project-override) share.
  it('manager-owned USDT project with a drop: no senior cut, one drop IOU', async () => {
    const dropShare = { value: 5, source: 'PROJECT' }
    vi.mocked(resolveDropShare).mockReturnValue(dropShare as never)
    const DROP_ROW = { id: 'drop-1', role: 'DROP', archivedAt: null, dropSharePercent: 5 }
    const h = make({
      paymentType: 'USDT',
      project: { dropId: DROP_ROW.id, dropSharePercentOverride: 5 },
      users: [MANAGER_ROW, DROP_ROW],
    })
    await h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: MANAGER.id }, MANAGER)
    expect(h.inserted[0]).toMatchObject({
      receiverId: MANAGER.id,
      managerId: MANAGER.id,
      seniorSharePercent: 0,
      seniorSharePercentSource: null,
      dropSharePercent: 5,
      dropSharePercentSource: 'PROJECT',
    })
    expect(vi.mocked(bookAdminObligations)).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        senior: null,
        drop: { id: DROP_ROW.id, shareSnapshot: dropShare },
      }),
    )
  })

  it('a USDT project he manages but does not senior: accepted, the senior cut is still owed', async () => {
    const SENIOR_ROW = { id: 'senior-9', role: 'SENIOR', archivedAt: null, seniorSharePercent: 30 }
    const h = make({
      paymentType: 'USDT',
      project: { seniorId: SENIOR_ROW.id },
      users: [SENIOR_ROW],
    })
    await h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: MANAGER.id }, MANAGER)
    expect(h.inserted[0]).toMatchObject({ receiverId: MANAGER.id, seniorSharePercent: 30 })
    expect(vi.mocked(bookAdminObligations)).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ senior: expect.objectContaining({ id: SENIOR_ROW.id }) }),
    )
  })

  // Owner decision 2026-12-23 (audit H, F2): the drop payout path's rule, one shared check —
  // senior + drop above 100 % is refused before any write; exactly 100 % books.
  describe('senior + drop shares above 100 % (audit H)', () => {
    const SENIOR_ROW = { id: 'senior-9', role: 'SENIOR', archivedAt: null, seniorSharePercent: 30 }
    const DROP_ROW = { id: 'drop-1', role: 'DROP', archivedAt: null, dropSharePercent: 5 }
    const SUM_EXCEEDS = { status: 400, response: { code: 'FINANCE_SHARES_SUM_EXCEEDS_100' } }
    // The senior snapshot is mocked at 30 %, so the drop percent decides the sum.
    const withDropShare = (dropPercent: number, extra: Parameters<typeof make>[0] = {}) => {
      vi.mocked(resolveDropShare).mockReturnValue({
        value: dropPercent,
        source: 'PROJECT',
      } as never)
      return make({
        paymentType: 'USDT',
        project: { seniorId: SENIOR_ROW.id, dropId: DROP_ROW.id },
        users: [SENIOR_ROW, DROP_ROW],
        ...extra,
      })
    }
    const declareSelf = (h: ReturnType<typeof make>) =>
      h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: MANAGER.id }, MANAGER)
    beforeEach(() => vi.mocked(bookAdminObligations).mockClear())

    it('refuses 30 + 71 with 400 FINANCE_SHARES_SUM_EXCEEDS_100 before any write', async () => {
      const h = withDropShare(71)
      await expect(declareSelf(h)).rejects.toMatchObject(SUM_EXCEEDS)
      expect(h.transaction).not.toHaveBeenCalled()
      expect(h.inserted).toHaveLength(0)
      expect(vi.mocked(bookAdminObligations)).not.toHaveBeenCalled()
    })

    it('books 30 + 70 = exactly 100', async () => {
      const h = withDropShare(70)
      await expect(declareSelf(h)).resolves.toEqual({ id: 'tx-1' })
      expect(h.inserted[0]).toMatchObject({ seniorSharePercent: 30, dropSharePercent: 70 })
      expect(vi.mocked(bookAdminObligations)).toHaveBeenCalledTimes(1)
    })

    it('a committed key still replays its row, even if the shares now add up above 100', async () => {
      // The early lookup misses (a concurrent submit commits just after it); the re-read finds it.
      const h = withDropShare(71, { replays: [undefined, stored()] })
      await expect(declareSelf(h)).resolves.toEqual({ id: 'tx-old' })
      expect(h.transaction).not.toHaveBeenCalled()
      expect(h.inserted).toHaveLength(0)
    })
  })

  it('refuses another manager’s snapshot and writes nothing', async () => {
    managerShareMock.mockResolvedValue(snapshot('manager-2'))
    const h = make({ paymentType: 'USDT' })
    await expect(
      h.svc.declareUsdtProjectIncome({ ...usdt, receiverId: MANAGER.id }, MANAGER),
    ).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.inserted).toHaveLength(0)
  })
})

// Nobody is named, so the insert's transaction locks the people itself, then the project.
describe('AdminIncomeService — a MANAGER who receives the money himself, under the locks', () => {
  const routes = [
    [
      'createAdminIncome',
      'FOP',
      (svc: AdminIncomeService) =>
        svc.createAdminIncome(
          {
            idempotencyKey: 'a1a2a3a4-0000-4000-8000-000000000010',
            projectId: 'p-1',
            amount: 100,
            currency: 'UAH',
            receiptExternalUrl: 'https://drive.google.com/file/x',
          },
          MANAGER,
        ),
    ],
    [
      'declareUsdtProjectIncome',
      'USDT',
      (svc: AdminIncomeService) =>
        svc.declareUsdtProjectIncome(
          {
            idempotencyKey: 'a1a2a3a4-0000-4000-8000-000000000011',
            projectId: 'p-1',
            amount: 100,
            receiverId: MANAGER.id,
            receiptExternalUrl: `https://etherscan.io/tx/${HASH}`,
          },
          MANAGER,
        ),
    ],
  ] as const

  it.each(routes)(
    '%s locks him, then the project, FOR SHARE',
    async (_route, paymentType, call) => {
      const h = make({ paymentType })
      await call(h.svc)
      expect(h.locks).toEqual([
        ['users', [MANAGER.id], 'share'],
        ['projects', ['p-1'], 'share'],
      ])
      expect(h.inserted).toHaveLength(1)
    },
  )

  it.each(routes)(
    '%s: a project no longer ACTIVE under the lock → PROJECT_NOT_ACTIVE, nothing written',
    async (_route, paymentType, call) => {
      const h = make({ paymentType, lockedProject: { status: 'REJECTED' } })
      await expect(call(h.svc)).rejects.toMatchObject({
        status: 400,
        response: { code: 'PROJECT_NOT_ACTIVE' },
      })
      expect(h.transaction).toHaveBeenCalledTimes(1)
      expect(h.inserted).toEqual([])
    },
  )

  it.each([
    [...routes[0], 'USDT', 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE'],
    [...routes[1], 'FOP', 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH'],
  ] as const)(
    '%s: no longer a %s project under the lock → the refusal made before it, nothing written',
    async (_route, paymentType, call, changed, code) => {
      const h = make({ paymentType, lockedProject: { paymentType: changed } })
      await expect(call(h.svc)).rejects.toMatchObject({ status: 400, response: { code } })
      expect(h.transaction).toHaveBeenCalledTimes(1)
      expect(h.inserted).toEqual([])
    },
  )
})

// SO-2 (PR 7b): a MANAGER hears one scope 403 for an unknown, archived or other manager's project,
// before any project-status / payment-type answer, and nothing is written.
describe('AdminIncomeService — MANAGER scope-first on the named project (SO-2)', () => {
  const income = {
    projectId: 'p-1',
    amount: 100,
    currency: 'UAH',
    receiptExternalUrl: 'https://drive.google.com/file/x',
  }
  const declare = {
    projectId: 'p-1',
    amount: 100,
    receiverId: MANAGER.id,
    idempotencyKey: '11111111-1111-4111-8111-111111111111',
    receiptExternalUrl: `https://etherscan.io/tx/${HASH}`,
  }
  const cases: [string, Record<string, unknown> | null][] = [
    ['an unknown project', null],
    ['another manager’s project', { managerId: 'manager-2' }],
    ['an archived project', { archivedAt: new Date() }],
    ['a project without a manager', { managerId: null }],
  ]

  it.each(cases)('createAdminIncome: %s is the scope 403', async (_label, project) => {
    const h = make({ project })
    await expect(h.svc.createAdminIncome(income as never, MANAGER)).rejects.toMatchObject(
      OUT_OF_SCOPE,
    )
    expect(h.inserted).toHaveLength(0)
  })

  it.each(cases)('declareUsdtProjectIncome: %s is the scope 403', async (_label, project) => {
    const h = make({ project, paymentType: 'USDT' })
    await expect(h.svc.declareUsdtProjectIncome(declare as never, MANAGER)).rejects.toMatchObject(
      OUT_OF_SCOPE,
    )
    expect(h.inserted).toHaveLength(0)
  })

  it('declareUsdtProjectIncome: another manager’s non-USDT project is the scope 403, not a type mismatch', async () => {
    const h = make({ project: { managerId: 'manager-2' }, paymentType: 'FOP' })
    await expect(h.svc.declareUsdtProjectIncome(declare as never, MANAGER)).rejects.toMatchObject(
      OUT_OF_SCOPE,
    )
  })

  it('declareUsdtProjectIncome: his own non-USDT project still answers the type mismatch', async () => {
    const h = make({ paymentType: 'FOP' })
    await expect(h.svc.declareUsdtProjectIncome(declare as never, MANAGER)).rejects.toMatchObject({
      response: { code: 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH' },
    })
  })

  it('ADMIN: an unknown project keeps its not-found answer, not the scope 403', async () => {
    const h = make({ project: null, users: [] })
    await expect(h.svc.createAdminIncome(income as never, ADMIN)).rejects.not.toMatchObject(
      OUT_OF_SCOPE,
    )
  })
})
