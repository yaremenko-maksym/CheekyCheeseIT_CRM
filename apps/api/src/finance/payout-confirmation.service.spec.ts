/**
 * PayoutConfirmationService — unit net for validate / reject of income rows and the
 * manual payout confirmation (moved verbatim out of TransactionsService).
 *
 * The collaborator is built directly over a recording Drizzle double: every
 * `update(...).set(...).where(...).returning(...)` and `insert(...).values(...)` the
 * service issues is captured so the tests assert the WRITTEN payloads, the compiled
 * WHERE predicates (via `PgDialect`, the real Drizzle SQL — never a hand-typed
 * restatement) and the target tables, not just that "something resolved".
 */
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { payoutRequests, transactionAuditLog, transactions } from '../database/schema'
import type { DatabaseService } from '../database/database.service'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { OnChainClaimService } from './onchain-claim.service'
import { compiled, makeHarness, payoutRow, user } from '../test/payout-confirmation-harness'

// OD-HASH (F2 / SR-M-1): the registry helpers are doubled so the claim, its pre-check and
// the reclaim journal are asserted here, where the mutation gate can see them.
const { consumeTxHashMock, findConsumedMock } = vi.hoisted(() => ({
  consumeTxHashMock: vi.fn(),
  findConsumedMock: vi.fn(),
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
  findConsumedTxHash: findConsumedMock,
}))

const NOW = new Date('2026-10-12T10:00:00.000Z')
const NOW_ISO = NOW.toISOString()

const ADMIN = user('ADMIN', 'admin-actor')
const SENIOR = user('SENIOR', 'senior-1')
const HR = user('HR', 'hr-1')
const JUNIOR = user('JUNIOR', 'junior-1')
const DROP = user('DROP', 'drop-1')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  consumeTxHashMock.mockReset()
  consumeTxHashMock.mockResolvedValue({ claimed: true, reclaimedAfterRelease: false })
  findConsumedMock.mockReset()
  findConsumedMock.mockResolvedValue(null)
})
afterEach(() => {
  vi.useRealTimers()
})

// ── validateTransaction ────────────────────────────────────────────────────

const INCOME = {
  id: 'inc-1',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '1000',
  currency: 'USD',
  deletedAt: null,
}

