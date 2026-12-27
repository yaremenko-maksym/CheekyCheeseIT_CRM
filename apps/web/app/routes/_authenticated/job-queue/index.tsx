/**
 * /job-queue — r5 Task 7.2. The external vacancy queue (ADMIN | HR | MANAGER — a MANAGER, manager-role
 * plan PR 3b, is scoped like an HR to the live teams he manages): status tabs with authorized
 * counts, search + bounded filters (URL state, applied explicitly), the infinite-scroll list,
 * the refresh / partial / access-lost notices. An HR reads all of their teams at once (no team
 * switch, task-hr-queue-all-teams). Opening a row writes
 * `?card=<id>`, which opens the card (Task 7.3); closing it clears `card`. Layout and copy:
 * docs/design/vacancy-queue.md.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createFileRoute, useNavigate, useRouter } from '@tanstack/react-router'
import { Trans } from '@lingui/react/macro'
import { AlertTriangle, CloudAlert, Lock, RefreshCw, Users, WifiOff } from 'lucide-react'
import { z } from 'zod'
import {
  JOB_QUEUE_SALARY_MIN_MONTHLY_MAX,
  JOB_QUEUE_SENIOR_FILTER_MAX,
  jobAvailabilitySchema,
  jobQueueEligibilitySchema,
  jobQueueSalaryCurrencySchema,
  jobQueueSalaryStatedSchema,
  jobQueueSortSchema,
  jobQueueTabSchema,
  jobSourceTypeSchema,
  type ExternalVacancyPrefill,
  type JobQueueListItemDto,
  type JobQueueSort,
  type JobQueueTab,
  type TeamDto,
} from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useFocusRescue } from '@/hooks/use-focus-rescue'
import { useOnline } from '@/hooks/use-online'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { useQuery } from '@tanstack/react-query'
import { TEAMS_QUERY, useActiveTeams } from '@/hooks/use-active-team'
import {
  canonicalSeniorIds,
  useJobQueue,
  useJobQueueSeniorOptions,
  type QueueRole,
  type QueueScopeSignature,
} from '@/hooks/use-job-queue'
import { STATE_BUTTON, StaleNotice, StateBlock } from '@/components/recruiting/ScreenStates'
import { DOCK_ROOM } from '@/components/recruiting/SidePanel'
import { Button } from '@/components/ui/button'
import { JobQueueCard } from '@/components/job-queue/JobQueueCard'
import { JobQueueStatusTabs } from '@/components/job-queue/JobQueueStatusTabs'
import { AiLimitsNotice } from '@/components/job-sourcing/AiLimitsNotice'
import { HideQuestion } from '@/components/job-queue/HideQuestion'
import { JobQueueList } from '@/components/job-queue/JobQueueList'
import { QueueFrame, QueueToolbar, QueueTools } from '@/components/job-queue/JobQueueToolbar'
import { SourceBudgetPanel } from '@/components/job-sourcing/SourceBudgetPanel'
import { BookmarkletInstallDialog } from '@/components/job-queue/BookmarkletInstallDialog'
import { ExternalSubmissionDialog } from '@/components/job-queue/ExternalSubmissionDialog'
import { ExternalSourcesBlock } from '@/components/job-queue/ExternalSourcesBlock'
import { bookmarkletUsed, takeStashedPrefill } from '@/lib/external-prefill'
import { cn } from '@/lib/utils'
import {
  JobQueueAppliedFilters,
  appliedFilterCount,
  coherentSalary,
  type JobQueueFilterValue,
} from '@/components/job-queue/JobQueueFilters'

// Every param degrades to its default on a bad value (`.catch`) — a hand-edited URL never 500s the page.
const searchSchema = z.object({
  tab: jobQueueTabSchema.catch('NEW').default('NEW'),
  // absent = relevance, the default order; only «спочатку нові» shows in the URL
  sort: jobQueueSortSchema.optional().catch(undefined),
  search: z.string().trim().min(1).max(200).optional().catch(undefined),
  source: z.array(jobSourceTypeSchema).min(1).optional().catch(undefined),
  eligibility: z.array(jobQueueEligibilitySchema).min(1).optional().catch(undefined),
  availability: z.array(jobAvailabilitySchema).min(1).optional().catch(undefined),
  // canonical before the bound: a duplicate or a different case never counts toward the limit
  seniorIds: z
    .array(z.string().uuid())
    .min(1)
    .transform(canonicalSeniorIds)
    .pipe(z.array(z.string()).max(JOB_QUEUE_SENIOR_FILTER_MAX))
    .optional()
    .catch(undefined),
  salary: z.array(jobQueueSalaryStatedSchema).min(1).optional().catch(undefined),
  salaryCurrency: jobQueueSalaryCurrencySchema.optional().catch(undefined),
  salaryMinMonthly: z
    .number()
    .int()
    .min(1)
    .max(JOB_QUEUE_SALARY_MIN_MONTHLY_MAX)
    .optional()
    .catch(undefined),
  card: z.string().uuid().optional().catch(undefined),
})
type QueueSearch = z.infer<typeof searchSchema>

export const Route = createFileRoute('/_authenticated/job-queue/')({
  validateSearch: searchSchema,
  component: JobQueuePage,
})

/** Drops `undefined` keys so the URL (and its equality) carries only what is set. */
function compact<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>
  }
}

