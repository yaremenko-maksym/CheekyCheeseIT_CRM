import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Trans } from '@lingui/react/macro'
import { Plus } from 'lucide-react'
import type { TeamDto } from '@crm/shared'
import { PageHeader } from '@/components/crm/StickyPageHeader'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/auth'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useOnline } from '@/hooks/use-online'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { api } from '@/lib/axios'
import { useLocale } from '@/lib/i18n'
import { TEAM_PAGE_ROLES } from '@/lib/route-access'
import { trackFeatureClick } from '@/lib/telemetry'
import { cn } from '@/lib/utils'
import { fetchProjects } from '../team-detail/api'
import { TeamsDeskTable, TeamsTouchList } from './components/TeamRows'
import { TeamsState, teamsStateKind } from './components/TeamsState'
import { TeamsToolbar } from './components/TeamsToolbar'
import {
  countActiveProjects,
  deriveTeams,
  teamsStatuses,
  teamsStatusFor,
  type TeamsSearch,
  type TeamsSearchPatch,
  type TeamsStatus,
} from './teams-search'

const HrCreateSeniorDialog = lazy(() =>
  import('./components/HrCreateSeniorDialog').then((mod) => ({
    default: mod.HrCreateSeniorDialog,
  })),
)
const UserDialog = lazy(() =>
  import('@/components/users/UserDialog').then((mod) => ({ default: mod.UserDialog })),
)

/** The value of `GET /teams?archived=`; it is also the end of the query key. */
const ARCHIVED: Record<TeamsStatus, 'active' | 'true' | 'all'> = {
  active: 'active',
  archived: 'true',
  all: 'all',
}

async function fetchTeams(archived: 'active' | 'true' | 'all'): Promise<TeamDto[]> {
  const res = await api.get<TeamDto[]>(
    archived === 'active' ? '/teams' : `/teams?archived=${archived}`,
  )
  return res.data
}

const NO_COUNTS: ReadonlyMap<string, number> = new Map()

// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
const GUTTER = 'px-4 lg:px-[clamp(4px,calc((1152px-100%)*24),24px)]'

