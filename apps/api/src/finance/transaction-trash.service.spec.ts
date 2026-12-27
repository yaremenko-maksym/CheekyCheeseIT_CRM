/**
 * Collaborator-level pins for TransactionTrashService: the exact query shapes
 * and the concurrent-write (affected-row-count) branches that the facade specs
 * (transaction-soft-delete.spec.ts) run through a permissive mock and so cannot
 * observe.
 */
import { and, eq, ilike, inArray, isNotNull, isNull, ne } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import {
  documents,
  pendingObligations,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import { OnChainClaimService } from './onchain-claim.service'
import { TransactionTrashService } from './transaction-trash.service'

// QA-LOW-3: the registry helpers are doubled, so every branch of the claim on restore is
// asserted where the mutation gate can see it. The real unique index is covered by
// payout-confirmation-txhash.integration.spec.ts.
const { consumeTxHashMock, findConsumedMock } = vi.hoisted(() => ({
  consumeTxHashMock: vi.fn(),
  findConsumedMock: vi.fn(),
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
  findConsumedTxHash: findConsumedMock,
}))

beforeEach(() => {
  consumeTxHashMock.mockReset()
  consumeTxHashMock.mockResolvedValue({ claimed: true, reclaimedAfterRelease: false })
  findConsumedMock.mockReset()
  findConsumedMock.mockResolvedValue(null)
})

const TX_ID = '11111111-1111-4111-8111-111111111111'
const ADMIN = { id: 'admin-1', role: 'ADMIN' } as unknown as SessionUser

function makeDb(opts: {
  txRow?: Record<string, unknown> | undefined
  updatedRows?: Array<Record<string, unknown>>
}) {
  const returning = vi
    .fn()
    .mockResolvedValue(opts.updatedRows ?? [{ type: 'EXPENSE', amount: '777', currency: 'USD' }])
  const where = vi.fn().mockReturnValue({ returning })
  const set = vi.fn().mockReturnValue({ where })
  const update = vi.fn().mockReturnValue({ set })
  const values = vi.fn().mockResolvedValue([])
  const insert = vi.fn().mockReturnValue({ values })
  const obligationFindFirst = vi.fn().mockResolvedValue(null)
  const txFindFirst = vi.fn().mockResolvedValue(opts.txRow)
  // The restore's read of a second salary that names the same transfer.
  const twinFindFirst = vi.fn().mockResolvedValue(undefined)
  // The restore's locked read of the row it undoes.
  const rowLock = vi.fn(async () => [{ deletionReason: 'the reason under the lock' }])
  const lockedWhere = vi.fn(() => ({ for: rowLock }))
  const select = vi.fn(() => ({ from: () => ({ where: lockedWhere }) }))
  const dbtx = {
    select,
    update,
    insert,
    query: {
      pendingObligations: { findFirst: obligationFindFirst },
      transactions: { findFirst: twinFindFirst },
    },
  }
  const transaction = vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(dbtx))
  const db = {
    db: { query: { transactions: { findFirst: txFindFirst } }, transaction },
  } as unknown as DatabaseService
  return {
    db,
    dbtx,
    transaction,
    txFindFirst,
    obligationFindFirst,
    twinFindFirst,
    update,
    where,
    returning,
    values,
    select,
    lockedWhere,
    rowLock,
  }
}

const LIVE_ROW = { id: TX_ID, type: 'ADMIN_INCOME', amount: '10', currency: 'USD', deletedAt: null }
const DELETED_ROW = { ...LIVE_ROW, deletedAt: new Date(), deletionReason: 'oops' }