/** A hand-edited URL with bounds the API refuses is read without them, never sent as a 400. */
const filterValueOf = (search: QueueSearch): JobQueueFilterValue =>
  coherentSalary(
    compact({
      source: search.source,
      eligibility: search.eligibility,
      availability: search.availability,
      seniorIds: search.seniorIds,
      salary: search.salary,
      salaryCurrency: search.salaryCurrency,
      salaryMinMonthly: search.salaryMinMonthly,
    }),
  )
const sortOf = (search: QueueSearch): JobQueueSort => search.sort ?? 'relevance'

/** Keyed by the account: a card, a form or a question of the one who left never meets the next one. */
export function JobQueuePage() {
  const { user } = useAuth()
  return <JobQueueScreen key={user?.id} />
}

function JobQueueScreen() {
  const { denied } = useRoleGuard(['ADMIN', 'HR', 'MANAGER'])
  const { user } = useAuth()
  const isManager = user?.role === 'MANAGER'
  // a live team of either type (SENIOR or DROP) is a queue scope (owner decision 2026-11-24)
  const member = useActiveTeams()
  // an ADMIN may register for any live team, not only the ones they belong to
  const teamsQuery = useQuery({ ...TEAMS_QUERY, enabled: user?.role === 'ADMIN' || isManager })
  const allTeams = teamsQuery.data
  // a MANAGER is a member of no team: `GET /teams` answers him only the live teams he manages
  const teams = isManager ? (allTeams?.filter((t) => !t.archivedAt) ?? null) : member.teams
  const teamsFailed = isManager ? teamsQuery.isError : member.isError
  const refetchTeams = isManager ? teamsQuery.refetch : member.refetch
  const search = Route.useSearch()
  // these buttons unmount on click, so focus parks here: the team-list retry (error block becomes
  // the skeleton) and the two refresh buttons (returnToTop)
  const bodyRef = useRef<HTMLDivElement>(null)
  // state, not a ref: the sentinel's observer has to rebuild once the scroller exists
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null)
  useFocusRescue(bodyRef)
  const headingId = useId()
  const device = useDeviceClass()
  const online = useOnline()
  // an HR without a team never mounts the queue, so a stashed hand-off would bounce `/` here forever
  const noTeam = (user?.role === 'HR' || isManager) && teams?.length === 0
  useEffect(() => {
    if (noTeam) takeStashedPrefill()
  }, [noTeam])

  // the teams and then the first page are one load, so one line says it once, from its start
  const [listLoading, setListLoading] = useState(false)
  const teamsLoading = user?.role !== 'ADMIN' && teams === null && online && !teamsFailed
  const { showSkeleton: saysLoading } = useRoutePending(teamsLoading || listLoading)

  if (denied || !user || (user.role !== 'ADMIN' && user.role !== 'HR' && !isManager)) return null

  // the refresh buttons (list foot and top notice) unmount on click, and the list is replaced from the top
  const returnToTop = () => {
    bodyRef.current!.focus()
    // after the focus, whose own scroll-into-view this overrides
    scrollRoot!.scrollTop = 0
  }

  let body
  if (user.role === 'ADMIN') {
    body = (
      <QueueBody
        scope={{ actorId: user.id, role: 'ADMIN', teamId: null }}
        search={search}
        submissionTeams={allTeams?.filter((t) => !t.archivedAt) ?? []}
        scrollRoot={scrollRoot}
        focusPark={bodyRef}
        onReturnToTop={returnToTop}
        onLoading={setListLoading}
      />
    )
  } else if (teams === null) {
    // without the team list there is no scope to load: offer a retry, not an endless skeleton
    body = !online ? (
      <StateBlock
        area
        failed
        icon={WifiOff}
        testId="job-queue-offline"
        title={<Trans>Немає з’єднання</Trans>}
        text={<Trans>Дані з’являться, щойно з’єднання повернеться.</Trans>}
      />
    ) : teamsFailed ? (
      <StateBlock
        area
        failed
        icon={CloudAlert}
        testId="job-queue-error"
        title={<Trans>Не вдалося завантажити чергу</Trans>}
        text={<Trans>Спробуйте ще раз трохи пізніше.</Trans>}
      >
        <Button
          variant="secondary"
          className={STATE_BUTTON}
          onClick={() => {
            bodyRef.current!.focus()
            void refetchTeams()
          }}
        >
          <Trans>Повторити</Trans>
        </Button>
      </StateBlock>
    ) : (
      <QueueFrame
        tab={search.tab}
        search={search.search ?? ''}
        value={filterValueOf(search)}
        sort={sortOf(search)}
        desk={device === 'desktop'}
      />
    )
  } else if (teams.length === 0) {
    body = (
      <StateBlock
        area
        icon={Users}
        testId="job-queue-no-team"
        title={
          isManager ? (
            <Trans>Ви не керуєте жодною командою</Trans>
          ) : (
            <Trans>Вам не призначено жодної команди</Trans>
          )
        }
        text={
          isManager ? (
            <Trans>Черга з’явиться, коли адміністратор призначить вас менеджером команди.</Trans>
          ) : (
            <Trans>Черга з’явиться, коли адміністратор додасть вас до команди.</Trans>
          )
        }
      />
    )
  } else {
    // every own team at once: with no team id the server reads the union of the HR's (MANAGER's) teams
    body = (
      <QueueBody
        scope={{ actorId: user.id, role: isManager ? 'MANAGER' : 'HR', teamId: null }}
        search={search}
        // senior options lack team ids, so we filter by active SENIOR members already loaded in TeamDto.members
        submissionTeams={teams.filter((t) =>
          t.members.some((m) => m.role === 'SENIOR' && !m.leftAt),
        )}
        scrollRoot={scrollRoot}
        focusPark={bodyRef}
        onReturnToTop={returnToTop}
        onLoading={setListLoading}
      />
    )
  }

  return (
    // the authenticated layout's `main` is `overflow-hidden`, so the page scrolls itself
    <div
      ref={setScrollRoot}
      data-testid="job-queue-scroll"
      // the only scroller on the page: focusable, or scroll keys do nothing until a row has focus
      tabIndex={0}
      role="region"
      aria-labelledby={headingId}
      className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div
        data-testid="job-queue-page"
        className={cn(
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
          '@container flex w-full min-w-0 flex-col gap-3 px-4 pt-1 pb-6 max-lg:max-w-[672px] sm:pt-4 lg:px-[clamp(4px,calc((1152px-100%)*24),24px)] lg:pt-5',
          DOCK_ROOM,
        )}
      >
        <h1 id={headingId} className="text-[28px] leading-9 font-bold sm:sr-only">
          <Trans>Черга вакансій</Trans>
        </h1>
        {/* backlog 381: always mounted, so the loading line is announced; only its text changes */}
        <p data-testid="job-queue-status" role="status" className="sr-only">
          {saysLoading && <Trans>Завантажуємо чергу</Trans>}
        </p>
        <div
          ref={bodyRef}
          tabIndex={-1}
          data-testid="job-queue-body"
          className="flex min-w-0 flex-col gap-3 outline-none"
        >
          {body}
        </div>
      </div>
    </div>
  )
}