describe('validateTransaction — guards', () => {
  it.each([SENIOR, HR, JUNIOR, DROP])(
    'refuses %# non-finance role with 403 before touching the db',
    async (u) => {
      const h = makeHarness({ txRows: [INCOME] })
      await expect(h.svc.validateTransaction('inc-1', 'validate', null, u)).rejects.toMatchObject({
        status: 403,
      })
      expect(h.txFindFirst).not.toHaveBeenCalled()
    },
  )

  it.each([ADMIN])('lets %# through the role gate', async (u) => {
    const h = makeHarness({ txRows: [INCOME] })
    await expect(h.svc.validateTransaction('inc-1', 'validate', null, u)).resolves.toBeUndefined()
  })

  it('looks the row up by id', async () => {
    const h = makeHarness({ txRows: [INCOME] })
    await h.svc.validateTransaction('inc-1', 'validate', null, ADMIN)
    const arg = h.txFindFirst.mock.calls[0] as unknown as [{ where: unknown }]
    expect(compiled(arg[0].where).params).toEqual(['inc-1'])
  })

  it('404 when the row does not exist', async () => {
    const h = makeHarness({ txRows: [undefined] })
    await expect(
      h.svc.validateTransaction('missing', 'validate', null, ADMIN),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' },
    })
  })

  it('refuses a soft-deleted row (assertTransactionWritable) before any write', async () => {
    const h = makeHarness({ txRows: [{ ...INCOME, deletedAt: new Date('2026-01-01') }] })
    await expect(h.svc.validateTransaction('inc-1', 'validate', null, ADMIN)).rejects.toBeDefined()
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it.each(['PAYOUT', 'EXPENSE'])('400 FINANCE_VALIDATE_WRONG_TYPE for a %s row', async (type) => {
    const h = makeHarness({ txRows: [{ ...INCOME, type }] })
    await expect(h.svc.validateTransaction('inc-1', 'validate', null, ADMIN)).rejects.toMatchObject(
      {
        status: 400,
        response: { code: 'FINANCE_VALIDATE_WRONG_TYPE' },
      },
    )
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('accepts DROP_INCOME as well as SENIOR_INCOME', async () => {
    const h = makeHarness({ txRows: [{ ...INCOME, type: 'DROP_INCOME' }] })
    await expect(
      h.svc.validateTransaction('inc-1', 'validate', null, ADMIN),
    ).resolves.toBeUndefined()
  })

  it.each(['VALIDATED', 'REJECTED', 'PAID'])(
    '400 FINANCE_TRANSACTION_NOT_PENDING when the row is %s',
    async (status) => {
      const h = makeHarness({ txRows: [{ ...INCOME, status }] })
      await expect(
        h.svc.validateTransaction('inc-1', 'validate', null, ADMIN),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
      })
      expect(h.transaction).not.toHaveBeenCalled()
    },
  )
})

describe('validateTransaction — validate', () => {
  it('flips to VALIDATED, journals VALIDATE and notifies after commit', async () => {
    const h = makeHarness({ txRows: [INCOME] })
    await h.svc.validateTransaction('inc-1', 'validate', null, ADMIN)

    expect(h.updates).toHaveLength(1)
    const [upd] = h.updates
    expect(upd?.table).toBe(transactions)
    expect(upd?.set).toEqual({
      status: 'VALIDATED',
      validatedBy: 'admin-actor',
      validatedAt: NOW,
      updatedAt: NOW,
    })
    const q = compiled(upd?.where)
    expect(q.params).toEqual(['inc-1', 'PENDING'])
    expect(q.sql).toContain('is null')
    expect(upd?.returning).toEqual({
      type: transactions.type,
      amount: transactions.amount,
      currency: transactions.currency,
      receiptExternalUrl: transactions.receiptExternalUrl,
    })
    // No on-chain link: the claim registry is not read.
    expect(findConsumedMock).not.toHaveBeenCalled()

    expect(h.inserts).toHaveLength(1)
    expect(h.inserts[0]?.table).toBe(transactionAuditLog)
    expect(h.inserts[0]?.values).toEqual({
      actorId: 'admin-actor',
      targetId: 'inc-1',
      action: 'VALIDATE',
      metadata: { type: 'SENIOR_INCOME', amount: '1000', currency: 'USD' },
    })
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('inc-1', 'VALIDATED', null, ADMIN, NOW)
  })

  it('stamps the REAL operator (impersonator) on validatedBy and the journal', async () => {
    const h = makeHarness({ txRows: [INCOME] })
    const session = { ...ADMIN, impersonatorId: 'real-admin' } as SessionUser
    await h.svc.validateTransaction('inc-1', 'validate', null, session)
    expect(h.updates[0]?.set).toMatchObject({ validatedBy: 'real-admin' })
    expect(h.inserts[0]?.values).toMatchObject({ actorId: 'real-admin' })
  })
})

describe.each(['validate', 'reject'] as const)(
  'validateTransaction — %s of a row that changed after it was read',
  (action) => {
    it.each([
      ['deleted', { deletedAt: NOW }, 'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST'],
      ['gone', null, 'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST'],
      ['validated', { status: 'VALIDATED' }, 'FINANCE_TRANSACTION_NOT_PENDING'],
      ['rejected', { status: 'REJECTED' }, 'FINANCE_TRANSACTION_NOT_PENDING'],
    ])('%s: 400, no journal, no notification', async (_, committedMeanwhile, code) => {
      const h = makeHarness({ txRows: [INCOME], updateReturns: [[]], committedMeanwhile })
      await expect(
        h.svc.validateTransaction('inc-1', action, 'blurry', ADMIN),
      ).rejects.toMatchObject({ status: 400, response: { code } })
      expect(h.inserts).toHaveLength(0)
      expect(h.notify).not.toHaveBeenCalled()
    })

    it('journals the amount the UPDATE found, not the one read before', async () => {
      const h = makeHarness({ txRows: [INCOME], committedMeanwhile: { amount: '200' } })
      await h.svc.validateTransaction('inc-1', action, 'blurry', ADMIN)
      expect(h.inserts[0]?.values).toMatchObject({ metadata: { amount: '200' } })
    })
  },
)

describe('validateTransaction — the transfer the receipt link names (#1721)', () => {
  const TRANSFER = `0x${'cd'.repeat(32)}`
  const link = `https://etherscan.io/tx/${TRANSFER}`
  /** The row the UPDATE returns decides, not the unlocked pre-read. */
  const harness = () =>
    makeHarness({ txRows: [INCOME], updateReturns: [[{ receiptExternalUrl: link }]] })

  it('refuses while another record holds it: no journal, no notification', async () => {
    findConsumedMock.mockResolvedValue({ purpose: 'SALARY', referenceId: 'sal-1' })
    const refusal = new Error('refused')
    const refuse = vi
      .spyOn(OnChainClaimService.prototype, 'consumedRefusal')
      .mockResolvedValue(refusal as never)
    onTestFinished(() => refuse.mockRestore())
    const h = harness()
    await expect(h.svc.validateTransaction('inc-1', 'validate', null, ADMIN)).rejects.toBe(refusal)
    // On the open transaction: a second pooled connection must not be needed.
    const dbtx = findConsumedMock.mock.calls[0]?.[0]
    expect(dbtx).toHaveProperty('update')
    expect(refuse).toHaveBeenCalledExactlyOnceWith(TRANSFER, ADMIN, dbtx)
    expect(h.inserts).toHaveLength(0)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('validates when nothing holds it, and claims nothing', async () => {
    const h = harness()
    await h.svc.validateTransaction('inc-1', 'validate', null, ADMIN)
    expect(findConsumedMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), TRANSFER)
    expect(consumeTxHashMock).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('validates when another income holds it (owner decision 2026-12-27)', async () => {
    findConsumedMock.mockResolvedValue({ purpose: 'ADMIN_INCOME', referenceId: 'inc-2' })
    const h = harness()
    await expect(
      h.svc.validateTransaction('inc-1', 'validate', null, ADMIN),
    ).resolves.toBeUndefined()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('a reject never asks: a held transfer is a reason to reject', async () => {
    findConsumedMock.mockResolvedValue({ purpose: 'SALARY', referenceId: 'sal-1' })
    await harness().svc.validateTransaction('inc-1', 'reject', 'spent', ADMIN)
    expect(findConsumedMock).not.toHaveBeenCalled()
  })
})

describe('validateTransaction — reject', () => {
  it.each([null, undefined, ''])(
    '400 FINANCE_REJECTION_REASON_REQUIRED for reason %j',
    async (r) => {
      const h = makeHarness({ txRows: [INCOME] })
      await expect(h.svc.validateTransaction('inc-1', 'reject', r, ADMIN)).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_REJECTION_REASON_REQUIRED' },
      })
      expect(h.transaction).not.toHaveBeenCalled()
    },
  )

  it('flips to REJECTED with the reason, journals REJECT and notifies with the reason', async () => {
    const h = makeHarness({ txRows: [INCOME] })
    await h.svc.validateTransaction('inc-1', 'reject', 'blurry receipt', ADMIN)

    expect(h.updates).toHaveLength(1)
    const [upd] = h.updates
    expect(upd?.table).toBe(transactions)
    expect(upd?.set).toEqual({
      status: 'REJECTED',
      validatedBy: ADMIN.id,
      validatedAt: NOW,
      rejectionReason: 'blurry receipt',
      updatedAt: NOW,
    })
    const q = compiled(upd?.where)
    expect(q.params).toEqual(['inc-1', 'PENDING'])
    expect(q.sql).toContain('is null')
    expect(upd?.returning).toEqual({
      type: transactions.type,
      amount: transactions.amount,
      currency: transactions.currency,
    })

    expect(h.inserts).toHaveLength(1)
    expect(h.inserts[0]?.table).toBe(transactionAuditLog)
    expect(h.inserts[0]?.values).toEqual({
      actorId: ADMIN.id,
      targetId: 'inc-1',
      action: 'REJECT',
      metadata: {
        type: 'SENIOR_INCOME',
        amount: '1000',
        currency: 'USD',
        rejectionReason: 'blurry receipt',
      },
    })
    expect(h.notify).toHaveBeenCalledWith('inc-1', 'REJECTED', 'blurry receipt', ADMIN, NOW)
  })

  it('stamps the REAL operator (impersonator) on a reject', async () => {
    const h = makeHarness({ txRows: [INCOME] })
    const session = { ...ADMIN, impersonatorId: 'real-admin' } as SessionUser
    await h.svc.validateTransaction('inc-1', 'reject', 'no', session)
    expect(h.updates[0]?.set).toMatchObject({ validatedBy: 'real-admin' })
    expect(h.inserts[0]?.values).toMatchObject({ actorId: 'real-admin' })
  })
})

// ── confirmPayout ──────────────────────────────────────────────────────────

const HASH = `0x${'ab'.repeat(32)}`
const RECIPIENT = { id: 'recipient-admin', role: 'ADMIN', archivedAt: null }

const readBack = vi.fn(async (id: string) => `dto:${id}`)

function confirmHarness(
  over: { payout?: Record<string, unknown>; user?: unknown; lockedRecipient?: object | null } = {},
) {
  return makeHarness({
    lockedRecipient: over.lockedRecipient,
    txRows: [payoutRow(over.payout), { id: 'credit-1' }],
    user: 'user' in over ? over.user : RECIPIENT,
  })
}

describe('confirmPayout — guards', () => {
  it.each([SENIOR, HR])('403 for %# non-finance role before touching the db', async (u) => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', u, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ status: 403 })
    expect(h.txFindFirst).not.toHaveBeenCalled()
  })

  it.each([ADMIN])('lets %# through the role gate', async (u) => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', u, { txHash: HASH }, readBack),
    ).resolves.toBeDefined()
  })

  it('defaults to CRYPTO: no options → 400 FINANCE_CRYPTO_TX_HASH_TOO_SHORT', async () => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, undefined, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_CRYPTO_TX_HASH_TOO_SHORT' },
    })
    expect(h.txFindFirst).not.toHaveBeenCalled()
  })

  it('CRYPTO with a 9-character hash is too short', async () => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: '123456789' }, readBack),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_CRYPTO_TX_HASH_TOO_SHORT' } })
  })

  // OD-HASH: a long-enough string that is not an on-chain transfer hash is refused before
  // any read — the CRYPTO confirmation must name a real transfer to claim.
  it.each(['1234567890', '0xabcdef1234567890', `0x${'g'.repeat(64)}`])(
    'CRYPTO with a non-hash %s → 400 FINANCE_ETHEREUM_TX_HASH_INVALID before the db',
    async (txHash) => {
      const h = confirmHarness()
      await expect(
        h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash }, readBack),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_ETHEREUM_TX_HASH_INVALID' },
      })
      expect(h.txFindFirst).not.toHaveBeenCalled()
      expect(consumeTxHashMock).not.toHaveBeenCalled()
    },
  )

  it.each([
    [
      'a link with two transfers',
      `https://etherscan.io/?x=0x${'b'.repeat(64)}#/tx/0x${'a'.repeat(64)}`,
      'FINANCE_TX_LINK_TWO_TRANSFERS',
    ],
    [
      'a Tron link with 0x',
      `https://tronscan.org/#/transaction/0x${'a'.repeat(64)}`,
      'FINANCE_ETHEREUM_TX_HASH_INVALID',
    ],
  ])('CRYPTO with %s → 400 %s before the db', async (_case, txHash, code) => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash }, readBack),
    ).rejects.toMatchObject({ status: 400, response: { code } })
    expect(h.txFindFirst).not.toHaveBeenCalled()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a whitespace-only hash is trimmed away and rejected', async () => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout(
        'payout-1',
        'recipient-admin',
        ADMIN,
        { txHash: '              ' },
        readBack,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_CRYPTO_TX_HASH_TOO_SHORT' } })
  })

  it('records and claims the NORMALISED hash (trimmed, lower-cased, explorer link unwrapped)', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { txHash: `  https://etherscan.io/tx/${HASH.toUpperCase().replace('0X', '0x')}  ` },
      readBack,
    )
    expect(h.updates[0]?.set).toMatchObject({ txHash: HASH })
    expect(h.updates[1]?.set).toMatchObject({ txHash: HASH })
    expect(h.inserts[0]?.values).toMatchObject({ txHash: HASH })
    expect(consumeTxHashMock).toHaveBeenCalledWith(expect.anything(), {
      txHash: HASH,
      purpose: 'PAYOUT',
      referenceId: 'req-1',
      consumedByUserId: 'admin-actor',
    })
  })

  it('looks the PAYOUT up by id', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    const arg = h.txFindFirst.mock.calls[0] as unknown as [{ where: unknown }]
    expect(compiled(arg[0].where).params).toEqual(['payout-1'])
  })

  it('404 when the PAYOUT does not exist', async () => {
    const h = makeHarness({ txRows: [undefined], user: RECIPIENT })
    await expect(
      h.svc.confirmPayout('nope', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ status: 404, response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' } })
  })

  it('400 FINANCE_CONFIRM_PAYOUT_ONLY for a non-PAYOUT row', async () => {
    const h = confirmHarness({ payout: { type: 'SENIOR_INCOME' } })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ status: 400, response: { code: 'FINANCE_CONFIRM_PAYOUT_ONLY' } })
  })

  it('400 FINANCE_PAYOUT_NOT_PENDING_PAYMENT for an already-PAID PAYOUT', async () => {
    const h = confirmHarness({ payout: { status: 'PAID' } })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('400 when the confirmation date precedes the obligation date (txDate)', async () => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout(
        'payout-1',
        'recipient-admin',
        ADMIN,
        { txHash: HASH, txDate: '2026-10-09' },
        readBack,
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('a confirmation date EQUAL to the obligation date is allowed', async () => {
    const h = confirmHarness()
    await expect(
      h.svc.confirmPayout(
        'payout-1',
        'recipient-admin',
        ADMIN,
        { txHash: HASH, txDate: '2026-10-10' },
        readBack,
      ),
    ).resolves.toBeDefined()
  })

  it('falls back to createdAt as the obligation date when txDate is null', async () => {
    const h = confirmHarness({
      payout: { txDate: null, createdAt: new Date('2026-10-11T08:00:00.000Z') },
    })
    await expect(
      h.svc.confirmPayout(
        'payout-1',
        'recipient-admin',
        ADMIN,
        { txHash: HASH, txDate: '2026-10-10' },
        readBack,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' } })
  })

  // Backlog 338: a NULL-txDate PAYOUT floors on the KYIV day of createdAt.
  it('floors a NULL-txDate PAYOUT on the Kyiv day of createdAt in the 21:00-24:00 UTC window', async () => {
    const payout = { txDate: null, createdAt: new Date('2026-10-08T21:30:00.000Z') }
    const confirm = (txDate: string) =>
      confirmHarness({ payout }).svc.confirmPayout(
        'payout-1',
        'recipient-admin',
        ADMIN,
        { txHash: HASH, txDate },
        readBack,
      )
    await expect(confirm('2026-10-08')).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
    })
    await expect(confirm('2026-10-09')).resolves.toBeDefined()
  })

  it('looks the recipient up by id', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    const arg = h.usersFindFirst.mock.calls[0] as unknown as [{ where: unknown }]
    expect(compiled(arg[0].where).params).toEqual(['recipient-admin'])
  })

  it('400 FINANCE_RECIPIENT_ADMIN_NOT_FOUND when the recipient is missing', async () => {
    const h = confirmHarness({ user: undefined })
    await expect(
      h.svc.confirmPayout(
        'payout-1',
        '7f1c0d1e-1111-4222-8333-944455556666',
        ADMIN,
        { txHash: HASH },
        readBack,
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_RECIPIENT_ADMIN_NOT_FOUND' },
    })
    // Fix round 1 (item 5): the MANAGER-only party pre-check reads nothing for an ADMIN.
    expect(h.select).not.toHaveBeenCalled()
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('400 FINANCE_RECIPIENT_MUST_BE_ADMIN for a non-ADMIN recipient', async () => {
    const h = confirmHarness({ user: { ...RECIPIENT, role: 'SENIOR' } })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_RECIPIENT_MUST_BE_ADMIN' },
    })
  })

  it('400 FINANCE_RECIPIENT_ADMIN_ARCHIVED for an archived admin recipient', async () => {
    const h = confirmHarness({ user: { ...RECIPIENT, archivedAt: new Date('2026-01-01') } })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_RECIPIENT_ADMIN_ARCHIVED' },
    })
  })

  it.each([
    ['demoted', { role: 'SENIOR', archivedAt: null }, 'FINANCE_RECIPIENT_MUST_BE_ADMIN'],
    [
      'archived',
      { role: 'ADMIN', archivedAt: new Date('2026-01-01') },
      'FINANCE_RECIPIENT_ADMIN_ARCHIVED',
    ],
    ['deleted', null, 'FINANCE_RECIPIENT_MUST_BE_ADMIN'],
  ])('400 for a recipient %s after the read; nothing is written', async (_, locked, code) => {
    const h = confirmHarness({ lockedRecipient: locked })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ status: 400, response: { code } })
    expect(h.updates).toHaveLength(0)
    expect(h.inserts).toHaveLength(0)
  })

  // S2 (D9): the credit row no longer copies the PAYOUT sender, so a PAYOUT
  // whose sender is the recipient cannot trip the sender/receiver CHECK and is
  // not refused; the credit row carries no sender.
  it('400 (self-pay) when the PAYOUT sender is the recipient; nothing is written', async () => {
    const h = confirmHarness({ payout: { senderId: 'recipient-admin' } })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ status: 400 })
    expect(h.transaction).not.toHaveBeenCalled()
  })
})

