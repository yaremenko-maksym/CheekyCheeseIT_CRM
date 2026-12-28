import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { emptyReceiptState } from '../components/ReceiptInput'
import {
  adminEditRequest,
  asSent,
  editFormOf,
  editOutcome,
  hasStoredReceipt,
  isDateReasonRequired,
  isEdited,
  isMoneyEdit,
  isOvertaken,
  receiptPatch,
  seniorEditRequest,
  storedFields,
  undoRequest,
  type EditForm,
} from '../edit-request'

const row = (over: Partial<TransactionDto> = {}) =>
  ({
    id: 'tx-1',
    type: 'EXPENSE',
    status: 'PENDING',
    amount: '1200.500000',
    currency: 'USD',
    notes: 'Старі',
    receiverLabel: 'Оренда',
    salaryMonth: null,
    receiptDocumentId: null,
    receiptExternalUrl: 'http://old.example/receipt',
    txDate: '2026-11-09T00:00:00.000Z',
    createdAt: '2026-11-09T10:00:00.000Z',
    updatedAt: '2026-11-09T10:00:00.000Z',
    ...over,
  }) as TransactionDto

const formOf = (tx: TransactionDto, over: Partial<EditForm> = {}) => ({
  ...editFormOf(tx),
  ...over,
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-11T12:00:00.000Z'))
})
afterEach(() => vi.useRealTimers())

describe('the form', () => {
  it('opens with the stored values, and an absent one as an empty field', () => {
    expect(editFormOf(row())).toEqual({
      amount: '1200.5',
      currency: 'USD',
      notes: 'Старі',
      category: 'Оренда',
      salaryMonth: '',
      txDate: '2026-11-09',
      dateReason: '',
      receipt: null,
    })
    const bare = editFormOf(row({ notes: null, receiverLabel: null, salaryMonth: '2026-10' }))
    expect(bare).toMatchObject({ notes: '', category: '', salaryMonth: '2026-10' })
  })

  it('counts as edited by any one field, and not when it is put back', () => {
    const opened = editFormOf(row())
    expect(isEdited({ ...opened }, opened)).toBe(false)
    expect(isEdited({ ...opened, notes: 'Нові' }, opened)).toBe(true)
    expect(isEdited({ ...opened, receipt: 'removed' }, opened)).toBe(true)
  })
})

describe('only what the person changed is sent', () => {
  it('nothing changed: an empty request', () => {
    const paid = row({ type: 'SALARY', salaryMonth: '2026-13' })
    expect(adminEditRequest(paid, editFormOf(paid), 'v1')).toEqual({})
    expect(seniorEditRequest(row(), editFormOf(row()))).toEqual({})
  })

  it('an empty stored note stays unsent', () => {
    const tx = row({ notes: null })
    expect(adminEditRequest(tx, editFormOf(tx))).toEqual({})
  })

  it.each([
    ['admin', adminEditRequest],
    ['senior', seniorEditRequest],
  ] as const)('%s: an amount and its currency go together, whichever changed', (_, requestOf) => {
    const tx = row({ type: 'SENIOR_INCOME' })
    const sent = (over: Partial<EditForm>) => requestOf(tx, formOf(tx, over))
    expect(sent({ amount: '5' })).toEqual({ amount: 5, currency: 'USD' })
    expect(sent({ currency: 'EUR' })).toEqual({ amount: 1200.5, currency: 'EUR' })
    expect(sent({ amount: '5', currency: 'EUR' })).toEqual({ amount: 5, currency: 'EUR' })
    // The stored amount written another way is no change.
    expect(sent({ amount: '1 200,50', notes: 'N' })).toEqual({ notes: 'N' })
  })

  it('each field alone', () => {
    const tx = row()
    const sent = (over: Partial<EditForm>) => adminEditRequest(tx, formOf(tx, over))
    expect(sent({ amount: '1 250,75' })).toEqual({ amount: 1250.75, currency: 'USD' })
    expect(sent({ currency: 'EUR' })).toEqual({ amount: 1200.5, currency: 'EUR' })
    expect(sent({ notes: 'Нові' })).toEqual({ notes: 'Нові' })
    expect(sent({ notes: '' })).toEqual({ notes: null })
    expect(sent({ category: 'Збір' })).toEqual({ category: 'Збір' })
    expect(sent({ receipt: 'removed' })).toEqual({
      receiptDocumentId: null,
      receiptExternalUrl: null,
    })
    expect(sent({ txDate: '2026-11-08', dateReason: ' помилка ' })).toEqual({
      txDate: '2026-11-08',
      backdateReason: 'помилка',
    })
    expect(sent({ dateReason: 'без зміни дня' })).toEqual({})
  })

  it('the category belongs to an expense, the month to a salary', () => {
    const income = row({ type: 'ADMIN_INCOME' })
    expect(adminEditRequest(income, formOf(income, { category: 'X' }))).toEqual({})
    const bare = row({ receiverLabel: null })
    expect(adminEditRequest(bare, editFormOf(bare))).toEqual({})
    const salary = row({ type: 'SALARY', salaryMonth: '2026-10' })
    expect(adminEditRequest(salary, formOf(salary, { salaryMonth: '2026-11' }))).toEqual({
      salaryMonth: '2026-11',
    })
  })

  it('the token of the preview goes with a changed amount only', () => {
    const tx = row()
    expect(adminEditRequest(tx, formOf(tx, { amount: '5' }), 'v1')).toEqual({
      amount: 5,
      currency: 'USD',
      cascadeVersion: 'v1',
    })
    expect(adminEditRequest(tx, formOf(tx, { currency: 'EUR' }), 'v1')).toEqual({
      amount: 1200.5,
      currency: 'EUR',
    })
    expect(adminEditRequest(tx, formOf(tx, { notes: 'N' }), 'v1')).toEqual({ notes: 'N' })
  })

  it('a senior sends the amount, the currency, the notes and the receipt', () => {
    const tx = row({ type: 'SENIOR_INCOME' })
    const form = formOf(tx, { amount: '7', notes: 'N', category: 'X', txDate: '2026-11-01' })
    expect(seniorEditRequest(tx, form)).toEqual({ amount: 7, currency: 'USD', notes: 'N' })
  })
})

