import { useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Users } from 'lucide-react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { VacancyApplication, VacancyApplicationStatus } from '@crm/shared'
import { FilterChips } from '@/components/recruiting/FilterChips'
import {
  isRefusal,
  LoadFailure,
  STATE_BUTTON,
  StateBlock,
} from '@/components/recruiting/ScreenStates'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useRoutePending } from '@/hooks/use-route-pending'
import type { ApplicationActions } from '../use-application-actions'
import {
  ApplicationsDeskTable,
  ApplicationsTouchList,
  ApplicationsTouchSkeleton,
} from './ApplicationRows'

export type ApplicationsFilter = 'ALL' | VacancyApplicationStatus

const DESK_CARD =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card [scrollbar-gutter:stable]'

/** The tab while the vacancy itself is not there yet: the place of the filter and the rows. */
export function ApplicationsSkeleton({
  desk,
  actions,
}: {
  desk: boolean
  actions: ApplicationActions
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5">
      <Skeleton
        className={
          // Stryker disable next-line ConditionalExpression: happy-dom computes no layout; the E2E measures it
          desk
            ? // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'h-[42px] w-105 rounded-xl pointer-coarse:h-[54px]'
            : // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
              'mx-4 mb-1.5 h-11 rounded-full'
        }
      />
      <div
        className={
          // Stryker disable next-line ConditionalExpression: happy-dom computes no layout; the E2E measures it
          desk ? DESK_CARD : undefined
        }
      >
        {desk ? (
          <ApplicationsDeskTable
            applications={[]}
            actions={actions}
            canDelete={false}
            onOpen={() => {}}
            loading
            selectedId={undefined}
          />
        ) : (
          <ApplicationsTouchSkeleton />
        )}
      </div>
    </div>
  )
}

/** «Відгуки» (spec §3.1, §3.3, §8): the filter stays in place whatever stands under it. */
export function ApplicationsTab({
  query,
  desk,
  online,
  filter,
  onFilterChange,
  actions,
  canDelete,
  siteUrl,
  selectedId,
  onOpen,
}: {
  query: UseQueryResult<VacancyApplication[]>
  desk: boolean
  online: boolean
  filter: ApplicationsFilter
  onFilterChange: (filter: ApplicationsFilter) => void
  actions: ApplicationActions
  canDelete: boolean
  siteUrl: string | null
  selectedId: string | undefined
  onOpen: (application: VacancyApplication) => void
}) {
  const { t } = useLingui()
  const scroller = useRef<HTMLDivElement>(null)
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)

  const applications = isRefusal(query.error) ? undefined : query.data
  const failed = !applications && !pending
  const of = (status: ApplicationsFilter) =>
    (applications ?? []).filter((a) => status === 'ALL' || a.status === status)
  const shown = of(filter)
  const count = (status: ApplicationsFilter) => (applications ? of(status).length : null)
  const options = [
    { value: 'ALL', label: t`Усі`, count: count('ALL') },
    { value: 'NEW', label: t`Нові`, count: count('NEW') },
    { value: 'VIEWED', label: t`Переглянуті`, count: count('VIEWED') },
    { value: 'REJECTED', label: t`Відмова`, count: count('REJECTED') },
  ] as const
  const filterLabel = options.find((option) => option.value === filter)?.label ?? ''

  const rows = { applications: shown, actions, canDelete, onOpen }
  const body = pending ? (
    showSkeleton ? (
      desk ? (
        <ApplicationsDeskTable {...rows} applications={[]} loading selectedId={undefined} />
      ) : (
        <ApplicationsTouchSkeleton />
      )
    ) : null
  ) : failed ? (
    <LoadFailure
      title={<Trans>Не вдалося завантажити відгуки</Trans>}
      error={query.error}
      online={online}
      busy={query.isFetching}
      onRetry={() => void query.refetch()}
      testId="applications-load-failure"
    />
  ) : applications?.length === 0 ? (
    <StateBlock
      icon={Users}
      testId="applications-empty-state"
      title={<Trans>Поки немає відгуків</Trans>}
      text={<Trans>Відгуки з’являються тут, коли кандидат надсилає форму на сайті.</Trans>}
    >
      {siteUrl ? (
        <Button asChild variant="secondary" className={STATE_BUTTON}>
          <a href={siteUrl} target="_blank" rel="noopener noreferrer">
            <Trans>На сайті</Trans>
          </a>
        </Button>
      ) : null}
    </StateBlock>
  ) : shown.length === 0 ? (
    <StateBlock
      icon={Users}
      testId="applications-filtered-empty"
      title={<Trans>Немає відгуків із таким статусом</Trans>}
    >
      <Button
        type="button"
        variant="secondary"
        className={STATE_BUTTON}
        onClick={() => onFilterChange('ALL')}
      >
        <Trans>Показати всі</Trans>
      </Button>
    </StateBlock>
  ) : desk ? (
    <ApplicationsDeskTable {...rows} selectedId={selectedId} />
  ) : (
    <ApplicationsTouchList {...rows} />
  )

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3.5"
      aria-busy={pending}
      data-testid="applications-tab"
    >
      {/* The result of a filter lies outside the focused control, so it is announced. */}
      <p role="status" className="sr-only">
        {pending
          ? t`Завантаження відгуків`
          : failed
            ? null
            : t`${filterLabel}. Показано відгуків: ${shown.length}.`}
      </p>
      <FilterChips<ApplicationsFilter>
        label={t`Фільтр відгуків за статусом`}
        options={options}
        value={filter}
        onChange={(next) => {
          // Every view starts from its first row.
          if (scroller.current) scroller.current.scrollTop = 0
          onFilterChange(next)
        }}
        desk={desk}
        testId="applications-status-filter"
      />
      <div
        ref={scroller}
        data-testid="applications-scroller"
        className={
          // Stryker disable next-line ConditionalExpression: happy-dom computes no layout; the E2E measures it
          desk ? DESK_CARD : undefined
        }
      >
        {body}
      </div>
    </div>
  )
}
