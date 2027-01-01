/**
 * SalaryPaymentService — unit-level (doubles for db, salary collaborator,
 * lifecycle and receipt helpers).
 *
 * `paySalary` returns the paid row id; the viewer-scoped read-back stays on
 * TransactionsService. This file pins what is observable at the collaborator
 * seam: the ADMIN gates, the pre-write refusals, the exact row written by the
 * PENDING to PAID flip (ADMIN_PERSONAL only — company-account removal S2),
 * and the post-commit invoice / audit side effects. Siblings over the same
 * harness: salary-payment.onchain-claim.spec.ts (the on-chain hash claim) and
 * salary-payment.accrual.spec.ts (monthly accrual and backfill).
 */
import { ForbiddenException } from '@nestjs/common'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ADMIN,
  dialect,
  EXPLORER_URL,
  HASH,
  IMPERSONATED,
  installSalaryPaymentHooks,
  make,
  paramsOf,
  pendingSalary,
  personal,
  SALARY_ID,
  SENIOR,
  TX_DATE,
} from './__test-helpers__/salary-payment-harness'

const assertBindableMock = vi.hoisted(() => vi.fn())
const txDateMock = vi.hoisted(() => vi.fn())
const attributionMock = vi.hoisted(() => vi.fn())
const consumeTxHashMock = vi.hoisted(() => vi.fn())

vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: assertBindableMock,
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
}))
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: attributionMock,
}))
vi.mock('./transaction-date.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./transaction-date.util')>()),
  resolveTransactionDate: txDateMock,
}))

installSalaryPaymentHooks({
  assertBindableMock,
  txDateMock,
  attributionMock,
  consumeTxHashMock,
})

