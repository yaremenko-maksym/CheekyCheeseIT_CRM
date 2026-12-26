import { type ReactNode, useRef } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Archive, Plus, ScrollText } from 'lucide-react'
import { z } from 'zod'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type TosVersionDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { LoadingSkeleton } from '@/components/ui/loading-skeleton'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useRoutePending } from '@/hooks/use-route-pending'
import { api } from '@/lib/axios'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { LoadFailed, StaleNotice } from './components/publish/LoadFailed'
import { MarkdownText } from '@/components/markdown-text'

/** The archived version that is open; anything else shows the active one. */
const searchSchema = z.object({ v: z.coerce.number().optional().catch(undefined) })

export const Route = createFileRoute('/_authenticated/admin/tos/')({
  validateSearch: (search) => searchSchema.parse(search),
  component: TosPage,
})

function TosPage() {
  const { v } = Route.useSearch()
  const { t } = useLingui()
  const device = useDeviceClass()
  const phone = device === 'mobile'
  const title = useRef<HTMLHeadingElement>(null)
  const query = useQuery<TosVersionDto[]>({
    queryKey: ['tos-versions-all'],
    queryFn: async () => {
      const res = await api.get<TosVersionDto[]>('/tos/versions')
      return res.data
    },
    staleTime: 30_000,
    // Offline a read fails at once: a parked one looks like «no terms».
    networkMode: 'always',
    refetchOnReconnect: true,
  })
  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)
  const versions = [
    ...(query.data ??
      // Stryker disable next-line ArrayDeclaration: equivalent, without data nothing below draws the list
      []),
  ].sort((a, b) => b.version - a.version)
  const archived = versions.find((row) => row.version === v && !row.isActive)
  const shown = archived ?? versions.find((row) => row.isActive)

  // An empty page has its own button, a phone has nothing to add to until the page is there.
  const canAdd = query.data ? shown !== undefined : !phone
  const add = canAdd ? (
    <Button
      asChild
      variant={
        phone
          ? // Stryker disable next-line StringLiteral: a presentational variant; no browser check measures it
            'ghost'
          : undefined
      }
      size={
        phone
          ? // Stryker disable next-line StringLiteral: a presentational size, the 44 px are set by the class below
            'icon'
          : undefined
      }
      className={cn(
        // Only colours: a height on its way would move under a finger.
        // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
        'transition-colors',
        phone ? '-mr-2 h-11 w-11 shrink-0 text-primary' : 'h-11 lg:pointer-fine:h-9',
      )}
    >
      <Link
        to="/admin/tos/new"
        data-testid="publish-new-tos-button"
        aria-label={phone ? t`Нова версія умов` : undefined}
      >
        <Plus
          aria-hidden
          className={
            phone
              ? // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                'h-6 w-6'
              : // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
                'mr-1.5 h-4 w-4'
          }
        />
        {phone ? null : <Trans>Нова версія умов</Trans>}
      </Link>
    </Button>
  ) : null

  let body: ReactNode
  if (pending) {
    body = showSkeleton ? (
      <LoadingSkeleton data-testid="tos-loading" className="h-80 rounded-xl" />
    ) : (
      <div className="min-h-40" aria-busy="true" />
    )
  } else if (!query.data) {
    body = (
      <LoadFailed
        title={<Trans>Не вдалося завантажити умови</Trans>}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    )
  } else {
    const text = shown ? (
      <Version key="text" row={shown} add={phone ? add : null} />
    ) : (
      <NoVersion key="text" />
    )
    const history =
      versions.length > 0 ? (
        <History
          key="history"
          versions={versions}
          shown={shown}
          // A text opened from the end of a long page starts at its top.
          onOpen={() => title.current!.scrollIntoView({ block: 'nearest' })}
        />
      ) : null
    body = (
      <>
        {query.isError ? <StaleNotice onRetry={() => void query.refetch()} /> : null}
        {archived ? (
          <div
            role="status"
            className="flex min-h-11 items-center gap-3 rounded-xl border border-border bg-card px-3 text-sm"
          >
            <Archive aria-hidden className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="min-w-0 flex-1 py-2">
              <Trans>Ви переглядаєте архівну версію</Trans>
            </span>
            <Link
              to="/admin/tos"
              data-testid="back-to-active-tos"
              // The link goes away with the banner, the focus must not.
              onClick={() => title.current!.focus()}
              className="inline-flex min-h-11 shrink-0 items-center rounded-md px-1 font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:max-w-[45%] lg:pointer-fine:min-h-9"
            >
              <Trans>До активної версії</Trans>
            </Link>
          </div>
        ) : null}
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_280px] min-[90rem]:grid-cols-[minmax(0,1fr)_320px]">
          {device === 'tablet' ? [history, text] : [text, history]}
        </div>
      </>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3 max-sm:contents sm:min-h-11 lg:pointer-fine:min-h-9">
        {/* On a phone the bar of the shell shows the name of the section. */}
        <h2
          ref={title}
          tabIndex={-1}
          className="min-w-0 text-xl leading-7 font-semibold max-sm:sr-only"
        >
          <Trans>Умови використання</Trans>
        </h2>
        {phone ? null : add}
      </div>
      {body}
    </div>
  )
}

