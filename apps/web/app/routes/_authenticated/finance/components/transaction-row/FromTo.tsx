import { ArrowRight } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { txParties } from './tx-parties'

// A party (sender or receiver) — clickable if it's a known user or project
export function Party({
  id,
  name,
  label,
  type,
}: {
  id: string | null | undefined
  name: string | null | undefined
  label: string | null | undefined
  type: 'user' | 'project'
}) {
  const { t } = useLingui()
  const display = name ?? label ?? t`Не вказано`

  if (id && name) {
    if (type === 'user') {
      return (
        <Link
          to="/profile/$userId"
          params={{ userId: id }}
          className="text-primary hover:underline underline-offset-2 font-medium break-words max-w-44 block"
          title={display}
          onClick={(e) => e.stopPropagation()}
        >
          {display}
        </Link>
      )
    }
    return (
      <Link
        to="/projects/$projectId"
        params={{ projectId: id }}
        className="text-primary hover:underline underline-offset-2 font-medium break-words max-w-44 block"
        title={display}
        onClick={(e) => e.stopPropagation()}
      >
        {display}
      </Link>
    )
  }

  // Non-clickable alias (e.g. CheekyCheeseIT, company name)
  return (
    <span className="text-muted-foreground break-words max-w-44 block" title={display}>
      {display}
    </span>
  )
}

/** The visible sender → receiver pair; who the parties are is `txParties`. */
export function FromTo({ tx }: { tx: TransactionDto }) {
  const { t } = useLingui()
  const parties = txParties(tx, t`Рахунок компанії`)
  if (!parties) return <span className="text-muted-foreground">{t`Не вказано`}</span>

  const arrow = <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground/60" />
  const from = <Party {...parties.from} type="user" />
  const to = <Party {...parties.to} type="user" />

  if (tx.type === 'PAYOUT_CONFIRMED' || tx.type === 'PAYOUT_ADMIN')
    return (
      // The method label can be long; on its own line it keeps the full cell width.
      <div className="flex flex-wrap items-center gap-x-1.5 min-w-0">
        {from}
        <div className="flex items-center gap-1.5 min-w-0">
          {arrow}
          {to}
        </div>
      </div>
    )
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      {from}
      {arrow}
      {to}
    </div>
  )
}
