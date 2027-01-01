import { randomUUID } from 'node:crypto'
/**
 * AdminIncomeService — unit-level (doubles for db, claim registry, lifecycle).
 *
 * The collaborator returns the created / replayed row id; the viewer-scoped
 * read-back stays on TransactionsService (covered by admin-income-unified and
 * usdt-income-idempotency specs, which spy on the facade's `findOne`). This file
 * pins what is observable only at the collaborator seam: RBAC gates, the exact
 * inserted row, that no income claims a hash or books the company account
 * (company-account removal S2: every admin income credits a named receiver), the
 * `where` predicates of the lookups, and the returned id.
 */
import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getTableName } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { COMPANY_ACCOUNT_RECEIVER } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { apiError } from '../common/api-error'
import { AdminIncomeService } from './admin-income.service'
import { OnChainClaimService } from './onchain-claim.service'
import { resolveManagerShareSnapshot } from './manager-share-snapshot.util'

// The manager share snapshot (PR 5a) is pinned by `manager-share-writers.unit.spec.ts` and
// `manager-share-snapshot.util.spec.ts`; stubbed here so this double needs no manager rows.
vi.mock('./manager-share-snapshot.util', () => ({
  resolveManagerShareSnapshot: vi.fn(async () => ({
    managerId: null,
    managerSharePercent: null,
    managerSharePercentSource: null,
  })),
}))

const consumeTxHashMock = vi.hoisted(() => vi.fn())
const findConsumedMock = vi.hoisted(() => vi.fn())
const assertBindableMock = vi.hoisted(() => vi.fn())
const bookObligationsMock = vi.hoisted(() => vi.fn())
const seniorSnapshotMock = vi.hoisted(() => vi.fn())
const dropShareMock = vi.hoisted(() => vi.fn())

vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
  findConsumedTxHash: findConsumedMock,
}))
vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: assertBindableMock,
}))
vi.mock('./admin-obligations.util', () => ({ bookAdminObligations: bookObligationsMock }))
vi.mock('./senior-share-snapshot.util', () => ({ resolveSeniorShareSnapshot: seniorSnapshotMock }))
vi.mock('./drop-share-resolver', () => ({ resolveDropShare: dropShareMock }))

const dialect = new PgDialect()
/** Renders a drizzle `where` to its bound parameters (independent of the code under test). */
function paramsOf(where: unknown): unknown[] {
  return dialect.sqlToQuery(where as never).params
}

const ADMIN: SessionUser = {
  id: 'admin-caller',
  role: 'ADMIN',
  displayName: 'Admin Caller',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
  locale: 'uk',
}
const JUNIOR: SessionUser = { ...ADMIN, id: 'junior-caller', role: 'JUNIOR' }

const PROJECT_ID = 'project-1'
const HASH = '0x' + 'ab'.repeat(32)
const EXPLORER_URL = `https://etherscan.io/tx/${HASH}`
const MALFORMED_URL = EXPLORER_URL.slice(0, -1)
const KEY = 'a1a2a3a4-0000-4000-8000-000000000001'

function project(overrides: Record<string, unknown> = {}) {
  return {
    id: PROJECT_ID,
    seniorId: ADMIN.id,
    dropId: null,
    companyName: 'Test Co',
    paymentType: 'FOP',
    status: 'ACTIVE',
    ...overrides,
  }
}

interface Harness {
  svc: AdminIncomeService
  inserted: Array<Record<string, unknown>>
  auditInserts: Array<Record<string, unknown>>
  projectsFindFirst: ReturnType<typeof vi.fn>
  usersFindFirst: ReturnType<typeof vi.fn>
  txFindFirst: ReturnType<typeof vi.fn>
  transaction: ReturnType<typeof vi.fn>
  lifecycle: { afterTransactionCreated: ReturnType<typeof vi.fn> }
  dbtx: unknown
  /** #1622: every `select(...).from(...).where(...).for(...)` row lock on the transaction. */
  locks: Array<{ table: string; fields: string[]; where: unknown; strength: unknown }>
  lockFor: ReturnType<typeof vi.fn>
  /** #1697: the commit and the reclaim WARN, in the order they happened. */
  order: string[]
  consumedRefusal: unknown
  logReclaim: unknown
}

