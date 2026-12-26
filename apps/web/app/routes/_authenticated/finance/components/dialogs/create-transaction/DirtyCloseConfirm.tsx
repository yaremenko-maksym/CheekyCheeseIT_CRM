import { Trans } from '@lingui/react/macro'
import { ConfirmCard } from './ConfirmCard'

/** «Вийти без збереження?» over a form that was never sent. */
export function DirtyCloseConfirm({
  open,
  amount,
  hasReceipt,
  onStay,
  onLeave,
}: {
  open: boolean
  /** The signed amount with its code; `null` when none is typed. */
  amount: string | null
  hasReceipt: boolean
  onStay: () => void
  onLeave: () => void
}) {
  return (
    <ConfirmCard
      open={open}
      title={<Trans>Вийти без збереження?</Trans>}
      safe={<Trans>Залишитися</Trans>}
      act={<Trans>Вийти</Trans>}
      destructive
      onSafe={onStay}
      onAct={onLeave}
      testId="create-transaction-dirty-close"
    >
      {amount === null ? (
        <Trans>Введені дані не збережуться.</Trans>
      ) : hasReceipt ? (
        <Trans>Сума {amount} і чек не збережуться.</Trans>
      ) : (
        <Trans>Сума {amount} не збережеться.</Trans>
      )}
    </ConfirmCard>
  )
}
