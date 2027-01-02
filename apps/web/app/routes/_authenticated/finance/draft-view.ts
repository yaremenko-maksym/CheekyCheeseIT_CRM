import { formatMoney, transactionBusinessDay, type Locale, type TransactionDto } from '@crm/shared'
import type { Currency, DialogTxType } from './components/dialogs/create-transaction/shared'
import type { CreateDraft } from './create-drafts'

/** The sign of a draft, which has no parties yet: incomes come in, every other created kind goes out. */
export const signedAmount = (type: DialogTxType, amount: number): number =>
  type.endsWith('_INCOME') ? amount : -amount

/** «−1 250,50 USD»: the sign is a glyph of its own (U+2212), so it never reads as a hyphen. */
export const signedMoney = (
  signed: number,
  currency: Currency,
  locale: Locale,
  decimals?: number,
): string => `${signed < 0 ? '−' : '+'}${formatMoney(Math.abs(signed), currency, locale, decimals)}`

/** An unsaved amount as its person reads it: a MANAGER sees no sign, as on his saved rows. */
export const viewerMoney = (
  signed: number,
  currency: Currency,
  locale: Locale,
  role: string | undefined,
): string =>
  role === 'MANAGER'
    ? formatMoney(Math.abs(signed), currency, locale)
    : signedMoney(signed, currency, locale)

export const draftMoney = (
  draft: Pick<CreateDraft, 'type' | 'amount' | 'currency'>,
  locale: Locale,
  role: string | undefined,
): string => viewerMoney(signedAmount(draft.type, draft.amount), draft.currency, locale, role)

/** «14:32» on the device's clock. */
export const clock = (at: number, locale: Locale): string =>
  new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at)

const OPTIMISTIC = 'draft:'
/** The draft behind an optimistic row; `null` for a row of the server. */
export const draftIdOfRow = (rowId: string): string | null =>
  rowId.startsWith(OPTIMISTIC) ? rowId.slice(OPTIMISTIC.length) : null

/** The focusable part of a listed row: the table row itself, or the button of a list row. */
export function txRowControl(rowId: string): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(`[data-tx-id="${CSS.escape(rowId)}"]`)
  // A swipe tile comes before the row in the page, but the keyboard skips it.
  return row && !row.matches('tr') ? row.querySelector('button:not([tabindex="-1"])') : row
}
export const optimisticRowId = (draftId: string): string => `${OPTIMISTIC}${draftId}`

/** A device clock may run ahead of the server's. */
export const CLOCK_MARGIN_MS = 5 * 60_000

/** A row as far as its list carries it: a field that is absent says nothing. */
export type ListedRow = Pick<TransactionDto, 'id' | 'type' | 'amount' | 'createdAt' | 'txDate'> &
  Partial<Omit<TransactionDto, 'currency'>> & { currency: string }

/** The money fields of the row and of the draft agree. */
export const isSameMoney = (tx: ListedRow, draft: CreateDraft): boolean =>
  tx.type === draft.type && tx.currency === draft.currency && Number(tx.amount) === draft.amount

export const isSameDay = (tx: ListedRow, draft: CreateDraft): boolean =>
  !draft.form.txDate || transactionBusinessDay(tx.txDate, tx.createdAt) === draft.form.txDate
