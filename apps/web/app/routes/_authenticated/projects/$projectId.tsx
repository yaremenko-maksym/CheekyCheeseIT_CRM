import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto, ProjectMemberDto } from '@crm/shared'
import { type ExchangeRates } from '@/routes/_authenticated/finance/constants'
import { useAuth } from '@/context/auth'
import { type UnarchiveCascadeEntity } from '@/hooks/use-archive'
import { useDeviceClass, useMediaQuery } from '@/hooks/use-device-class'
import { useOnline } from '@/hooks/use-online'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { PROJECTS_PAGE_ROLES } from '@/lib/route-access'
import { api } from '@/lib/axios'
import { getAxiosStatus } from '@/lib/axios-utils'
import { cn } from '@/lib/utils'
import { pendingShareAudience } from '@/components/pending-share/cancel-pending-share'
import { seniorShareInForce } from '@/components/projects/senior-share-in-force'
import { Skeleton } from '@/components/ui/skeleton'
import { ProjectsNotice } from './components/ProjectsState'
import { ProjectTeam } from './components/ProjectTeam'
import { UnansweredWrite } from './components/UnansweredWrite'
import { SectionNav, type SectionNavItem } from './components/SectionNav'
import { PendingShareApprovalBanner } from './ProjectApprovalBanners'
import { ProjectArchiveDialog } from './ProjectArchiveDialog'
import { ProjectDropDialogs } from './ProjectDropDialogs'
import { ProjectEditDialog } from './ProjectEditDialog'
import { ProjectHero } from './ProjectHero'
import { ProjectMemberDialogs, type UserForAdd } from './ProjectMemberDialogs'
import { ProjectLoadError, ProjectNotFound } from './ProjectNotFound'
import { ProjectOverviewTab } from './ProjectOverviewTab'
import { ProjectTransactions } from './ProjectTransactions'
import { ProjectCascadeUnarchiveModal } from './ProjectUnarchive'
import { useProjectPermissions } from './use-project-permissions'
import { useProjectWriter } from './use-project-writer'

export const Route = createFileRoute('/_authenticated/projects/$projectId')({
  component: ProjectDetailPage,
  // Another project is another page: its open dialogs close. A dialog left open would show a project
  // the user did not open it for, and a late save of the first project would close it.
  remountDeps: ({ params }) => params,
})

type ProjectTab = 'overview' | 'members' | 'finance'

/** From here the overview shows the team beside the facts (spec §3.3). */
// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
const TWO_COLUMNS = '(min-width: 1440px)'
// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
const COLUMN = 'flex min-w-0 flex-col gap-3'

/** Keyed by the account: a tab or a form of the one who left never meets the one who came. */
function ProjectDetailPage() {
  const { user } = useAuth()
  return <ProjectDetailScreen key={user?.id} />
}