function make(
  opts: {
    projectRow?: Record<string, unknown> | undefined
    users?: Array<Record<string, unknown> | undefined>
    replay?: Record<string, unknown> | undefined
    transactionError?: unknown
    committedAfterRace?: Record<string, unknown> | undefined
    /** #1622: the receiver's users row as read under the lock (default: the first `users`). */
    lockedUser?: Record<string, unknown> | undefined
    /**
     * #1622: the project row as read under the lock (default: the project itself). A given row
     * overrides the project's fields; it is ACTIVE unless it says otherwise.
     */
    lockedProject?: Record<string, unknown> | undefined
    /** The receipt document was deleted before the write transaction. */
    receiptDeleted?: boolean
  } = {},
): Harness {
  const projectRowOpt: Record<string, unknown> | undefined =
    'projectRow' in opts ? opts.projectRow : project()
  const lockedRows: Record<string, Record<string, unknown> | undefined> = {
    users: 'lockedUser' in opts ? opts.lockedUser : opts.users?.[0],
    documents: opts.receiptDeleted ? undefined : { id: 'doc' },
    projects:
      'lockedProject' in opts
        ? opts.lockedProject && { ...projectRowOpt, status: 'ACTIVE', ...opts.lockedProject }
        : projectRowOpt,
  }
  const locks: Harness['locks'] = []
  const lockFor = vi.fn()
  const inserted: Array<Record<string, unknown>> = []
  // SR-809-L-3: audit rows are kept APART from ledger rows. The mock used to
  // ignore the table argument, so a transaction_audit_log insert landed in
  // `inserted` next to the transaction it describes — which both hid the audit
  // write from assertions and quietly polluted every exact-row expectation.
  const auditInserts: Array<Record<string, unknown>> = []
  const userQueue = [...(opts.users ?? [])]
  const dbtx = {
    // The transaction reads the project and its people again: each person by its id.
    query: {
      projects: { findFirst: async () => projectRowOpt },
      users: {
        findFirst: async ({ where }: { where: unknown }) => {
          const [id] = dialect.sqlToQuery(where as never).params
          return opts.users?.find((user) => user?.['id'] === id)
        },
      },
    },
    select: (fields: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: (where: unknown) => ({
          for: async (strength: unknown) => {
            lockFor(strength)
            const name = getTableName(table as never)
            locks.push({ table: name, fields: Object.keys(fields), where, strength })
            const row = lockedRows[name]
            return row ? [row] : []
          },
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (getTableName(table as never) === 'transaction_audit_log') {
          auditInserts.push(row)
          return { returning: async () => [row] }
        }
        const withId = { id: 'new-tx-id', ...row }
        inserted.push(withId)
        return { returning: async () => [withId] }
      },
    }),
  }
  const projectsFindFirst = vi.fn(async () => projectRowOpt)
  const usersFindFirst = vi.fn(async () => userQueue.shift())
  const replayQueue = [opts.replay, opts.committedAfterRace]
  const order: string[] = []
  const txFindFirst = vi.fn(async () => replayQueue.shift())
  const transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
    if (opts.transactionError) throw opts.transactionError
    const out = await cb(dbtx)
    order.push('commit')
    return out
  })
  const db = {
    db: {
      transaction,
      query: {
        projects: { findFirst: projectsFindFirst },
        users: { findFirst: usersFindFirst },
        transactions: { findFirst: txFindFirst },
      },
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  // The real journal runs on the doubled dbtx; who learns what about the holder is the claim
  // service's own unit, so only the call is pinned here.
  const claims = new OnChainClaimService(db as unknown as DatabaseService)
  const consumedRefusal = vi
    .spyOn(claims, 'consumedRefusal')
    .mockResolvedValue(apiError('FINANCE_TX_HASH_ALREADY_CONSUMED', HttpStatus.BAD_REQUEST))
  const logReclaim = vi.spyOn(claims, 'logReclaimAfterRelease').mockImplementation((record) => {
    if (record) order.push('log')
  })
  const svc = new AdminIncomeService(db as never, lifecycle as never, claims)
  return {
    svc,
    inserted,
    auditInserts,
    projectsFindFirst,
    usersFindFirst,
    txFindFirst,
    transaction,
    lifecycle,
    dbtx,
    locks,
    lockFor,
    order,
    consumedRefusal,
    logReclaim,
  }
}

const uniqueViolation = Object.assign(new Error('dup'), { code: '23505' })
const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' })

beforeEach(() => {
  consumeTxHashMock.mockReset()
  consumeTxHashMock.mockResolvedValue({ claimed: true, reclaimedAfterRelease: false })
  findConsumedMock.mockReset()
  findConsumedMock.mockResolvedValue(null)
  assertBindableMock.mockReset()
  bookObligationsMock.mockReset()
  seniorSnapshotMock.mockReset()
  seniorSnapshotMock.mockResolvedValue({ value: 30, source: 'USER_DEFAULT' })
  dropShareMock.mockReset()
  dropShareMock.mockReturnValue({ value: 5, source: 'PROJECT' })
})

describe('AdminIncomeService.createAdminIncome', () => {
  it('rejects any role other than ADMIN before touching the db', async () => {
    const h = make()
    await expect(
      h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'UAH',
          receiptExternalUrl: 'https://x.io/r',
        },
        JUNIOR,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(h.projectsFindFirst).not.toHaveBeenCalled()
  })

  it('loads the project by the requested id', async () => {
    const h = make()
    await h.svc.createAdminIncome(
      {
        idempotencyKey: randomUUID(),
        projectId: PROJECT_ID,
        amount: 10,
        currency: 'UAH',
        receiptExternalUrl: 'https://x.io/r',
      },
      ADMIN,
    )
    const [args] = h.projectsFindFirst.mock.calls[0] as unknown as [{ where: unknown }]
    expect(paramsOf(args.where)).toEqual([PROJECT_ID])
  })

  it('ADMIN on a project owned by someone else → FINANCE_INCOME_OWN_PROJECTS_ONLY', async () => {
    const h = make({ projectRow: project({ seniorId: 'someone-else' }) })
    await expect(
      h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'UAH',
          receiptExternalUrl: 'https://x.io/r',
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_INCOME_OWN_PROJECTS_ONLY' } })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it.each([
    [{ paymentType: 'USDT' }, 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE'],
    [{ dropId: 'drop-2' }, 'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN'],
  ])('a project with %j → %s, before any transaction', async (row, code) => {
    const h = make({ projectRow: project(row) })
    await expect(
      h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'UAH',
          receiptExternalUrl: 'https://x.io/r',
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400, response: { code } })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  describe('receipt rules', () => {
    it('a USDT income is explorer-only: a file receipt is refused before any write', async () => {
      const h = make()
      await expect(
        h.svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 10,
            currency: 'USDT',
            receiptDocumentId: 'doc-1',
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({ status: 400 })
      expect(h.transaction).not.toHaveBeenCalled()
    })

    it('a non-USDT income accepts a file receipt and binds it before inserting', async () => {
      const h = make()
      await h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'UAH',
          receiptDocumentId: 'doc-1',
        },
        ADMIN,
      )
      expect(assertBindableMock).toHaveBeenCalledWith(expect.anything(), 'doc-1', ADMIN)
      expect(h.inserted[0]).toMatchObject({ receiptDocumentId: 'doc-1', receiptExternalUrl: null })
    })

    it('refuses a file receipt that was deleted before the write', async () => {
      const h = make({ receiptDeleted: true })
      await expect(
        h.svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 10,
            currency: 'UAH',
            receiptDocumentId: 'doc-1',
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'FINANCE_RECEIPT_DOCUMENT_NOT_FOUND' },
      })
    })

    it('no document → the bindable check is not run', async () => {
      const h = make()
      await h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'UAH',
          receiptExternalUrl: 'https://x.io/r',
        },
        ADMIN,
      )
      expect(assertBindableMock).not.toHaveBeenCalled()
    })
  })

  // SR-809-H-1 / owner decision D-2, at THIS call site. The policy itself is
  // covered exhaustively in transaction-date-policy.spec.ts; what these pin is
  // that `createAdminIncome` actually passes the caller's role and the EXECUTED
  // flow, and records the justification. Without them the mutation gate leaves
  // `flow: 'EXECUTED'` and the whole options object alive: nothing observed the
  // difference between an EXECUTED flow and no flow at all.
  describe('transaction-date policy (SR-809-H-1)', () => {
    const base = {
      projectId: PROJECT_ID,
      amount: 10,
      currency: 'EUR' as const,
      receiptExternalUrl: 'https://x.io/r',
    }
    // CR-M-3: the clock is PINNED, and the offsets are derived from the pinned
    // instant rather than from `Date.now()`. These cases compared a UTC-derived
    // day against a KYIV-day policy, so for the two-to-three hours a day the two
    // calendars disagree, `dayOffset(1)` was Kyiv-TODAY rather than tomorrow and
    // "refuses a future date" failed — a test that passes depending on when it
    // runs, which teaches people to re-run red until green. Noon UTC is chosen
    // because Kyiv and UTC agree on the day there, so the arithmetic below means
    // exactly what it reads as.
    const PINNED_NOW = new Date('2026-06-15T12:00:00.000Z')
    const dayOffset = (days: number) =>
      new Date(PINNED_NOW.getTime() + days * 86_400_000).toISOString().slice(0, 10)

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(PINNED_NOW)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('refuses a future date — an income records money already received', async () => {
      const h = make()
      await expect(
        h.svc.createAdminIncome(
          { idempotencyKey: randomUUID(), ...base, txDate: dayOffset(1) },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_IN_FUTURE', statusCode: 400 },
      })
      expect(h.inserted).toHaveLength(0)
    })

    it('refuses a far backdate with no reason, and accepts it with one', async () => {
      const refused = make()
      await expect(
        refused.svc.createAdminIncome(
          { idempotencyKey: randomUUID(), ...base, txDate: dayOffset(-200) },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED', statusCode: 400 },
      })
      expect(refused.inserted).toHaveLength(0)

      const allowed = make()
      await allowed.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          ...base,
          txDate: dayOffset(-200),
          backdateReason: 'ledger import',
        },
        ADMIN,
      )
      expect(allowed.inserted).toHaveLength(1)
    })

    it('records the justification on the audit trail for an out-of-window backdate only', async () => {
      const backdated = make()
      await backdated.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          ...base,
          txDate: dayOffset(-200),
          backdateReason: '  ledger import  ',
        },
        ADMIN,
      )
      expect(backdated.auditInserts).toEqual([
        {
          actorId: ADMIN.id,
          targetId: 'new-tx-id',
          action: 'TX_DATE_BACKDATED',
          metadata: { txDate: dayOffset(-200), backdateReason: 'ledger import' },
        },
      ])

      // An ordinary in-window date had no exemption to justify, so nothing is written.
      const ordinary = make()
      await ordinary.svc.createAdminIncome(
        { idempotencyKey: randomUUID(), ...base, txDate: dayOffset(-3) },
        ADMIN,
      )
      expect(ordinary.auditInserts).toEqual([])
    })
  })

  describe('inserted row', () => {
    it('personal income: exact row, no claim, defaults nullable fields to null', async () => {
      const h = make()
      const out = await h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 12.5,
          currency: 'EUR',
          receiptExternalUrl: 'https://x.io/r',
        },
        ADMIN,
      )
      expect(out).toEqual({ id: 'new-tx-id' })
      expect(h.inserted[0]).toMatchObject({
        type: 'ADMIN_INCOME',
        status: 'PAID',
        amount: '12.5',
        currency: 'EUR',
        senderId: null,
        senderLabel: 'Test Co',
        receiverId: ADMIN.id,
        projectId: PROJECT_ID,
        receiptDocumentId: null,
        receiptExternalUrl: 'https://x.io/r',
        txHash: null,
        notes: null,
        fundingSource: null,
        createdBy: ADMIN.id,
      })
      expect(h.inserted[0]!['txDate']).toBeInstanceOf(Date)
      // A link that is not a transfer carries no hash: nothing to pre-check or claim.
      expect(findConsumedMock).not.toHaveBeenCalled()
      expect(consumeTxHashMock).not.toHaveBeenCalled()
      expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledWith(
        'new-tx-id',
        expect.objectContaining({ id: 'new-tx-id' }),
        ADMIN,
      )
    })

    it('carries notes through, records the extracted hash and claims it in the same transaction', async () => {
      const h = make()
      await h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 1,
          currency: 'UAH',
          receiptExternalUrl: EXPLORER_URL,
          notes: 'March invoice',
        },
        ADMIN,
      )
      expect(h.inserted[0]).toMatchObject({ notes: 'March invoice', txHash: HASH })
      expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
      expect(consumeTxHashMock).toHaveBeenCalledWith(h.dbtx, {
        txHash: HASH,
        purpose: 'ADMIN_INCOME',
        referenceId: 'new-tx-id',
        consumedByUserId: ADMIN.id,
      })
    })
  })

  // OD-HASH (owner decision 2026-12-17): no admin income credits the pool, yet EVERY income
  // spends the transfer its receipt cites — personal income included.
  describe('OD-HASH: every income claims its transfer', () => {
    const data = {
      idempotencyKey: randomUUID(),
      projectId: PROJECT_ID,
      amount: 100,
      currency: 'USDT',
      receiptExternalUrl: EXPLORER_URL,
    }

    it.each([
      { claimed: false, reclaimedAfterRelease: false },
      { claimed: true, reclaimedAfterRelease: true },
    ])(
      'a USDT income keeps its currency, credits the caller and claims; journals a reclaim only (%o)',
      async (claim) => {
        consumeTxHashMock.mockResolvedValue(claim)
        const h = make()
        await h.svc.createAdminIncome(data, { ...ADMIN, impersonatorId: 'real-admin' })
        expect(h.inserted).toHaveLength(1)
        expect(h.inserted[0]).toMatchObject({
          currency: 'USDT',
          fundingSource: null,
          receiverId: ADMIN.id,
          txHash: HASH,
        })
        expect(h.inserted[0]?.fundingSource).not.toBe('COMPANY_ACCOUNT')
        expect(h.inserted[0]?.senderLabel).not.toBe('COMPANY')
        expect(consumeTxHashMock).toHaveBeenCalledWith(h.dbtx, {
          txHash: HASH,
          purpose: 'ADMIN_INCOME',
          referenceId: 'new-tx-id',
          consumedByUserId: ADMIN.id,
        })
        const reclaims = h.auditInserts
          .filter((r) => r['action'] === 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE')
          .map(({ actorId, targetId, metadata }) => ({ actorId, targetId, metadata }))
        const journalled = {
          actorId: 'real-admin',
          targetId: 'new-tx-id',
          metadata: { path: 'createAdminIncome', txHash: HASH, referenceId: 'new-tx-id' },
        }
        expect(reclaims).toEqual(claim.reclaimedAfterRelease ? [journalled] : [])
        // #1697: logged once, and only after the commit.
        expect(h.logReclaim).toHaveBeenCalledExactlyOnceWith(
          claim.reclaimedAfterRelease ? { ...journalled.metadata, actorId: 'real-admin' } : null,
        )
        expect(h.order).toEqual(claim.reclaimedAfterRelease ? ['commit', 'log'] : ['commit'])
      },
    )

    it('a transfer already spent → 400 FINANCE_TX_HASH_ALREADY_CONSUMED before any write', async () => {
      findConsumedMock.mockResolvedValue({ purpose: 'PAYOUT', referenceId: 'req-1' })
      const h = make()
      await expect(h.svc.createAdminIncome(data, ADMIN)).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
      })
      expect(findConsumedMock).toHaveBeenCalledWith(expect.anything(), HASH)
      expect(h.consumedRefusal).toHaveBeenCalledExactlyOnceWith(HASH, ADMIN)
      expect(h.transaction).not.toHaveBeenCalled()
      expect(consumeTxHashMock).not.toHaveBeenCalled()
    })

    it('a transfer another income already holds is accepted (owner decision 2026-12-27)', async () => {
      findConsumedMock.mockResolvedValue({ purpose: 'ADMIN_INCOME', referenceId: 'other-income' })
      consumeTxHashMock.mockResolvedValue({ claimed: false, reclaimedAfterRelease: false })
      const h = make()
      await expect(h.svc.createAdminIncome(data, ADMIN)).resolves.toEqual({ id: 'new-tx-id' })
      expect(h.consumedRefusal).not.toHaveBeenCalled()
      expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
    })

    it('a key a concurrent request committed after the first lookup answers as the replay', async () => {
      findConsumedMock.mockResolvedValue({ purpose: 'ADMIN_INCOME', referenceId: 'winner-id' })
      consumeTxHashMock.mockRejectedValue(
        Object.assign(new Error('dup'), {
          code: '23505',
          constraint: 'uq_transactions_admin_income_idempotency_key',
        }),
      )
      const h = make({
        committedAfterRace: {
          id: 'winner-id',
          createdBy: ADMIN.id,
          projectId: PROJECT_ID,
          deletedAt: null,
          amount: '100',
          currency: 'USDT',
          receiverId: ADMIN.id,
          fundingSource: null,
          notes: null,
          receiptDocumentId: null,
          receiptExternalUrl: EXPLORER_URL,
        },
      })
      await expect(h.svc.createAdminIncome(data, ADMIN)).resolves.toEqual({ id: 'winner-id' })
      expect(h.txFindFirst).toHaveBeenCalledTimes(2)
    })

    it('a replay found by the first lookup neither pre-checks nor claims', async () => {
      const h = make({
        replay: {
          id: 'existing-id',
          createdBy: ADMIN.id,
          projectId: PROJECT_ID,
          deletedAt: null,
          amount: '100',
          currency: 'USDT',
          receiverId: ADMIN.id,
          fundingSource: null,
          notes: null,
          receiptDocumentId: null,
          receiptExternalUrl: EXPLORER_URL,
        },
      })
      await expect(h.svc.createAdminIncome(data, ADMIN)).resolves.toEqual({ id: 'existing-id' })
      expect(findConsumedMock).not.toHaveBeenCalled()
      expect(consumeTxHashMock).not.toHaveBeenCalled()
    })

    it('the claim losing a race (23505 on the active-claim index) → 400 ALREADY_CONSUMED', async () => {
      consumeTxHashMock.mockRejectedValue(
        Object.assign(new Error('dup'), {
          code: '23505',
          constraint: 'uq_consumed_tx_hashes_active_tx_hash',
        }),
      )
      const h = make()
      await expect(h.svc.createAdminIncome(data, ADMIN)).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
      })
      expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    })

    it.each(['USDT', 'USD'])(
      'a %s income whose link carries a malformed hash → 400 FINANCE_TX_HASH_INVALID, nothing written',
      async (currency) => {
        const h = make()
        await expect(
          h.svc.createAdminIncome({ ...data, currency, receiptExternalUrl: MALFORMED_URL }, ADMIN),
        ).rejects.toMatchObject({ status: 400, response: { code: 'FINANCE_TX_HASH_INVALID' } })
        expect(h.transaction).not.toHaveBeenCalled()
        expect(consumeTxHashMock).not.toHaveBeenCalled()
      },
    )

    it('a non-USDT income is not forced to USDT', async () => {
      const h = make()
      await h.svc.createAdminIncome(
        { ...data, currency: 'UAH', receiptExternalUrl: 'https://x.io/r' },
        ADMIN,
      )
      expect(h.inserted[0]).toMatchObject({ currency: 'UAH', fundingSource: null })
    })
  })

  describe('failure mapping', () => {
    it('a unique violation (hash already consumed) → clean 400 FINANCE_TX_HASH_ALREADY_CONSUMED', async () => {
      const h = make({ transactionError: uniqueViolation })
      await expect(
        h.svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 1,
            currency: 'UAH',
            receiptExternalUrl: 'https://x.io/r',
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
      })
      expect(h.transaction).toHaveBeenCalledTimes(1)
      expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    })

    it('any other db failure is rethrown unchanged', async () => {
      const boom = new Error('boom')
      const h = make({ transactionError: boom })
      await expect(
        h.svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 1,
            currency: 'UAH',
            receiptExternalUrl: 'https://x.io/r',
          },
          ADMIN,
        ),
      ).rejects.toBe(boom)
      // No refusal: the key is not looked up again.
      expect(h.txFindFirst).toHaveBeenCalledTimes(1)
    })
  })

  describe('deadlock with a manager archive', () => {
    const data = {
      idempotencyKey: randomUUID(),
      projectId: PROJECT_ID,
      amount: 100,
      currency: 'USDT',
      receiptExternalUrl: EXPLORER_URL,
    }

    it('killed after the claim → runs again, one result, nothing kept from the first', async () => {
      const h = make()
      consumeTxHashMock.mockResolvedValueOnce({ claimed: true, reclaimedAfterRelease: true })
      h.transaction.mockImplementationOnce(async (cb) => {
        await cb(h.dbtx)
        throw deadlock
      })
      await expect(h.svc.createAdminIncome(data, ADMIN)).resolves.toEqual({ id: 'new-tx-id' })
      expect(h.transaction).toHaveBeenCalledTimes(2)
      expect(h.order).toEqual(['commit'])
      expect(h.logReclaim).toHaveBeenCalledExactlyOnceWith(null)
      expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledTimes(1)
    })

    it('killed on every attempt → 409, never the raw database error', async () => {
      const h = make({ transactionError: deadlock })
      await expect(h.svc.createAdminIncome(data, ADMIN)).rejects.toMatchObject({
        status: 409,
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      })
      expect(h.transaction).toHaveBeenCalledTimes(3)
      expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    })
  })
})

