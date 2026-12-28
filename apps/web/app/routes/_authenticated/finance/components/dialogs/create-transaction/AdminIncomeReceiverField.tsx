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
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import type { ManagerPartyOption } from '../../../hooks/useCashParties'
import type { UserOption } from './shared'

// task-admin-income-unified (§2, owner decision 2026-08-12). ADMIN gets a flat
// "Рахунок отримувача" Select — any ACTIVE admin (`/users` excludes archived by
// default, AC9), no group headers, no default
// pre-selection — covering BOTH routes (createAdminIncome AND
// declareUsdtProjectIncome). `adminUsers` is role-filtered (=== 'ADMIN'): a drop
// structurally cannot appear here.
// Owner 2026-12-10: plus the selected project's own manager (`projectManager`, an
// active MANAGER resolved by the dialog) — the server accepts no other manager.
// Manager finance parity (D-INCOME): a MANAGER (every project, USDT included since the D2
// override of 2026-12-15) passes `managerParties` — himself (the default) and the active
// ADMINs.
export function AdminIncomeReceiverField({
  receiverId,
  setReceiverId,
  clearFieldError,
  fieldErrors,
  adminUsers,
  projectManager,
  isSelectedProjectUsdt,
  managerParties,
  managerPartiesLoadFailed,
  managerPartiesRetrying,
  onRetryManagerParties,
}: {
  receiverId: string
  setReceiverId: (v: string) => void
  clearFieldError: (field: string) => void
  fieldErrors: Record<string, string>
  adminUsers: UserOption[]
  projectManager: UserOption | undefined
  isSelectedProjectUsdt: boolean
  managerParties?: ManagerPartyOption[]
  /** MANAGER only: `/finance/cash-parties` failed — the receiver list holds only himself. */
  managerPartiesLoadFailed?: boolean
  managerPartiesRetrying?: boolean
  onRetryManagerParties?: () => void
}) {
  const { t } = useLingui()
  const selfId = managerParties?.find((p) => p.isSelf)?.id
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">
        <Trans>Рахунок отримувача</Trans>
      </Label>
      <Select
        value={managerParties ? receiverId || (selfId ?? '') : receiverId}
        onValueChange={(v) => {
          setReceiverId(v)
          clearFieldError('receiver')
        }}
      >
        <SelectTrigger
          className={cn(
            // Stryker disable next-line StringLiteral: `SelectTrigger`'s own base classes already include `h-9` and `text-sm`, and `cn` (tailwind-merge) de-duplicates them — dropping this redundant pair from the className changes no rendered class, so it is unobservable by construction (the `border-destructive` literal on the next line IS pinned by the error-state tests).
            'h-9 text-sm',
            fieldErrors.receiver && 'border-destructive',
          )}
          aria-label={t`Рахунок отримувача`}
          aria-invalid={!!fieldErrors.receiver || undefined}
          aria-describedby={fieldErrors.receiver ? 'create-transaction-receiver-error' : undefined}
          data-testid="admin-income-receiver-trigger"
        >
          <SelectValue placeholder={t`Виберіть отримувача`} />
        </SelectTrigger>
        <SelectContent>
          {managerParties?.map((p) => (
            <SelectItem key={p.id} value={p.id} className="text-sm">
              {p.displayName}
            </SelectItem>
          ))}
          {!managerParties &&
            adminUsers.map((u) => (
              <SelectItem key={u.id} value={u.id} className="text-sm">
                {u.displayName}
              </SelectItem>
            ))}
          {!managerParties && projectManager && (
            <SelectItem
              value={projectManager.id}
              className="text-sm"
              data-testid="admin-income-receiver-project-manager"
            >
              {projectManager.displayName}
              <span className="ml-1.5 text-xs text-muted-foreground">
                <Trans>менеджер проєкту</Trans>
              </span>
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      {managerPartiesLoadFailed && onRetryManagerParties && (
        <CashPartiesLoadError
          testId="create-transaction-admin-income-parties-error"
          message={<Trans>Не вдалося завантажити список отримувачів.</Trans>}
          retrying={managerPartiesRetrying}
          onRetry={onRetryManagerParties}
        />
      )}
      {/* USDT-route-specific: createAdminIncome never books an
                  obligation (AC3) — showing this on a FOP/GIG project would be
                  a false promise. */}
      {isSelectedProjectUsdt && (
        <p className="text-xs text-muted-foreground">
          <Trans>
            Весь дохід (gross) піде обраному отримувачу. В адміністратора автоматично з’явиться
            зобов’язання виплатити сеньйору та дропу їхні частки.
          </Trans>
        </p>
      )}
      {fieldErrors.receiver && (
        <p
          id="create-transaction-receiver-error"
          role="alert"
          className="text-[11px] text-destructive"
          data-testid="admin-income-error-receiver"
        >
          {fieldErrors.receiver}
        </p>
      )}
    </div>
  )
}