describe('TransactionTrashService.adminDeleteTransaction', () => {
  it('looks the row up by id, checks obligations by source id, and guards the update', async () => {
    const m = makeDb({ txRow: LIVE_ROW })
    await new TransactionTrashService(m.db).adminDeleteTransaction(TX_ID, 'reason', ADMIN)

    expect(m.txFindFirst).toHaveBeenCalledWith({ where: eq(transactions.id, TX_ID) })
    expect(m.obligationFindFirst).toHaveBeenCalledWith({
      where: eq(pendingObligations.sourceTransactionId, TX_ID),
    })
    expect(m.where).toHaveBeenCalledWith(
      and(
        eq(transactions.id, TX_ID),
        isNull(transactions.deletedAt),
        isNull(transactions.payoutRequestId),
      ),
    )
    expect(m.returning).toHaveBeenCalledWith({
      type: transactions.type,
      amount: transactions.amount,
      currency: transactions.currency,
    })
  })

  it.each([
    [
      'a concurrent delete took the row',
      [{ deletedAt: new Date() }],
      'FINANCE_TRANSACTION_ALREADY_DELETED',
    ],
    ['the row is gone', [], 'FINANCE_TRANSACTION_ALREADY_DELETED'],
    [
      'a payout request took the income',
      [{ deletedAt: null }],
      'FINANCE_DELETE_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
    ],
  ])('0 rows updated, %s: 400, no journal', async (_label, rows, code) => {
    const m = makeDb({ txRow: LIVE_ROW, updatedRows: [] })
    const where = vi.fn(async () => rows)
    const select = vi.fn(() => ({ from: () => ({ where }) }))
    Object.assign(m.dbtx, { select })
    await expect(
      new TransactionTrashService(m.db).adminDeleteTransaction(TX_ID, 'reason', ADMIN),
    ).rejects.toMatchObject({ status: 400, response: { code } })
    expect(select).toHaveBeenCalledWith({ deletedAt: transactions.deletedAt })
    expect(where).toHaveBeenCalledWith(eq(transactions.id, TX_ID))
    expect(m.values).not.toHaveBeenCalled()
  })
})