function ProjectDetailScreen() {
  const { t } = useLingui()
  const { denied } = useRoleGuard(PROJECTS_PAGE_ROLES)
  const { projectId } = Route.useParams()
  const { user } = useAuth()
  const desk = useDeviceClass() === 'desktop'
  const twoColumns = useMediaQuery(TWO_COLUMNS)
  const online = useOnline()
  const writer = useProjectWriter(projectId)

  const [editOpen, setEditOpen] = useState(false)
  const [addMemberOpen, setAddMemberOpen] = useState(false)
  const [addedMemberIds, setAddedMemberIds] = useState<Set<string>>(new Set())
  const [removeMemberTarget, setRemoveMemberTarget] = useState<ProjectMemberDto | null>(null)
  const [activeTab, setActiveTab] = useState<ProjectTab>('overview')
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false)
  const [cascadeEntities, setCascadeEntities] = useState<UnarchiveCascadeEntity[] | null>(null)
  const [dropPickerOpen, setDropPickerOpen] = useState(false)
  const [detachDropConfirmOpen, setDetachDropConfirmOpen] = useState(false)

  const { data: rates } = useQuery<ExchangeRates>({
    queryKey: ['exchange-rate', 'today'],
    queryFn: () => api.get<ExchangeRates>('/finance/exchange-rate').then((r) => r.data),
    staleTime: 1000 * 60 * 60,
  })

  const detail = useQuery({
    queryKey: ['projects', projectId],
    queryFn: () => api.get<ProjectDetailDto>(`/projects/${projectId}`).then((r) => r.data),
    enabled: !!user,
  })
  const project = detail.data

  const {
    canArchive,
    canManage,
    canOpenEdit,
    canRemoveMembers,
    canAddMembers,
    canSeeProjectFinance,
    canEditOverride,
    canAccessLegend,
    canManageCredentials,
  } = useProjectPermissions(user, project)

  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => api.get<UserForAdd[]>('/users').then((r) => r.data),
    enabled: canAddMembers,
  })

  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(
    detail.isLoading && detail.errorUpdateCount === 0,
  )

  // Rules of Hooks: after every hook. `denied` flips mid-mount once `useAuth` resolves to a
  // disallowed role. The layout route gates this page too; this is defense in depth.
  if (denied || !user) return null

  // A refused (403), missing (404) or malformed (400) id can never load. Any other failure keeps the
  // project that is already on the screen.
  const errorStatus = getAxiosStatus(detail.error)
  if (errorStatus === 400 || errorStatus === 403 || errorStatus === 404) return <ProjectNotFound />

  const page = cn(
    // Stryker disable next-line StringLiteral: presentational classes; projects.spec.ts measures the page at every width
    'flex flex-col gap-3 px-4 pb-6 pt-3 lg:pt-5',
    !desk && 'max-w-[680px]',
    desk && !twoColumns && 'max-w-[760px]',
  )

  if (pending) {
    return (
      <div className="h-full" aria-busy="true">
        {showSkeleton ? (
          <div
            role="status"
            aria-label={t`Завантаження проєкту`}
            className={page}
            data-testid="project-detail-skeleton"
          >
            <div className="flex items-start gap-3.5 pb-1">
              <Skeleton className="size-14 shrink-0 rounded-[14px]" />
              <div className="flex flex-1 flex-col gap-2 pt-1">
                <Skeleton className="h-5 w-40 max-w-full" />
                <Skeleton className="h-5 w-56 max-w-full" />
                <Skeleton className="h-4 w-32 max-w-full" />
              </div>
            </div>
            <Skeleton className="h-[52px] w-full rounded-xl lg:w-72" />
            <Skeleton className="h-64 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        ) : null}
      </div>
    )
  }

  const retry = () => void detail.refetch()
  if (!project) {
    return <ProjectLoadError online={online} busy={detail.isFetching} onRetry={retry} />
  }

  const activeMembers = project.members.filter((m) => m.leftAt === null)
  const hasActiveJunior = activeMembers.some((m) => m.role === 'JUNIOR')
  // Stryker disable next-line ArrayDeclaration: until the list is here its size is not read (`people.ready`)
  const everyone = users.data ?? []
  const availableToAdd = everyone.filter((u) => {
    if (u.role === 'ADMIN' || u.role === 'SENIOR') return false
    if (u.role === 'DROP') return false // DROP goes through PATCH /projects/:id, not POST /members
    if (activeMembers.some((m) => m.userId === u.id)) return false
    if (u.role === 'JUNIOR') {
      if (hasActiveJunior) return false
      if (u.hasActiveProject) return false
    }
    return true
  })
  const dropCandidates = everyone.filter((u) => u.role === 'DROP')

  const tabs: SectionNavItem<ProjectTab>[] = [
    { value: 'overview', label: t`Огляд`, testId: 'tab-overview' },
    { value: 'members', label: t`Склад`, testId: 'tab-members' },
    ...(canSeeProjectFinance
      ? [{ value: 'finance' as const, label: t`Фінанси`, testId: 'tab-finance' }]
      : []),
  ]

  const team = (
    <ProjectTeam
      project={project}
      viewerRole={user.role}
      canAddMembers={canAddMembers}
      canRemoveMembers={canRemoveMembers}
      canManageDrop={canManage}
      people={{
        ready: !!users.data,
        failed: canAddMembers && !users.data && users.errorUpdateCount > 0,
        busy: users.isFetching,
        onRetry: () => void users.refetch(),
      }}
      availableToAddCount={availableToAdd.length}
      dropCandidatesCount={dropCandidates.length}
      onAddMember={() => {
        setAddedMemberIds(new Set())
        setAddMemberOpen(true)
      }}
      onRemoveMember={setRemoveMemberTarget}
      onAttachDrop={() => setDropPickerOpen(true)}
      onDetachDrop={() => setDetachDropConfirmOpen(true)}
    />
  )
  const overview = (
    <ProjectOverviewTab
      project={project}
      viewerId={user.id}
      viewerRole={user.role}
      canSeeProjectFinance={canSeeProjectFinance}
      canEditOverride={canEditOverride}
      canAccessLegend={canAccessLegend}
      canManageCredentials={canManageCredentials}
    />
  )

  return (
    <div className="h-full min-h-0 overflow-y-auto" data-testid="project-scroller">
      <div className={page} data-testid="project-column">
        <ProjectsNotice
          of="project"
          online={online}
          failed={detail.isError}
          busy={detail.isFetching}
          onRetry={retry}
        />
        {/* An open form says it itself. */}
        {editOpen ? null : <UnansweredWrite writer={writer} />}
        <ProjectHero
          project={project}
          viewerId={user.id}
          viewerRole={user.role}
          rates={rates}
          canArchive={canArchive}
          canOpenEdit={canOpenEdit}
          onEdit={() => setEditOpen(true)}
          onArchive={() => setArchiveDialogOpen(true)}
          onCascadeRequired={setCascadeEntities}
        />
        {/* Only for the one the proposal waits on; everyone else reads it beside the share. */}
        {project.pendingSeniorShare &&
        pendingShareAudience(user.id, project.pendingSeniorShare) === 'approver' ? (
          <PendingShareApprovalBanner
            // Another proposal is another question: its reason and its dialog start empty.
            key={`${project.pendingSeniorShare.approverId} ${project.pendingSeniorShare.percent} ${project.pendingSeniorShare.effectivePercentAfterApproval}`}
            projectId={project.id}
            currentPercent={seniorShareInForce(project).percent}
            pending={project.pendingSeniorShare}
          />
        ) : null}
        <div>
          <SectionNav
            testId={`project-detail-tabs-${projectId}`}
            label={t`Розділи проєкту`}
            items={tabs}
            value={activeTab}
            onChange={setActiveTab}
            fill={!desk}
          />
        </div>
        {activeTab === 'members' ? (
          <div className={COLUMN}>{team}</div>
        ) : activeTab === 'finance' && canSeeProjectFinance ? (
          <div className={COLUMN}>
            <ProjectTransactions
              project={project}
              viewer={user}
              rates={rates}
              canCancelPendingShare={canEditOverride}
              busy={detail.isFetching}
              onRetry={retry}
            />
          </div>
        ) : (
          // One place for the overview at every width: a move would lose what is typed in it.
          // Stryker disable next-line StringLiteral,LogicalOperator,ConditionalExpression: happy-dom computes no layout; the E2E measures it
          <div className={cn('grid grid-cols-1 gap-3', twoColumns && 'grid-cols-2 items-start')}>
            <div className={COLUMN}>{overview}</div>
            {twoColumns ? <div className={COLUMN}>{team}</div> : null}
          </div>
        )}
      </div>

      <ProjectEditDialog
        project={project}
        projectId={projectId}
        viewerRole={user.role}
        canOpenEdit={canOpenEdit}
        canEditOverride={canEditOverride}
        open={editOpen}
        onClose={() => setEditOpen(false)}
      />
      <ProjectMemberDialogs
        projectId={projectId}
        removeMemberTarget={removeMemberTarget}
        onCloseRemoveMember={() => setRemoveMemberTarget(null)}
        addMemberOpen={addMemberOpen}
        onCloseAddMember={() => setAddMemberOpen(false)}
        availableToAdd={availableToAdd}
        addedMemberIds={addedMemberIds}
        onMemberAdded={(userId) => setAddedMemberIds((prev) => new Set(prev).add(userId))}
      />
      <ProjectDropDialogs
        projectId={projectId}
        currentDropDisplayName={project.effectiveTeam?.drop?.displayName}
        dropCandidates={dropCandidates}
        dropPickerOpen={dropPickerOpen}
        onCloseDropPicker={() => setDropPickerOpen(false)}
        detachDropConfirmOpen={detachDropConfirmOpen}
        onCloseDetachDropConfirm={() => setDetachDropConfirmOpen(false)}
      />
      {archiveDialogOpen ? (
        <ProjectArchiveDialog
          projectId={project.id}
          projectName={project.name}
          onClose={() => setArchiveDialogOpen(false)}
        />
      ) : null}
      {cascadeEntities ? (
        <ProjectCascadeUnarchiveModal
          projectId={project.id}
          projectName={project.name}
          entities={cascadeEntities}
          onClose={() => setCascadeEntities(null)}
        />
      ) : null}
    </div>
  )
}
