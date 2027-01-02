import { useEffect, useRef } from 'react'
import { FileText, X } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { FINE_POINTER_QUERY, useMediaQuery } from '@/hooks/use-media-query'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { hasStoredReceipt, isNothingChosen, type EditForm } from '../../../edit-request'
import { emptyReceiptState } from '../../ReceiptInput'
import { ReceiptBlock } from '../create-transaction/ReceiptBlock'
import { dropReceiptUpload } from '../create-transaction/receipt-upload'

/**
 * The receipt of a row that already exists. The stored one stays in view: a new one only takes its
 * place with the save, and until then it can be put back.
 */
export function EditReceipt({
  tx,
  receipt,
  onChange,
  isExplorerOnly,
  isRemovable,
  error,
}: {
  tx: TransactionDto
  receipt: EditForm['receipt']
  onChange: (next: EditForm['receipt']) => void
  isExplorerOnly: boolean
  /** «Видалити чек» is a change of the edit forms; the receipt sheet only attaches and replaces. */
  isRemovable: boolean
  error: string | undefined
}) {
  const { t } = useLingui()
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  const isStored = hasStoredReceipt(tx)
  const isPicked = receipt !== null && receipt !== 'removed'
  const isChosen = isPicked && !isNothingChosen(receipt)

  const block = (
    <ReceiptBlock
      receipt={isPicked ? receipt : emptyReceiptState()}
      onChange={onChange}
      isExplorerOnly={isExplorerOnly}
      finePointer={finePointer}
      error={error}
      transactionId={tx.id}
      storedUrl={tx.receiptExternalUrl}
    />
  )
  // Each press replaces the pressed control: the focus goes to the main one of the next step.
  const rootRef = useRef<HTMLDivElement>(null)
  const isFocusDue = useRef(false)
  useEffect(() => {
    if (!isFocusDue.current) return
    isFocusDue.current = false
    const next = isPicked ? '[data-receipt-focus]' : 'button'
    // Stryker disable next-line OptionalChaining: every step has its control.
    rootRef.current?.querySelector<HTMLElement>(next)?.focus()
  })
  const step = (next: EditForm['receipt']) => {
    isFocusDue.current = true
    onChange(next)
  }

  if (!isStored) return block
  return (
    <div ref={rootRef} className="space-y-2">
      <div
        className="flex h-[60px] w-full items-center gap-2.5 rounded-2xl border border-border px-2"
        data-testid="current-receipt"
      >
        <span
          className={cn(
            // Stryker disable next-line StringLiteral: layout and colour only; happy-dom computes no layout.
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-muted/40',
            // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator,StringLiteral: layout and colour only; happy-dom computes no layout.
            receipt !== null && 'text-muted-foreground',
          )}
        >
          <FileText className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold leading-[18px]">
            <Trans>Поточний чек</Trans>
          </p>
          <p role="status" className="text-[13px] leading-[18px] text-muted-foreground">
            {receipt === 'removed' ? (
              <Trans>буде видалено</Trans>
            ) : (
              isChosen && <Trans>буде замінено</Trans>
            )}
          </p>
        </div>
        {receipt === null ? (
          isRemovable && (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={() => step(emptyReceiptState())}
                className="h-11 shrink-0 px-3 text-[13px] font-semibold lg:pointer-fine:h-8"
                data-testid="current-receipt-replace"
              >
                <Trans>Замінити</Trans>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => step('removed')}
                aria-label={t`Видалити чек`}
                className="h-11 w-11 shrink-0 text-muted-foreground lg:pointer-fine:h-8 lg:pointer-fine:w-8"
                data-testid="current-receipt-remove"
              >
                <X aria-hidden />
              </Button>
            </>
          )
        ) : (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              if (isPicked) dropReceiptUpload(receipt)
              step(null)
            }}
            className="h-11 shrink-0 px-3 text-[13px] font-semibold lg:pointer-fine:h-8"
            data-testid="current-receipt-keep"
          >
            <Trans>Залишити</Trans>
          </Button>
        )}
      </div>
      {(isPicked || !isRemovable) && block}
    </div>
  )
}
