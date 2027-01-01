import { ArrowRight } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useLingui } from '@lingui/react/macro'
import type { TransactionDto } from '@crm/shared'
import { useShownParties } from './shown-parties'

export function FromTo({ tx }: { tx: TransactionDto }) {
  const { t } = useLingui()
  const parties = useShownParties()(tx)
  if (!parties) return <span className="text-muted-foreground">{t`Не вказано`}</span>

  return (
    // Two long names do not fit side by side: the receiver takes the next line, with its arrow.
    <div className="flex flex-wrap items-center gap-x-1.5 min-w-0">
      <Party {...parties.from} type="user" />
      <div className="flex items-center gap-1.5 min-w-0">
        <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground/60" />
        <Party {...parties.to} type="user" />
      </div>
    </div>
  )
}

/** Below 1024 px a finger opens it: 44 px high, as the project link of the row. */
const PARTY_LINK =
  'text-primary hover:underline underline-offset-2 font-medium max-lg:py-3.5 break-words min-w-0 max-w-44 block'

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
          className={PARTY_LINK}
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
        className={PARTY_LINK}
        title={display}
        onClick={(e) => e.stopPropagation()}
      >
        {display}
      </Link>
    )
  }

  // Non-clickable alias (e.g. CheekyCheeseIT, company name)
  return (
    <span className="text-muted-foreground break-words min-w-0 max-w-44 block" title={display}>
      {display}
    </span>
  )
}
