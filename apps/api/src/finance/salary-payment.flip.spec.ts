/**
 * SalaryPaymentService.paySalary — the exact row written by the PENDING to PAID flip (ADMIN_PERSONAL
 * only, company-account removal S2), what the flip is guarded by, and the post-commit invoice and
 * audit side effects. Harness and mocks as in salary-payment.service.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'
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