describe('AdminIncomeService.declareUsdtProjectIncome', () => {
  // Company-account removal S2: an ADMIN always names a receiver (here himself, an active ADMIN).
  const base = {
    projectId: PROJECT_ID,
    amount: 250,
    receiverId: ADMIN.id,
    idempotencyKey: KEY,
    receiptExternalUrl: EXPLORER_URL,
  }
  const RECEIVER = { id: ADMIN.id, role: 'ADMIN', archivedAt: null }
  const usdtProject = project({ paymentType: 'USDT' })
  // The row `base` stores, as the replay lookup reads it back.
  const storedBase = {
    createdBy: ADMIN.id,
    projectId: PROJECT_ID,
    receiverId: ADMIN.id,
    fundingSource: null,
    amount: '250.00000000',
    currency: 'USDT',
    notes: null,
    receiptDocumentId: null,
    receiptExternalUrl: EXPLORER_URL,
    txDate: new Date('2026-06-15T12:00:00.000Z'),
    deletedAt: null,
  }
  // A historical company-pool row under the same key (C1: such rows still exist).
  const historicalPoolRow = { ...storedBase, fundingSource: 'COMPANY_ACCOUNT' }
  /** `make` with the named receiver answered first (lookup, then the lock), then `users`. */
  const mk = (o: Parameters<typeof make>[0] = {}) =>
    make({
      ...o,
      users: [RECEIVER, ...(o.users ?? [])],
      lockedUser: 'lockedUser' in o ? o.lockedUser : RECEIVER,
    })
  const intentMismatch = (existingTransactionId: string) => ({
    status: 409,
    response: {
      code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
      reason: 'INTENT_MISMATCH',
      existingTransactionId,
    },
  })

  it('non-ADMIN → 403 before the replay lookup', async () => {
    const h = mk()
    await expect(h.svc.declareUsdtProjectIncome(base, JUNIOR)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(h.txFindFirst).not.toHaveBeenCalled()
  })

  it('replay: looks the key up as ADMIN_INCOME and returns the existing id with no write', async () => {
    const h = mk({ replay: { id: 'existing-id', ...storedBase } })
    const out = await h.svc.declareUsdtProjectIncome(base, ADMIN)
    expect(out).toEqual({ id: 'existing-id' })
    const [args] = h.txFindFirst.mock.calls[0] as unknown as [{ where: unknown }]
    expect(paramsOf(args.where)).toEqual(['ADMIN_INCOME', KEY])
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.projectsFindFirst).not.toHaveBeenCalled()
  })

  // Backlog 530/531: the replay rules of `createAdminIncome`, because both routes share the key.
  describe('replay compares the whole submission', () => {
    it.each<[string, Record<string, unknown>]>([
      ['a historical company-pool row', { fundingSource: 'COMPANY_ACCOUNT' }],
      ['another receiver', { receiverId: 'other-admin' }],
      ['another amount', { amount: '999' }],
      ['another project', { projectId: 'other-project' }],
      ['another note', { notes: 'second half' }],
      ['another receipt link', { receiptExternalUrl: 'https://etherscan.io/tx/0xother' }],
      ['a file receipt', { receiptDocumentId: 'doc-1' }],
      ['another date', { txDate: new Date('2026-06-14T12:00:00.000Z') }],
      // The other route wrote it while the project was still FOP; no obligations were booked for it.
      ['the currency of the other income route', { currency: 'UAH' }],
    ])('%s under the key → 409 INTENT_MISMATCH, nothing loaded or written', async (_label, row) => {
      const h = mk({ replay: { id: 'existing-id', ...storedBase, ...row } })
      await expect(
        h.svc.declareUsdtProjectIncome({ ...base, txDate: '2026-06-15' }, ADMIN),
      ).rejects.toMatchObject(intentMismatch('existing-id'))
      expect(h.projectsFindFirst).not.toHaveBeenCalled()
      expect(h.transaction).not.toHaveBeenCalled()
    })

    it('every submitted optional field that matches the stored row replays', async () => {
      const sent = { notes: 'June', txDate: '2026-06-15' }
      const h = mk({ replay: { id: 'existing-id', ...storedBase, notes: 'June' } })
      await expect(h.svc.declareUsdtProjectIncome({ ...base, ...sent }, ADMIN)).resolves.toEqual({
        id: 'existing-id',
      })
    })

    it('a deleted row under the key → 409 DELETED', async () => {
      const h = mk({ replay: { id: 'existing-id', ...storedBase, deletedAt: new Date() } })
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toMatchObject({
        status: 409,
        response: { reason: 'DELETED', existingTransactionId: 'existing-id' },
      })
    })

    it('another ADMIN’s key → 403 before anything of the row is compared', async () => {
      const h = mk({
        replay: { id: 'existing-id', ...historicalPoolRow, createdBy: 'other-admin' },
      })
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      expect(h.transaction).not.toHaveBeenCalled()
    })

    it('an upper-case receiver id matches the stored lower-case one', async () => {
      const h = mk({ replay: { id: 'existing-id', ...storedBase, receiverId: 'other-admin' } })
      await expect(
        h.svc.declareUsdtProjectIncome({ ...base, receiverId: 'OTHER-ADMIN' }, ADMIN),
      ).resolves.toEqual({ id: 'existing-id' })
    })
  })

  it('a file receipt is refused for USDT income before the project is loaded', async () => {
    const h = mk({ projectRow: usdtProject })
    await expect(
      h.svc.declareUsdtProjectIncome(
        { ...base, receiptExternalUrl: undefined, receiptDocumentId: 'doc-1' },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400 })
    expect(h.projectsFindFirst).not.toHaveBeenCalled()
  })

  it('a non-USDT project → FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH', async () => {
    const h = mk({ projectRow: project({ paymentType: 'FOP' }) })
    await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('named receiver: inserts the exact row, claims the hash, books obligations, returns the id', async () => {
    const h = mk({ projectRow: usdtProject })
    const out = await h.svc.declareUsdtProjectIncome(
      { ...base, notes: 'n', receiptExternalUrl: EXPLORER_URL },
      ADMIN,
    )
    expect(out).toEqual({ id: 'new-tx-id' })
    expect(h.inserted[0]).toMatchObject({
      type: 'ADMIN_INCOME',
      status: 'PAID',
      amount: '250',
      currency: 'USDT',
      senderId: null,
      senderLabel: 'Test Co',
      receiverId: ADMIN.id,
      projectId: PROJECT_ID,
      fundingSource: null,
      idempotencyKey: KEY,
      receiptDocumentId: null,
      receiptExternalUrl: EXPLORER_URL,
      txHash: HASH,
      notes: 'n',
      createdBy: ADMIN.id,
    })
    expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
    expect(consumeTxHashMock).toHaveBeenCalledWith(h.dbtx, {
      txHash: HASH,
      purpose: 'ADMIN_INCOME',
      referenceId: 'new-tx-id',
      consumedByUserId: ADMIN.id,
    })
    expect(bookObligationsMock).toHaveBeenCalledWith(
      h.dbtx,
      expect.objectContaining({
        incomeAmount: 250,
        projectId: PROJECT_ID,
        companyName: 'Test Co',
        createdBy: ADMIN.id,
        incomeTransactionId: 'new-tx-id',
        senior: null,
        drop: null,
        notePrefix: 'USDT income',
      }),
    )
  })

  it('personal receiver: must be an active ADMIN, is credited, and the hash is claimed', async () => {
    const h = make({
      projectRow: usdtProject,
      users: [{ id: 'other-admin', role: 'ADMIN', archivedAt: null }],
    })
    await h.svc.declareUsdtProjectIncome({ ...base, receiverId: 'other-admin' }, ADMIN)
    const [args] = h.usersFindFirst.mock.calls[0] as unknown as [{ where: unknown }]
    expect(paramsOf(args.where)).toEqual(['other-admin'])
    expect(h.inserted[0]).toMatchObject({ receiverId: 'other-admin', fundingSource: null })
    expect(consumeTxHashMock).toHaveBeenCalledWith(
      h.dbtx,
      expect.objectContaining({ txHash: HASH, purpose: 'ADMIN_INCOME', referenceId: 'new-tx-id' }),
    )
  })

  it.each([
    ['missing', undefined],
    ['not an admin', { id: 'x', role: 'SENIOR', archivedAt: null }],
    ['archived', { id: 'x', role: 'ADMIN', archivedAt: new Date() }],
  ])('receiver %s → FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN', async (_label, user) => {
    const h = make({ projectRow: usdtProject, users: [user] })
    await expect(
      h.svc.declareUsdtProjectIncome({ ...base, receiverId: 'x' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN' } })
  })

  // OD-HASH (owner decision 2026-12-17): no declaration credits the pool, yet each one claims
  // its transfer; the reclaim journal is written only when the claim reports a reclaim.
  it.each([
    { claimed: false, reclaimedAfterRelease: false },
    { claimed: true, reclaimedAfterRelease: true },
  ])(
    'claims the hash, journals a reclaim only, never books the company account (%o)',
    async (claim) => {
      consumeTxHashMock.mockResolvedValue(claim)
      const h = mk({ projectRow: usdtProject })
      await h.svc.declareUsdtProjectIncome(base, { ...ADMIN, impersonatorId: 'real-admin' })
      expect(consumeTxHashMock).toHaveBeenCalledWith(h.dbtx, {
        txHash: HASH,
        purpose: 'ADMIN_INCOME',
        referenceId: 'new-tx-id',
        consumedByUserId: ADMIN.id,
      })
      expect(h.inserted).toHaveLength(1)
      expect(h.inserted[0]?.fundingSource).toBeNull()
      expect(h.inserted[0]?.senderLabel).not.toBe('COMPANY')
      const reclaims = h.auditInserts
        .filter((r) => r['action'] === 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE')
        .map(({ actorId, targetId, metadata }) => ({ actorId, targetId, metadata }))
      const journalled = {
        actorId: 'real-admin',
        targetId: 'new-tx-id',
        metadata: { path: 'declareUsdtProjectIncome', txHash: HASH, referenceId: 'new-tx-id' },
      }
      expect(reclaims).toEqual(claim.reclaimedAfterRelease ? [journalled] : [])
      expect(h.logReclaim).toHaveBeenCalledExactlyOnceWith(
        claim.reclaimedAfterRelease ? { ...journalled.metadata, actorId: 'real-admin' } : null,
      )
      expect(h.order).toEqual(claim.reclaimedAfterRelease ? ['commit', 'log'] : ['commit'])
    },
  )

  it('a receipt link without a transfer hash neither pre-checks nor claims', async () => {
    const h = mk({ projectRow: usdtProject })
    await h.svc.declareUsdtProjectIncome(
      { ...base, receiptExternalUrl: 'https://etherscan.io/address/0xabc' },
      ADMIN,
    )
    expect(h.inserted[0]).toMatchObject({ txHash: null })
    expect(findConsumedMock).not.toHaveBeenCalled()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a link with a malformed hash → 400 FINANCE_TX_HASH_INVALID, nothing written', async () => {
    const h = mk({ projectRow: usdtProject })
    await expect(
      h.svc.declareUsdtProjectIncome({ ...base, receiptExternalUrl: MALFORMED_URL }, ADMIN),
    ).rejects.toMatchObject({ status: 400, response: { code: 'FINANCE_TX_HASH_INVALID' } })
    expect(h.transaction).not.toHaveBeenCalled()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a transfer already spent → 400 FINANCE_TX_HASH_ALREADY_CONSUMED before any write', async () => {
    findConsumedMock.mockResolvedValue({ purpose: 'PAYOUT', referenceId: 'req-1' })
    const h = mk({ projectRow: usdtProject })
    await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
    })
    expect(findConsumedMock).toHaveBeenCalledWith(expect.anything(), HASH)
    expect(h.consumedRefusal).toHaveBeenCalledExactlyOnceWith(HASH, ADMIN)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('a transfer another income already holds is accepted (owner decision 2026-12-27)', async () => {
    findConsumedMock.mockResolvedValue({ purpose: 'ADMIN_INCOME', referenceId: 'other-income' })
    consumeTxHashMock.mockResolvedValue({ claimed: false, reclaimedAfterRelease: false })
    const h = mk({ projectRow: usdtProject })
    await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).resolves.toEqual({ id: 'new-tx-id' })
    expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
  })

  it('a key a concurrent submit committed after the first lookup answers as the replay', async () => {
    findConsumedMock.mockResolvedValue({ purpose: 'ADMIN_INCOME', referenceId: 'winner-id' })
    consumeTxHashMock.mockRejectedValue(
      Object.assign(new Error('dup'), {
        code: '23505',
        constraint: 'uq_transactions_admin_income_idempotency_key',
      }),
    )
    const h = mk({
      projectRow: usdtProject,
      committedAfterRace: { id: 'winner-id', ...storedBase },
    })
    await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).resolves.toEqual({ id: 'winner-id' })
    const [args] = h.txFindFirst.mock.calls[1] as unknown as [{ where: unknown }]
    expect(paramsOf(args.where)).toEqual(['ADMIN_INCOME', KEY])
  })

  describe('obligation parties', () => {
    // CR-M-3: same pinning as the `createAdminIncome` policy block above — two
    // cases below derive a day from the clock and compare it against a Kyiv-day
    // policy, which is only unambiguous when the two calendars agree.
    const PINNED_NOW = new Date('2026-06-15T12:00:00.000Z')

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(PINNED_NOW)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const senior = { id: 'sen-1', role: 'SENIOR', seniorSharePercent: 40 }
    const dropUser = { id: 'drop-1', role: 'DROP', dropSharePercent: 7 }
    const withParties = () =>
      mk({
        projectRow: project({
          paymentType: 'USDT',
          seniorId: 'sen-1',
          dropId: 'drop-1',
          seniorSharePercentOverride: 35,
          dropSharePercentOverride: 9,
        }),
        users: [senior, dropUser],
      })

    it('loads senior and drop by the project ids and books both with their share snapshots', async () => {
      const h = withParties()
      await h.svc.declareUsdtProjectIncome(base, ADMIN)
      // calls[0] is the named-receiver lookup (company-account removal S2).
      const seniorArgs = h.usersFindFirst.mock.calls[1] as unknown as [{ where: unknown }]
      const dropArgs = h.usersFindFirst.mock.calls[2] as unknown as [{ where: unknown }]
      expect(paramsOf(seniorArgs[0].where)).toEqual(['sen-1'])
      expect(paramsOf(dropArgs[0].where)).toEqual(['drop-1'])
      expect(seniorSnapshotMock).toHaveBeenCalledWith(
        expect.anything(),
        { seniorSharePercentOverride: 35 },
        { id: 'sen-1', seniorSharePercent: 40 },
      )
      expect(dropShareMock).toHaveBeenCalledWith(
        { dropSharePercentOverride: 9 },
        { dropSharePercent: 7 },
      )
      expect(bookObligationsMock).toHaveBeenCalledWith(
        h.dbtx,
        expect.objectContaining({
          senior: {
            id: 'sen-1',
            role: 'SENIOR',
            shareSnapshot: { value: 30, source: 'USER_DEFAULT' },
          },
          drop: { id: 'drop-1', shareSnapshot: { value: 5, source: 'PROJECT' } },
        }),
      )
    })

    it('books the income row own txDate as the obligation date', async () => {
      const h = withParties()
      // SR-809-H-1 / D-2: 2020 is far outside the 31-day backdating window, so
      // an ADMIN now has to say WHY. The reason is what makes this legal; the
      // date itself is still honoured exactly as before.
      await h.svc.declareUsdtProjectIncome(
        { ...base, txDate: '2020-01-15', backdateReason: 'historical ledger import' },
        ADMIN,
      )
      const [, params] = bookObligationsMock.mock.calls[0] as unknown as [
        unknown,
        { txDate: Date; periodMonth: string },
      ]
      expect(params.txDate).toBe(h.inserted[0]!['txDate'])
      expect((params.txDate as Date).toISOString().slice(0, 10)).toBe('2020-01-15')
      // manager-role plan PR 4 (AC 1): the IOUs take the income row's own period.
      expect(h.inserted[0]!['periodMonth']).toBe('2020-01')
      expect(params.periodMonth).toBe('2020-01')
      // SR-809-L-3: and the reason that made this backdate legal is on the trail.
      expect(h.auditInserts).toEqual([
        {
          actorId: ADMIN.id,
          targetId: 'new-tx-id',
          action: 'TX_DATE_BACKDATED',
          metadata: { txDate: '2020-01-15', backdateReason: 'historical ledger import' },
        },
      ])
    })

    it('writes no audit row for an in-window date — there was no exemption to justify', async () => {
      const h = withParties()
      const recent = new Date(PINNED_NOW.getTime() - 3 * 86_400_000).toISOString().slice(0, 10)
      await h.svc.declareUsdtProjectIncome({ ...base, txDate: recent }, ADMIN)
      expect(h.auditInserts).toEqual([])
    })

    it('refuses the same far-backdated income when the ADMIN gives no reason (SR-809-H-1 / D-2)', async () => {
      const h = withParties()
      await expect(
        h.svc.declareUsdtProjectIncome({ ...base, txDate: '2020-01-15' }, ADMIN),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED', statusCode: 400 },
      })
      expect(h.inserted).toHaveLength(0)
    })

    it('refuses a future income date outright — a reason does not make money arrive tomorrow', async () => {
      const h = withParties()
      const tomorrow = new Date(PINNED_NOW.getTime() + 86_400_000).toISOString().slice(0, 10)
      await expect(
        h.svc.declareUsdtProjectIncome(
          { ...base, txDate: tomorrow, backdateReason: 'anything' },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_IN_FUTURE', statusCode: 400 },
      })
      expect(h.inserted).toHaveLength(0)
    })

    it('a party whose share snapshot cannot be resolved is not booked', async () => {
      seniorSnapshotMock.mockResolvedValue(null)
      dropShareMock.mockReturnValue(null)
      const h = withParties()
      await h.svc.declareUsdtProjectIncome(base, ADMIN)
      expect(bookObligationsMock).toHaveBeenCalledWith(
        h.dbtx,
        expect.objectContaining({ senior: null, drop: null }),
      )
    })
  })

  // The hook writes the CREATE audit row and notifies the receiver. Whom it records under
  // impersonation: transaction-lifecycle.service.spec.ts.
  describe('the creation hook', () => {
    const winner = { id: 'winner-id', ...storedBase }

    it.each([
      ['an ADMIN', ADMIN],
      ['an impersonated ADMIN', { ...ADMIN, impersonatorId: 'real-admin' }],
    ])(
      'a new income of %s → once, after the commit, with the row and the user',
      async (_, user) => {
        const h = mk({ projectRow: usdtProject })
        h.lifecycle.afterTransactionCreated.mockImplementation(async () => {
          h.order.push('hook')
        })
        await expect(h.svc.declareUsdtProjectIncome(base, user)).resolves.toEqual({
          id: 'new-tx-id',
        })
        expect(h.order).toEqual(['commit', 'hook'])
        expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledExactlyOnceWith(
          'new-tx-id',
          h.inserted[0],
          user,
        )
        expect(h.inserted[0]).toMatchObject({
          type: 'ADMIN_INCOME',
          amount: '250',
          currency: 'USDT',
        })
      },
    )

    it.each<[string, Parameters<typeof make>[0]]>([
      ['the first lookup', { replay: winner }],
      [
        'the lookup after a unique violation',
        { projectRow: usdtProject, transactionError: uniqueViolation, committedAfterRace: winner },
      ],
      [
        'the lookup after a refusal under the lock',
        {
          projectRow: usdtProject,
          lockedProject: { paymentType: 'FOP' },
          committedAfterRace: winner,
        },
      ],
    ])('a replay answered by %s → not called', async (_, opts) => {
      const h = mk(opts)
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).resolves.toEqual({
        id: 'winner-id',
      })
      expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    })

    it('a replay answered after the shares are refused → not called', async () => {
      seniorSnapshotMock.mockResolvedValueOnce({ value: 101, source: 'PROJECT_OVERRIDE' })
      const h = mk({
        projectRow: { ...usdtProject, seniorId: 'sen-1' },
        users: [{ id: 'sen-1', role: 'SENIOR' }],
        committedAfterRace: winner,
      })
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).resolves.toEqual({
        id: 'winner-id',
      })
      expect(h.transaction).not.toHaveBeenCalled()
      expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    })

    it.each<[string, Parameters<typeof make>[0], unknown]>([
      [
        'another submission under the key',
        { replay: { ...winner, amount: '999' } },
        intentMismatch('winner-id'),
      ],
      [
        'a spent transfer',
        { projectRow: usdtProject, transactionError: uniqueViolation },
        { response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } },
      ],
      [
        'a refusal under the lock',
        { projectRow: usdtProject, lockedProject: { paymentType: 'FOP' } },
        { response: { code: 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH' } },
      ],
      [
        'a deadlock on every attempt',
        { projectRow: usdtProject, transactionError: deadlock },
        { response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' } },
      ],
      [
        'a database failure',
        { projectRow: usdtProject, transactionError: new Error('boom') },
        { message: 'boom' },
      ],
    ])('a booking that fails on %s → not called', async (_, opts, refusal) => {
      const h = mk(opts)
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toMatchObject(
        refusal as object,
      )
      expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    })

    it('obligations that fail after the insert roll the income back → not called', async () => {
      const h = mk({ projectRow: usdtProject })
      const boom = new Error('boom')
      bookObligationsMock.mockRejectedValueOnce(boom)
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toBe(boom)
      expect(h.inserted).toHaveLength(1)
      expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    })
  })

  describe('concurrent race on the idempotency key', () => {
    it('unique violation + committed winner → returns the winner id', async () => {
      const h = mk({
        projectRow: usdtProject,
        transactionError: uniqueViolation,
        committedAfterRace: { id: 'winner-id', ...storedBase },
      })
      const out = await h.svc.declareUsdtProjectIncome(base, ADMIN)
      expect(out).toEqual({ id: 'winner-id' })
      expect(h.transaction).toHaveBeenCalledTimes(1)
      const [args] = h.txFindFirst.mock.calls[1] as unknown as [{ where: unknown }]
      expect(paramsOf(args.where)).toEqual(['ADMIN_INCOME', KEY])
    })

    it('unique violation + a winner with another submission → 409 INTENT_MISMATCH', async () => {
      const h = mk({
        projectRow: usdtProject,
        transactionError: uniqueViolation,
        committedAfterRace: { id: 'winner-id', ...historicalPoolRow },
      })
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toMatchObject(
        intentMismatch('winner-id'),
      )
    })

    it('unique violation without a winner → FINANCE_TX_HASH_ALREADY_CONSUMED (400)', async () => {
      const h = mk({ projectRow: usdtProject, transactionError: uniqueViolation })
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
      })
    })

    it('any other failure is rethrown unchanged', async () => {
      const boom = new Error('boom')
      const h = mk({ projectRow: usdtProject, transactionError: boom })
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toBe(boom)
    })
  })

  describe('deadlock with a person archive', () => {
    it('killed while it books the obligations → runs again, one result, nothing kept from the first', async () => {
      const h = mk({ projectRow: usdtProject })
      consumeTxHashMock.mockResolvedValueOnce({ claimed: true, reclaimedAfterRelease: true })
      bookObligationsMock.mockRejectedValueOnce(deadlock)
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).resolves.toEqual({
        id: 'new-tx-id',
      })
      expect(h.transaction).toHaveBeenCalledTimes(2)
      expect(bookObligationsMock).toHaveBeenCalledTimes(2)
      expect(h.order).toEqual(['commit'])
      expect(h.logReclaim).toHaveBeenCalledExactlyOnceWith(null)
      expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledTimes(1)
    })

    it('killed on every attempt → 409, never the raw database error', async () => {
      const h = mk({ projectRow: usdtProject, transactionError: deadlock })
      await expect(h.svc.declareUsdtProjectIncome(base, ADMIN)).rejects.toMatchObject({
        status: 409,
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      })
      expect(h.transaction).toHaveBeenCalledTimes(3)
    })
  })
})