const PILL = 'inline-flex shrink-0 rounded-full border px-2 py-0.5 text-xs whitespace-nowrap'

function Status({ active }: { active: boolean }) {
  return (
    <span
      className={cn(
        PILL,
        active ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400' : 'border-border',
      )}
    >
      {active ? <Trans>Активна</Trans> : <Trans>Архів</Trans>}
    </span>
  )
}

function useDay(row: TosVersionDto): string {
  // Stryker disable next-line StringLiteral: a name the formatter does not know prints the same
  return formatDate(row.createdAt, useLocale(), 'shortYYYY')
}

function Version({ row, add }: { row: TosVersionDto; add: ReactNode }) {
  const { t } = useLingui()
  const day = useDay(row)
  return (
    <div className="flex flex-col gap-4 sm:rounded-xl sm:border sm:border-border sm:bg-card sm:p-4">
      <div data-testid="tos-line" className="flex items-center gap-2">
        <div
          data-testid="tos-meta"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[13px]"
        >
          <span
            className={cn(
              PILL,
              // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
              'border-primary/40 bg-primary/10 text-primary tabular-nums',
            )}
          >
            <Trans>Версія {row.version}</Trans>
          </span>
          <Status active={row.isActive} />
          <span className="text-muted-foreground tabular-nums">
            <Trans>Опубліковано {day}</Trans>
          </span>
        </div>
        {add}
      </div>
      <MarkdownText body={row.bodyMarkdown} kind="terms" label={t`Текст умов`} testId="tos-text" />
    </div>
  )
}

function NoVersion() {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-12 text-center">
      <ScrollText aria-hidden className="h-8 w-8 text-muted-foreground" />
      <p className="font-semibold">
        <Trans>Активної версії ще немає</Trans>
      </p>
      <p className="text-sm text-muted-foreground">
        <Trans>Створіть першу версію умов використання.</Trans>
      </p>
      <Button asChild className="h-11 lg:pointer-fine:h-9">
        <Link to="/admin/tos/new">
          <Plus aria-hidden className="mr-1.5 h-4 w-4" />
          <Trans>Створити першу версію</Trans>
        </Link>
      </Button>
    </div>
  )
}

function History({
  versions,
  shown,
  onOpen,
}: {
  versions: TosVersionDto[]
  shown: TosVersionDto | undefined
  onOpen: () => void
}) {
  return (
    <nav aria-labelledby="tos-history" data-testid="tos-history-list">
      <h3
        id="tos-history"
        className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        <Trans>Історія версій</Trans>
      </h3>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {versions.map((row) => (
          <li key={row.id}>
            <HistoryRow row={row} current={row === shown} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </nav>
  )
}

function HistoryRow({
  row,
  current,
  onOpen,
}: {
  row: TosVersionDto
  current: boolean
  onOpen: () => void
}) {
  const day = useDay(row)
  return (
    <Link
      to="/admin/tos"
      search={row.isActive ? {} : { v: row.version }}
      // Without `exact` the link of the active version is «open» on every `?v=` too.
      activeOptions={{ exact: true }}
      aria-current={current ? 'page' : undefined}
      onClick={onOpen}
      data-testid={`tos-history-item-v${row.version}`}
      className="flex min-h-[52px] items-center gap-3 border-l-2 border-transparent px-3 py-2 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:border-primary aria-[current=page]:bg-accent"
    >
      <span className="flex min-w-0 flex-1 flex-col text-sm tabular-nums">
        <span className="font-medium">
          <Trans>Версія {row.version}</Trans>
        </span>
        <span className="text-[13px] leading-[18px] text-muted-foreground">{day}</span>
      </span>
      <Status active={row.isActive} />
    </Link>
  )
}
