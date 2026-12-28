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
import type { UserOption } from './shared'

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
      <Label className="text-xs text-muted-foreground">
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
          className={cn(
            // Stryker disable next-line StringLiteral: trigger height and font size are pure layout; happy-dom computes no layout.
            'h-9 text-sm',
            fieldErrors.receiver && 'border-destructive',
          )}
          aria-label={t`Менеджер`}
          aria-invalid={!!fieldErrors.receiver || undefined}
          aria-describedby={fieldErrors.receiver ? 'create-transaction-receiver-error' : undefined}
          data-testid="manager-payout-receiver-trigger"
        >
          <SelectValue placeholder={t`Виберіть менеджера`} />
        </SelectTrigger>
        <SelectContent>
          {managers.map((u) => (
            <SelectItem key={u.id} value={u.id} className="text-sm">
              {u.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {fieldErrors.receiver && (
        <p
          id="create-transaction-receiver-error"
          role="alert"
          className="text-[11px] text-destructive"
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