// Owner 2026-12-10: an ADMIN may name the project's own active MANAGER as the
// income receiver, on both income routes. Unit double of the receiver branch
// (the HTTP proof is admin-income-manager-receiver.rbac.integration.spec.ts).
describe('AdminIncomeService — project manager as the income receiver', () => {
  const PM = 'project-manager'
  const routes = [
    [
      'createAdminIncome',
      project({ managerId: PM }),
      (svc: AdminIncomeService, receiverId: string) =>
        svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 10,
            currency: 'UAH',
            receiptExternalUrl: 'https://x.io/r',
            receiverId,
          },
          ADMIN,
        ),
    ],
    [
      'declareUsdtProjectIncome',
      project({ managerId: PM, paymentType: 'USDT' }),
      (svc: AdminIncomeService, receiverId: string) =>
        svc.declareUsdtProjectIncome(
          {
            projectId: PROJECT_ID,
            amount: 250,
            receiverId,
            idempotencyKey: KEY,
            receiptExternalUrl: EXPLORER_URL,
          },
          ADMIN,
        ),
    ],
  ] as const

  describe.each(routes)('%s', (_route, projectRow, call) => {
    it("credits the project's active manager personally", async () => {
      const h = make({ projectRow, users: [{ id: PM, role: 'MANAGER', archivedAt: null }] })
      await call(h.svc, PM)
      expect(h.inserted[0]).toMatchObject({ receiverId: PM, fundingSource: null })
    })

    it.each([
      ['another manager', { id: 'other-manager', role: 'MANAGER', archivedAt: null }],
      ['the archived project manager', { id: PM, role: 'MANAGER', archivedAt: new Date() }],
    ])('%s → FINANCE_INCOME_RECEIVER_NOT_ALLOWED, nothing written', async (_label, user) => {
      const h = make({ projectRow, users: [user] })
      await expect(call(h.svc, user.id)).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_INCOME_RECEIVER_NOT_ALLOWED' },
      })
      expect(h.transaction).not.toHaveBeenCalled()
    })

    it('a non-manager, non-admin receiver keeps FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN', async () => {
      const h = make({ projectRow, users: [{ id: 'x', role: 'SENIOR', archivedAt: null }] })
      await expect(call(h.svc, 'x')).rejects.toMatchObject({
        response: { code: 'FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN' },
      })
    })

    // #1622 Concurrency design: the binding check runs on the insert's own transaction.
    describe('locked re-check (#1622)', () => {
      const activePm = { id: PM, role: 'MANAGER', archivedAt: null }

      it('locks the people, the receiver again, then the project, FOR SHARE, before the share snapshot', async () => {
        const h = make({ projectRow, users: [activePm] })
        await call(h.svc, PM)
        expect(h.locks.map((l) => [l.table, l.fields, paramsOf(l.where), l.strength])).toEqual([
          ['users', ['role', 'archivedAt'], [ADMIN.id], 'share'],
          ['users', ['role', 'archivedAt'], [PM], 'share'],
          ['users', ['id', 'role', 'archivedAt', 'adminUntil'], [PM], 'share'],
          [
            'projects',
            ['managerId', 'status', 'paymentType', 'seniorId', 'dropId'],
            [PROJECT_ID],
            'share',
          ],
        ])
        const lockOrder = h.lockFor.mock.invocationCallOrder
        const snapshotOrder = vi.mocked(resolveManagerShareSnapshot).mock.invocationCallOrder
        expect(lockOrder[3]).toBeLessThan(snapshotOrder[snapshotOrder.length - 1]!)
      })

      it.each([
        [
          'project reassigned to another manager',
          { lockedProject: { managerId: 'other-manager' } },
        ],
        ['project manager unset', { lockedProject: { managerId: null } }],
        ['manager archived', { lockedUser: { ...activePm, archivedAt: new Date() } }],
      ])(
        'pre-check passes, %s under the lock → FINANCE_INCOME_RECEIVER_NOT_ALLOWED, nothing written',
        async (_label, locked) => {
          const h = make({ projectRow, users: [activePm], ...locked })
          await expect(call(h.svc, PM)).rejects.toMatchObject({
            status: 400,
            response: { code: 'FINANCE_INCOME_RECEIVER_NOT_ALLOWED' },
          })
          expect(h.transaction).toHaveBeenCalled()
          expect(h.inserted).toEqual([])
        },
      )

      // SR-L-1: the pre-transaction status guard read the project unlocked; the locked row
      // is re-checked with the same guard and codes, before the receiver rule.
      it.each([
        ['PROJECT_NOT_ACTIVE', 400, { managerId: PM, status: 'DRAFT' }],
        ['PROJECT_NOT_ACTIVE', 400, { managerId: PM, status: 'REJECTED' }],
        ['PROJECT_NOT_FOUND', 404, undefined],
      ])(
        'pre-check passes, project %s under the lock (%i) → refused, nothing written',
        async (code, status, lockedProject) => {
          vi.mocked(resolveManagerShareSnapshot).mockClear()
          const h = make({ projectRow, users: [activePm], lockedProject })
          await expect(call(h.svc, PM)).rejects.toMatchObject({ status, response: { code } })
          expect(h.transaction).toHaveBeenCalled()
          expect(h.inserted).toEqual([])
          expect(vi.mocked(resolveManagerShareSnapshot)).not.toHaveBeenCalled()
        },
      )

      it('the locked status guard runs for an ADMIN receiver too', async () => {
        const admin2 = { id: 'admin-2', role: 'ADMIN', archivedAt: null }
        const h = make({
          projectRow,
          users: [admin2],
          lockedProject: { managerId: null, status: 'DRAFT' },
        })
        await expect(call(h.svc, 'admin-2')).rejects.toMatchObject({
          status: 400,
          response: { code: 'PROJECT_NOT_ACTIVE' },
        })
        expect(h.inserted).toEqual([])
      })

      it.each([
        ['manager demoted', PM, activePm, { lockedUser: { ...activePm, role: 'SENIOR' } }],
        ['receiver row gone', PM, activePm, { lockedUser: undefined }],
        [
          'admin archived',
          'admin-2',
          { id: 'admin-2', role: 'ADMIN', archivedAt: null },
          { lockedUser: { id: 'admin-2', role: 'ADMIN', archivedAt: new Date() } },
        ],
      ])(
        'pre-check passes, %s under the lock → FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN, nothing written',
        async (_label, id, user, locked) => {
          const h = make({ projectRow, users: [user], ...locked })
          await expect(call(h.svc, id)).rejects.toMatchObject({
            status: 400,
            response: { code: 'FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN' },
          })
          expect(h.transaction).toHaveBeenCalled()
          expect(h.inserted).toEqual([])
        },
      )

      // CR-H-1: an ADMIN naming himself is NOT the owner / self path. The named path locks his
      // users row and the project row and re-runs the receiver rule under the lock.
      it('an ADMIN naming himself goes through the named path and its locks', async () => {
        const self = { id: ADMIN.id, role: 'ADMIN', archivedAt: null }
        const h = make({ projectRow, users: [self] })
        await call(h.svc, ADMIN.id)
        expect(h.usersFindFirst).toHaveBeenCalled()
        expect(h.locks.map((l) => [l.table, paramsOf(l.where)])).toEqual([
          ['users', [ADMIN.id]],
          ['users', [PM]],
          ['users', [ADMIN.id]],
          ['projects', [PROJECT_ID]],
        ])
        expect(h.inserted[0]).toMatchObject({ receiverId: ADMIN.id, fundingSource: null })
      })

      it('an active ADMIN receiver is booked under the same lock, whoever manages the project', async () => {
        const admin2 = { id: 'admin-2', role: 'ADMIN', archivedAt: null }
        const h = make({ projectRow, users: [admin2], lockedProject: { managerId: null } })
        await call(h.svc, 'admin-2')
        expect(h.locks.map((l) => [l.table, ...paramsOf(l.where)])).toEqual([
          ['users', 'admin-2'],
          ['users', ADMIN.id],
          ['users', PM],
          ['users', 'admin-2'],
          ['projects', PROJECT_ID],
        ])
        expect(h.inserted[0]).toMatchObject({ receiverId: 'admin-2', fundingSource: null })
      })
    })
  })

  // Company-account removal S2 (AC 1): the retired sentinel is no pool any more. Both controllers
  // parse the schema first (uuid only), so over HTTP it is a 400 before the service runs. Here the
  // mocked user lookup finds no row for it, so the service treats it as an unknown receiver and
  // writes nothing (real Postgres would refuse the non-uuid id at the query instead, 22P02).
  it('createAdminIncome: a stale COMPANY_ACCOUNT receiver (no user row) is refused and writes nothing', async () => {
    const h = make({ projectRow: project({ managerId: PM }) })
    await expect(
      h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'USDT',
          receiptExternalUrl: EXPLORER_URL,
          receiverId: COMPANY_ACCOUNT_RECEIVER,
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN' } })
    expect(h.inserted).toHaveLength(0)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('declareUsdtProjectIncome: a stale COMPANY_ACCOUNT receiver (no user row) is refused and writes nothing', async () => {
    const h = make({ projectRow: project({ managerId: PM, paymentType: 'USDT' }) })
    await expect(
      h.svc.declareUsdtProjectIncome(
        {
          projectId: PROJECT_ID,
          amount: 250,
          receiverId: COMPANY_ACCOUNT_RECEIVER,
          idempotencyKey: KEY,
          receiptExternalUrl: EXPLORER_URL,
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN' } })
    expect(h.inserted).toHaveLength(0)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  describe('createAdminIncome without a receiver (legacy default)', () => {
    const call = (h: Harness) =>
      h.svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'UAH',
          receiptExternalUrl: 'https://x.io/r',
        },
        ADMIN,
      )

    it('locks the people, then the project status, and runs no receiver rule', async () => {
      const h = make({ projectRow: project({ managerId: PM }) })
      await call(h)
      expect(h.inserted).toHaveLength(1)
      expect(h.locks.map((l) => [l.table, l.fields, paramsOf(l.where), l.strength])).toEqual([
        ['users', ['role', 'archivedAt'], [ADMIN.id], 'share'],
        ['users', ['role', 'archivedAt'], [PM], 'share'],
        ['projects', ['status', 'paymentType', 'seniorId', 'dropId'], [PROJECT_ID], 'share'],
      ])
    })

    it.each([
      ['PROJECT_NOT_ACTIVE', 400, { status: 'REJECTED' }],
      ['PROJECT_NOT_FOUND', 404, undefined],
    ])(
      'pre-check passes, %s under the lock (%i) → refused, nothing written',
      async (code, status, lockedProject) => {
        const h = make({ projectRow: project({ managerId: PM }), lockedProject })
        await expect(call(h)).rejects.toMatchObject({ status, response: { code } })
        expect(h.transaction).toHaveBeenCalledTimes(1)
        expect(h.inserted).toEqual([])
      },
    )
  })

  // The project rules of each route again, on the locked row, with and without a named receiver.
  describe('the project changes before the lock', () => {
    const NAMED = { id: 'admin-2', role: 'ADMIN', archivedAt: null, adminUntil: null }

    it.each([
      ['no receiver', undefined],
      ['a named receiver', NAMED.id],
    ])(
      'createAdminIncome with %s: the refusal made before the transaction',
      async (_, receiverId) => {
        const refusals = [
          [{ paymentType: 'USDT' }, 400, 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE'],
          [{ dropId: 'drop-2' }, 400, 'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN'],
          [{ seniorId: 'senior-2' }, 403, 'FINANCE_INCOME_OWN_PROJECTS_ONLY'],
        ] as const
        for (const [lockedProject, status, code] of refusals) {
          const h = make({ users: [NAMED], lockedProject })
          await expect(
            h.svc.createAdminIncome(
              {
                idempotencyKey: randomUUID(),
                projectId: PROJECT_ID,
                amount: 10,
                currency: 'UAH',
                receiverId,
                receiptExternalUrl: 'https://x.io/r',
              },
              ADMIN,
            ),
          ).rejects.toMatchObject({ status, response: { code } })
          expect(h.transaction).toHaveBeenCalledTimes(1)
          expect(h.inserted).toEqual([])
        }
      },
    )

    // Without a named receiver (a MANAGER receiving himself): admin-income.manager.unit.spec.
    it('declareUsdtProjectIncome with a named receiver: no longer a USDT project → refused', async () => {
      const h = make({
        projectRow: project({ managerId: PM, paymentType: 'USDT' }),
        users: [NAMED],
        lockedProject: { paymentType: 'FOP' },
      })
      await expect(
        h.svc.declareUsdtProjectIncome(
          {
            projectId: PROJECT_ID,
            amount: 250,
            receiverId: NAMED.id,
            idempotencyKey: KEY,
            receiptExternalUrl: EXPLORER_URL,
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH' },
      })
      expect(h.transaction).toHaveBeenCalledTimes(1)
      expect(h.inserted).toEqual([])
    })

    // The first submit of the key commits after the second looked it up, then the project changes.
    describe.each([
      ['createAdminIncome', 'FOP', 'USDT', 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE'],
      ['declareUsdtProjectIncome', 'USDT', 'FOP', 'FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH'],
    ] as const)('%s refused under the lock', (route, paymentType, changedTo, code) => {
      const submitRefusedUnderTheLock = (committedAfterRace?: Record<string, unknown>) => {
        const h = make({
          projectRow: project({ paymentType }),
          users: [NAMED],
          lockedProject: { paymentType: changedTo },
          committedAfterRace,
        })
        const answer = h.svc[route](
          {
            idempotencyKey: KEY,
            projectId: PROJECT_ID,
            amount: 250,
            currency: 'USDT',
            receiverId: NAMED.id,
            receiptExternalUrl: EXPLORER_URL,
          },
          ADMIN,
        )
        return { h, answer }
      }

      it('answers with the income the first submit of the key committed', async () => {
        const { h, answer } = submitRefusedUnderTheLock({
          id: 'winner-id',
          createdBy: ADMIN.id,
          projectId: PROJECT_ID,
          receiverId: NAMED.id,
          fundingSource: null,
          amount: '250.00000000',
          currency: 'USDT',
          notes: null,
          receiptDocumentId: null,
          receiptExternalUrl: EXPLORER_URL,
          deletedAt: null,
        })
        await expect(answer).resolves.toEqual({ id: 'winner-id' })
        const [args] = h.txFindFirst.mock.calls[1] as unknown as [{ where: unknown }]
        expect(paramsOf(args.where)).toEqual(['ADMIN_INCOME', KEY])
        expect(h.inserted).toEqual([])
      })

      it("another person's income under the key → 403, never its id", async () => {
        const { answer } = submitRefusedUnderTheLock({ id: 'winner-id', createdBy: 'admin-3' })
        await expect(answer).rejects.toBeInstanceOf(ForbiddenException)
      })

      it('keeps the refusal when the key has no income', async () => {
        const { h, answer } = submitRefusedUnderTheLock()
        await expect(answer).rejects.toMatchObject({ response: { code } })
        expect(h.txFindFirst).toHaveBeenCalledTimes(2)
      })
    })
  })

  it.each([
    ['createAdminIncome', 'FOP'],
    ['declareUsdtProjectIncome', 'USDT'],
  ] as const)(
    '%s: an ADMIN records an income on an archived project',
    async (route, paymentType) => {
      const archived = project({ paymentType, archivedAt: new Date() })
      const h = make({
        projectRow: archived,
        users: [{ id: ADMIN.id, role: 'ADMIN', archivedAt: null }],
      })
      await h.svc[route](
        {
          idempotencyKey: KEY,
          projectId: PROJECT_ID,
          amount: 10,
          currency: 'USDT',
          receiverId: ADMIN.id,
          receiptExternalUrl: EXPLORER_URL,
        },
        ADMIN,
      )
      expect(h.inserted).toHaveLength(1)
    },
  )

  it('declareUsdtProjectIncome locks every person the income references in one ascending order, then the project', async () => {
    const people = { managerId: 'c-manager', seniorId: 'd-senior', dropId: 'b-drop' }
    const h = make({
      projectRow: project({ ...people, paymentType: 'USDT' }),
      users: [{ id: 'e-admin', role: 'ADMIN', archivedAt: null }],
    })
    await h.svc.declareUsdtProjectIncome(
      {
        projectId: PROJECT_ID,
        amount: 250,
        receiverId: 'e-admin',
        idempotencyKey: KEY,
        receiptExternalUrl: EXPLORER_URL,
      },
      { ...ADMIN, impersonatorId: 'a-operator' },
    )
    expect(h.locks.map((l) => [l.table, ...paramsOf(l.where)])).toEqual([
      ['users', 'a-operator'],
      ['users', ADMIN.id],
      ['users', 'b-drop'],
      ['users', 'c-manager'],
      ['users', 'd-senior'],
      ['users', 'e-admin'],
      ['users', 'e-admin'],
      ['projects', PROJECT_ID],
    ])
  })
})
