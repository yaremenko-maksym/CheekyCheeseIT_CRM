import type { QueryClient } from '@tanstack/react-query'
import { msg } from '@lingui/core/macro'
import { toast } from 'sonner'
import {
  formatMoney,
  type AdminUpdateTransactionDto,
  type Locale,
  type TransactionDto,
} from '@crm/shared'
import { i18n } from '@/lib/i18n'
import { snackbar, undoToast } from '@/lib/undo-toast'
import { financeApi } from '../../../api'
import { typeLabelMessage } from '../../../constants'
import {
  asSent,
  editFormOf,
  hasStoredReceipt,
  isOvertaken,
  undoRequest,
  type EditKind,
  type EditRequest,
} from '../../../edit-request'
import { sendEdit } from '../../../edit-writes'
import { viewerSign, type SignedRow, type Viewer } from '../../../list-view'
import { RowChangedError } from '../../../row-writes'
import { openSavedRow } from '../../../open-saved-row'
import type { Currency } from '../create-transaction/shared'

/** «+1 250,50 USD» of a stored row, with the sign the list row shows this viewer. */
export const rowMoney = (
  tx: SignedRow & Pick<TransactionDto, 'amount' | 'currency'>,
  viewer: Viewer,
  locale: Locale,
  { amount, currency }: { amount: number | string; currency: string } = tx,
  decimals?: number,
): string =>
  `${viewerSign(tx, viewer)}${formatMoney(Number(amount), currency as Currency, locale, decimals)}`

const KEYS: Record<EditKind, string[][]> = {
  admin: [['finance-summary'], ['invoices'], ['documents'], ['admin', 'summary']],
  senior: [['finance-summary'], ['senior', 'summary']],
  receipt: [],
}

/** The saved row is in every list at once: the next edit starts from it, not from an older copy. */
export function refreshEdited(
  qc: QueryClient,
  kind: EditKind,
  id: string,
  now: TransactionDto | null,
): void {
  if (now) {
    qc.setQueriesData({ queryKey: ['transactions'] }, (rows: unknown) =>
      Array.isArray(rows)
        ? rows.map((row: TransactionDto) => (row.id === id ? { ...row, ...now } : row))
        : rows,
    )
    qc.setQueryData(['transaction', id], now)
  }
  for (const queryKey of [['transactions'], ['transaction', id], ...KEYS[kind]])
    void qc.invalidateQueries({ queryKey })
}

interface Saved {
  kind: EditKind
  before: TransactionDto
  request: EditRequest
  now: TransactionDto
  viewer: Viewer & { id: string }
  refresh: (now: TransactionDto | null) => void
  locale: Locale
}

const nameOf = (tx: TransactionDto, viewer: Viewer, locale: Locale): string =>
  `${i18n._(typeLabelMessage(tx.type))} ${rowMoney(tx, viewer, locale)}`

/** Says what is known of an edit whose row the person can no longer read. */
export function tellGone(
  tx: TransactionDto,
  isRefused: boolean,
  viewer: Viewer,
  locale: Locale,
): void {
  const what = nameOf(tx, viewer, locale)
  toast.warning(
    i18n._(
      isRefused
        ? msg`Транзакція більше недоступна. Зміни не збережено. ${what}`
        : msg`Транзакція більше недоступна. Невідомо, чи збережено зміни. ${what}`,
    ),
    { duration: 10_000 },
  )
}

/** Says that an edit is saved, with the way back where there is one. */
export function tellSaved({ kind, before, request, now, viewer, refresh, locale }: Saved): void {
  const what = nameOf(now, viewer, locale)
  // The edit is saved, but its invoice is not in step with it: the server says which way out there is.
  // Named: by the time it comes another transaction can be open.
  if (now.invoiceReissueIncomplete === 'SELF_REPAIRABLE')
    toast.warning(i18n._(msg`Рахунок не перевипущено. Збережіть транзакцію ще раз.`), {
      description: what,
    })
  else if (now.invoiceReissueIncomplete === 'MANUAL_CHECK')
    toast.warning(i18n._(msg`Рахунок розійшовся із сумою. Потрібна ручна звірка.`), {
      description: what,
    })

  const undo = kind === 'admin' ? undoRequest(before, request as AdminUpdateTransactionDto) : null
  if (undo) {
    const ours = asSent(now, request as AdminUpdateTransactionDto)
    undoToast({
      message: msg`Зміни збережено. ${what}`,
      undo: async () => {
        // A failed undo stays with the pill and the row, like every edit that did not land.
        await sendEdit(viewer.id, {
          kind,
          tx: ours,
          request: undo,
          form: { ...editFormOf(ours), ...detailsOf(before, undo) },
          run: async () => {
            // Stryker disable next-line ArrowFunction: no row is no row, `null` or `undefined`.
            const current = await financeApi.getTransaction(now.id).catch(() => null)
            if (!current || isOvertaken(undo, ours, current)) throw new RowChangedError()
            return financeApi.adminUpdateTransaction(now.id, undo)
          },
          isFirstSend: false,
          refresh,
          onSaved: () => snackbar({ message: msg`Зміни скасовано. ${what}` }),
          onGone: (isRefused) => tellGone(ours, isRefused, viewer, locale),
        })
      },
    })
    return
  }
  snackbar({
    message:
      kind !== 'receipt'
        ? msg`Зміни збережено. ${what}`
        : hasStoredReceipt(before)
          ? msg`Чек замінено. ${what}`
          : msg`Чек прикріплено. ${what}`,
    action: { label: msg`Відкрити`, run: () => openSavedRow(now.id, viewer.id) },
  })
}

/** The fields of the form an undo puts back, as they were. */
function detailsOf(before: TransactionDto, undo: AdminUpdateTransactionDto) {
  const { notes, category, salaryMonth, txDate } = editFormOf(before)
  const details = { notes, category, salaryMonth, txDate }
  return Object.fromEntries(Object.entries(details).filter(([field]) => field in undo))
}
