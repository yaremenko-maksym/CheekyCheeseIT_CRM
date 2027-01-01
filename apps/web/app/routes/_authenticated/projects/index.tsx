import { useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { Plus, UsersRound } from 'lucide-react'
import { z } from 'zod'
import type { ProjectDto } from '@crm/shared'
import { compareNames } from '@crm/shared'
import { useAuth } from '@/context/auth'
import { useActiveTeam } from '@/hooks/use-active-team'
import { useDeviceClass } from '@/hooks/use-device-class'
import { useOnline } from '@/hooks/use-online'
import { PROJECTS_DEFAULT_QUERY_KEY } from '@/hooks/use-project-approvals'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { canManageProjects, PROJECTS_PAGE_ROLES } from '@/lib/route-access'
import { useLocale } from '@/lib/i18n'
import { api } from '@/lib/axios'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { RejoinTeamDialog } from '@/components/users/RejoinTeamDialog'
import { useBoardSeniors } from '../interviews/use-board-seniors'
import {
  PROJECT_STATUS_FILTERS,
  projectStatusTabsFor,
  STATUS_FILTER_LABEL_MESSAGES,
  type ProjectStatusFilter,
  PROJECTS_HEADING_ID,
} from './constants'
import { ProjectCreateDialog } from './components/ProjectCreateDialog'
import { DOCK_ROOM } from './components/ProjectFormPanel'
import { ProjectsDeskTable } from './components/ProjectsDeskTable'
import {
  ProjectsEmpty,
  ProjectsLoadFailure,
  ProjectsNotice,
  STATE_BUTTON,
  StateBlock,
} from './components/ProjectsState'
import { ProjectsToolbar } from './components/ProjectsToolbar'
import { ProjectsTouchList, ProjectsTouchSkeleton } from './components/ProjectsTouchList'
import { SectionNav } from './components/SectionNav'
import { projectsOfView, searchProjects, sortProjects, type ProjectSort } from './projects-list'
import { useCreateProjectForm } from './use-create-project-form'

/**
 * A teamless SENIOR sees a way back into a team instead of an empty list. The query always runs, so
 * the hook order is one for every role.
 */
function useTeamlessSeniorGate(isSenior: boolean): boolean {
  const { isTeamless, isLoading } = useActiveTeam()
  return isSenior && !isLoading && isTeamless
}

// `status` is deep-linkable, so an ADMIN can send a colleague the queue itself. `archived=true` is
// the older shape of the archive link and still opens it.
// The router has already parsed `?archived=true` into a boolean. Any other value is dropped: a
// coerced one would open the archive for `?archived=abc` too.
const projectsSearchSchema = z.object({
  status: z.enum(PROJECT_STATUS_FILTERS).optional().catch(undefined),
  archived: z.boolean().optional().catch(undefined),
})

export const Route = createFileRoute('/_authenticated/projects/')({
  validateSearch: (search) => projectsSearchSchema.parse(search),
  component: ProjectsPage,
})

type UserOption = {
  id: string
  displayName: string
  email: string
  role: string
  avatarUrl: string | null
  avatarDocumentId: string | null
}

/** The shell caps a page at 1152 px without side room; the frames have 24 px until the cap applies. */
const DESK_PAGE =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  'flex min-h-0 flex-1 flex-col gap-3.5 px-[clamp(4px,calc((1152px-100%)*24),24px)] pb-6 pt-5'
const DESK_CARD =
  // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
  '@container min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card [scrollbar-gutter:stable]'

/** Keyed by the account: a filter or a form of the one who left never meets the one who came. */
function ProjectsPage() {
  const { user } = useAuth()
  return <ProjectsScreen key={user?.id} />
}

function ProjectsScreen() {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { denied } = useRoleGuard(PROJECTS_PAGE_ROLES)
  const { user } = useAuth()
  const search = Route.useSearch()
  const navigate = useNavigate()
  const device = useDeviceClass()
  const online = useOnline()
  const desk = device === 'desktop'
  const scroller = useRef<HTMLDivElement>(null)

  const isTeamless = useTeamlessSeniorGate(user?.role === 'SENIOR')
  const [rejoinDialogOpen, setRejoinDialogOpen] = useState(false)

  // manager-role plan PR 3: a MANAGER creates his own projects (the API scopes the senior / drop)
  const canCreate = canManageProjects(user?.role)
  const isAdmin = user?.role === 'ADMIN'
  // Mirrors `assertWriteFinanceFieldsAllowed`: only ADMIN / MANAGER may send the senior share at create.
  const canEditSeniorShare = isAdmin || user?.role === 'MANAGER'

  const views = projectStatusTabsFor(user?.role)
  const asked = search.status ?? (search.archived === true ? 'ARCHIVED' : undefined)
  const askedInVain = asked !== undefined && !views.includes(asked)
  const view: ProjectStatusFilter = asked === undefined || askedInVain ? 'ACTIVE' : asked
  // The address must not go on naming a view this viewer does not have. `replace`, so the back
  // button does not return to it.
  useEffect(() => {
    if (askedInVain) void navigate({ to: '/projects', search: {}, replace: true })
  }, [askedInVain, navigate])

  const [showCreate, setShowCreate] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [pickedOwnerId, setOwnerId] = useState('ALL')
  const [sort, setSort] = useState<ProjectSort>('companyName:asc')

  // One answer backs the active, pending and rejected views (`projectsOfView`), so switching between
  // them asks nothing. The archive is a question of its own: until it answers there are no rows,
  // never the rows of the view before.
  const archive = view === 'ARCHIVED'
  const list = useQuery({
    queryKey: archive ? ['projects', { archived: 'true' }] : PROJECTS_DEFAULT_QUERY_KEY,
    queryFn: () =>
      api.get<ProjectDto[]>(`/projects${archive ? '?archived=true' : ''}`).then((r) => r.data),
    enabled: !!user,
  })
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(list.isLoading && list.errorUpdateCount === 0)

  const people = useQuery({
    queryKey: ['users'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    enabled: canCreate,
  })
  // The server refuses a create for a senior the viewer may not write for, so offer only the others.
  const { data: boardSeniors } = useBoardSeniors(showCreate, 0)
  const seniorUsers = boardSeniors?.filter((s) => s.canWrite)
  const dropUsers = people.data?.filter((u) => u.role === 'DROP') ?? []

  const createForm = useCreateProjectForm({
    canEditPaymentType: isAdmin,
    canEditSeniorShare,
    setShowCreate,
  })

  const inView = useMemo(
    () => (list.data ? projectsOfView(list.data, view) : []),
    [list.data, view],
  )
  // Seniors, and whoever else leads a project of this view: an admin.
  const owners = useMemo(() => {
    const leads = new Set(inView.map((p) => p.seniorId))
    // Stryker disable next-line ArrayDeclaration: a string is nobody's senior, the filter drops it
    const everyone = people.data ?? []
    return everyone
      .filter((u) => u.role === 'SENIOR' || leads.has(u.id))
      .sort((a, b) => compareNames(locale)(a.displayName, b.displayName))
  }, [people.data, inView, locale])
  // A person gone from the list has no name to show, so the page filters by nobody. Without a list
  // the choice stands.
  const ownerId = people.data?.every((u) => u.id !== pickedOwnerId) ? 'ALL' : pickedOwnerId
  const ownerName = people.data?.find((u) => u.id === ownerId)?.displayName

  const shown = useMemo(() => {
    const own = ownerId === 'ALL' ? inView : inView.filter((p) => p.seniorId === ownerId)
    return sortProjects(searchProjects(own, searchText), sort)
  }, [inView, ownerId, searchText, sort])

  // Rules of Hooks: after every hook. `denied` flips mid-mount once `useAuth` resolves to a
  // disallowed role. The layout route gates this page too; this is defense in depth.
  if (denied) return null

  const title = (
    <h1
      id={PROJECTS_HEADING_ID}
      tabIndex={-1}
      className={device === 'mobile' ? 'px-4 pt-1 text-[28px] font-bold leading-9' : 'sr-only'}
    >
      <Trans>Проєкти</Trans>
    </h1>
  )

  if (isTeamless) {
    const block = (
      <StateBlock
        icon={UsersRound}
        testId="projects-teamless-empty-state"
        title={<Trans>У вас немає активної команди</Trans>}
        text={
          <Trans>
            Створіть свою команду або приєднайтеся до команди дропа, щоб отримати доступ до
            проєктів.
          </Trans>
        }
      >
        <Button type="button" className={STATE_BUTTON} onClick={() => setRejoinDialogOpen(true)}>
          <Trans>Створити або обрати команду</Trans>
        </Button>
      </StateBlock>
    )
    return (
      <div className="flex h-full flex-col">
        {title}
        {desk ? (
          <div className={DESK_PAGE}>
            <div className={DESK_CARD}>{block}</div>
          </div>
        ) : (
          block
        )}
        <RejoinTeamDialog open={rejoinDialogOpen} onClose={() => setRejoinDialogOpen(false)} />
      </div>
    )
  }

  const viewer = { id: user?.id, role: user?.role }
  // A rejected project always comes with its reason for an ADMIN, so a missing one is on its way
  // while the list is being read.
  const reasonPending = list.fetchStatus !== 'idle'
  const failed = !list.data && !pending
  const viewLabel = (v: ProjectStatusFilter) => i18n._(STATUS_FILTER_LABEL_MESSAGES[v])
  const changeView = (next: ProjectStatusFilter) => {
    // Every view starts from its first row.
    scroller.current!.scrollTop = 0
    void navigate({ to: '/projects', search: next === 'ACTIVE' ? {} : { status: next } })
  }
  const retry = () => void list.refetch()

  const total = inView.length
  const found = shown.length
  const count =
    found === 0 ? null : (
      <span
        data-testid="projects-count"
        className="whitespace-nowrap text-[13px] tabular-nums text-muted-foreground"
      >
        <Trans>
          Показано {found} з {total}
        </Trans>
      </span>
    )

  const loadingRows = desk ? (
    <ProjectsDeskTable projects={shown} loading viewer={viewer} reasonPending={reasonPending} />
  ) : (
    <ProjectsTouchSkeleton />
  )
  const body = failed ? (
    <ProjectsLoadFailure online={online} busy={list.isFetching} onRetry={retry} />
  ) : pending ? (
    showSkeleton ? (
      loadingRows
    ) : null
  ) : found === 0 ? (
    <ProjectsEmpty
      view={view}
      total={total}
      query={searchText.trim()}
      owner={ownerName}
      isAdmin={isAdmin}
      canCreate={canCreate}
      onReset={() => {
        setSearchText('')
        setOwnerId('ALL')
      }}
    />
  ) : desk ? (
    <ProjectsDeskTable
      projects={shown}
      loading={false}
      viewer={viewer}
      reasonPending={reasonPending}
    />
  ) : (
    <>
      <ProjectsTouchList projects={shown} viewer={viewer} reasonPending={reasonPending} />
      <p className="p-4 text-center">{count}</p>
    </>
  )

  const notice = list.data ? (
    <ProjectsNotice online={online} failed={list.isError} busy={list.isFetching} onRetry={retry} />
  ) : null

  const createButton =
    canCreate && device !== 'mobile' ? (
      <Button
        type="button"
        data-testid="projects-create"
        onClick={() => setShowCreate(true)}
        className="h-11 shrink-0 lg:pointer-fine:h-9"
      >
        <Plus aria-hidden className="size-4" />
        <Trans>Новий проєкт</Trans>
      </Button>
    ) : null
  const hasStrip = desk && views.length > 1

  const toolbar = (
    <ProjectsToolbar
      device={device}
      search={searchText}
      onSearchChange={setSearchText}
      views={views}
      view={view}
      onViewChange={changeView}
      viewLabel={viewLabel}
      // Already there while the people load: a filter that came later would move the row.
      owners={isAdmin && (people.isPending || owners.length > 0) ? owners : null}
      // Another try keeps the control in its place: the status alone goes back to "pending".
      ownersFailed={isAdmin && people.errorUpdateCount > 0 && !people.data}
      ownersBusy={people.isFetching}
      onRetryOwners={() => void people.refetch()}
      ownerId={ownerId}
      ownerName={ownerName}
      onOwnerChange={setOwnerId}
      sort={sort}
      onSortChange={setSort}
      count={desk ? count : null}
      action={hasStrip ? null : createButton}
    />
  )

  return (
    <div className="flex h-full flex-col" aria-busy={pending}>
      {/* The result of a switch or a search lies outside the focused control, so it is announced. */}
      <p role="status" className="sr-only">
        {pending
          ? t`Завантаження проєктів`
          : failed
            ? null
            : t`${viewLabel(view)}. Показано проєктів: ${found}.`}
      </p>
      {desk ? (
        <div data-testid="projects-desk" className={cn(DESK_PAGE, showCreate && DOCK_ROOM)}>
          {title}
          {notice}
          {hasStrip ? (
            <div className="flex items-center justify-between gap-3">
              <SectionNav
                testId="projects-status-tabs"
                label={t`Фільтр проєктів за статусом`}
                items={views.map((v) => ({
                  value: v,
                  label: viewLabel(v),
                  ...(v === 'ARCHIVED' ? { testId: 'toggle-archived-projects' } : {}),
                }))}
                value={view}
                onChange={changeView}
              />
              {createButton}
            </div>
          ) : null}
          {toolbar}
          <div ref={scroller} data-testid="projects-scroller" className={DESK_CARD}>
            {body}
          </div>
        </div>
      ) : (
        <div
          ref={scroller}
          data-testid="projects-scroller"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div className="max-w-[680px] pb-22 sm:pb-4">
            {title}
            {/* Mostly there is nothing to say: then no room is taken either. */}
            {notice ? <div className="px-3 pt-2 empty:hidden">{notice}</div> : null}
            {toolbar}
            {body}
          </div>
        </div>
      )}

      {canCreate && device === 'mobile' ? (
        <button
          type="button"
          data-testid="projects-create"
          aria-label={t`Новий проєкт`}
          onClick={() => setShowCreate(true)}
          className="fixed bottom-[calc(var(--modal-bottom)+16px)] right-4 z-30 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95"
        >
          <Plus aria-hidden className="size-6" />
        </button>
      ) : null}

      <ProjectCreateDialog
        showCreate={showCreate}
        form={createForm}
        canEditPaymentType={isAdmin}
        canEditSeniorShare={canEditSeniorShare}
        seniorUsers={seniorUsers}
        dropUsers={dropUsers}
      />
    </div>
  )
}
