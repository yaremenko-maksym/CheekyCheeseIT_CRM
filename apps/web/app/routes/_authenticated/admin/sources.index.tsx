import { useRoutePending } from '@/hooks/use-route-pending'
import { useId } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { JobSourceOperationalRowDto } from '@crm/shared'
import { AiLimitsNotice } from '@/components/job-sourcing/AiLimitsNotice'
import {
  SourceEnableHint,
  SourceEnableSwitch,
  SourceResetFailures,
  sourceShortId,
} from '@/components/job-sourcing/SourceAdminControls'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useJobSourceHealth } from '@/hooks/use-job-source-admin'
import {
  stateBadgeVariant,
  useSourceHealthLabels,
} from '@/components/job-sourcing/use-source-health-labels'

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

function SourceRow({
  source,
  fresh,
}: {
  source: JobSourceOperationalRowDto
  fresh: (iso: string | null) => string | null
}) {
  const { stateLabel, reasonLabel, profileSummaryText } = useSourceHealthLabels()
  // "Never ran" only when there is no attempt; the runtime stamps `last_attempt_at` on every claim.
  const lastAttempt = fresh(source.lastAttemptAt)
  const lastSuccess = fresh(source.lastSuccessAt)
  const newest = fresh(source.newestItemPublishedAt)
  const hintId = useId()

  return (
    <div
      data-testid="job-source-health-row"
      data-source-type={source.type}
      data-state={source.state ?? 'NONE'}
      className="flex flex-col gap-2 rounded-lg border border-border/60 px-4 py-3"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Link
          to="/admin/sources/$sourceId"
          params={{ sourceId: source.id }}
          className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-md transition-colors hover:bg-muted/40"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm text-foreground">{source.type}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {sourceShortId(source.id)}
              </span>
              <Badge variant={stateBadgeVariant(source.state)}>{stateLabel(source.state)}</Badge>
              {source.reasonCode && (
                <span className="text-xs text-muted-foreground">
                  {reasonLabel(source.reasonCode)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
              <span>{profileSummaryText(source.profileSummary)}</span>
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
            </div>
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </Link>
        {/* The switch last, so it stays in one column on every row. */}
        <div
          className="flex flex-wrap items-center gap-3 sm:shrink-0"
          data-testid="job-source-row-controls"
        >
          <SourceResetFailures source={source} />
          <SourceEnableSwitch source={source} hintId={hintId} />
        </div>
      </div>
      <SourceEnableHint source={source} id={hintId} />
    </div>
  )
}

function SourcesHealthPage() {
  const { data, isLoading, isError, refetch } = useJobSourceHealth()
  const fresh = useFreshness()

  const { pending, showSkeleton } = useRoutePending(isLoading)

  return (
    <div className="flex w-full max-w-3xl flex-col gap-4" data-testid="job-source-admin-list">
      <p className="text-sm text-muted-foreground">
        <Trans>
          Стан зовнішніх джерел вакансій: що зараз справне, наскільки свіжі дані та з якою
          періодичністю ми їх збираємо. Відкрийте джерело, щоб побачити історію запусків і подій.
        </Trans>
      </p>

      <AiLimitsNotice notice={data?.sourcingNotice} testId="job-source-admin-ai-limits" />

      {pending && showSkeleton && (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      )}

      {isError && !pending && (
        <div
          role="alert"
          className="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 px-4 py-3 text-sm text-destructive"
          data-testid="job-source-admin-error"
        >
          <span>
            <Trans>Не вдалося завантажити стан джерел.</Trans>
          </span>
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            <Trans>Повторити</Trans>
          </Button>
        </div>
      )}

      {!pending && !isError && (
        <div className="flex flex-col gap-2">
          {data?.items.map((source) => (
            <SourceRow key={source.id} source={source} fresh={fresh} />
          ))}
          {(data?.items.length ?? 0) === 0 && (
            <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
              <Trans>Джерел ще не налаштовано.</Trans>
            </p>
          )}
        </div>
      )}
    </div>
  )
}