describe('SalaryPaymentService.paySalary — gates and refusals', () => {
  it('refuses every non-ADMIN role before reading the db', async () => {
    for (const user of [SENIOR]) {
      const h = make()
      await expect(h.svc.paySalary(SALARY_ID, personal, user)).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      expect(h.txFindFirst).not.toHaveBeenCalled()
    }
  })

  it('404s a missing transaction', async () => {
    const h = make({ tx: null })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' },
      status: 404,
    })
  })

  it('refuses a soft-deleted row', async () => {
    const h = make({ tx: pendingSalary({ deletedAt: new Date() }) })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toBeDefined()
    expect(h.setCalls).toHaveLength(0)
  })

  it('refuses a non-SALARY row', async () => {
    const h = make({ tx: pendingSalary({ type: 'EXPENSE' }) })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_PAY_SALARY_ONLY' },
      status: 400,
    })
  })

  it('refuses a row that is not PENDING', async () => {
    const h = make({ tx: pendingSalary({ status: 'PAID' }) })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
  })

  // The lower bound is checked on the RESOLVED date (PR #868), so these cases
  // let the date resolve for real instead of returning the fixed TX_DATE.
  let realResolve: (typeof import('./transaction-date.util'))['resolveTransactionDate']
  beforeAll(async () => {
    realResolve = (
      await vi.importActual<typeof import('./transaction-date.util')>('./transaction-date.util')
    ).resolveTransactionDate
  })
  const resolveForReal = () =>
    txDateMock.mockImplementation((raw: string | null | undefined, now?: Date) =>
      realResolve(raw, now),
    )

  it('refuses a payment date before the obligation date (calendar-day granularity)', async () => {
    resolveForReal()
    const h = make()
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-29' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
  })

  it('accepts a payment dated on the obligation day, and falls back to createdAt when txDate is null', async () => {
    resolveForReal()
    const h = make()
    await h.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-30' }, ADMIN)
    expect(h.setCalls).toHaveLength(1)

    const h2 = make({ tx: pendingSalary({ txDate: null }) })
    await expect(
      h2.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-29' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' } })
  })

  // Backlog 338 / QA-LOW-1: a NULL-txDate row floors on the KYIV day of
  // createdAt — the same day the dialog shows and offers — not its UTC day.
  it('floors a NULL-txDate row on the Kyiv day of createdAt, incl. the 21:00-24:00 UTC window', async () => {
    resolveForReal()
    const lateUtc = () =>
      make({
        tx: pendingSalary({ txDate: null, createdAt: new Date('2026-10-20T21:30:00.000Z') }),
      })
    const before = lateUtc()
    await expect(
      before.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-20' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' } })
    expect(before.setCalls).toHaveLength(0)

    const onDay = lateUtc()
    await onDay.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-21' }, ADMIN)
    expect(onDay.setCalls).toHaveLength(1)

    const morning = make({
      tx: pendingSalary({ txDate: null, createdAt: new Date('2026-10-20T05:00:00.000Z') }),
    })
    await morning.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-20' }, ADMIN)
    expect(morning.setCalls).toHaveLength(1)
  })

  // Owner decision D-2 (backlog 329): one date rule for both roles.
  it('refuses an ADMIN payment date outside the window without a reason, and writes nothing', async () => {
    resolveForReal()
    const h = make({ tx: pendingSalary({ txDate: new Date('2026-08-31T00:00:00.000Z') }) })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-01' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
    expect(h.inserts).toHaveLength(0)
  })

  it('takes the same date with a reason and records it in the write transaction', async () => {
    resolveForReal()
    const h = make({ tx: pendingSalary({ txDate: new Date('2026-08-31T00:00:00.000Z') }) })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, txDate: '2026-09-01', backdateReason: ' bank statement ' },
      ADMIN,
    )
    expect(h.setCalls).toHaveLength(1)
    expect(h.inserts.map((i) => i.row)).toEqual([
      {
        actorId: ADMIN.id,
        targetId: SALARY_ID,
        action: 'TX_DATE_BACKDATED',
        metadata: { txDate: '2026-09-01', backdateReason: 'bank statement' },
      },
      expect.objectContaining({ action: 'PAY' }),
    ])
  })

  it('records nothing for a date inside the window, even when a reason is sent', async () => {
    resolveForReal()
    const h = make()
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, txDate: '2026-10-01', backdateReason: 'not needed' },
      ADMIN,
    )
    expect(h.setCalls).toHaveLength(1)
    expect(h.inserts.map((i) => i.row['action'])).toEqual(['PAY'])
  })

  it('records nothing when a concurrent payment already took the row', async () => {
    resolveForReal()
    const h = make({
      tx: pendingSalary({ txDate: new Date('2026-08-31T00:00:00.000Z') }),
      flipRows: [],
      postClaimRow: { status: 'PAID', deletedAt: null },
    })
    await expect(
      h.svc.paySalary(
        SALARY_ID,
        { ...personal, txDate: '2026-09-01', backdateReason: 'bank statement' },
        ADMIN,
      ),
    ).rejects.toBeDefined()
    expect(h.inserts).toHaveLength(0)
  })

  // Owner decision 2026-12-27. Today is 22 October, the salary is planned for the 31st.
  describe('a planned salary an ADMIN pays early gets the real payment day', () => {
    const planned = () =>
      make({
        tx: pendingSalary({
          txDate: new Date('2026-10-31T00:00:00.000Z'),
          createdAt: new Date('2026-10-20T09:00:00.000Z'),
        }),
      })

    it.each([
      { name: 'today', txDate: '2026-10-22', stored: '2026-10-22' },
      {
        name: 'an earlier day since the row was created',
        txDate: '2026-10-20',
        stored: '2026-10-20',
      },
      { name: 'no day sent', txDate: undefined, stored: '2026-10-22' },
    ])('$name', async ({ txDate, stored }) => {
      resolveForReal()
      const h = planned()
      await h.svc.paySalary(SALARY_ID, { ...personal, ...(txDate && { txDate }) }, ADMIN)
      expect(h.setCalls).toHaveLength(1)
      expect((h.setCalls[0]!.txDate as Date).toISOString().slice(0, 10)).toBe(stored)
    })

    it.each([
      { name: 'its own planned day', txDate: '2026-10-31', code: 'FINANCE_TX_DATE_IN_FUTURE' },
      { name: 'tomorrow', txDate: '2026-10-23', code: 'FINANCE_TX_DATE_IN_FUTURE' },
      {
        name: 'a day before the row existed',
        txDate: '2026-10-19',
        code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION',
      },
    ])('refuses $name', async ({ txDate, code }) => {
      resolveForReal()
      const h = planned()
      await expect(
        h.svc.paySalary(SALARY_ID, { ...personal, txDate }, ADMIN),
      ).rejects.toMatchObject({ response: { code }, status: 400 })
      expect(h.setCalls).toHaveLength(0)
    })
  })

  it("refuses an ADMIN a day before the salary's own day once that day has come", async () => {
    resolveForReal()
    const h = make({
      tx: pendingSalary({
        txDate: new Date('2026-10-21T00:00:00.000Z'),
        createdAt: new Date('2026-10-01T09:00:00.000Z'),
      }),
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-20' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
  })

  // SR-809-M-1 (PR #868): omitting the date resolves to "now", and "now" is
  // still bound by the obligation date — it cannot predate a future-dated row.
  it('refuses an omitted payment date when today is before the obligation date', async () => {
    txDateMock.mockReturnValue(new Date('2026-09-29T12:00:00.000Z'))
    const h = make()
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
      status: 400,
    })
    expect(txDateMock).toHaveBeenCalledWith(undefined, expect.any(Date))
    expect(h.setCalls).toHaveLength(0)
  })

  it('asserts the receiver is not archived against the base connection, before writing', async () => {
    const h = make()
    h.salary.assertSalaryReceiverNotArchived.mockRejectedValueOnce(new Error('archived'))
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toThrow('archived')
    expect(h.salary.assertSalaryReceiverNotArchived).toHaveBeenCalledWith(
      expect.objectContaining({ transaction: h.transaction }),
      'emp-1',
    )
    expect(h.setCalls).toHaveLength(0)
  })

  it('re-checks the mandatory receipt for the supplied currency (USDT: explorer only)', async () => {
    const h = make()
    await expect(
      h.svc.paySalary(
        SALARY_ID,
        { fundingSource: 'ADMIN_PERSONAL', currency: 'USDT', receiptExternalUrl: 'https://x.io/r' },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400 })
    expect(h.setCalls).toHaveLength(0)

    const h2 = make()
    await expect(
      h2.svc.paySalary(SALARY_ID, { fundingSource: 'ADMIN_PERSONAL', currency: 'EUR' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'RECEIPT_REQUIRED' } })
  })

  it('validates the receipt document binding only when a document is supplied', async () => {
    const h = make()
    await h.svc.paySalary(SALARY_ID, personal, ADMIN)
    expect(assertBindableMock).not.toHaveBeenCalled()

    const h2 = make()
    await h2.svc.paySalary(
      SALARY_ID,
      { fundingSource: 'ADMIN_PERSONAL', currency: 'EUR', receiptDocumentId: 'doc-1' },
      ADMIN,
    )
    expect(assertBindableMock).toHaveBeenCalledWith(expect.anything(), 'doc-1', ADMIN)
  })

  it('refuses a receipt document that was deleted before the write', async () => {
    const withDoc = {
      fundingSource: 'ADMIN_PERSONAL' as const,
      currency: 'EUR' as const,
      receiptDocumentId: 'doc-1',
    }
    await expect(
      make({ receiptDeleted: true }).svc.paySalary(SALARY_ID, withDoc, ADMIN),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_NOT_FOUND' },
    })

    // The salary itself left PENDING: that is the answer, not the document.
    await expect(
      make({
        receiptDeleted: true,
        flipRows: [],
        postClaimRow: { status: 'PAID', deletedAt: null },
      }).svc.paySalary(SALARY_ID, withDoc, ADMIN),
    ).rejects.not.toMatchObject({
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_NOT_FOUND' },
    })
  })

  it('requires the explicit payer to be an ADMIN', async () => {
    for (const payer of [undefined, { id: 'p', role: 'SENIOR', displayName: 'P' }]) {
      const h = make({ payer })
      await expect(
        h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN' },
        status: 400,
      })
      expect(h.setCalls).toHaveLength(0)
    }
  })

  it('QA-LOW-2: refuses an archived ADMIN payer for an ADMIN actor, nothing written', async () => {
    const h = make({
      payer: { id: 'p', role: 'ADMIN', displayName: 'P', archivedAt: new Date('2026-12-01') },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ADMIN_ARCHIVED' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
  })

  it('locks the payer an ADMIN names before the row is written', async () => {
    const h = make({ payer: { id: 'p', role: 'ADMIN', displayName: 'P', archivedAt: null } })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN)
    expect(h.payerLocks).toEqual([{ strength: 'share', params: ['p'], writesBefore: 0 }])
  })

  it.each([
    ['demoted', { role: 'SENIOR', archivedAt: null }, 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN'],
    [
      'archived',
      { role: 'ADMIN', archivedAt: new Date('2026-12-01') },
      'FINANCE_PAYER_ADMIN_ARCHIVED',
    ],
  ])('refuses a payer %s after the first read, nothing written', async (_state, locked, code) => {
    const h = make({
      payer: { id: 'p', role: 'ADMIN', displayName: 'P', archivedAt: null },
      lockedPayer: locked,
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN),
    ).rejects.toMatchObject({ response: { code }, status: 400 })
    expect(h.setCalls).toHaveLength(0)
  })

  it('refuses a payer who is also the receiver (friendly 400 before the DB CHECK)', async () => {
    const h = make({
      tx: pendingSalary({ receiverId: 'p' }),
      payer: { id: 'p', role: 'ADMIN', displayName: 'P' },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN),
    ).rejects.toBeDefined()
    expect(h.setCalls).toHaveLength(0)
  })

  it('rejects an unstorable paidAmount through the shared amount rule', async () => {
    for (const paidAmount of [0, -5, Number.NaN, 1e-7]) {
      const h = make({ payer: { id: ADMIN.id, role: 'ADMIN', displayName: 'Admin Caller' } })
      await expect(
        h.svc.paySalary(SALARY_ID, { ...personal, paidAmount }, ADMIN),
      ).rejects.toBeDefined()
      expect(h.setCalls).toHaveLength(0)
    }
  })
})

