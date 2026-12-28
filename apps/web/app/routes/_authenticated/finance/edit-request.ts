import {
  BACKDATE_LIMIT_DAYS,
  amountsDiffer,
  kyivToday,
  type AdminUpdateTransactionDto,
  type AttachReceiptDto,
  type TransactionDto,
  type UpdateSeniorIncomeDto,
} from '@crm/shared'
import { amountFieldText, parseStrictAmount } from '@/lib/utils'
import { changedSalaryMonth } from './components/dialogs/changed-salary-month'
import { changedTxDatePayload, storedTxDate } from './components/dialogs/changed-tx-date'
import type { Currency } from './components/dialogs/create-transaction/shared'
import type { ReceiptState } from './components/ReceiptInput'

/** What the edit of an existing transaction holds; each kind of edit offers its own part of it. */
export interface EditForm {
  amount: string
  currency: Currency
  notes: string
  category: string
  salaryMonth: string
  txDate: string
  dateReason: string
  /** `null`: the stored receipt stays as it is. */
  receipt: null | 'removed' | ReceiptState
}

export type EditKind = 'admin' | 'senior' | 'receipt'
export type EditRequest = AdminUpdateTransactionDto | UpdateSeniorIncomeDto | AttachReceiptDto

export const editFormOf = (tx: TransactionDto): EditForm => ({
  amount: amountFieldText(tx.amount),
  currency: tx.currency as Currency,
  notes: tx.notes ?? '',
  category: tx.receiverLabel ?? '',
  salaryMonth: tx.salaryMonth ?? '',
  txDate: storedTxDate(tx),
  dateReason: '',
  receipt: null,
})

/** «Замінити» was pressed and nothing is chosen yet: the stored receipt stays. */
export const isNothingChosen = (receipt: ReceiptState): boolean =>
  !receipt.file && !receipt.documentId && !receipt.externalUrl

export const isEdited = (form: EditForm, opened: EditForm): boolean =>
  (Object.keys(opened) as (keyof EditForm)[]).some((field) =>
    field === 'receipt'
      ? form.receipt === 'removed' || (form.receipt !== null && !isNothingChosen(form.receipt))
      : form[field] !== opened[field],
  )

export const hasStoredReceipt = (tx: TransactionDto): boolean =>
  !!(tx.receiptDocumentId || tx.receiptExternalUrl)

/** The receipt the save leaves, or `null` when it leaves the stored one. */
export function receiptPatch(
  tx: TransactionDto,
  receipt: EditForm['receipt'],
): { receiptDocumentId: string | null; receiptExternalUrl: string | null } | null {
  if (receipt === null) return null
  const next =
    receipt === 'removed'
      ? { receiptDocumentId: null, receiptExternalUrl: null }
      : {
          receiptDocumentId: receipt.documentId,
          receiptExternalUrl: receipt.externalUrl || null,
        }
  const isEmpty = !next.receiptDocumentId && !next.receiptExternalUrl
  // «Замінити» was pressed and nothing was chosen: only an explicit removal takes a receipt away.
  if (isEmpty && receipt !== 'removed') return null
  const isSame =
    next.receiptDocumentId === (tx.receiptDocumentId ?? null) &&
    next.receiptExternalUrl === (tx.receiptExternalUrl ?? null)
  return isSame ? null : next
}

const isAmountEdited = (tx: TransactionDto, form: EditForm): boolean =>
  amountsDiffer(parseStrictAmount(form.amount), Number(tx.amount))

/**
 * Only what differs from the row the form was filled from; the API leaves an absent field alone. The
 * amount and its currency go together: one alone would join the stored other half, which can be newer
 * than the one on the screen.
 */
function commonPatch(tx: TransactionDto, form: EditForm) {
  return {
    ...((isAmountEdited(tx, form) || form.currency !== tx.currency) && {
      amount: parseStrictAmount(form.amount),
      currency: form.currency,
    }),
    ...(form.notes !== (tx.notes ?? '') && { notes: form.notes || null }),
    ...receiptPatch(tx, form.receipt),
  }
}

export const seniorEditRequest = (tx: TransactionDto, form: EditForm): UpdateSeniorIncomeDto =>
  commonPatch(tx, form)

