import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'

import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PARTNER_ACCOUNTS_QUERY_KEY, partnerAccountsApi } from '../../../api'
import { PartnerBalanceWarning } from '../../../../stats/components/partner-accounts/PartnerBalanceWarning'
import { FIELD, FIELD_ERROR, FIELD_LABEL, type UserOption } from './shared'

// Manager-role plan PR 9 (spec Q2): ADMIN records a MANAGER_PAYOUT. The receiver is any active
// MANAGER (`managers` is role-filtered by the caller); no default pre-selection, the same
// "deliberate choice each time" convention ADMIN_INCOME has.
export function ManagerPayoutReceiverField({
  receiverId,
  setReceiverId,
  clearFieldError,
  fieldErrors,
  managers,
}: {
  receiverId: string
  setReceiverId: (v: string) => void
  clearFieldError: (field: string) => void
  fieldErrors: Record<string, string>
  managers: UserOption[]
}) {
  const { t } = useLingui()
  return (
    <div className="space-y-1.5">
      <Label id="manager-payout-receiver-label" className={FIELD_LABEL}>
        <Trans>Менеджер</Trans>
      </Label>
      <Select
        value={receiverId}
        onValueChange={(v) => {
          setReceiverId(v)
          clearFieldError('receiver')
        }}
      >
        <SelectTrigger
          className={cn(FIELD, fieldErrors.receiver && 'border-destructive')}
          aria-invalid={!!fieldErrors.receiver}
          aria-labelledby="manager-payout-receiver-label"
          aria-describedby={fieldErrors.receiver && 'manager-payout-receiver-error'}
          data-testid="manager-payout-receiver-trigger"
        >
          <SelectValue placeholder={t`Виберіть менеджера`} />
        </SelectTrigger>
        <SelectContent>
          {managers.map((u) => (
            <SelectItem key={u.id} value={u.id}>
              {u.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {fieldErrors.receiver && (
        <p
          id="manager-payout-receiver-error"
          className={FIELD_ERROR}
          data-testid="create-transaction-error-receiver"
        >
          {fieldErrors.receiver}
        </p>
      )}
    </div>
  )
}

/** §7 data side: reads the (cached) partner-account list for the picked manager. */
export function ManagerPayoutBalanceWarning({ receiver }: { receiver: UserOption | undefined }) {
  const { data, isError } = useQuery({
    queryKey: PARTNER_ACCOUNTS_QUERY_KEY,
    queryFn: partnerAccountsApi.list,
    enabled: receiver !== undefined,
  })
  if (!receiver) return null
  // Loaded data wins over a failed background refetch; a manager missing from a loaded list was not checked.
  const account = data
    ? (data.accounts.find((a) => a.userId === receiver.id) ?? 'error')
    : isError
      ? 'error'
      : undefined
  return <PartnerBalanceWarning account={account} name={receiver.displayName} />
}
