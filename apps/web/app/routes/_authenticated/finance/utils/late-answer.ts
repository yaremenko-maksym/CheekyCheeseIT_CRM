import { i18n } from '@lingui/core'
import type { PayoutRequestDto, TransactionDto } from '@crm/shared'
import type { RowAtAnswer } from '@/hooks/use-row-mutation'
import { fmtAmount, typeLabelMessage } from '../constants'

type Named = Pick<TransactionDto, 'type' | 'amount' | 'currency'> & { receiverName?: string | null }

/** What a transaction is called where its row is not on the screen: type, receiver, amount. */
export function txName({ type, receiverName, amount, currency }: Named): string {
  return [i18n._(typeLabelMessage(type)), receiverName, fmtAmount(amount, currency)]
    .filter(Boolean)
    .join(' · ')
}

export function payoutName(payout: Pick<PayoutRequestDto, 'seniorName' | 'payableAmount'>): string {
  return `${payout.seniorName} · ${fmtAmount(payout.payableAmount, 'USDT')}`
}

/** The second argument of a toast: names the row when its own form is not on the screen. */
export function lateNote(
  row: RowAtAnswer,
  tx: TransactionDto | null,
): [] | [{ description: string }] {
  return row === 'open' || !tx ? [] : [{ description: txName(tx) }]
}