describe('confirmPayout — second credit for one request (S2, D9)', () => {
  const violation = (constraint: string) =>
    Object.assign(new Error('dup'), { code: '23505', constraint })

  it.each([
    ['raw', violation('uq_transactions_payout_confirmed_per_request')],
    [
      'wrapped',
      Object.assign(new Error('Failed query'), {
        cause: violation('uq_transactions_payout_confirmed_per_request'),
      }),
    ],
  ])(
    'a %s 23505 on uq_transactions_payout_confirmed_per_request → 400 FINANCE_PAYOUT_NOT_PENDING_PAYMENT',
    async (_kind, err) => {
      const h = confirmHarness()
      h.transaction.mockRejectedValueOnce(err)
      await expect(
        h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT' },
      })
    },
  )

  it('a 23505 on any other constraint is rethrown unchanged', async () => {
    const h = confirmHarness()
    const other = violation('uq_something_else')
    h.transaction.mockRejectedValueOnce(other)
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toBe(other)
  })

  it('a non-database error is rethrown unchanged', async () => {
    const h = confirmHarness()
    const boom = new Error('boom')
    h.transaction.mockRejectedValueOnce(boom)
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toBe(boom)
  })
})

/**
 * SR-M-2 (#1689 fix round 2): confirmPayout locks the PAYOUT row before the payout request, the
 * settlement cascade locks them the other way round, so Postgres may kill either with 40P01.
 */
