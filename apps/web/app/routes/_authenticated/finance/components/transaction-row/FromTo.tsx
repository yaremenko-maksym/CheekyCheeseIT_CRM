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
          className="text-primary hover:underline underline-offset-2 font-medium break-words min-w-0 max-w-44 block"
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
        className="text-primary hover:underline underline-offset-2 font-medium break-words min-w-0 max-w-44 block"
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