describe('the receipt', () => {
  const url = (externalUrl: string) => ({
    ...emptyReceiptState(),
    mode: 'url' as const,
    externalUrl,
  })
  const doc = (documentId: string) => ({ ...emptyReceiptState(), documentId })

  it('untouched, or «Замінити» with nothing chosen: it stays', () => {
    expect(receiptPatch(row(), null)).toBeNull()
    expect(receiptPatch(row(), emptyReceiptState())).toBeNull()
  })
  it('chosen: one of the two, the other null', () => {
    expect(receiptPatch(row(), doc('d1'))).toEqual({
      receiptDocumentId: 'd1',
      receiptExternalUrl: null,
    })
    expect(receiptPatch(row(), url('https://a.example/1'))).toEqual({
      receiptDocumentId: null,
      receiptExternalUrl: 'https://a.example/1',
    })
  })
  it('the stored one typed again is no change; the same link instead of a file is', () => {
    expect(receiptPatch(row(), url('http://old.example/receipt'))).toBeNull()
    const both = row({ receiptDocumentId: 'd1' })
    expect(receiptPatch(both, url('http://old.example/receipt'))).not.toBeNull()
    expect(
      receiptPatch(row({ receiptDocumentId: 'd1', receiptExternalUrl: null }), doc('d1')),
    ).toBe(null)
  })
  it('is stored as a file or as a link', () => {
    expect(hasStoredReceipt(row())).toBe(true)
    expect(hasStoredReceipt(row({ receiptExternalUrl: null, receiptDocumentId: 'd' }))).toBe(true)
    expect(hasStoredReceipt(row({ receiptExternalUrl: null }))).toBe(false)
  })
})

it('money is the amount or the currency', () => {
  expect(isMoneyEdit({ amount: 5 })).toBe(true)
  expect(isMoneyEdit({ amount: 5, currency: 'EUR' })).toBe(true)
  expect(isMoneyEdit({ notes: 'N' })).toBe(false)
})

describe('the reason of a moved date', () => {
  it('is required only past the 31 days of the server', () => {
    expect(isDateReasonRequired(row(), '2026-10-11')).toBe(false)
    expect(isDateReasonRequired(row(), '2026-10-10')).toBe(true)
    expect(isDateReasonRequired(row(), '')).toBe(false)
  })
  it('an old day that is not moved needs none', () => {
    expect(isDateReasonRequired(row({ txDate: '2025-01-05T00:00:00.000Z' }), '2025-01-05')).toBe(
      false,
    )
  })
})

describe('taking a details edit back', () => {
  it('puts the stored values back', () => {
    const tx = row({ type: 'SALARY', salaryMonth: '2026-10', notes: null })
    const sent = {
      notes: 'N',
      salaryMonth: '2026-11',
      category: 'X',
      txDate: '2026-11-01',
      backdateReason: 'r',
    }
    expect(undoRequest(tx, sent)).toEqual({
      notes: null,
      salaryMonth: '2026-10',
      category: 'Оренда',
      txDate: '2026-11-09',
    })
  })
  it.each([
    ['money', { amount: 5, notes: 'N' }, {}],
    ['a receipt', { receiptDocumentId: null, receiptExternalUrl: null }, {}],
    ['an empty category', { category: 'X' }, { receiverLabel: null }],
    ['a month the API refuses', { salaryMonth: '2026-11' }, { salaryMonth: '2026-13' }],
    ['a longer month text', { salaryMonth: '2026-11' }, { salaryMonth: 'x2026-10' }],
    ['another longer month text', { salaryMonth: '2026-11' }, { salaryMonth: '2026-101' }],
    ['no month', { salaryMonth: '2026-11' }, { salaryMonth: null }],
    ['a day past the window', { txDate: '2026-11-10' }, { txDate: '2026-10-10T00:00:00.000Z' }],
    ['nothing', {}, {}],
  ] as const)('not for %s', (_name, sent, over) => {
    expect(undoRequest(row(over as Partial<TransactionDto>), sent)).toBeNull()
  })
  it.each(['2026-03', '2026-12'])('the month %s can be put back', (salaryMonth) => {
    expect(undoRequest(row({ salaryMonth }), { salaryMonth: '2026-11' })).toEqual({ salaryMonth })
  })
  it('the last day of the window can be put back', () => {
    const tx = row({ txDate: '2026-10-11T00:00:00.000Z' })
    expect(undoRequest(tx, { txDate: '2026-11-10' })).toEqual({ txDate: '2026-10-11' })
  })
})

