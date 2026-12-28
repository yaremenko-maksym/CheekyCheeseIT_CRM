import { AlertTriangle } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'

/** `isTransferShared`: another record names the same on-chain transfer. The API tells only an ADMIN. */
export function SharedTransferBadge() {
  const { t } = useLingui()
  const explanation = t`Той самий переказ у блокчейні вказано ще в одному записі. Перевірте, чи це не одна операція, записана двічі`
  return (
    // `relative`: the hidden text must be placed inside the scrolling table, or it widens the page.
    <span
      className="relative inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/5 px-2 py-0.5 text-xs font-medium text-amber-400 whitespace-nowrap"
      title={explanation}
      data-testid="tx-shared-transfer-badge"
    >
      {t`Спільний переказ`}
      <span className="sr-only">. {explanation}</span>
    </span>
  )
}

/** The same warning in full, for the windows where an ADMIN reads or decides one record. */
export function SharedTransferNote() {
  const { t } = useLingui()
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-400"
      data-testid="tx-shared-transfer-note"
    >
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
      <p>{t`Той самий переказ у блокчейні вказано ще в одному записі. Перевірте, чи це не одна операція, записана двічі`}</p>
    </div>
  )
}
