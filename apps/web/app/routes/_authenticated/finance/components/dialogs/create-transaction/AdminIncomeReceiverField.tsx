import { Trans, useLingui } from '@lingui/react/macro'
import { COMPANY_ACCOUNT_RECEIVER } from '@crm/shared'
import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CashPartiesLoadError } from '@/components/finance/CashPartiesLoadError'
import type { ManagerPartyOption } from '../../../hooks/useCashParties'
import type { UserOption } from './shared'

// task-admin-income-unified (§2, owner decision 2026-08-12). ADMIN gets a flat
// "Рахунок отримувача" Select — any ACTIVE admin (`/users` excludes archived by
// default, AC9) + «Рахунок компанії», no group headers, no default
// pre-selection — covering BOTH routes (createAdminIncome AND
// declareUsdtProjectIncome). `adminUsers` is role-filtered (=== 'ADMIN'): a drop
// structurally cannot appear here.
// Owner 2026-12-10: plus the selected project's own manager (`projectManager`, an
// active MANAGER resolved by the dialog) — the server accepts no other manager.
// Manager finance parity (D-INCOME): a MANAGER (every project, USDT included since the D2
// override of 2026-12-15) passes `managerParties` — himself (the default) and the active
// ADMINs, never the company account.
export function AdminIncomeReceiverField({
  receiverId,
  setReceiverId,
  clearFieldError,
  fieldErrors,
  adminUsers,
  projectManager,
  isSelectedProjectUsdt,
  companyBalance,
  fmtUsdt,
  managerParties,
  managerPartiesLoadFailed = false,
  onRetryManagerParties,
}: {
  receiverId: string
  setReceiverId: (v: string) => void
  clearFieldError: (field: string) => void
  fieldErrors: Record<string, string>
  adminUsers: UserOption[]
  projectManager: UserOption | undefined
  isSelectedProjectUsdt: boolean
  companyBalance: number
  fmtUsdt: (n: number) => string
  managerParties?: ManagerPartyOption[]
  /** MANAGER only: `/finance/cash-parties` failed — the receiver list holds only himself. */
  managerPartiesLoadFailed?: boolean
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
          {!managerParties && (
            <>
              <SelectSeparator />
              <SelectItem value={COMPANY_ACCOUNT_RECEIVER} className="text-sm">
                <Trans>Рахунок компанії</Trans>
              </SelectItem>
            </>
          )}
        </SelectContent>
      </Select>
      {managerPartiesLoadFailed && onRetryManagerParties && (
        <CashPartiesLoadError
          testId="create-transaction-admin-income-parties-error"
          message={<Trans>Не вдалося завантажити список отримувачів.</Trans>}
          onRetry={onRetryManagerParties}
        />
      )}
      {/* USDT-route-specific: createAdminIncome never books an
                  obligation (AC3) — showing this on a FOP/GIG project would be
                  a false promise. */}
      {isSelectedProjectUsdt && (
        <p className="text-xs text-muted-foreground">
          <Trans>
            Весь дохід (gross) піде обраному отримувачу. Компанія автоматично створить зобов’язання
            виплатити сеньйору та дропу їхні частки.
          </Trans>
        </p>
      )}
      {/* Company account balance hint — same hint the EXPENSE
                  toggle shows, now keyed off `receiverId` for this Select. */}
      {receiverId === COMPANY_ACCOUNT_RECEIVER && (
        <div className="flex items-center justify-between rounded-md border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-xs text-blue-400">
          <span>
            <Trans>Баланс рахунку компанії</Trans>
          </span>
          <span
            className="font-bold tabular-nums"
            data-testid="create-transaction-company-balance-hint"
          >
            {fmtUsdt(companyBalance)} USDT
          </span>
        </div>
      )}
      {fieldErrors.receiver && (
        <p className="text-[11px] text-destructive" data-testid="admin-income-error-receiver">
          {fieldErrors.receiver}
        </p>
      )}
    </div>
  )
}
