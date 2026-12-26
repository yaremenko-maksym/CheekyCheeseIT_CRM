import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { decimalsToTellApart, formatDate, type TransactionDto } from '@crm/shared'
import { useLocale } from '@/lib/i18n'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { signedMoney } from '../../../draft-view'
import { viewerSign } from '../../../list-view'
import type { Currency } from '../create-transaction/shared'
import { storedTxDate } from '../changed-tx-date'
import { rowMoney } from './edit-saved'
import { useViewer } from './use-viewer'

// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const BUTTON = 'mt-0 h-auto min-h-11 w-full whitespace-normal [@media(pointer:fine)]:min-h-9'
// Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
const ROW = 'flex items-baseline justify-between gap-4'

export interface StoredMoney {
  amount: number
  currency: string
}

/** The old and the new money of a row, asked about before anything is sent. */
export function MoneyEditConfirm({
  open,
  tx,
  was = { amount: Number(tx.amount), currency: tx.currency },
  name,
  amount,
  currency,
  onBack,
  onSave,
}: {
  open: boolean
  tx: TransactionDto
  /** The stored money the change starts from: the reviewed plan may know a newer one than `tx`. */
  was?: StoredMoney | undefined
  /** What the person knows the row by. */
  name: string
  amount: number
  currency: Currency
  onBack: () => void
  onSave: () => void
}) {
  const locale = useLocale()
  const viewer = useViewer()
  const change = amount - was.amount
  const difference = viewerSign(tx, viewer) === '−' ? -change : change
  const decimals = decimalsToTellApart(was.amount, amount)
  const stored = rowMoney(tx, viewer, locale, was, decimals)
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onBack()}>
      <AlertDialogContent
        quietStart
        className="bottom-[calc(var(--modal-bottom)+0.75rem)] top-auto w-[calc(100%-1.5rem)] translate-y-0 gap-8 rounded-lg bg-card p-6 sm:bottom-auto sm:top-[50%] sm:max-w-[520px] sm:translate-y-[-50%]"
        data-testid="edit-confirm-money"
      >
        <div className="space-y-1">
          <AlertDialogTitle className="text-lg leading-6 [overflow-wrap:anywhere]">
            {name}
          </AlertDialogTitle>
          <p className="text-[13px] text-muted-foreground">
            {formatDate(storedTxDate(tx), locale, 'dayMonthYear')}
          </p>
          <AlertDialogDescription className="sr-only">
            <Trans>Змінити суму?</Trans>
          </AlertDialogDescription>
        </div>
        {isRowChanged(tx, was) && (
          <p role="alert" className="text-sm" data-testid="edit-confirm-changed">
            <Trans>Транзакцію тим часом змінили. Зараз збережено {stored}.</Trans>
          </p>
        )}
        <dl className="space-y-2 tabular-nums">
          <Line label={<Trans>Було</Trans>}>
            <s className="text-muted-foreground">{stored}</s>
          </Line>
          <Line label={<Trans>Стане</Trans>}>
            <span className="text-xl font-bold">
              {rowMoney(tx, viewer, locale, { amount, currency }, decimals)}
            </span>
          </Line>
          {/* Two currencies have no difference. */}
          {currency === was.currency && (
            <Line label={<Trans>Різниця</Trans>}>
              <span className="text-muted-foreground">
                {signedMoney(difference, currency, locale, decimals)}
              </span>
            </Line>
          )}
        </dl>
        {/* Equal halves from 640; on the phone the primary stands above the way back. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <AlertDialogCancel
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className={`${BUTTON} order-2 sm:order-1 sm:mt-0`}
            data-testid="edit-confirm-money-back"
          >
            <Trans>Повернутися до форми</Trans>
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              // Radix would also report a close here, which is the way back.
              e.preventDefault()
              onSave()
            }}
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            className={`${BUTTON} order-1 sm:order-2`}
            data-testid="edit-confirm-money-save"
          >
            <Trans>Зберегти зміну</Trans>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export const isRowChanged = (tx: TransactionDto, was: StoredMoney): boolean =>
  was.amount !== Number(tx.amount) || was.currency !== tx.currency

const Line = ({ label, children }: { label: ReactNode; children: ReactNode }): ReactNode => (
  <div className={ROW}>
    <dt className="text-[13px] text-muted-foreground">{label}</dt>
    <dd className="text-right">{children}</dd>
  </div>
)