export function TeamsPage({
  search,
  onSearchChange,
  selectedId,
}: {
  search: TeamsSearch
  onSearchChange: (patch: TeamsSearchPatch, opts?: { replace?: boolean }) => void
  /** The team that is open beside the list. */
  selectedId?: string | undefined
}) {
  const locale = useLocale()
  const { denied } = useRoleGuard(TEAM_PAGE_ROLES)
  const { user } = useAuth()
  const navigate = useNavigate()
  const online = useOnline()
  const device = useDeviceClass()
  const searchBox = useRef<HTMLInputElement>(null)
  const createButton = useRef<HTMLButtonElement>(null)

  const isHr = user?.role === 'HR'
  // Manager-role plan PR 3: MANAGER has no `/users` screen, so he creates his people from here.
  const isManager = user?.role === 'MANAGER'
  const status = teamsStatusFor(search, user?.role)

  const teamsQuery = useQuery({
    queryKey: ['teams', { archived: ARCHIVED[status] }],
    queryFn: () => fetchTeams(ARCHIVED[status]),
    enabled: !!user,
    placeholderData: keepPreviousData,
  })
  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: fetchProjects,
    enabled: !!user,
  })

  // One team and no list to choose from: they land on it. JUNIOR is shut out by the route map.
  const onlyTeam =
    !selectedId && (user?.role === 'SENIOR' || user?.role === 'JUNIOR' || user?.role === 'DROP')
      ? teamsQuery.data?.length === 1
        ? teamsQuery.data[0]?.id
        : undefined
      : undefined
  useEffect(() => {
    // Replaces: Back must not come to a page that sends forward again.
    if (onlyTeam) {
      void navigate({ to: '/team/$teamId', params: { teamId: onlyTeam }, replace: true })
    }
  }, [onlyTeam, navigate])

  const counts = useMemo(() => projects && countActiveProjects(projects), [projects])
  const { isLoading, isFetching, isPlaceholderData, isError } = teamsQuery
  // The first load again after a failure: its message stays in place until the answer.
  const retrying = isLoading && teamsQuery.errorUpdatedAt > 0
  const { pending, showSkeleton } = useRoutePending(
    (isFetching && (isLoading || isPlaceholderData) && !retrying) || onlyTeam !== undefined,
  )
  // Rows of another status are never drawn, though they are kept while this one loads.
  const teams = pending || isPlaceholderData ? undefined : teamsQuery.data
  const filtered = useMemo(
    () => deriveTeams(teams ?? [], search, counts ?? NO_COUNTS, locale),
    [teams, search, counts, locale],
  )

  // Loaded on the first open, then kept: unmounting it mid-save would drop its pending state.
  const [seniorAsked, setSeniorAsked] = useState(false)
  const [seniorOpen, setSeniorOpen] = useState(false)
  const [userOpen, setUserOpen] = useState(false)
  /** The dialogs are opened by code, so their close gives the focus back here. */
  const closed = (close: () => void) => () => {
    close()
    requestAnimationFrame(() => createButton.current?.focus())
  }

  if (denied) return null

  const desktop = device === 'desktop'
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  const createClass = desktop ? undefined : 'h-11 max-sm:w-full'
  const create = isHr ? (
    <Button
      ref={createButton}
      className={createClass}
      onClick={() => {
        setSeniorAsked(true)
        setSeniorOpen(true)
      }}
    >
      <Plus aria-hidden className="size-4" />
      <Trans>Створити сеньйора</Trans>
    </Button>
  ) : isManager ? (
    <Button
      ref={createButton}
      className={createClass}
      data-testid="team-create-user-button"
      onClick={() => setUserOpen(true)}
    >
      <Plus aria-hidden className="size-4" />
      <Trans>Додати користувача</Trans>
    </Button>
  ) : null

  const kind = pending
    ? null
    : teamsStateKind({
        total: teams?.length,
        shown: filtered.length,
        archived: status === 'archived',
        online,
        failed: isError || retrying,
      })
  const rows = teams ? filtered : null

  return (
    <div className="flex h-full flex-col max-lg:overflow-y-auto">
      <h1 className="sr-only">
        <Trans>Команди</Trans>
      </h1>
      {desktop && create ? (
        <PageHeader className={GUTTER}>
          <div className="flex justify-end">{create}</div>
        </PageHeader>
      ) : null}
      <div
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        className={cn(
          'flex w-full max-w-[1280px] flex-col gap-4 py-4 lg:min-h-0 lg:flex-1',
          GUTTER,
        )}
      >
        <TeamsToolbar
          search={search}
          status={status}
          statuses={teamsStatuses(user?.role)}
          searchBox={searchBox}
          onSearchChange={(patch, opts) => {
            if (patch.status) trackFeatureClick('team-filter-change')
            onSearchChange(patch, opts)
          }}
          total={teams?.length}
          shown={filtered.length}
          stale={teams && isError ? teamsQuery : null}
          create={desktop ? null : create}
        />
        {showSkeleton ? (
          <p role="status" className="sr-only">
            <Trans>Завантажуємо команди</Trans>
          </p>
        ) : null}
        {kind ? (
          <TeamsState
            kind={kind}
            mayCreateSenior={isHr}
            retrying={isFetching}
            onRetry={() => void teamsQuery.refetch()}
            onReset={() => {
              // The button goes away with the state: the focus goes to the field it emptied.
              searchBox.current?.focus()
              onSearchChange({ q: undefined })
            }}
          />
        ) : rows || showSkeleton ? (
          desktop ? (
            <div className="min-h-0 flex-1">
              <TeamsDeskTable
                teams={rows}
                counts={counts}
                busy={isFetching}
                selectedId={selectedId}
              />
            </div>
          ) : (
            <TeamsTouchList teams={rows} busy={isFetching} selectedId={selectedId} />
          )
        ) : null}
      </div>

      {isHr && seniorAsked ? (
        <Suspense fallback={null}>
          <HrCreateSeniorDialog
            open={seniorOpen}
            onClose={closed(() => setSeniorOpen(false))}
            hrUserId={user.id}
          />
        </Suspense>
      ) : null}
      {/* Mounted only while open, so each open starts clean. */}
      {isManager && userOpen ? (
        <Suspense fallback={null}>
          <UserDialog mode="create" open onClose={closed(() => setUserOpen(false))} />
        </Suspense>
      ) : null}
    </div>
  )
}