export function adminEditRequest(
  tx: TransactionDto,
  form: EditForm,
  /** The token of the plan on screen, given only when it was made for the amount in the form. */
  cascadeVersion?: string,
): AdminUpdateTransactionDto {
  const salaryMonth = changedSalaryMonth(tx, form.salaryMonth)
  return {
    ...commonPatch(tx, form),
    ...(isAmountEdited(tx, form) && cascadeVersion && { cascadeVersion }),
    ...(tx.type === 'EXPENSE' &&
      form.category !== (tx.receiverLabel ?? '') && { category: form.category }),
    ...(salaryMonth !== undefined && { salaryMonth }),
    ...changedTxDatePayload(tx, form.txDate, form.dateReason),
  }
}

export const isEmptyRequest = (request: EditRequest): boolean => Object.keys(request).length === 0

export const isMoneyEdit = (request: EditRequest): boolean => 'amount' in request

/** Days before today in Kyiv; the server's window is counted in the same business days. */
const daysAgo = (day: string): number =>
  Math.round((Date.parse(kyivToday()) - Date.parse(day)) / 86_400_000)

/** The server asks for the reason of a date moved further back than its window. */
export const isDateReasonRequired = (tx: TransactionDto, txDate: string): boolean =>
  // An empty date is no number of days ago, so it asks for nothing.
  txDate !== storedTxDate(tx) && daysAgo(txDate) > BACKDATE_LIMIT_DAYS

/**
 * The request that takes a saved details edit back, or `null` when there is no way: money and
 * receipts have their own rules, and the API takes neither an empty category or month nor an old
 * date without a reason.
 */
export function undoRequest(
  before: TransactionDto,
  sent: AdminUpdateTransactionDto,
): AdminUpdateTransactionDto | null {
  const fields = Object.keys(sent).filter((field) => field !== 'backdateReason')
  const undo: AdminUpdateTransactionDto = {}
  for (const field of fields) {
    if (field === 'notes') undo.notes = before.notes
    else if (field === 'category' && before.receiverLabel) undo.category = before.receiverLabel
    else if (field === 'salaryMonth' && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(before.salaryMonth)))
      undo.salaryMonth = before.salaryMonth!
    else if (field === 'txDate' && daysAgo(storedTxDate(before)) <= BACKDATE_LIMIT_DAYS)
      undo.txDate = storedTxDate(before)
    else return null
  }
  return fields.length > 0 ? undo : null
}

/** The row as a details save left it. Its answer is read apart, so it may already hold a newer value. */
export function asSent(answer: TransactionDto, sent: AdminUpdateTransactionDto): TransactionDto {
  const { notes, category, salaryMonth, txDate } = sent
  return {
    ...answer,
    ...(notes !== undefined && { notes }),
    ...(category !== undefined && { receiverLabel: category }),
    ...(salaryMonth !== undefined && { salaryMonth }),
    ...(txDate !== undefined && { txDate }),
  }
}

/** One form for what a request sends and what the row holds for the same field. */
function plain(field: string, value: unknown): string {
  if (value == null) return ''
  return field === 'amount' ? Number(value).toFixed(6) : String(value)
}

function stored(tx: TransactionDto, field: string): string {
  if (field === 'txDate') return storedTxDate(tx)
  if (field === 'category') return plain(field, tx.receiverLabel)
  return plain(field, tx[field as keyof TransactionDto])
}

/** Whether a field this request would write holds another value than the one `saved` left in it. */
export const isOvertaken = (
  request: EditRequest,
  saved: TransactionDto,
  now: TransactionDto,
): boolean => Object.keys(request).some((field) => stored(now, field) !== stored(saved, field))

/** Sent with a value, but never stored in the row. */
const NOT_STORED = new Set(['cascadeVersion', 'backdateReason'])

export const storedFields = (request: EditRequest): [field: string, value: unknown][] =>
  Object.entries(request).filter(([field]) => !NOT_STORED.has(field))

/**
 * - `saved`: the row holds everything that was sent;
 * - `unchanged`: the row is as it was before;
 * - `check`: some of it, or somebody changed the row meanwhile.
 */
export type EditOutcome = 'saved' | 'unchanged' | 'check'

/** What became of an edit whose answer was lost, read from the row as it is now. */
export function editOutcome(
  { kind, request, tx: before }: { kind: EditKind; request: EditRequest; tx: TransactionDto },
  now: TransactionDto,
): EditOutcome {
  if (now.updatedAt === before.updatedAt) return 'unchanged'
  const hasAll = storedFields(request).every(
    ([field, value]) => stored(now, field) === plain(field, value),
  )
  // Every resubmitted income leaves «Відхилено», also one sent again without a change.
  const isTaken =
    kind === 'senior' ? now.status !== before.status : storedFields(request).length > 0
  return hasAll && isTaken ? 'saved' : 'check'
}
