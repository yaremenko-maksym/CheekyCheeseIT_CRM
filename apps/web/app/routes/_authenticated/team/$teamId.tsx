import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import type { TeamDto } from '@crm/shared'
import { ArchiveConfirmDialog } from '@/components/archive/ArchiveConfirmDialog'
import { ProfileOffline, SectionFailed, StaleNotice } from '@/components/user-profile/ProfileStates'
import { RecordSection, SectionAction } from '@/components/user-profile/RecordSection'
import { ConfirmCard } from '@/components/users/user-dialog/ConfirmCard'
import { useAuth } from '@/context/auth'
import { useOnline } from '@/hooks/use-online'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useRoutePending } from '@/hooks/use-route-pending'
import { api } from '@/lib/axios'
import { getAxiosStatus } from '@/lib/axios-utils'
import { useLocale } from '@/lib/i18n'
import { TEAM_PAGE_ROLES } from '@/lib/route-access'
import { fetchProjects, fetchTeam, type UserOption } from './team-detail/api'
import { AboutTeam } from './team-detail/components/AboutTeam'
import { ActiveProjectsCard } from './team-detail/components/ActiveProjectsCard'
import { AddMemberDialog } from './team-detail/components/AddMemberDialog'
import { EditTeamDialog } from './team-detail/components/EditTeamDialog'
import { MembersCard } from './team-detail/components/MembersCard'
import { RotateSeniorDialog } from './team-detail/components/RotateSeniorDialog'
import { TeamActionsMenu } from './team-detail/components/TeamActionsMenu'
import { TeamFrame } from './team-detail/components/TeamFrame'
import { TeamLoadingSkeleton, TeamRowsSkeleton } from './team-detail/components/TeamLoadingSkeleton'
import { TeamLoadFailed, TeamNotFound } from './team-detail/components/TeamNotFound'
import { canRotateSeniorOn, needsUserList } from './team-detail/constants'
import {
  activeMember,
  addMemberCandidates,
  opensNoProfile,
  teamActiveProjects,
  vacantSeniors,
  visibleMembers,
} from './team-detail/roster'
import { useRemoveMember } from './team-detail/use-remove-member'
import { useTeamFrame } from './use-team-frame'

export const Route = createFileRoute('/_authenticated/team/$teamId')({
  component: TeamDetailPage,
})

/** Every open form belongs to the team it was opened for, and to who opened it. */
function TeamDetailPage() {
  const { teamId } = Route.useParams()
  const { user } = useAuth()
  return <TeamDetail key={`${teamId} ${user?.id}`} teamId={teamId} />
}

type OpenForm = 'edit' | 'add' | 'rotate' | 'archive' | 'leave' | null