describe('TransactionTrashService.restoreTransactionRow', () => {
  it('looks the row up by id and guards the update on deleted_at IS NOT NULL', async () => {
    const m = makeDb({ txRow: DELETED_ROW })
    await new TransactionTrashService(m.db).restoreTransactionRow(TX_ID, 'reason', ADMIN)

    expect(m.txFindFirst).toHaveBeenCalledWith({ where: eq(transactions.id, TX_ID) })
    expect(m.where).toHaveBeenCalledWith(
      and(eq(transactions.id, TX_ID), isNotNull(transactions.deletedAt)),
    )
    expect(m.returning).toHaveBeenCalledWith({
      type: transactions.type,
      status: transactions.status,
      txHash: transactions.txHash,
      receiptExternalUrl: transactions.receiptExternalUrl,
      receiptDocumentId: transactions.receiptDocumentId,
      invoiceDocumentId: transactions.invoiceDocumentId,
    })
  })

  it('locks the row before the update and journals the deletion reason read under that lock', async () => {
    const m = makeDb({ txRow: DELETED_ROW })
    await new TransactionTrashService(m.db).restoreTransactionRow(TX_ID, 'reason', ADMIN)

    expect(m.select).toHaveBeenCalledExactlyOnceWith({
      deletionReason: transactions.deletionReason,
    })
    expect(m.lockedWhere).toHaveBeenCalledExactlyOnceWith(eq(transactions.id, TX_ID))
    expect(m.rowLock).toHaveBeenCalledExactlyOnceWith('no key update')
    expect(m.rowLock).toHaveBeenCalledBefore(m.update)
    expect(m.values).toHaveBeenCalledExactlyOnceWith({
      actorId: 'admin-1',
      targetId: TX_ID,
      action: 'RESTORE',
      metadata: { reason: 'reason', previousDeletionReason: 'the reason under the lock' },
    })
  })

  const archived = { deletedAt: new Date() }
  const live = { deletedAt: null }
  const REFUSED = { outcome: 'FINANCE_RESTORE_DOCUMENT_ARCHIVED 409', entries: 0 }
  const RESTORED = { outcome: 'restored', entries: 1 }
  it.each([
    ['its receipt is archived', { receiptDocumentId: 'r1' }, [archived], REFUSED],
    ['its invoice is archived', { invoiceDocumentId: 'i1' }, [archived], REFUSED],
    [
      'only one of the two is archived',
      { receiptDocumentId: 'r1', invoiceDocumentId: 'i1' },
      [live, archived],
      REFUSED,
    ],
    ['its receipt is live', { receiptDocumentId: 'r1', invoiceDocumentId: null }, [live], RESTORED],
  ])('%s: restored only with live documents, else 409 and no journal entry', async (...args) => {
    const [, links, linked, expected] = args
    const m = makeDb({ txRow: DELETED_ROW, updatedRows: [{ id: TX_ID, ...links }] })
    const lock = vi.fn(async () => linked)
    const where = vi.fn(() => ({ for: lock }))
    const from = vi.fn(() => ({ where }))
    const select = vi.fn(() => ({ from }))
    Object.assign(m.dbtx, { select })

    const outcome = await new TransactionTrashService(m.db)
      .restoreTransactionRow(TX_ID, 'reason', ADMIN)
      .then(
        () => 'restored',
        (e: { response: { code: string; statusCode: number } }) =>
          `${e.response.code} ${e.response.statusCode}`,
      )

    expect({ outcome, entries: m.values.mock.calls.length }).toEqual(expected)
    expect(select).toHaveBeenCalledWith({ deletedAt: documents.deletedAt })
    expect(from).toHaveBeenCalledWith(documents)
    expect(where).toHaveBeenCalledWith(
      inArray(
        documents.id,
        Object.values(links).filter((id) => id !== null),
      ),
    )
    expect(lock).toHaveBeenCalledWith('share')
  })

  it('rejects when a concurrent restore already took the row (0 rows updated)', async () => {
    const m = makeDb({ txRow: DELETED_ROW, updatedRows: [] })
    await expect(
      new TransactionTrashService(m.db).restoreTransactionRow(TX_ID, 'reason', ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_DELETED' } })
  })
})

describe('TransactionTrashService.restoreTransactionRow — on-chain claim (QA-LOW-3)', () => {
  const HASH = `0x${'ab'.repeat(32)}`
  const IMPERSONATED = { ...ADMIN, impersonatorId: 'real-admin' } as SessionUser
  /** The row the restore UPDATE returns decides, not the unlocked pre-read. */
  const harness = (over: Record<string, unknown> = {}) =>
    makeDb({
      txRow: DELETED_ROW,
      updatedRows: [
        { type: 'ADMIN_INCOME', status: 'PAID', txHash: HASH, receiptExternalUrl: null, ...over },
      ],
    })
  const restore = (m: ReturnType<typeof makeDb>, actor = ADMIN, id = TX_ID) =>
    new TransactionTrashService(m.db).restoreTransactionRow(id, 'reason', actor)

  it('the claim the row still holds is its own when the request id is upper case', async () => {
    findConsumedMock.mockResolvedValue({ purpose: 'ADMIN_INCOME', referenceId: 'row-a' })
    const m = makeDb({
      txRow: { ...DELETED_ROW, id: 'row-a' },
      updatedRows: [{ type: 'ADMIN_INCOME', status: 'PAID', txHash: HASH }],
    })
    await expect(restore(m, ADMIN, 'ROW-A')).resolves.toBeUndefined()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })
  const journalled = (m: ReturnType<typeof makeDb>) =>
    m.values.mock.calls.map(([row]) => (row as { action: string }).action)

  it('claims a free hash for the restored income, on the restore transaction', async () => {
    const m = harness()
    await restore(m, IMPERSONATED)

    expect(findConsumedMock).toHaveBeenCalledExactlyOnceWith(m.dbtx, HASH)
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(m.dbtx, {
      txHash: HASH,
      purpose: 'ADMIN_INCOME',
      referenceId: TX_ID,
      consumedByUserId: 'admin-1',
    })
    // A first-time claim journals nothing of its own.
    expect(journalled(m)).toEqual(['RESTORE'])
  })

  it('claims the hash of a restored salary under its own purpose (#1697)', async () => {
    const m = harness({ type: 'SALARY' })
    await restore(m)
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(m.dbtx, {
      txHash: HASH,
      purpose: 'SALARY',
      referenceId: TX_ID,
      consumedByUserId: 'admin-1',
    })
  })

  // SR-L-1 (#1688): the two legacy shapes that used to come back live without a claim.
  const LINK = `https://etherscan.io/tx/${HASH.toUpperCase().replace('0X', '0x')}`
  it.each([
    ['an income', 'ADMIN_INCOME', { txHash: null, receiptExternalUrl: LINK }],
    ['a deposit', 'COMPANY_DEPOSIT', { txHash: null, receiptExternalUrl: LINK }],
    ['a deposit with a recorded hash', 'COMPANY_DEPOSIT', {}],
    // The recorded hash wins over a link that names another transfer.
    [
      'an income whose link differs',
      'ADMIN_INCOME',
      { receiptExternalUrl: `0x${'cd'.repeat(32)}` },
    ],
  ])('claims the transfer of %s', async (_case, type, over) => {
    await restore(harness({ type, ...over }))
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      txHash: HASH,
      purpose: type,
      referenceId: TX_ID,
      consumedByUserId: 'admin-1',
    })
  })

  const LINK_SALARY = { type: 'SALARY', txHash: null, receiptExternalUrl: LINK }
  it('claims the transfer of a link-only salary that no other salary names', async () => {
    const m = harness(LINK_SALARY)
    await restore(m)
    expect(m.twinFindFirst).toHaveBeenCalledExactlyOnceWith({
      columns: { id: true },
      where: and(
        ne(transactions.id, TX_ID),
        eq(transactions.type, 'SALARY'),
        ilike(transactions.receiptExternalUrl, `%${HASH}%`),
      ),
    })
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(m.dbtx, {
      txHash: HASH,
      purpose: 'SALARY',
      referenceId: TX_ID,
      consumedByUserId: 'admin-1',
    })
  })

  it('looks for a second salary only when the hash is only in the link', async () => {
    const m = harness({ type: 'SALARY' })
    await restore(m)
    const income = harness({ txHash: null, receiptExternalUrl: LINK })
    await restore(income)
    expect(m.twinFindFirst).not.toHaveBeenCalled()
    expect(income.twinFindFirst).not.toHaveBeenCalled()
  })

  it('checks the transfer of a link-only salary that shares it and claims nothing', async () => {
    const m = harness(LINK_SALARY)
    m.twinFindFirst.mockResolvedValue({ id: 'the-other-salary' })
    await restore(m)
    expect(findConsumedMock).toHaveBeenCalledExactlyOnceWith(m.dbtx, HASH)
    expect(consumeTxHashMock).not.toHaveBeenCalled()
    expect(journalled(m)).toEqual(['RESTORE'])
  })

  it.each([
    ['an income whose hash is only in the link', { txHash: null, receiptExternalUrl: LINK }],
    ['a deposit', { type: 'COMPANY_DEPOSIT' }],
    ['a salary whose hash is only in the link', LINK_SALARY],
  ])('refuses %s when another record holds the transfer', async (_case, over) => {
    findConsumedMock.mockResolvedValueOnce({ purpose: 'PAYOUT', referenceId: 'request-9' })
    const m = harness(over)
    await expect(restore(m)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED' },
    })
    expect(m.values).not.toHaveBeenCalled()
  })

  describe('a claim that follows an ADMIN release', () => {
    const RECORD = {
      path: 'restoreTransactionRow',
      txHash: HASH,
      referenceId: TX_ID,
      actorId: 'real-admin',
    }
    let log: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      log = vi.spyOn(OnChainClaimService.prototype, 'logReclaimAfterRelease').mockReturnValue()
      consumeTxHashMock.mockResolvedValue({ claimed: true, reclaimedAfterRelease: true })
    })
    afterEach(() => {
      log.mockRestore()
    })

    it('is journalled inside the transaction with the real operator and logged once after it', async () => {
      const m = harness()
      let committed = false
      m.transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => {
        const out = await fn(m.dbtx)
        committed = true
        return out
      })
      log.mockImplementation(() => expect(committed).toBe(true))
      await restore(m, IMPERSONATED)

      expect(m.values).toHaveBeenCalledWith({
        actorId: 'real-admin',
        targetId: TX_ID,
        action: 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE',
        metadata: { path: RECORD.path, txHash: HASH, referenceId: TX_ID },
      })
      expect(log).toHaveBeenCalledExactlyOnceWith(RECORD)
    })

    it('is not logged when the restore rolls back', async () => {
      const m = harness()
      const failed = new Error('commit failed')
      m.transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => {
        await fn(m.dbtx)
        throw failed
      })
      await expect(restore(m, IMPERSONATED)).rejects.toBe(failed)
      expect(log).not.toHaveBeenCalled()
    })
  })

  it('leaves the claim alone when it already belongs to this row', async () => {
    findConsumedMock.mockResolvedValueOnce({ purpose: 'ADMIN_INCOME', referenceId: TX_ID })
    const m = harness()
    await expect(restore(m)).resolves.toBeUndefined()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
    expect(journalled(m)).toEqual(['RESTORE'])
  })

  it('refuses with 400 when another record spent the transfer: no claim, no journal', async () => {
    findConsumedMock.mockResolvedValueOnce({ purpose: 'PAYOUT', referenceId: 'request-9' })
    const m = harness()
    await expect(restore(m)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED' },
    })
    expect(consumeTxHashMock).not.toHaveBeenCalled()
    expect(m.values).not.toHaveBeenCalled()
  })

  it('answers the same 400 when the claim loses the race on the unique index', async () => {
    consumeTxHashMock.mockRejectedValueOnce(
      Object.assign(new Error('Failed query'), {
        cause: { code: '23505', constraint: 'uq_consumed_tx_hashes_active_tx_hash' },
      }),
    )
    await expect(restore(harness())).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED' },
    })
  })

  it('rethrows any other database error unchanged', async () => {
    const other = Object.assign(new Error('dup'), { code: '23505', constraint: 'uq_something' })
    consumeTxHashMock.mockRejectedValueOnce(other)
    await expect(restore(harness())).rejects.toBe(other)
  })

  it.each([
    ['another row type', { type: 'EXPENSE' }],
    ['an income without a hash', { txHash: null }],
    ['an income with a synthetic marker', { txHash: '0xMANUAL-1' }],
    ['an income with a malformed stored hash', { txHash: `0x${'a'.repeat(63)}` }],
    ['a salary without a hash', { type: 'SALARY', txHash: null }],
    ['a salary not paid yet', { type: 'SALARY', status: 'PENDING' }],
    ['a deposit not credited yet', { type: 'COMPANY_DEPOSIT', status: 'PENDING' }],
    ['a senior income', { type: 'SENIOR_INCOME', txHash: null, receiptExternalUrl: LINK }],
  ])('%s is restored without touching the registry', async (_case, over) => {
    const m = harness(over)
    await expect(restore(m)).resolves.toBeUndefined()
    expect(findConsumedMock).not.toHaveBeenCalled()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
    expect(journalled(m)).toEqual(['RESTORE'])
  })
})

