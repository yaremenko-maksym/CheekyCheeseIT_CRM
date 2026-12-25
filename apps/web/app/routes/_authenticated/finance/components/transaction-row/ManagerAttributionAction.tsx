import { useLingui } from '@lingui/react/macro'
import { UserCog } from 'lucide-react'
import type { TransactionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { useAllUsers } from './manager-attribution'

/** Opens the manager attribution edit. Render it only for ADMIN, on an `isManagerAttributionRow`. */
export function ManagerAttributionAction({
  tx,
  onEdit,
}: {
  tx: TransactionDto
  onEdit: (tx: TransactionDto) => void
}) {
  const { t } = useLingui()
  const { data: users, isPending } = useAllUsers()
  if (tx.type === 'SALARY') {
    // An HR salary has no manager. A receiver the list does not name (archived, or the list did
    // not load) keeps the action: the API decides.
    const receiver = users?.find((u) => u.id === tx.receiverId)
    if (isPending || (receiver && receiver.role !== 'JUNIOR')) return null
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground hover:bg-muted/60 max-lg:h-11 max-lg:w-11"
      onClick={() => onEdit(tx)}
      title={t`Змінити менеджера`}
      aria-label={t`Змінити менеджера`}
      data-testid={`tx-row-manager-attribution-${tx.id}`}
    >
      <UserCog className="h-3.5 w-3.5" />
    </Button>
  )
}
