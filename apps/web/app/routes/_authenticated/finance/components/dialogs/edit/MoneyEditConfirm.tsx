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
import { signedAmount, signedMoney } from '../../../draft-view'
import type { Currency } from '../create-transaction/shared'
import { storedTxDate } from '../changed-tx-date'

// Stryker disable StringLiteral: layout and colour only; happy-dom computes no layout.
const BUTTON = 'mt-0 h-auto min-h-11 w-full whitespace-normal [@media(pointer:fine)]:min-h-9'
const ROW = 'flex items-baseline justify-between gap-4'
// Stryker restore StringLiteral

/** The old and the new money of a row, asked about before anything is sent. */
export function MoneyEditConfirm({
  open,
  tx,
  name,
  amount,
  currency,
  onBack,
  onSave,
}: {
  open: boolean
  tx: TransactionDto
  /** What the person knows the row by. */
  name: string
  amount: number
  currency: Currency
  onBack: () => void
  onSave: () => void
}) {
  const locale = useLocale()
  const was = Number(tx.amount)
  const difference = signedAmount(tx.type, amount) - signedAmount(tx.type, was)
  const decimals = Math.max(
    decimalsToTellApart(was, amount),
    decimalsToTellApart(Math.abs(difference), 0),
  )
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onBack()}>
      <AlertDialogContent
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
        <dl className="space-y-2 tabular-nums">
          <Line label={<Trans>Було</Trans>}>
            <s className="text-muted-foreground">
              {signedMoney(signedAmount(tx.type, was), tx.currency as Currency, locale, decimals)}
            </s>
          </Line>
          <Line label={<Trans>Стане</Trans>}>
            <span className="text-xl font-bold">
              {signedMoney(signedAmount(tx.type, amount), currency, locale, decimals)}
            </span>
          </Line>
          {/* Two currencies have no difference. */}
          {currency === tx.currency && (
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

const Line = ({ label, children }: { label: ReactNode; children: ReactNode }): ReactNode => (
  <div className={ROW}>
    <dt className="text-[13px] text-muted-foreground">{label}</dt>
    <dd className="text-right">{children}</dd>
  </div>
)
