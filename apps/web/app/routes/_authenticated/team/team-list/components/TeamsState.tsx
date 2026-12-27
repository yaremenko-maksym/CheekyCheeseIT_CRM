import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import {
  Archive,
  CircleAlert,
  RefreshCw,
  SearchX,
  UsersRound,
  WifiOff,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type TeamsStateKind = 'offline' | 'error' | 'no-results' | 'empty-archive' | 'empty'

/** Which block stands in for the rows; `null` when there are rows or they are still loading. */
export function teamsStateKind({
  total,
  shown,
  archived,
  online,
  failed,
}: {
  total: number | undefined
  shown: number
  archived: boolean
  online: boolean
  failed: boolean
}): TeamsStateKind | null {
  if (total === undefined) return !online ? 'offline' : failed ? 'error' : null
  if (shown > 0) return null
  if (total > 0) return 'no-results'
  return archived ? 'empty-archive' : 'empty'
}

const ICON: Record<TeamsStateKind, LucideIcon> = {
  offline: WifiOff,
  error: CircleAlert,
  'no-results': SearchX,
  'empty-archive': Archive,
  empty: UsersRound,
}

export function TeamsState({
  kind,
  mayCreateSenior,
  retrying,
  onRetry,
  onReset,
}: {
  kind: TeamsStateKind
  mayCreateSenior: boolean
  retrying: boolean
  onRetry: () => void
  onReset: () => void
}) {
  const Icon = ICON[kind]
  const text: Record<TeamsStateKind, [title: ReactNode, body: ReactNode]> = {
    offline: [
      <Trans>Немає з’єднання</Trans>,
      <Trans>
        Список ще не завантажувався. Щойно з’єднання повернеться, він завантажиться сам.
      </Trans>,
    ],
    error: [
      <Trans>Не вдалося завантажити команди</Trans>,
      <Trans>Спробуйте ще раз трохи пізніше.</Trans>,
    ],
    'no-results': [
      <Trans>Нічого не знайдено</Trans>,
      <Trans>Змініть запит або скиньте фільтр.</Trans>,
    ],
    'empty-archive': [<Trans>В архіві немає команд</Trans>, null],
    empty: [
      <Trans>Команд поки немає</Trans>,
      mayCreateSenior ? (
        <Trans>Створіть сеньйора, і команда з’явиться тут.</Trans>
      ) : (
        <Trans>Команда з’являється, коли в систему додають сеньйора.</Trans>
      ),
    ],
  }
  const [title, body] = text[kind]
  return (
    <div
      role={kind === 'error' ? 'alert' : undefined}
      data-testid={`teams-state-${kind}`}
      className="py-4 text-left"
    >
      <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-card">
        <Icon
          aria-hidden
          // Stryker disable next-line all: look only, the words and the role of an alert say it
          className={cn('size-5', kind === 'error' ? 'text-destructive' : 'text-muted-foreground')}
        />
      </div>
      <h2 className="mt-4 text-lg leading-6 font-semibold">{title}</h2>
      {body ? (
        <p className="mt-1 max-w-prose text-[15px] leading-5 text-muted-foreground">{body}</p>
      ) : null}
      {kind === 'error' || kind === 'offline' ? (
        <Button
          variant="secondary"
          className="mt-4 h-11 px-5 aria-disabled:cursor-default lg:pointer-fine:h-9"
          aria-disabled={retrying || undefined}
          aria-busy={retrying || undefined}
          onClick={() => !retrying && onRetry()}
        >
          <RefreshCw
            aria-hidden
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            className={retrying ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'}
          />
          <Trans>Повторити</Trans>
        </Button>
      ) : kind === 'no-results' ? (
        <Button
          variant="secondary"
          className="mt-4 h-11 px-5 lg:pointer-fine:h-9"
          onClick={onReset}
        >
          <Trans>Скинути</Trans>
        </Button>
      ) : null}
    </div>
  )
}
