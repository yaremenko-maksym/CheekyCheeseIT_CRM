import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { getRowActions } from '../row-actions'

export interface RowActionHandlers {
  onValidate?: (tx: TransactionDto) => void
  onInitiatePayout?: (txId: string) => void
  onOpenPayoutDetail?: (payoutRequestId: string) => void
  onConfirmPayout?: (tx: TransactionDto) => void
  onEdit?: (tx: TransactionDto) => void
  onPaySalary?: (tx: TransactionDto) => void
  onAddSalaryPart?: (tx: TransactionDto) => void
  onSettleSeniorPayout?: (tx: TransactionDto) => void
  onAdminEdit?: (tx: TransactionDto) => void
  onDelete?: (tx: TransactionDto) => void
  onRestore?: (tx: TransactionDto) => void
  onAttachReceipt?: (tx: TransactionDto) => void
}

interface RowActionButtonsProps extends RowActionHandlers {
  tx: TransactionDto
  role: string
  currentUserId: string | null | undefined
}

type Item = { key: string; label: string; run: () => void; tone?: 'primary' | 'destructive' }

/**
 * The row's actions on phone and tablet (§3.4: «detail buttons»), from the same gates as the
 * desktop row. A gate renders only when its handler is wired, so a read-only consumer shows none.
 */
export function RowActionButtons({ tx, role, currentUserId, ...h }: RowActionButtonsProps) {
  const { t } = useLingui()
  const a = getRowActions(tx, role, currentUserId)
  const hasReceipt = !!(tx.receiptDocumentId || tx.receiptExternalUrl)
  const items: Item[] = []
  const add = (on: boolean, item: Item) => {
    if (on) items.push(item)
  }
  const { payoutRequestId } = tx

  add(a.restore && !!h.onRestore, {
    key: 'restore',
    label: t`Відновити`,
    run: () => h.onRestore?.(tx),
    tone: 'primary',
  })
  add(a.validate && !!h.onValidate, {
    key: 'validate',
    label: t`Перевірити`,
    run: () => h.onValidate?.(tx),
    tone: 'primary',
  })
  add(a.initiatePayout && !!h.onInitiatePayout, {
    key: 'initiate',
    label: t`Виплатити`,
    run: () => h.onInitiatePayout?.(tx.id),
    tone: 'primary',
  })
  add(a.payPayout && !!payoutRequestId && !!h.onOpenPayoutDetail, {
    key: 'pay',
    label: t`Оплатити`,
    run: () => h.onOpenPayoutDetail?.(payoutRequestId ?? ''),
    tone: 'primary',
  })
  add(a.confirmPayout && !!h.onConfirmPayout, {
    key: 'confirm',
    label: t`Підтвердити оплату`,
    run: () => h.onConfirmPayout?.(tx),
    tone: 'primary',
  })
  add(a.editRejected && !!h.onEdit, {
    key: 'fix',
    label: t`Виправити`,
    run: () => h.onEdit?.(tx),
    tone: 'primary',
  })
  add(a.paySalary && !!h.onPaySalary, {
    key: 'salary',
    label: t`Розрахуватися`,
    run: () => h.onPaySalary?.(tx),
    tone: 'primary',
  })
  add(a.settle && !!h.onSettleSeniorPayout, {
    key: 'settle',
    label: t`Розрахуватися`,
    run: () => h.onSettleSeniorPayout?.(tx),
    tone: 'primary',
  })
  add(a.addSalaryPart && !!h.onAddSalaryPart, {
    key: 'part',
    label: t`Додати частину зарплати`,
    run: () => h.onAddSalaryPart?.(tx),
  })
  add(a.adminEdit && !!h.onAdminEdit, {
    key: 'edit',
    label: t`Редагувати`,
    run: () => h.onAdminEdit?.(tx),
  })
  add(a.attachReceipt && !!h.onAttachReceipt, {
    key: 'receipt',
    label: hasReceipt ? t`Замінити чек` : t`Прикріпити чек`,
    run: () => h.onAttachReceipt?.(tx),
  })
  add(a.delete && !!h.onDelete, {
    key: 'delete',
    label: t`Видалити`,
    run: () => h.onDelete?.(tx),
    tone: 'destructive',
  })

  if (items.length === 0) return null
  return (
    <div
      data-testid="row-action-buttons"
      className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end"
    >
      {items.map((item) => (
        <Button
          key={item.key}
          type="button"
          variant={
            item.tone === 'primary'
              ? 'default'
              : item.tone === 'destructive'
                ? 'destructive'
                : 'outline'
          }
          className="h-11 w-full sm:w-auto"
          data-testid={`row-action-${item.key}`}
          onClick={item.run}
        >
          {item.label}
        </Button>
      ))}
    </div>
  )
}