function TeamDetail({ teamId }: { teamId: string }) {
  const { t } = useLingui()
  const locale = useLocale()
  const navigate = useNavigate()
  const { denied } = useRoleGuard(TEAM_PAGE_ROLES)
  const { user } = useAuth()
  const role = user?.role
  const viewerId = user?.id
  const online = useOnline()
  const kind = useTeamFrame()
  const [form, setForm] = useState<OpenForm>(null)
  const closeForm = () => setForm(null)
  const toList = (replace: boolean) => void navigate({ to: '/team', search: true, replace })

  const teamQuery = useQuery({
    queryKey: ['team', teamId],
    queryFn: () => fetchTeam(teamId),
    enabled: !!user,
  })
  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: fetchProjects,
    enabled: !!user,
  })
  const team = teamQuery.data
  const projects = projectsQuery.data

  const canManage =
    role === 'ADMIN' || (role === 'HR' && !!team?.members.some((m) => m.userId === viewerId))
  const canRotateSenior = canRotateSeniorOn(user, team)

  // Asked when a picker opens: a load of the page does not need everybody.
  const picks = form === 'add' || form === 'rotate'
  const usersQuery = useQuery<UserOption[]>({
    queryKey: ['users'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    // A MANAGER (#1615 group 4) needs the list only for the rotate-senior picker; it is his scope.
    enabled: picks && needsUserList(canManage, canRotateSenior),
  })
  // The active teams, as the list has them: a senior of one of them cannot be picked, the API
  // refuses it with 400.
  const teamsQuery = useQuery<TeamDto[]>({
    queryKey: ['teams', { archived: 'active' }],
    queryFn: () => api.get<TeamDto[]>('/teams').then((r) => r.data),
    enabled: canRotateSenior && form === 'rotate',
    staleTime: 30_000,
  })

  const candidates = useMemo(
    () =>
      usersQuery.data && team && projects
        ? addMemberCandidates(usersQuery.data, team, projects, role, locale)
        : undefined,
    [usersQuery.data, team, projects, role, locale],
  )
  const seniors = useMemo(
    () =>
      usersQuery.data && teamsQuery.data
        ? vacantSeniors(usersQuery.data, teamsQuery.data, locale)
        : undefined,
    [usersQuery.data, teamsQuery.data, locale],
  )

  const { remove, removing } = useRemoveMember(teamId, team?.members, () => toList(true))
  // The first load again after a failure: its message stays in place until the answer.
  const retrying = teamQuery.isLoading && teamQuery.errorUpdatedAt > 0
  const { pending, showSkeleton } = useRoutePending(teamQuery.isLoading && !retrying)

  const queryClient = useQueryClient()
  if (denied) return null

  const listed = pending
    ? queryClient
        .getQueriesData<TeamDto[]>({ queryKey: ['teams'] })
        .map(([, teams]) => teams?.find(({ id }) => id === teamId))
        .find(Boolean)
    : undefined
  const status = getAxiosStatus(teamQuery.error)
  const missing = status === 403 || status === 404 || status === 400
  // After a loaded team too: whoever left it, or lost the access, must not go on reading it.
  const shown = missing ? undefined : team

  const actions = shown ? (
    <TeamActionsMenu
      team={shown}
      viewerRole={role}
      canRotateSenior={canRotateSenior}
      onRotateSenior={() => setForm('rotate')}
      onArchive={() => setForm('archive')}
    />
  ) : null
  const canEdit = canManage && !shown?.archivedAt
  // A team that did not come has a message with a heading of its own.
  const label = pending ? t`Завантажуємо команду` : t`Команда`

  return (
    <>
      <TeamFrame
        kind={kind}
        team={shown}
        label={label}
        loading={pending}
        skeleton={showSkeleton}
        actions={actions}
        readOnly={!!shown && !canEdit && role !== 'ADMIN' && role !== 'MANAGER'}
        onClose={() => toList(false)}
      >
        {shown ? (
          <div className="space-y-4">
            {!online ? (
              <ProfileOffline />
            ) : teamQuery.isError ? (
              <StaleNotice query={teamQuery} />
            ) : null}
            <AboutTeam
              team={shown}
              viewerRole={role}
              showNotes={canManage}
              action={
                canEdit ? (
                  <SectionAction
                    label={t`Редагувати команду`}
                    testId="team-edit-button"
                    onClick={() => setForm('edit')}
                  >
                    <Trans>Редагувати</Trans>
                  </SectionAction>
                ) : null
              }
            />
            <MembersCard
              members={shown.members}
              viewerRole={role}
              viewerId={viewerId}
              canManage={canManage}
              removing={removing}
              onRemove={(userId) => {
                if (userId === viewerId) setForm('leave')
                else remove({ userId, self: false })
              }}
              action={
                canEdit ? (
                  <SectionAction
                    label={t`Додати учасника`}
                    testId="team-add-member-button"
                    onClick={() => setForm('add')}
                  >
                    <Trans>Додати учасника</Trans>
                  </SectionAction>
                ) : null
              }
            />
            {/* Not for JUNIOR (task #11) and not for SENIOR (task-senior-ui-followups §3b): they see
                no juniors, so a slot without a name would add nothing. */}
            {role === 'JUNIOR' || role === 'SENIOR' ? null : projects ? (
              <ActiveProjectsCard
                visibleProjects={teamActiveProjects(shown, projects)}
                viewerRole={role}
                members={shown.members}
              />
            ) : (
              <RecordSection title={<Trans>Активні проєкти</Trans>}>
                {projectsQuery.isError ? (
                  <SectionFailed query={projectsQuery} />
                ) : (
                  <TeamRowsSkeleton rows={1} />
                )}
              </RecordSection>
            )}
          </div>
        ) : missing ? (
          <TeamNotFound userRole={role} />
        ) : pending ? (
          showSkeleton ? (
            <TeamLoadingSkeleton
              facts={opensNoProfile(role)}
              // The list beside the team knows its type; a DROP has no other team.
              drop={role === 'DROP' || listed?.type === 'DROP'}
              notes={(role === 'ADMIN' || role === 'HR') && (!listed || !!listed.notes)}
              hrs={listed ? Math.max(1, listed.members.filter((m) => m.role === 'HR').length) : 1}
              members={listed ? visibleMembers(listed.members, role).length : 3}
            />
          ) : (
            <div aria-busy="true" />
          )
        ) : (
          <TeamLoadFailed
            online={online}
            retrying={teamQuery.isFetching}
            onRetry={() => void teamQuery.refetch()}
          />
        )}
      </TeamFrame>

      {shown && form === 'edit' ? (
        <EditTeamDialog team={shown} canEditShare={role === 'ADMIN'} onClose={closeForm} />
      ) : null}
      {shown && viewerId && form === 'add' ? (
        <AddMemberDialog
          teamId={shown.id}
          viewerId={viewerId}
          candidates={candidates}
          query={{
            isError: usersQuery.isError || projectsQuery.isError,
            refetch: () =>
              Promise.all([usersQuery, projectsQuery].map((q) => q.isError && q.refetch())),
          }}
          onClose={closeForm}
        />
      ) : null}
      {shown && form === 'rotate' ? (
        <RotateSeniorDialog
          teamId={shown.id}
          activeSenior={activeMember(shown, 'SENIOR')}
          vacantSeniors={seniors}
          query={{
            isError: usersQuery.isError || teamsQuery.isError,
            refetch: () =>
              Promise.all([usersQuery, teamsQuery].map((q) => q.isError && q.refetch())),
          }}
          onClose={closeForm}
        />
      ) : null}
      {shown && form === 'archive' ? (
        <ArchiveConfirmDialog
          entityType="team"
          entityId={shown.id}
          entityName={shown.name}
          onClose={closeForm}
        />
      ) : null}
      <ConfirmCard
        open={!!shown && form === 'leave'}
        title={<Trans>Вийти з команди?</Trans>}
        description={
          <Trans>
            Ви втратите доступ до команди {team?.name}. Повернути вас зможе адміністратор або інший
            HR цієї команди.
          </Trans>
        }
        safe={<Trans>Залишитися</Trans>}
        act={<Trans>Вийти з команди</Trans>}
        destructive
        onSafe={closeForm}
        onAct={() => {
          closeForm()
          // Stryker disable next-line ConditionalExpression: equivalent, the question is there only for a user; it narrows the type
          if (viewerId) remove({ userId: viewerId, self: true })
        }}
        testId="team-leave"
      />
    </>
  )
}