describe('confirmPayout — deadlock (40P01)', () => {
  const deadlock = () =>
    Object.assign(new Error('Failed query'), {
      cause: Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED }),
    })
  const confirm = (h: ReturnType<typeof confirmHarness>) =>
    h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)

  beforeEach(() => {
    // The retry pauses on a real timer; only the clock stays frozen.
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  })

  it('re-runs the whole transaction: the second attempt repeats every write and commits', async () => {
    const h = confirmHarness()
    consumeTxHashMock.mockRejectedValueOnce(deadlock())

    await expect(confirm(h)).resolves.toBeDefined()

    expect(h.transaction).toHaveBeenCalledTimes(2)
    // The aborted attempt stopped at the hash claim; the retry claimed the PAYOUT row again first.
    expect(h.updates.slice(0, 3).map((u) => u.table)).toEqual([
      transactions,
      transactions,
      payoutRequests,
    ])
    expect(h.updates[1]?.set).toEqual(h.updates[0]?.set)
    expect(consumeTxHashMock.mock.calls[1]?.[1]).toEqual(consumeTxHashMock.mock.calls[0]?.[1])
    expect(h.inserts.filter((c) => c.table === transactions)).toHaveLength(1)
    expect(h.inserts.filter((c) => c.table === transactionAuditLog)).toHaveLength(1)
    // The invoice is an outside effect: once, after the attempt that committed.
    expect(h.safeAutoCreateInvoice).toHaveBeenCalledTimes(1)
  })

  it('a retry that finds the payout settled by the winner answers the lost-claim 400', async () => {
    const h = makeHarness({
      txRows: [payoutRow()],
      user: RECIPIENT,
      updateReturns: [[{ id: 'payout-1' }], []],
    })
    consumeTxHashMock.mockRejectedValueOnce(deadlock())

    await expect(confirm(h)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT' },
    })
    expect(h.inserts).toHaveLength(0)
  })

  it('answers 409, never 500, when every attempt deadlocks', async () => {
    const h = confirmHarness()
    consumeTxHashMock.mockImplementation(async () => {
      throw deadlock()
    })

    await expect(confirm(h)).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
    expect(h.transaction).toHaveBeenCalledTimes(3)
    expect(h.inserts).toHaveLength(0)
    expect(h.safeAutoCreateInvoice).not.toHaveBeenCalled()
  })
})