function QueueBody({
  scope,
  search,
  submissionTeams,
  scrollRoot,
  focusPark,
  onReturnToTop,
  onLoading,
}: {
  scope: QueueScopeSignature & { role: QueueRole }
  search: QueueSearch
  submissionTeams: readonly TeamDto[]
  scrollRoot: HTMLElement | null
  focusPark: RefObject<HTMLDivElement | null>
  onReturnToTop: () => void
  /** Whether the first page is on its way. */
  onLoading: (loading: boolean) => void
}) {
  const navigate = useNavigate()
  const device = useDeviceClass()
  const online = useOnline()
  const [hiding, setHiding] = useState<JobQueueListItemDto | null>(null)
  const router = useRouter()
  const filterValue = filterValueOf(search)
  const sort = sortOf(search)
  // part of the query key: a sort change starts a fresh list from page 1
  const filters = compact({
    ...filterValue,
    search: search.search,
    sort: sort === 'relevance' ? undefined : sort,
  })
  const queue = useJobQueue(scope, search.tab, filters)
  const seniorOptions = useJobQueueSeniorOptions(scope)
  // an HR none of whose teams has a senior has nobody to register for
  const canRegister = scope.role === 'ADMIN' || submissionTeams.length > 0
  // the feed links follow the first selected senior, as the submission dialog does
  const feedSenior = seniorOptions.data?.items.find((s) => s.id === search.seniorIds?.[0])
  // the box shows the applied search and follows the URL (back / forward)
  const [draftSearch, setDraftSearch] = useState(search.search ?? '')
  const [appliedSearch, setAppliedSearch] = useState(search.search)
  if (appliedSearch !== search.search) {
    setAppliedSearch(search.search)
    setDraftSearch(search.search ?? '')
  }

  const go = (next: Partial<QueueSearch>) =>
    void navigate({ to: '/job-queue', search: compact(next) })

  /** Closes this card only: a late answer never closes the next one or puts old filters back. */
  const closeCard = (id: string, options?: { replace: boolean }) =>
    void navigate({
      to: '/job-queue',
      search: (now) => {
        const next = searchSchema.parse(now)
        return compact(next.card === id ? { ...next, card: undefined } : next)
      },
      ...options,
    })

  // the bookmarklet's payload, stashed at boot (client.tsx); taken once, so a reload does not reopen
  // it. StrictMode calls this initializer twice and keeps the first result (the second take is null).
  const [external, setExternal] = useState<{
    open: boolean
    prefill: ExternalVacancyPrefill | null
  }>(() => {
    const prefill = takeStashedPrefill()
    return { open: prefill !== null, prefill }
  })
  // after the take above, which marks the bookmarklet used: an HR arriving with a payload is not nagged
  // not over a card deep link: a row opened in a new tab must not stack two dialogs
  const [installOpen, setInstallOpen] = useState(
    () => scope.role === 'HR' && !bookmarkletUsed() && !search.card,
  )
  // the order is not a filter: applying or resetting filters keeps it
  const base = { tab: search.tab, sort: search.sort }
  const page = queue.data?.pages[0]
  const items = queue.data?.pages.flatMap((p) => p.items)
  const loading = queue.isPending && online
  // before the paint: between the teams and the first page the load never looks finished
  useLayoutEffect(() => {
    onLoading(loading)
    return () => onLoading(false)
  }, [loading, onLoading])
  const clearSearch = () => go({ ...search, search: undefined })
  const resetFilters = () => go({ ...base, search: search.search })

  const onRestart = () => {
    onReturnToTop()
    void queue.restart()
  }

  const cardId = search.card

  let notice = null
  if (queue.refreshRequired) {
    notice = (
      <div
        data-testid="job-queue-refresh"
        role="status"
        className="flex items-center gap-2 rounded-xl border border-yellow-muted/40 bg-yellow-subtle py-1 pl-3 pr-1 text-sm"
      >
        <RefreshCw aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <p className="min-w-0 flex-1">
          <Trans>З’явилися оновлення</Trans>
        </p>
        <Button
          variant="ghost"
          className="h-11 shrink-0 px-3 font-semibold text-primary lg:pointer-fine:h-8"
          onClick={onRestart}
        >
          <Trans>Показати</Trans>
        </Button>
      </div>
    )
  } else if (page?.generation?.capped) {
    notice = (
      <p
        data-testid="job-queue-partial"
        className="flex items-start gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground"
      >
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <Trans>
          Список може бути неповним: показано лише найрелевантніші вакансії. Уточніть пошук або
          фільтри, щоб побачити решту.
        </Trans>
      </p>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* Over everything the page has: what stands below it may be old. */}
      {items && !queue.refreshRequired ? (
        <StaleNotice
          online={online}
          failed={queue.isError && !queue.isFetchNextPageError}
          busy={queue.isFetching}
          offlineText={<Trans>Немає з’єднання. Показуємо збережену чергу.</Trans>}
          onRetry={() => void queue.refetch()}
        />
      ) : null}
      {/* ADMIN only, collapsed: at the top because the list below is infinite and would bury it */}
      <SourceBudgetPanel canView={scope.role === 'ADMIN'} collapsible />
      <QueueTools
        onRegister={canRegister ? () => setExternal({ open: true, prefill: null }) : undefined}
        onInstall={() => setInstallOpen(true)}
      />
      <ExternalSourcesBlock
        roles={feedSenior?.technicalRoles}
        seniorName={feedSenior?.name}
        onRegister={canRegister ? () => setExternal({ open: true, prefill: null }) : undefined}
      />
      <BookmarkletInstallDialog open={installOpen} onOpenChange={setInstallOpen} />
      <ExternalSubmissionDialog
        open={external.open}
        onOpenChange={(open) => setExternal((e) => ({ ...e, open }))}
        scope={scope}
        teams={submissionTeams}
        seniorId={search.seniorIds?.[0]}
        prefill={external.prefill}
        onSubmitted={() => {
          setExternal({ open: false, prefill: null })
          go({ ...search, tab: 'SUBMITTED', card: undefined })
        }}
        onOpenCard={(card) => {
          setExternal({ open: false, prefill: null })
          go({ ...search, card })
        }}
      />
      <JobQueueStatusTabs
        value={search.tab}
        counts={page?.counts ?? null}
        onChange={(tab: JobQueueTab) => go({ ...search, tab, card: undefined })}
        toolbar={
          <QueueToolbar
            draft={draftSearch}
            onDraft={setDraftSearch}
            onSearch={() => go({ ...search, search: draftSearch.trim() || undefined })}
            onClear={search.search ? clearSearch : undefined}
            filters={{
              cardId,
              // one panel at a time stands beside the list
              onOpen: () => cardId && closeCard(cardId),
              value: filterValue,
              seniors: {
                items: seniorOptions.data?.items,
                isError: seniorOptions.isError,
                onRetry: () => void seniorOptions.refetch(),
              },
              onApply: (next) =>
                go({
                  ...base,
                  search: search.search,
                  source: next.source,
                  eligibility: next.eligibility,
                  availability: next.availability,
                  seniorIds: next.seniorIds,
                  salary: next.salary,
                  salaryCurrency: next.salaryCurrency,
                  salaryMinMonthly: next.salaryMinMonthly,
                }),
            }}
            sort={sort}
            onSort={(next) => go({ ...search, sort: next === 'published' ? next : undefined })}
          />
        }
      >
        <JobQueueAppliedFilters
          value={filterValue}
          seniors={seniorOptions.data?.items}
          onReset={resetFilters}
        />

        {/* H.8: global state, shown beside (not instead of) the refresh / partial notice */}
        <AiLimitsNotice notice={page?.sourcingNotice} testId="job-queue-ai-limits" />
        {notice}

        {queue.accessLost ? (
          <StateBlock
            area
            failed
            icon={Lock}
            testId="job-queue-access-lost"
            title={<Trans>Немає доступу до цієї черги</Trans>}
            text={
              <Trans>
                Можливо, вас вивели з команди. Оновіть сторінку або зверніться до адміністратора.
              </Trans>
            }
          />
        ) : queue.refreshRequired && !items ? null : (
          <JobQueueList
            items={items}
            // a failed next page / refetch keeps `data` but flips `status` to 'error' (Query v5):
            // loaded rows stay on screen (the list reads `status` only without rows) and the foot
            // shows the append error instead
            status={queue.status}
            tab={search.tab}
            role={scope.role}
            device={device}
            online={online}
            selectedId={search.card}
            onHide={setHiding}
            total={page?.counts[search.tab] ?? 0}
            hasSearch={!!search.search}
            hasFilters={appliedFilterCount(filterValue) > 0}
            hasNextPage={queue.hasNextPage}
            isFetching={queue.isFetching}
            isFetchingNextPage={queue.isFetchingNextPage}
            isFetchNextPageError={queue.isFetchNextPageError}
            refreshRequired={queue.refreshRequired}
            scrollRoot={scrollRoot}
            onLoadMore={() => void queue.fetchNextPage()}
            onRetry={() => void queue.refetch()}
            onRestart={onRestart}
            onOpen={(card, newTab) =>
              newTab
                ? window.open(
                    router.buildLocation({ to: '/job-queue', search: compact({ ...search, card }) })
                      .href,
                    '_blank',
                    'noopener',
                  )
                : go({ ...search, card })
            }
            onResetFilters={resetFilters}
            onClearSearch={clearSearch}
          />
        )}
      </JobQueueStatusTabs>
      <HideQuestion
        scope={scope}
        target={hiding && { opportunityId: hiding.opportunityId }}
        onClose={() => setHiding(null)}
      />
      {cardId && (
        <JobQueueCard
          scope={scope}
          opportunityId={cardId}
          onClose={(options) => closeCard(cardId, options)}
          focusFallback={focusPark}
        />
      )}
    </div>
  )
}
