import type { TransactionDto } from '@crm/shared'
import { receiptFields } from './components/ReceiptInput'
import { expenseScopeFields } from './components/dialogs/create-transaction/shared'
import type { CreateDraft } from './create-drafts'
import {
  CLOCK_MARGIN_MS,
  isSameDay,
  isSameMoney,
  optimisticRowId,
  type ListedRow,
} from './draft-view'

/** A list row for a create that is on its way, under the names its server row will carry. */
function optimisticRow(draft: CreateDraft): TransactionDto {
  const at = new Date(draft.sentAt).toISOString()
  const { form, names, type } = draft
  const isExpense = type === 'EXPENSE'
  const isIncome = type.endsWith('_INCOME')
  return {
    id: optimisticRowId(draft.id),
    type,
    // Never shown: the row says «Зберігаємо», and a list narrowed by status leaves it out.
    status: 'PAID',
    amount: String(draft.amount),
    currency: draft.currency,
    senderId: null,
    senderLabel: null,
    senderName: null,
    receiverId: isExpense ? null : form.receiverId || (isIncome ? draft.userId : null),
    receiverLabel: isExpense ? form.category : null,
    receiverName: isExpense ? null : names.receiver,
    projectId: names.project === null ? null : form.projectId,
    projectName: names.project,
    payoutRequestId: null,
    seniorSharePercent: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: form.notes || null,
    salaryMonth: type === 'SALARY' ? form.salaryMonth : null,
    txDate: form.txDate ? `${form.txDate}T12:00:00.000Z` : null,
    createdBy: draft.userId,
    txFromAddress: null,
    createdAt: at,
    updatedAt: at,
  }
}

const CONTENT_FIELDS = [
  'createdBy',
  'receiverId',
  'receiverLabel',
  'projectId',
  'notes',
  'salaryMonth',
  'receiptDocumentId',
  'receiptExternalUrl',
  'expenseScope',
  'expenseCategory',
] as const

/** Everything else the row carries is what the draft sent. `isMasked`: `null` may hide a value. */
function isSameContent(tx: ListedRow, draft: CreateDraft, isMasked: boolean): boolean {
  const { form, type } = draft
  const sent: Partial<TransactionDto> = {
    ...optimisticRow(draft),
    ...receiptFields(form.receipt),
    ...(type === 'EXPENSE' && {
      // The server files an expense without a category of its own under OTHER.
      expenseCategory: 'OTHER',
      ...expenseScopeFields(
        form.expenseScope,
        form.projectId,
        form.receiverId,
        form.expenseCategory,
      ),
    }),
  }
  return CONTENT_FIELDS.every((field) => {
    const listed = tx[field]
    // The project of a salary comes from the server, not from the form.
    if (listed === undefined || (field === 'projectId' && type === 'SALARY')) return true
    return (listed === null && isMasked) || listed === (sent[field] ?? null)
  })
}

/**
 * The optimistic rows of a list. Never two rows for one create: a refetch that already holds the
 * server row takes the optimistic one away, by its id once the answer came. Before that by
 * everything the row carries: the money, the day, the creator, the receiver, the project, the
 * receipt and the other content, written since the first send of the key. Only a twin that is the same in all of it
 * hides the save, and then the pill still shows it; a doubled row never appears.
 */
export function optimisticRows(
  drafts: readonly CreateDraft[],
  listed: readonly ListedRow[],
  /** A listed row may have `null` where the draft has a value (a MANAGER): that is no difference. */
  isMasked = false,
): TransactionDto[] {
  const isListed = (draft: CreateDraft) =>
    draft.phase === 'saved'
      ? listed.some((tx) => tx.id === draft.savedId)
      : listed.some(
          (tx) =>
            isSameMoney(tx, draft) &&
            isSameDay(tx, draft) &&
            Date.parse(tx.createdAt) >= draft.firstSentAt - CLOCK_MARGIN_MS &&
            isSameContent(tx, draft, isMasked),
        )
  return drafts
    .filter((d) => (d.phase === 'saving' || d.phase === 'saved') && !isListed(d))
    .map(optimisticRow)
}