describe('confirmPayout — OD-HASH on-chain claim (F2 / SR-M-1)', () => {
  const violation = (constraint: string) =>
    Object.assign(new Error('dup'), { code: '23505', constraint })

  it('pre-check: a transfer already in the registry → 400 ALREADY_CONSUMED, nothing written', async () => {
    const h = confirmHarness()
    findConsumedMock.mockResolvedValueOnce({ purpose: 'ADMIN_INCOME', referenceId: 'income-9' })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
    })
    expect(findConsumedMock).toHaveBeenCalledWith(expect.anything(), HASH)
    expect(h.transaction).not.toHaveBeenCalled()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('pre-check: another PAID request carries the transfer → 400 USED_FOR_OTHER_PAYOUT', async () => {
    const h = confirmHarness()
    h.payoutRequestsFindFirst.mockResolvedValueOnce({ id: 'req-other' })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
    // The lookup excludes the payout's OWN request (a PAID request is settled anyway).
    const arg = h.payoutRequestsFindFirst.mock.calls[0] as unknown as [
      { where: unknown; columns: unknown },
    ]
    expect(compiled(arg[0].where).params).toEqual([HASH, 'PAID', 'req-1'])
    // An existence probe: it reads the id only, never the request's payload.
    expect(arg[0].columns).toEqual({ id: true })
  })

  it('pre-check without a linked request looks at every PAID request', async () => {
    const h = confirmHarness({ payout: { payoutRequestId: null } })
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    const arg = h.payoutRequestsFindFirst.mock.calls[0] as unknown as [{ where: unknown }]
    expect(compiled(arg[0].where).params).toEqual([HASH, 'PAID'])
  })

  it('a refused confirmation answers its own code first: the pre-check runs after the guards', async () => {
    const h = confirmHarness({ user: { ...RECIPIENT, role: 'SENIOR' } })
    findConsumedMock.mockResolvedValue({ purpose: 'PAYOUT', referenceId: 'x' })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_RECIPIENT_MUST_BE_ADMIN' } })
    expect(findConsumedMock).not.toHaveBeenCalled()
  })

  it('claims inside the transaction, AFTER winning the PAYOUT row, under the request id', async () => {
    const h = confirmHarness()
    let updatesAtClaim = -1
    consumeTxHashMock.mockImplementationOnce(async () => {
      updatesAtClaim = h.updates.length
      return { claimed: true, reclaimedAfterRelease: false }
    })
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
    expect(consumeTxHashMock).toHaveBeenCalledWith(expect.anything(), {
      txHash: HASH,
      purpose: 'PAYOUT',
      referenceId: 'req-1',
      consumedByUserId: 'admin-actor',
    })
    expect(updatesAtClaim).toBe(1)
    // A first-time claim journals nothing extra.
    expect(
      h.inserts.filter((i) => i.table === transactionAuditLog).map((i) => i.values['action']),
    ).toEqual(['PAYOUT_SETTLED'])
  })

  it('a request-less payout claims under its own PAYOUT id', async () => {
    const h = confirmHarness({ payout: { payoutRequestId: null } })
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    expect(consumeTxHashMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ referenceId: 'payout-1' }),
    )
  })

  it('a lost row claim (concurrent confirmation) claims no transfer', async () => {
    const h = makeHarness({
      txRows: [payoutRow(), { id: 'credit-1' }],
      user: RECIPIENT,
      updateReturns: [[]],
    })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ status: 400 })
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a reclaim after an ADMIN release is journalled with the REAL operator', async () => {
    const h = confirmHarness()
    const log = vi.spyOn(OnChainClaimService.prototype, 'logReclaimAfterRelease').mockReturnValue()
    onTestFinished(() => log.mockRestore())
    consumeTxHashMock.mockResolvedValueOnce({ claimed: true, reclaimedAfterRelease: true })
    const session = { ...ADMIN, impersonatorId: 'real-admin' } as SessionUser
    await h.svc.confirmPayout('payout-1', 'recipient-admin', session, { txHash: HASH }, readBack)
    const journal = h.inserts.filter(
      (i) =>
        i.table === transactionAuditLog &&
        i.values['action'] === 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE',
    )
    expect(journal).toHaveLength(1)
    expect(journal[0]?.values).toEqual({
      actorId: 'real-admin',
      targetId: 'req-1',
      action: 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE',
      metadata: { path: 'confirmPayout', txHash: HASH, referenceId: 'req-1' },
    })
    expect(log).toHaveBeenCalledExactlyOnceWith({
      path: 'confirmPayout',
      txHash: HASH,
      referenceId: 'req-1',
      actorId: 'real-admin',
    })
  })

  it('logs no reclaim when the attempt that made it deadlocked and the retry was a plain claim', async () => {
    // The retry waits on a real timer.
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const h = confirmHarness()
    const log = vi.spyOn(OnChainClaimService.prototype, 'logReclaimAfterRelease').mockReturnValue()
    onTestFinished(() => log.mockRestore())
    consumeTxHashMock.mockResolvedValueOnce({ claimed: true, reclaimedAfterRelease: true })
    const attempt = h.transaction.getMockImplementation()!
    h.transaction.mockImplementationOnce(async (cb) => {
      await attempt(cb)
      throw Object.assign(new Error('deadlock'), { code: PG_DEADLOCK_DETECTED })
    })
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    expect(h.transaction).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('CASH never reads or claims the registry and leaves the request hash alone', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { method: 'CASH', txHash: HASH },
      readBack,
    )
    expect(findConsumedMock).not.toHaveBeenCalled()
    expect(h.payoutRequestsFindFirst).not.toHaveBeenCalled()
    expect(consumeTxHashMock).not.toHaveBeenCalled()
    expect(h.updates[1]?.table).toBe(payoutRequests)
    expect(h.updates[1]?.set).toEqual({ status: 'PAID', updatedAt: NOW })
  })

  it.each([
    ['uq_consumed_tx_hashes_active_tx_hash', 'FINANCE_TX_HASH_ALREADY_CONSUMED'],
    ['uq_consumed_tx_hashes_tx_hash', 'FINANCE_TX_HASH_ALREADY_CONSUMED'],
    ['uq_payout_requests_txhash_paid', 'FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT'],
  ])('a 23505 on %s inside the transaction → 400 %s', async (constraint, code) => {
    const h = confirmHarness()
    consumeTxHashMock.mockRejectedValueOnce(
      Object.assign(new Error('Failed query'), { cause: violation(constraint) }),
    )
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ status: 400, response: { code } })
  })
})