describe('SalaryPaymentService.paySalary — ADMIN_PERSONAL flip', () => {
  const payer = { id: 'payer-1', role: 'ADMIN', displayName: 'Payer One' }

  it('defaults the payer to the caller and writes the exact PAID row; legacy amount untouched', async () => {
    const h = make({ payer: { id: ADMIN.id, role: 'ADMIN', displayName: 'Admin Caller' } })
    const res = await h.svc.paySalary(
      SALARY_ID,
      { ...personal, txHash: HASH, notes: 'pay-notes', txDate: '2026-10-01' },
      ADMIN,
    )

    expect(res).toEqual({ id: SALARY_ID })
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(txDateMock).toHaveBeenCalledWith('2026-10-01', expect.any(Date))
    const set = h.setCalls[0]!
    expect(set).toMatchObject({
      status: 'PAID',
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'EUR',
      originalAmount: '100.000000',
      originalCurrency: 'USD',
      exchangeRate: '1.00000000',
      senderId: ADMIN.id,
      senderLabel: 'Admin Caller',
      txHash: HASH,
      receiptDocumentId: null,
      receiptExternalUrl: 'https://x.io/r',
      notes: 'row-notes / pay-notes',
      txDate: TX_DATE,
    })
    expect(set).not.toHaveProperty('amount')
    expect(set.updatedAt).toBeInstanceOf(Date)
    expect(h.lifecycle.safeAutoCreateInvoice).toHaveBeenCalledWith('SALARY', SALARY_ID)
  })

  it('uses the named payer, keeps the row notes and nulls absent proof fields', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({
      senderId: 'payer-1',
      senderLabel: 'Payer One',
      notes: 'row-notes',
      txHash: null,
    })
  })

  it('writes the paid FACT and snapshots the obligation with the derived rate', async () => {
    const h = make({ payer })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, payerAdminId: 'payer-1', paidAmount: 250 },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({
      amount: '250',
      originalAmount: '100.000000',
      originalCurrency: 'USD',
      exchangeRate: '2.50000000',
    })
    expect(h.auditRows[0]).toMatchObject({
      metadata: { amount: '250', exchangeRate: '2.50000000' },
    })
  })

  it('records a NULL rate when the ratio is unrepresentable, instead of refusing the payment', async () => {
    const h = make({ payer, tx: pendingSalary({ amount: '5000000.000000' }) })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, payerAdminId: 'payer-1', paidAmount: 0.000001 },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({ amount: '0.000001', exchangeRate: null })
  })

  it('records a NULL rate when the obligation is unusable as a divisor', async () => {
    const h = make({ payer, tx: pendingSalary({ amount: '0' }) })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({ exchangeRate: null })
  })

  it('loads the salary row by its id', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const arg = h.txFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(arg.where)).toEqual([SALARY_ID])
  })

  it('looks the payer up by the named id, or by the caller when none is named', async () => {
    const named = make({ payer })
    await named.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const namedArg = named.usersFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(namedArg.where)).toEqual(['payer-1'])

    const dflt = make()
    await dflt.svc.paySalary(SALARY_ID, personal, ADMIN)
    const dfltArg = dflt.usersFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(dfltArg.where)).toEqual([ADMIN.id])
  })

  it('selects only the id of the flipped row', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(Object.keys(h.returningArgs[0] as object)).toEqual(['id'])
  })

  it('records a NULL rate for a negative obligation instead of a bogus positive ratio', async () => {
    const h = make({ payer, tx: pendingSalary({ amount: '-5' }) })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({ exchangeRate: null })
  })

  it('guards the flip with id, PENDING, not-deleted and the archived-receiver filter', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const params = paramsOf(h.updateWheres[0])
    expect(params).toEqual(expect.arrayContaining([SALARY_ID, 'PENDING']))
    expect(h.salary.salaryReceiverNotArchivedFilter).toHaveBeenCalledTimes(1)
  })

  // SR-795-M-4 (PR #868): the flip binds the snapshot `paidSet` was derived
  // from, so a concurrent edit of the PENDING obligation makes it match zero.
  it('binds the read amount, currency and (copied) notes into the flip', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(paramsOf(h.updateWheres[0])).toEqual(
      expect.arrayContaining([SALARY_ID, 'PENDING', '100.000000', 'USD', 'row-notes']),
    )
  })

  // SR-H-1: the web sends an empty note as null, and null copies the old note like an omitted one.
  it('binds the copied notes when the payment sends them as null', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1', notes: null }, ADMIN)
    expect(paramsOf(h.updateWheres[0])).toContain('row-notes')
  })

  // SR-H-2: "not before the salary date" is checked on the date the payment read, so the claim
  // re-asserts it, NULL-safe and in milliseconds (the column holds microseconds, a JS Date does not).
  it.each([
    ['the read salary date', new Date('2026-09-30T10:20:30.123Z'), '2026-09-30T10:20:30.123Z'],
    ['a NULL salary date', null, null],
  ])('binds %s into the flip', async (_label, txDate, bound) => {
    const h = make({ payer, tx: pendingSalary({ txDate }) })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const claim = dialect.sqlToQuery(h.updateWheres[0] as never)
    const param =
      /date_trunc\('milliseconds', "transactions"\."tx_date"\) IS NOT DISTINCT FROM \$(\d+)/.exec(
        claim.sql,
      )?.[1]
    expect(param).toBeDefined()
    expect(claim.params[Number(param) - 1]).toBe(bound)
  })

  it('binds the read note too when the payment brings its own: both are written', async () => {
    const h = make({ payer })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, payerAdminId: 'payer-1', notes: 'new note' },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({ notes: 'row-notes / new note' })
    expect(paramsOf(h.updateWheres[0])).toContain('row-notes')
  })

  it.each([
    { was: null, sent: 'first note', written: 'first note' },
    { was: '', sent: 'first note', written: 'first note' },
    { was: 'row-notes', sent: '', written: 'row-notes' },
    { was: null, sent: undefined, written: null },
    {
      was: 'a'.repeat(900),
      sent: 'b'.repeat(97),
      written: `${'a'.repeat(900)} / ${'b'.repeat(97)}`,
    },
  ])('note $was, payment note $sent', async ({ was, sent, written }) => {
    const h = make({ payer, tx: { ...pendingSalary(), notes: was } })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1', notes: sent }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({ notes: written })
  })

  it('refuses a note that does not fit behind the first one, before any write', async () => {
    const h = make({ payer, tx: { ...pendingSalary(), notes: 'a'.repeat(900) } })
    await expect(
      h.svc.paySalary(
        SALARY_ID,
        { ...personal, payerAdminId: 'payer-1', notes: 'b'.repeat(98) },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400, response: { code: 'TEXT_TOO_LONG' } })
    expect(h.setCalls).toHaveLength(0)
  })

  it('refuses when a concurrent flip won the race (zero rows), after naming an archive cause first', async () => {
    // "a concurrent flip won" means the row is no longer PENDING by the time we
    // look, which is what makes NOT_PENDING the true cause here (CR-M-1).
    const h = make({
      payer,
      flipRows: [],
      postClaimRow: { status: 'PAID', deletedAt: null },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
    expect(h.salary.assertSalaryReceiverNotArchived).toHaveBeenCalledTimes(2)
    expect(h.lifecycle.safeAutoCreateInvoice).not.toHaveBeenCalled()
    expect(h.auditRows).toHaveLength(0)
  })

  // CR-M-1: a pay racing an AMOUNT EDIT must not claim the row is not pending —
  // it is pending, its snapshot moved. Same code AdminEditService uses.
  it('names a moved snapshot, not a status change, when the row is still PENDING', async () => {
    const h = make({
      payer,
      flipRows: [],
      postClaimRow: { status: 'PENDING', deletedAt: null },
    })
    const error = (await h.svc
      .paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
      .catch((reason: unknown) => reason)) as { response: { code: string; message: string } }
    expect(error.response.code).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
    // QA-MED-2: the right code is not enough — its MESSAGE must also be true here.
    // In this race the row was neither paid nor deleted: it is still PENDING and was
    // merely edited, so a message claiming "paid or deleted" would be a false
    // statement delivered by the very fix that exists to stop one.
    expect(error.response.message).toMatch(/changed while you were working with it/)
    expect(error.response.message).not.toMatch(/paid or deleted/)
    expect(h.lifecycle.safeAutoCreateInvoice).not.toHaveBeenCalled()
  })

  it('names a deleted row as not-pending rather than a moved snapshot', async () => {
    const h = make({
      payer,
      flipRows: [],
      postClaimRow: { status: 'PENDING', deletedAt: new Date('2026-10-01T00:00:00.000Z') },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
  })

  it('names a vanished row as not-pending', async () => {
    const h = make({ payer, flipRows: [], postClaimRow: null })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
  })

  it('refuses when more than one row would be flipped', async () => {
    // More than one row flipped means the write DID land, so the row reads back
    // PAID and NOT_PENDING stays the true cause (CR-M-1).
    const h = make({
      payer,
      flipRows: [{ id: 'a' }, { id: 'b' }],
      postClaimRow: { status: 'PAID', deletedAt: null },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
  })

  it('writes a PAY audit row attributed to the real operator under impersonation', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, IMPERSONATED)
    expect(h.auditRows).toEqual([
      {
        actorId: 'real-admin',
        targetId: SALARY_ID,
        action: 'PAY',
        metadata: expect.objectContaining({
          type: 'SALARY',
          amount: '100.000000',
          currency: 'EUR',
          originalAmount: '100.000000',
          originalCurrency: 'USD',
          exchangeRate: '1.00000000',
          fundingSource: 'ADMIN_PERSONAL',
        }),
      },
    ])
  })

  it('attributes the audit row to the caller when not impersonating', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.auditRows[0]).toMatchObject({ actorId: ADMIN.id })
  })

  it('a failed PAY entry fails the pay inside its transaction: no invoice', async () => {
    const h = make({ payer, auditError: new Error('audit down') })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toThrow('audit down')
    expect(h.lifecycle.safeAutoCreateInvoice).not.toHaveBeenCalled()
  })
})

