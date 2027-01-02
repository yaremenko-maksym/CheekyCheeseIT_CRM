/**
 * SalaryPaymentService — unit-level (doubles for db, salary collaborator,
 * lifecycle and receipt helpers).
 *
 * `paySalary` returns the paid row id; the viewer-scoped read-back stays on
 * TransactionsService. This file pins the role gate and the pre-write
 * refusals. Siblings over the same harness: salary-payment.flip.spec.ts (the
 * row the payment writes, its invoice and audit side effects),
 * salary-payment.onchain-claim.spec.ts (the on-chain hash claim) and
 * salary-payment.accrual.spec.ts (monthly accrual and backfill).
 */
import { ForbiddenException } from '@nestjs/common'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ADMIN,
  installSalaryPaymentHooks,
  make,
  pendingSalary,
  personal,
  SALARY_ID,
  SENIOR,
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
  it('refuses SENIOR, JUNIOR, HR and DROP before reading the db', async () => {
    for (const role of ['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const) {
      const h = make()
      await expect(
        h.svc.paySalary(SALARY_ID, personal, { ...SENIOR, role }),
      ).rejects.toBeInstanceOf(ForbiddenException)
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