describe('confirmPayout — writes', () => {
  const NOTE = `Manual payout confirmation by admin-actor at ${NOW_ISO} (method=CRYPTO)`

  it('CRYPTO: claims the PAYOUT, flips the payout request, inserts the credit row', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { method: 'CRYPTO', txHash: HASH },
      readBack,
    )

    const [claim, request] = h.updates
    expect(claim?.table).toBe(transactions)
    expect(claim?.set).toEqual({
      status: 'PAID',
      validatedBy: 'admin-actor',
      validatedAt: NOW,
      txDate: NOW,
      updatedAt: NOW,
      txHash: HASH,
    })
    expect(compiled(claim?.where).params).toEqual(['payout-1', 'PENDING_PAYMENT'])
    expect(claim?.returning).toHaveProperty('id')

    expect(request?.table).toBe(payoutRequests)
    // OD-HASH: the request carries the transfer too (the `uq_payout_requests_txhash_paid` backstop).
    expect(request?.set).toEqual({ status: 'PAID', updatedAt: NOW, txHash: HASH })
    expect(compiled(request?.where).params).toEqual(['req-1', 'PENDING'])
    expect(Object.keys(request?.returning as object)).toEqual([
      'id',
      'incomeAmount',
      'payableAmount',
      'seniorId',
    ])

    expect(h.inserts.map((i) => i.table)).toEqual([transactions, transactionAuditLog])
    expect(h.inserts[0]?.values).toEqual({
      type: 'PAYOUT_CONFIRMED',
      status: 'PAID',
      amount: '740',
      currency: 'USDT',
      senderId: null,
      senderLabel: 'PAYOUT_METHOD:CRYPTO',
      receiverId: 'recipient-admin',
      recipientId: 'recipient-admin',
      projectId: 'project-1',
      payoutRequestId: 'req-1',
      periodMonth: '2026-09',
      managerId: 'mgr-1',
      managerSharePercent: 20,
      managerSharePercentSource: 'PROJECT',
      txHash: HASH,
      notes: NOTE,
      txDate: NOW,
      createdBy: 'admin-actor',
    })
  })

  it('settles the batch like the request path: rows PAID, PAYOUT stamped, PAYOUT_SETTLED journalled (#1696)', async () => {
    const h = confirmHarness()
    const session = { ...ADMIN, impersonatorId: 'real-admin' } as SessionUser
    await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      session,
      { txHash: HASH, txDate: '2026-10-11' },
      readBack,
    )

    const note = `Manual payout confirmation by real-admin at ${NOW_ISO} (method=CRYPTO)`
    const paidOn = new Date('2026-10-11T00:00:00.000Z')
    const [, , bundled, , stamped] = h.updates
    expect(bundled?.set).toEqual({ status: 'PAID', updatedAt: NOW })
    expect(compiled(bundled?.where).params).toEqual(['req-1'])
    expect(stamped?.set).toEqual({
      txHash: HASH,
      // Nothing on this path reads the chain, so the sender stays unknown.
      txFromAddress: null,
      fundingSource: null,
      txDate: paidOn,
      updatedAt: NOW,
      notes: note,
    })

    const journal = h.inserts.filter((i) => i.table === transactionAuditLog)
    expect(journal.map((i) => i.values)).toEqual([
      {
        actorId: 'real-admin',
        targetId: 'payout-1',
        action: 'PAYOUT_SETTLED',
        metadata: {
          payoutRequestId: 'req-1',
          txHash: HASH,
          txFromAddress: null,
          payoutMethod: 'CRYPTO',
          // From the request row this transaction claimed.
          payableAmount: '740',
          note,
          txDate: '2026-10-11',
          txDateBefore: '2026-10-10',
          txDateAfter: '2026-10-11',
        },
      },
    ])
  })

  it('creates one PAYOUT invoice, after the commit and before the read-back', async () => {
    readBack.mockClear()
    const h = confirmHarness()
    const order: string[] = []
    const run = h.transaction.getMockImplementation()!
    h.transaction.mockImplementation(async (cb) => {
      const out = await run(cb)
      order.push('commit')
      return out
    })
    h.safeAutoCreateInvoice.mockImplementation(async () => {
      order.push(`invoice, read-backs so far: ${readBack.mock.calls.length}`)
    })
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    expect(order).toEqual(['commit', 'invoice, read-backs so far: 0'])
    expect(h.safeAutoCreateInvoice.mock.calls).toEqual([['PAYOUT', 'payout-1']])
  })

  it('the linked request is no longer PENDING: 400, rolled back before any ledger row (A1-4)', async () => {
    const h = makeHarness({
      txRows: [payoutRow()],
      user: RECIPIENT,
      updateReturns: [[{ id: 'payout-1' }], []],
    })
    const outcome = vi.fn()
    const run = h.transaction.getMockImplementation()!
    h.transaction.mockImplementation((cb) =>
      run(cb).catch((e: unknown) => {
        outcome('rolled back')
        throw e
      }),
    )
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT' },
    })
    // Thrown INSIDE the transaction, so the PAYOUT claim and the hash claim go with it.
    expect(outcome).toHaveBeenCalledTimes(1)
    expect(h.updates.map((u) => u.table)).toEqual([transactions, payoutRequests])
    expect(h.inserts).toHaveLength(0)
    expect(h.safeAutoCreateInvoice).not.toHaveBeenCalled()
  })

  it('CASH: no txHash on the claim or the credit row, CASH marker and note', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { method: 'CASH' }, readBack)

    expect(h.updates[0]?.set).not.toHaveProperty('txHash')
    expect(h.inserts[0]?.values).toMatchObject({
      senderLabel: 'PAYOUT_METHOD:CASH',
      txHash: null,
      notes: `Manual payout confirmation by admin-actor at ${NOW_ISO} (method=CASH)`,
    })
  })

  it('CASH ignores a supplied hash (never recorded)', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { method: 'CASH', txHash: HASH },
      readBack,
    )
    expect(h.updates[0]?.set).not.toHaveProperty('txHash')
    expect(h.inserts[0]?.values).toMatchObject({ txHash: null })
  })

  it('uses the supplied txDate (resolved) on the claim and the credit row', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { txHash: HASH, txDate: '2026-10-11' },
      readBack,
    )
    const expected = new Date('2026-10-11T00:00:00.000Z')
    expect(h.updates[0]?.set).toMatchObject({ txDate: expected })
    expect(h.inserts[0]?.values).toMatchObject({ txDate: expected })
  })

  it('no payout request linked: only the PAYOUT is claimed', async () => {
    const h = confirmHarness({ payout: { payoutRequestId: null } })
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0]?.table).toBe(transactions)
    // No batch: the credit alone, without a settlement row or an invoice.
    expect(h.inserts.map((i) => i.table)).toEqual([transactions])
    expect(h.inserts[0]?.values).toEqual({
      type: 'PAYOUT_CONFIRMED',
      status: 'PAID',
      amount: '740',
      currency: 'USDT',
      senderId: null,
      senderLabel: 'PAYOUT_METHOD:CRYPTO',
      receiverId: 'recipient-admin',
      recipientId: 'recipient-admin',
      projectId: 'project-1',
      payoutRequestId: null,
      periodMonth: '2026-09',
      managerId: 'mgr-1',
      managerSharePercent: 20,
      managerSharePercentSource: 'PROJECT',
      txHash: HASH,
      notes: NOTE,
      txDate: NOW,
      createdBy: 'admin-actor',
    })
    expect(h.safeAutoCreateInvoice).not.toHaveBeenCalled()
  })

  it('no payout request linked: an out-of-window date still leaves its backdate row', async () => {
    const h = confirmHarness({
      payout: { payoutRequestId: null, txDate: new Date('2026-01-01T00:00:00.000Z') },
    })
    await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { txHash: HASH, txDate: '2026-01-02', backdateReason: 'paid in January' },
      readBack,
    )
    const journal = h.inserts.filter((i) => i.table === transactionAuditLog)
    expect(journal.map((i) => i.values)).toEqual([
      {
        actorId: 'admin-actor',
        targetId: 'payout-1',
        action: 'TX_DATE_BACKDATED',
        metadata: { txDate: '2026-01-02', backdateReason: 'paid in January' },
      },
    ])
  })

  it('attributes the claim and the note to the REAL operator under impersonation', async () => {
    const h = confirmHarness()
    const session = { ...ADMIN, impersonatorId: 'real-admin' } as SessionUser
    await h.svc.confirmPayout('payout-1', 'recipient-admin', session, { txHash: HASH }, readBack)
    expect(h.updates[0]?.set).toMatchObject({ validatedBy: 'real-admin' })
    expect(h.inserts[0]?.values).toMatchObject({
      createdBy: 'admin-actor',
      notes: `Manual payout confirmation by real-admin at ${NOW_ISO} (method=CRYPTO)`,
    })
  })

  it('lost the claim race (0 rows): 400, no request flip, no credit insert', async () => {
    const h = makeHarness({
      txRows: [payoutRow(), { id: 'credit-1' }],
      user: RECIPIENT,
      updateReturns: [[]],
    })
    await expect(
      h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT' },
    })
    expect(h.updates).toHaveLength(1)
    expect(h.inserts).toHaveLength(0)
  })
})