describe('what became of an edit without an answer', () => {
  const later = { updatedAt: '2026-11-11T12:00:00.000Z' }
  const outcome = (request: object, now: Partial<TransactionDto>, before = row()) =>
    editOutcome({ kind: 'admin', request, tx: before }, { ...before, ...now })

  it('the row was not touched: nothing was saved', () => {
    expect(outcome({ notes: 'N' }, {})).toBe('unchanged')
  })
  it('every sent field is there: saved, whatever way the row spells it', () => {
    const request = {
      amount: 1250.5,
      cascadeVersion: 'v1',
      notes: null,
      category: 'Збір',
      txDate: '2026-11-08',
      backdateReason: 'r',
      receiptDocumentId: 'd1',
      receiptExternalUrl: null,
    }
    const now = {
      ...later,
      amount: '1250.500000',
      notes: '',
      receiverLabel: 'Збір',
      txDate: '2026-11-08T00:00:00.000Z',
      receiptDocumentId: 'd1',
      receiptExternalUrl: null,
    }
    expect(outcome(request, now)).toBe('saved')
    for (const field of ['amount', 'notes', 'receiverLabel', 'txDate', 'receiptDocumentId'])
      expect(outcome(request, { ...now, [field]: '2026-01-01T00:00:00.000Z' })).toBe('check')
  })
  it('the row changed and holds none of it, or nothing was sent: it is shown', () => {
    expect(outcome({ notes: 'N' }, { ...later, amount: '5' })).toBe('check')
    expect(outcome({}, later)).toBe('check')
  })
  it('a new currency with another amount than the sent one is not what was saved', () => {
    const before = row({ type: 'SENIOR_INCOME', status: 'REJECTED' })
    const form = formOf(before, { currency: 'EUR' })
    const now = { ...before, ...later, status: 'PENDING' as const, currency: 'EUR' as const }
    for (const [kind, request] of [
      ['admin', adminEditRequest(before, form)],
      ['senior', seniorEditRequest(before, form)],
    ] as const) {
      expect(editOutcome({ kind, request, tx: before }, now)).toBe('saved')
      expect(editOutcome({ kind, request, tx: before }, { ...now, amount: '5' })).toBe('check')
    }
  })
  it('a resubmitted income has also left its status', () => {
    const before = row({ status: 'REJECTED' })
    const senior = (request: object, now: Partial<TransactionDto>) =>
      editOutcome({ kind: 'senior', request, tx: before }, { ...before, ...later, ...now })
    expect(senior({ notes: 'N' }, { notes: 'N', status: 'PENDING' })).toBe('saved')
    expect(senior({}, { status: 'VALIDATED' })).toBe('saved')
    expect(senior({ notes: 'N' }, { notes: 'N' })).toBe('check')
  })
  it('the token and the reason are no fields of the row', () => {
    expect(storedFields({ amount: 5, cascadeVersion: 'v', backdateReason: 'r' })).toEqual([
      ['amount', 5],
    ])
  })
})

describe('asSent', () => {
  it('the row as the save left it, whatever its answer held', () => {
    const answer = row({ notes: 'theirs', receiverLabel: 'theirs', txDate: '2026-11-01' })
    const request = { notes: null, category: 'Офіс', txDate: '2026-11-08', backdateReason: 'r' }
    expect(asSent(answer, request)).toEqual({
      ...answer,
      notes: null,
      receiverLabel: 'Офіс',
      txDate: '2026-11-08',
    })
    expect(asSent(answer, { salaryMonth: '2026-10' })).toEqual({
      ...answer,
      salaryMonth: '2026-10',
    })
  })
})

describe('isOvertaken', () => {
  const saved = row({ notes: 'a', receiverLabel: 'b', txDate: '2026-11-09T00:00:00.000Z' })

  it('one overtaken field of two is enough', () => {
    const request = { notes: 'x', category: 'y' }
    expect(isOvertaken(request, saved, { ...saved, notes: 'c' })).toBe(true)
    expect(isOvertaken(request, saved, { ...saved, receiverLabel: 'c' })).toBe(true)
    expect(isOvertaken(request, saved, { ...saved, currency: 'EUR' })).toBe(false)
  })

  it('a date is compared as a day', () => {
    const request = { txDate: '2026-11-08' }
    expect(isOvertaken(request, saved, { ...saved, txDate: '2026-11-10T00:00:00.000Z' })).toBe(true)
    expect(isOvertaken(request, saved, { ...saved, notes: 'c' })).toBe(false)
  })
})