describe('SalaryPaymentService.paySalary — no company funding (company-account removal S2)', () => {
  it('an absent fundingSource books ADMIN_PERSONAL with the caller as payer', async () => {
    const h = make()
    const res = await h.svc.paySalary(
      SALARY_ID,
      { currency: 'EUR', receiptExternalUrl: 'https://x.io/r' },
      ADMIN,
    )
    expect(res).toEqual({ id: SALARY_ID })
    expect(h.transaction).toHaveBeenCalledTimes(1)
    const lookup = h.usersFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(lookup.where)).toEqual([ADMIN.id])
    expect(h.setCalls[0]).toMatchObject({
      status: 'PAID',
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'EUR',
      senderId: ADMIN.id,
      senderLabel: 'Admin Caller',
    })
    expect(h.auditRows[0]).toMatchObject({
      metadata: { currency: 'EUR', fundingSource: 'ADMIN_PERSONAL' },
    })
  })

  // AC 1: even a stale COMPANY_ACCOUNT that slipped past Zod is paid personally — the currency
  // is not forced to USDT, and neither the company sender label nor the company funding lands.
  it('AC 1: never writes fundingSource=COMPANY_ACCOUNT or the COMPANY sender label', async () => {
    const h = make()
    await h.svc.paySalary(
      SALARY_ID,
      {
        fundingSource: 'COMPANY_ACCOUNT' as never,
        currency: 'UAH',
        receiptExternalUrl: 'https://x.io/r',
        txHash: HASH,
      },
      ADMIN,
    )
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(h.setCalls).toHaveLength(1)
    const set = h.setCalls[0]!
    expect(set).toMatchObject({
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'UAH',
      senderId: ADMIN.id,
      senderLabel: 'Admin Caller',
      txHash: HASH,
    })
    expect(set.fundingSource).not.toBe('COMPANY_ACCOUNT')
    expect(set.senderLabel).not.toBe('COMPANY')
    expect(h.auditRows[0]).toMatchObject({ metadata: { fundingSource: 'ADMIN_PERSONAL' } })
  })

  it('a USDT payment with an explorer link books USDT from the personal payer', async () => {
    const h = make()
    await h.svc.paySalary(
      SALARY_ID,
      { fundingSource: 'ADMIN_PERSONAL', currency: 'USDT', receiptExternalUrl: EXPLORER_URL },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'USDT',
      senderId: ADMIN.id,
    })
  })
})