describe('confirmPayout — read-back', () => {
  it('reads the PAYOUT then the credit row through the facade callback', async () => {
    readBack.mockClear()
    const h = confirmHarness()
    const result = await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { txHash: HASH },
      readBack,
    )
    expect(result).toEqual({ payout: 'dto:payout-1', confirmed: 'dto:credit-1' })
    expect(readBack.mock.calls.map((c) => c[0])).toEqual(['payout-1', 'credit-1'])
  })

  it('locates the credit row by type, request, recipient and note, newest first', async () => {
    const h = confirmHarness()
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    const arg = h.txFindFirst.mock.calls[1] as unknown as [{ where: unknown; orderBy: unknown[] }]
    expect(compiled(arg[0].where).params).toEqual([
      'PAYOUT_CONFIRMED',
      'req-1',
      'recipient-admin',
      `Manual payout confirmation by admin-actor at ${NOW_ISO} (method=CRYPTO)`,
    ])
    expect(arg[0].orderBy).toHaveLength(1)
  })

  it('without a payout request the lookup omits the request predicate (no empty uuid)', async () => {
    const h = confirmHarness({ payout: { payoutRequestId: null } })
    await h.svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, { txHash: HASH }, readBack)
    const arg = h.txFindFirst.mock.calls[1] as unknown as [{ where: unknown }]
    expect(compiled(arg[0].where).params).toEqual([
      'PAYOUT_CONFIRMED',
      'recipient-admin',
      `Manual payout confirmation by admin-actor at ${NOW_ISO} (method=CRYPTO)`,
    ])
  })

  it('confirmed is null when the credit row cannot be found', async () => {
    const h = makeHarness({ txRows: [payoutRow(), undefined], user: RECIPIENT })
    const result = await h.svc.confirmPayout(
      'payout-1',
      'recipient-admin',
      ADMIN,
      { txHash: HASH },
      readBack,
    )
    expect(result.confirmed).toBeNull()
  })
})

