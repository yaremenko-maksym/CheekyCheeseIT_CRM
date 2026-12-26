import { useRoutePending } from '@/hooks/use-route-pending'
import { useId, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { ChevronRight, Rss } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { JobSourceOperationalRowDto } from '@crm/shared'
import { AiLimitsNotice } from '@/components/job-sourcing/AiLimitsNotice'
import {
  SourceEnableHint,
  SourceEnableSwitch,
  SourceResetFailures,
  sourceShortId,
} from '@/components/job-sourcing/SourceAdminControls'
import { SourceTypeName } from '@/components/job-sourcing/SourceTypeName'
import { Badge } from '@/components/ui/badge'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { useJobSourceHealth } from '@/hooks/use-job-source-admin'
import { cn } from '@/lib/utils'
import {
  stateBadgeVariant,
  useSourceHealthLabels,
} from '@/components/job-sourcing/use-source-health-labels'
import { IconTile, LoadFailed, StaleNotice } from './components/publish/LoadFailed'

export const Route = createFileRoute('/_authenticated/admin/sources/')({
  component: SourcesHealthPage,
})

/** Relative freshness ("2 hours ago"), the operational signal — absent when we have never run. */
function useFreshness() {
  // The closure reads Date.now(): a memoized closure would freeze every row's relative time.
  'use no memo'
  const { i18n } = useLingui()
  return (iso: string | null): string | null => {
    if (!iso) return null
    const then = new Date(iso).getTime()
    if (Number.isNaN(then)) return null
    const diffMin = Math.round((then - Date.now()) / 60_000)
    const rtf = new Intl.RelativeTimeFormat(i18n.locale, { numeric: 'auto' })
    const absMin = Math.abs(diffMin)
    if (absMin < 60) return rtf.format(diffMin, 'minute')
    const diffHour = Math.round(diffMin / 60)
    if (Math.abs(diffHour) < 48) return rtf.format(diffHour, 'hour')
    return rtf.format(Math.round(diffHour / 24), 'day')
  }
}

/** One set of tracks for the rows and their skeleton; under 1024 px the facts stand under the status. */
const TRACKS =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'grid grid-cols-[minmax(0,1fr)_20px] items-start gap-x-3 gap-y-2 sm:grid-cols-[220px_minmax(0,1fr)_20px] lg:grid-cols-[220px_176px_minmax(0,1fr)_20px]'

/** What a row says of its schedule and its runs; the placeholder draws the same lines, unseen. */
function RowFacts({
  summary,
  lastAttempt,
  lastSuccess,
  newest,
  className,
}: {
  summary: JobSourceOperationalRowDto['profileSummary']
  /** "Never ran" only when there is no attempt; the runtime stamps `last_attempt_at` on every claim. */
  lastAttempt: string | null
  lastSuccess: string | null
  newest: string | null
  className?: string
}) {
  const { profileSummaryText } = useSourceHealthLabels()
  return (
    <span
      className={cn(
        // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E of the sources measures it
        'flex min-w-0 flex-col gap-0.5 text-[13px] leading-[18px] text-muted-foreground tabular-nums max-sm:col-start-1 sm:max-lg:col-start-2',
        className,
      )}
    >
      <span>{profileSummaryText(summary)}</span>
      <span>
        {lastAttempt ? (
          <Trans>Остання спроба: {lastAttempt}</Trans>
        ) : (
          <Trans>Ще не запускалося</Trans>
        )}
      </span>
      {lastSuccess && (
        <span>
          <Trans>Остання успішна спроба: {lastSuccess}</Trans>
        </span>
      )}
      {newest && (
        <span>
          <Trans>Остання вакансія: {newest}</Trans>
        </span>
      )}
    </span>
  )
}

function SourceRow({
  source,
  fresh,
}: {
  source: JobSourceOperationalRowDto
  fresh: (iso: string | null) => string | null
}) {
  const { stateLabel, reasonLabel } = useSourceHealthLabels()
  const hintId = useId()

  return (
    <li
      data-testid="job-source-health-row"
      data-list-row
      data-source-type={source.type}
      data-state={source.state ?? 'NONE'}
    >
      <Link
        to="/admin/sources/$sourceId"
        params={{ sourceId: source.id }}
        className={`${TRACKS} rounded-xl py-3 pr-3 pl-4 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset`}
      >
        <span className="flex min-w-0 flex-col gap-0.5 sm:max-lg:row-span-2">
          <span className="text-sm font-semibold">
            <SourceTypeName type={source.type} />
          </span>
          <span className="font-mono text-[13px] leading-[18px] text-muted-foreground">
            {sourceShortId(source.id)}
          </span>
        </span>
        <span className="flex min-w-0 flex-col items-start gap-1 max-sm:col-start-1">
          <Badge
            variant={stateBadgeVariant(source.state)}
            className="h-[22px] rounded-full px-2 font-medium"
          >
            {stateLabel(source.state)}
          </Badge>
          {source.reasonCode && (
            <span className="text-[13px] leading-[18px] text-muted-foreground">
              {reasonLabel(source.reasonCode)}
            </span>
          )}
        </span>
        <RowFacts
          summary={source.profileSummary}
          lastAttempt={fresh(source.lastAttemptAt)}
          lastSuccess={fresh(source.lastSuccessAt)}
          newest={fresh(source.newestItemPublishedAt)}
        />
        <ChevronRight
          aria-hidden
          className="col-start-2 row-start-1 mt-0.5 h-[18px] w-[18px] text-muted-foreground sm:col-start-3 lg:col-start-4"
        />
      </Link>
      {/* Not in the link: a control inside a link is not reachable on its own. */}
      <div className="flex flex-col gap-2 px-4 pb-3">
        <div
          className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[220px_auto] sm:justify-start lg:pointer-fine:min-h-9"
          data-testid="job-source-row-controls"
        >
          <SourceEnableSwitch source={source} hintId={hintId} />
          <SourceResetFailures source={source} />
        </div>
        <SourceEnableHint source={source} id={hintId} />
      </div>
    </li>
  )
}

/** The words take the room and stay unseen; a grey bar stands in each line. */
const GHOST_LINES =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'animate-pulse motion-reduce:animate-none *:invisible *:relative *:after:visible *:after:absolute *:after:inset-y-1 *:after:left-0 *:after:w-44 *:after:max-w-full *:after:rounded-md *:after:bg-muted'
/** Three weeks: an age whose words are about as long as they get. */
const SAMPLE_AGE_MS = 21 * 24 * 60 * 60_000

function SkeletonRow({ fresh }: { fresh: (iso: string | null) => string | null }) {
  const [at] = useState(() => new Date(Date.now() - SAMPLE_AGE_MS).toISOString())
  const ago = fresh(at)
  return (
    <div aria-hidden data-testid="job-source-skeleton-row">
      <div
        // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
        className={`${TRACKS} py-3 pr-3 pl-4`}
      >
        <div className="flex h-10 flex-col justify-around sm:max-lg:row-span-2">
          <Skeleton className="h-3.5 w-36" />
          <Skeleton className="h-2.5 w-16" />
        </div>
        <Skeleton className="h-[22px] w-20 rounded-full max-sm:col-start-1" />
        <RowFacts
          summary={null}
          lastAttempt={ago}
          lastSuccess={ago}
          newest={ago}
          className={GHOST_LINES}
        />
      </div>
      <div className="flex h-14 items-center px-4 pb-3 lg:pointer-fine:h-12">
        <Skeleton className="h-5 w-9 rounded-full" />
      </div>
    </div>
  )
}

function SourcesHealthPage() {
  const { data, isLoading, isFetching, isError, errorUpdateCount, refetch } = useJobSourceHealth()
  const fresh = useFreshness()

  const { pending, showSkeleton } = useRoutePending(isLoading && errorUpdateCount === 0)

  return (
    <div className="flex w-full max-w-[880px] flex-col gap-4" data-testid="job-source-admin-list">
      <h2 className="text-xl leading-7 font-semibold max-sm:sr-only">
        <Trans>Джерела вакансій</Trans>
      </h2>
      <p className="text-sm text-muted-foreground">
        <Trans>
          Стан зовнішніх джерел вакансій: що зараз справне, наскільки свіжі дані та з якою
          періодичністю ми їх збираємо. Відкрийте джерело, щоб побачити історію запусків і подій.
        </Trans>
      </p>

      <AiLimitsNotice notice={data?.sourcingNotice} testId="job-source-admin-ai-limits" />

      {isError && data ? <StaleNotice onRetry={() => void refetch()} /> : null}

      {pending ? (
        showSkeleton ? (
          <LoadingSkeleton className="animate-none divide-y divide-border rounded-xl border border-border bg-card">
            {[0, 1, 2, 3].map((i) => (
              <SkeletonRow key={i} fresh={fresh} />
            ))}
          </LoadingSkeleton>
        ) : null
      ) : !data ? (
        <div data-testid="job-source-admin-error">
          <LoadFailed
            title={<Trans>Не вдалося завантажити стан джерел.</Trans>}
            busy={isFetching}
            onRetry={() => void refetch()}
          />
        </div>
      ) : data.items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-4 py-12 text-center">
          <IconTile>
            <Rss aria-hidden className="h-6 w-6 text-muted-foreground" />
          </IconTile>
          <p className="font-semibold">
            <Trans>Джерел ще не налаштовано.</Trans>
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {data.items.map((source) => (
            <SourceRow key={source.id} source={source} fresh={fresh} />
          ))}
        </ul>
      )}
    </div>
  )
}
