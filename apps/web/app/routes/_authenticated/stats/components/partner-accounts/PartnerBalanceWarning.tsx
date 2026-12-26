import { AlertTriangle } from 'lucide-react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import { formatNumber, type PartnerAccountDto } from '@crm/shared'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { activeLocale, partnerStatus } from './partner-format'

const NEGATIVE = msg`Баланс {name} від’ємний ({amount}): менеджер винен компанії. Виплату не заблоковано — перевірте суму.`
const STALE = msg`Баланс {name} розраховано за приблизним курсом НБУ. Виплату не заблоковано — сума може трохи змінитися.`
const UNKNOWN = msg`Баланс {name} невідомий — попередній баланс не вдалося розрахувати. Виплату не заблоковано.`
const FAILED = msg`Не вдалося перевірити баланс {name}. Виплату не заблоковано.`

/** This text shows in the finance dialog, which keeps `−$40.00`; /stats itself prints `−40.00 USD`. */
const negativeDollars = (value: number) =>
  `−$${formatNumber(Math.abs(value), activeLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * The reasons to warn, in display order; empty = a healthy (or not yet loaded) balance. The negative
 * reason carries its own `amount` (a negative balance is never null), so no caller formats one.
 */
export function warningReasons(
  account: PartnerAccountDto | 'error' | undefined,
): MessageDescriptor[] {
  if (account === 'error') return [FAILED]
  if (!account) return []
  const s = partnerStatus(account)
  return [
    s.negative && { ...NEGATIVE, values: { amount: negativeDollars(account.balance!) } },
    s.unknown && UNKNOWN,
    s.stale && STALE,
  ].filter((r): r is MessageDescriptor => r !== false)
}

/**
 * §7: a warning, never a block. A healthy balance or one still loading shows nothing; a failed load
 * says the balance was not checked — an unchecked balance is never presented as a clean one.
 */
export function PartnerBalanceWarning({
  account,
  name,
}: {
  account: PartnerAccountDto | 'error' | undefined
  name: string
}) {
  const { i18n } = useLingui()
  const reasons = warningReasons(account)
  if (reasons.length === 0) return null
  return (
    // role="status" overrides Alert's built-in role="alert": the content changes with the receiver.
    <Alert
      role="status"
      className="border-yellow-muted bg-yellow-subtle text-foreground [&>svg]:text-primary"
      data-testid="manager-payout-balance-warning"
    >
      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
      <AlertDescription className="space-y-1">
        {reasons.map((r) => (
          <p key={r.id}>{i18n._(r.id, { name, ...r.values })}</p>
        ))}
      </AlertDescription>
    </Alert>
  )
}