// ── TransactionsService facade wiring ──────────────────────────────────────

describe('TransactionsService facade — viewer-scoped read-back stays on the facade', () => {
  function makeFacade() {
    const svc = makeTransactionsService({ db: {} as DatabaseService })
    const findOne = vi.spyOn(svc, 'findOne').mockImplementation(async (id: string) => {
      return `facade:${id}` as never
    })
    const collaborator = (
      svc as unknown as {
        payoutConfirmation: {
          validateTransaction: (...args: unknown[]) => Promise<void>
          confirmPayout: (...args: unknown[]) => Promise<unknown>
        }
      }
    ).payoutConfirmation
    return { svc, findOne, collaborator }
  }

  it('validateTransaction commits via the collaborator, then reads back with findOne', async () => {
    const { svc, findOne, collaborator } = makeFacade()
    const validate = vi.spyOn(collaborator, 'validateTransaction').mockResolvedValue(undefined)

    const result = await svc.validateTransaction('inc-1', 'reject', 'why', ADMIN)

    expect(validate).toHaveBeenCalledWith('inc-1', 'reject', 'why', ADMIN)
    expect(findOne).toHaveBeenCalledWith('inc-1', ADMIN)
    expect(result).toBe('facade:inc-1')
  })

  it('confirmPayout hands the collaborator a readBack that is the facade findOne', async () => {
    const { svc, findOne, collaborator } = makeFacade()
    const options = { method: 'CASH' as const }
    const confirm = vi
      .spyOn(collaborator, 'confirmPayout')
      .mockImplementation(async (...args: unknown[]) => {
        const back = args[4] as (id: string) => Promise<unknown>
        return { payout: await back('payout-1'), confirmed: null }
      })

    const result = await svc.confirmPayout('payout-1', 'recipient-admin', ADMIN, options)

    expect(confirm).toHaveBeenCalledWith(
      'payout-1',
      'recipient-admin',
      ADMIN,
      options,
      expect.any(Function),
    )
    expect(findOne).toHaveBeenCalledWith('payout-1', ADMIN)
    expect(result).toEqual({ payout: 'facade:payout-1', confirmed: null })
  })
})