describe('TransactionTrashService.getTransactionAuditLog', () => {
  it('fetches only deletedAt for the visibility check, by id', async () => {
    const m = makeDb({ txRow: { deletedAt: null } })
    const select = vi.fn().mockReturnValue({
      from: () => ({
        leftJoin: () => ({ where: () => ({ orderBy: () => Promise.resolve([]) }) }),
      }),
    })
    ;(m.db.db as unknown as { select: unknown }).select = select

    await expect(
      new TransactionTrashService(m.db).getTransactionAuditLog(TX_ID, ADMIN),
    ).resolves.toEqual([])
    expect(m.txFindFirst).toHaveBeenCalledWith({
      where: eq(transactions.id, TX_ID),
      columns: { deletedAt: true },
    })
    expect(select).toHaveBeenCalledWith({
      id: transactionAuditLog.id,
      action: transactionAuditLog.action,
      actorId: transactionAuditLog.actorId,
      actorName: users.displayName,
      metadata: transactionAuditLog.metadata,
      createdAt: transactionAuditLog.createdAt,
    })
  })

  it('404s when the transaction does not exist', async () => {
    const m = makeDb({ txRow: undefined })
    await expect(
      new TransactionTrashService(m.db).getTransactionAuditLog(TX_ID, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' } })
  })
})
