import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute } from '@tanstack/react-router'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { m } from 'motion/react'
import { useMemo, useRef, useState } from 'react'
import type { TeamDto, TeamWriteResponseDto } from '@crm/shared'
import { compareNames } from '@crm/shared'
import { useLingui } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { useLocale } from '@/lib/i18n'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { TEAM_PAGE_ROLES } from '@/lib/route-access'
import { api } from '@/lib/axios'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { toast } from 'sonner'
import { ArchiveConfirmDialog } from '@/components/archive/ArchiveConfirmDialog'
import {
  canRotateSeniorOn,
  container,
  isAddMemberCandidate,
  item,
  needsUserList,
} from './team-detail/constants'
import { fetchTeam, fetchProjects } from './team-detail/api'
import type { UserOption } from './team-detail/api'
import { EditTeamDialog } from './team-detail/components/EditTeamDialog'
import { AddMemberDialog } from './team-detail/components/AddMemberDialog'
import type { CandidateUser } from './team-detail/components/AddMemberDialog'
import { RotateSeniorDialog } from './team-detail/components/RotateSeniorDialog'
import { MembersCard } from './team-detail/components/MembersCard'
import { ActiveProjectsCard } from './team-detail/components/ActiveProjectsCard'
import { TeamLoadingSkeleton } from './team-detail/components/TeamLoadingSkeleton'
import { TeamNotFound } from './team-detail/components/TeamNotFound'
import { TeamDetailHeader } from './team-detail/components/TeamDetailHeader'
export const Route = createFileRoute('/_authenticated/team/$teamId')({
  component: TeamDetailPage,
})

function TeamDetailPage() {
  const { t } = useLingui()
  const locale = useLocale()
  const { denied } = useRoleGuard(TEAM_PAGE_ROLES)
  const { user } = useAuth()
  const { teamId } = Route.useParams()
  const queryClient = useQueryClient()

  const [showEdit, setShowEdit] = useState(false)
  const [showAddMember, setShowAddMember] = useState(false)
  // audit tab removed (PR-1 documents redesign)
  // ut-39b: explicit Archive button triggers ArchiveConfirmDialog (same flow
  // the AdminActionsMenu dropdown used to provide).
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false)
  // Drop role - phase 1 (AC5): rotate-senior dialog state. ADMIN or the
  // team's MANAGER can swap the active senior of a drop-team (owner decision 2026-12-23).
  const [rotateSeniorOpen, setRotateSeniorOpen] = useState(false)
  const [newSeniorId, setNewSeniorId] = useState<string>('')

  const removeMemberMutation = useMutation({
    mutationFn: (userId: string) => api.delete(`/teams/${teamId}/members/${userId}`),
    // After a refusal too: a member who is already gone must leave the page.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['team', teamId] })
      // Список команд в sidebar/карточках тоже показывает состав
      void queryClient.invalidateQueries({ queryKey: ['teams'] })
    },
    onError: (err) =>
      toast.error(getApiErrorMessage(err, t`Не вдалося виключити учасника — спробуйте ще раз`)),
  })

  // Drop role - phase 1 (AC5): rotate-senior mutation. Calls the new
  // controller endpoint POST /api/teams/:id/rotate-senior which delegates
  // to TeamsService.rotateSenior (existing service primitive).
  const rotateSeniorMutation = useMutation({
    mutationFn: (sId: string) =>
      api.post<TeamWriteResponseDto>(`/teams/${teamId}/rotate-senior`, { newSeniorId: sId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['team', teamId] })
      void queryClient.invalidateQueries({ queryKey: ['teams'] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['users-admin'] })
      toast.success(t`Сеньйора оновлено`)
      setRotateSeniorOpen(false)
      setNewSeniorId('')
    },
    onError: (err: unknown) => {
      toast.error(getApiErrorMessage(err, t`Не вдалося змінити сеньйора — спробуйте ще раз`))
    },
  })

  const {
    data: team,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['team', teamId],
    queryFn: () => fetchTeam(teamId),
    enabled: !!user && !!teamId,
  })

  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: fetchProjects,
    enabled: !!user,
  })

  const canManage =
    user?.role === 'ADMIN' ||
    (user?.role === 'HR' && team?.members.some((m) => m.userId === user?.id))

  // Drop role - phase 1 (AC5): drop-team rendering branch + rotate-senior
  // affordance. Active SENIOR = `role='SENIOR' && leftAt === null`.
  const isDropTeam = team?.type === 'DROP'
  const activeSenior = team?.members.find((m) => m.role === 'SENIOR' && !m.leftAt) ?? null
  const dropOwner = team?.members.find((m) => m.role === 'DROP' && !m.leftAt) ?? null
  const canRotateSenior = canRotateSeniorOn(user, team)

  const { data: allUsers } = useQuery<UserOption[]>({
    queryKey: ['users'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    // A MANAGER (#1615 group 4) needs the list only for the rotate-senior picker; it is his scope.
    enabled: needsUserList(canManage, canRotateSenior),
  })

  // Drop role - phase 1 (AC5): fetch all teams to filter out SENIORs that
  // already have an active team membership. Backend's `rotateSenior` rejects
  // such picks with 400 — this client filter is a UX guard.
  const { data: allTeamsForRotate } = useQuery<TeamDto[]>({
    queryKey: ['teams'],
    queryFn: () => api.get<TeamDto[]>('/teams').then((r) => r.data),
    enabled: !!(user && canRotateSenior && rotateSeniorOpen),
    staleTime: 30_000,
  })
  const vacantSeniors = useMemo(() => {
    if (!allUsers) return []
    const seniorsInActiveTeam = new Set(
      (allTeamsForRotate ?? [])
        .filter((t) => !t.archivedAt)
        .flatMap((t) =>
          t.members.filter((m) => m.role === 'SENIOR' && !m.leftAt).map((m) => m.userId),
        ),
    )
    return allUsers
      .filter((u) => u.role === 'SENIOR' && !seniorsInActiveTeam.has(u.id))
      .sort((a, b) => compareNames(locale)(a.displayName, b.displayName))
  }, [allUsers, allTeamsForRotate, locale])

  // Edit form
  // task-team-senior-share-override. `seniorSharePercentOverride` is a
  // string in the form (empty string = "no override", numeric string = a
  // 0-100 integer). We map it to `number | null` only at submit time so
  // the user can clear the field with no jumps in the input.
  const editForm = useForm({
    defaultValues: {
      name: team?.name ?? '',
      notes: team?.notes ?? '',
      seniorSharePercentOverride:
        team?.seniorSharePercentOverride !== null && team?.seniorSharePercentOverride !== undefined
          ? String(team.seniorSharePercentOverride)
          : '',
    },
    onSubmit: ({ value }) => {
      const raw = value.seniorSharePercentOverride.trim()
      const parsedOverride = raw === '' ? null : Number(raw)
      // `mutate`, not `mutateAsync`: onError shows the toast, and nobody here catches a rejection.
      updateMutation.mutate({
        name: value.name,
        notes: value.notes,
        seniorSharePercentOverride: parsedOverride,
      })
    },
  })

  const updateMutation = useMutation({
    mutationFn: (data: {
      name: string
      notes: string
      seniorSharePercentOverride: number | null
    }) => api.patch<TeamWriteResponseDto>(`/teams/${teamId}`, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['team', teamId] })
      void queryClient.invalidateQueries({ queryKey: ['teams'] })
      setShowEdit(false)
      toast.success(t`Команду оновлено`)
    },
    onError: (err: unknown) =>
      toast.error(getApiErrorMessage(err, t`Не вдалося оновити команду — спробуйте ще раз`)),
  })

  // Add member logic
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set())
  // A new object after every close, so a finished request does not close a dialog that was opened again.
  const addDialogOpening = useRef({})
  // Not `useOneAtATime`: one press adds several people, and two runs would also report twice.
  const adding = useRef(false)

  const addMemberMutation = useMutation({
    mutationFn: (userId: string) => api.post(`/teams/${teamId}/members`, { userId }),
    // After a refusal too: the page may show a list that is no longer true.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['team', teamId] })
      void queryClient.invalidateQueries({ queryKey: ['teams'] })
    },
    onError: (err: unknown) => {
      toast.error(getApiErrorMessage(err, t`Не вдалося додати до складу — спробуйте ще раз`))
    },
  })

  // Compute active projects for this team. Round 5: project lifecycle is
  // binary — active === archivedAt is null.
  // Drop role - phase 1 (AC5): drop-teams own projects via `dropId`
  // (`projects.dropId === drop.userId`), not through the senior link.
  const activeProjects =
    projects?.filter((p) => {
      if (p.archivedAt !== null) return false
      if (isDropTeam) {
        return dropOwner ? p.dropId === dropOwner.userId : false
      }
      return team?.members.some((m) => m.role === 'SENIOR' && m.userId === p.seniorId) ?? false
    }) ?? []

  // Junior sees only their own project
  const visibleProjects =
    user?.role === 'JUNIOR'
      ? activeProjects.filter((p) =>
          p.members?.some(
            (m: { userId: string; leftAt: string | null }) =>
              m.userId === user.id && m.leftAt === null,
          ),
        )
      : activeProjects

  // Rules of Hooks: moved here — after every hook above — instead of
  // between the mutations near the top and the ~10 hooks that follow it
  // (useQuery x4/useMemo/useForm/useMutation/useState/useMutation/useMemo).
  // `denied` flips false→true mid-mount once `useAuth`'s `isLoading`
  // resolves to a disallowed role; a guard sitting in the middle of the
  // hook list made that transition change the hook count between renders
  // ("Rendered fewer hooks than expected") — the same failure class
  // as the earlier crash on /team/$teamId. This
  // route is also gated at the layout level (see use-role-guard.ts), so
  // this remains defense-in-depth, not the only guard.
  const { pending, showSkeleton } = useRoutePending(isLoading)

  if (denied) return null

  if (pending && !showSkeleton) return <div className="h-full" aria-busy="true" />

  if (pending) {
    return <TeamLoadingSkeleton />
  }

  if (error || !team) {
    return <TeamNotFound userRole={user?.role} />
  }

  // Add member dialog filtering logic
  const memberUserIds = new Set(team?.members.map((m) => m.userId) ?? [])
  const teamHasSenior = team?.members.some((m) => m.role === 'SENIOR') ?? false

  const juniorIdsWithProjects = new Set(
    projects?.flatMap((p) =>
      p.archivedAt === null
        ? (p.members
            ?.filter((m: { leftAt: string | null }) => m.leftAt === null)
            .map((m: { userId: string }) => m.userId) ?? [])
        : [],
    ) ?? [],
  )

  const candidateUsers: CandidateUser[] = (allUsers || [])
    .filter((u: UserOption) => isAddMemberCandidate(u.role, user?.role))
    .map((u: UserOption): CandidateUser => {
      if (memberUserIds.has(u.id)) return { ...u, disabledReason: t`в команді` }
      if (u.role === 'SENIOR' && teamHasSenior) return { ...u, disabledReason: t`вже є сеньйор` }
      if (u.role === 'JUNIOR' && juniorIdsWithProjects.has(u.id))
        return { ...u, disabledReason: t`є проєкт` }
      return u
    })
    .sort((a: CandidateUser, b: CandidateUser) => {
      const aDisabled = !!a.disabledReason
      const bDisabled = !!b.disabledReason
      if (aDisabled !== bDisabled) return aDisabled ? 1 : -1
      return compareNames(locale)(a.displayName, b.displayName)
    })

  // A chosen person can become unavailable while the dialog is open (added by somebody else).
  const userIdsToAdd = new Set(
    candidateUsers.filter((u) => !u.disabledReason && selectedUserIds.has(u.id)).map((u) => u.id),
  )

  function toggleSelectedUser(userId: string) {
    setSelectedUserIds((prev) => {
      const next = new Set(prev)
      if (next.has(userId)) {
        next.delete(userId)
      } else {
        next.add(userId)
      }
      return next
    })
  }

  async function handleAddMembers() {
    const opening = addDialogOpening.current
    for (const userId of userIdsToAdd) {
      try {
        await addMemberMutation.mutateAsync(userId)
      } catch {
        // onError has shown the reason; whoever is not added yet stays selected.
        return
      }
      setSelectedUserIds((prev) => new Set([...prev].filter((id) => id !== userId)))
    }
    if (opening === addDialogOpening.current) setShowAddMember(false)
    toast.success(t`Учасників додано`)
  }

  return (
    <div className="flex flex-col h-full" data-testid="team-detail-page">
      <m.div
        className="flex-1 min-h-0 overflow-y-auto space-y-6 px-6 pt-4 pb-6"
        variants={container}
        initial={false}
        animate="show"
      >
        {/* Header */}
        <TeamDetailHeader
          team={team}
          viewerRole={user?.role}
          isDropTeam={isDropTeam}
          dropOwner={dropOwner}
          activeSenior={activeSenior}
          canManage={canManage}
          canRotateSenior={canRotateSenior}
          onRotateSenior={() => setRotateSeniorOpen(true)}
          onAddMember={() => setShowAddMember(true)}
          onEdit={() => {
            editForm.setFieldValue('name', team.name)
            editForm.setFieldValue('notes', team.notes ?? '')
            editForm.setFieldValue(
              'seniorSharePercentOverride',
              team.seniorSharePercentOverride !== null &&
                team.seniorSharePercentOverride !== undefined
                ? String(team.seniorSharePercentOverride)
                : '',
            )
            setShowEdit(true)
          }}
          onArchive={() => setArchiveDialogOpen(true)}
        />

        <div className="space-y-6">
          {/* Members */}
          <m.div variants={item}>
            <MembersCard
              members={team.members}
              viewerRole={user?.role}
              viewerId={user?.id}
              canManage={canManage}
              onRemove={(userId) => removeMemberMutation.mutate(userId)}
            />
          </m.div>

          {/* Active Projects — hidden from JUNIOR viewers per task #11;
            also hidden from SENIOR (task-senior-ui-followups §3b):
            SENIOR has no profile-link access to teammates and seeing the
            junior slot with identity hidden adds no value. */}
          {user?.role !== 'JUNIOR' && user?.role !== 'SENIOR' && (
            <m.div variants={item}>
              <ActiveProjectsCard
                visibleProjects={visibleProjects}
                viewerRole={user?.role}
                members={team.members}
              />
            </m.div>
          )}
        </div>

        <EditTeamDialog
          open={showEdit}
          onOpenChange={setShowEdit}
          form={editForm}
          isPending={updateMutation.isPending}
        />

        {/* Add Member Dialog */}
        <AddMemberDialog
          open={showAddMember}
          // The page opens the dialog, so the dialog itself only ever reports a close.
          onOpenChange={() => {
            setShowAddMember(false)
            addDialogOpening.current = {}
            setSelectedUserIds(new Set())
          }}
          candidateUsers={candidateUsers}
          selectedUserIds={userIdsToAdd}
          onToggle={toggleSelectedUser}
          onSubmit={() => {
            if (adding.current) return
            adding.current = true
            void handleAddMembers().finally(() => {
              adding.current = false
            })
          }}
          isPending={addMemberMutation.isPending}
        />

        {/* ut-39b: Archive confirm dialog — triggered by explicit Archive button. */}
        {archiveDialogOpen && (
          <ArchiveConfirmDialog
            entityType="team"
            entityId={team.id}
            entityName={team.name}
            onClose={() => setArchiveDialogOpen(false)}
          />
        )}

        {/* Drop role - phase 1 (AC5): rotate-senior dialog. Lists SENIORs
          with no active team membership; backend re-validates on submit. */}
        <RotateSeniorDialog
          open={rotateSeniorOpen}
          onOpenChange={(o) => {
            if (!o) {
              setRotateSeniorOpen(false)
              setNewSeniorId('')
            }
          }}
          activeSenior={activeSenior}
          vacantSeniors={vacantSeniors}
          newSeniorId={newSeniorId}
          onSelect={setNewSeniorId}
          onSubmit={() => rotateSeniorMutation.mutate(newSeniorId)}
          isPending={rotateSeniorMutation.isPending}
        />
      </m.div>
    </div>
  )
}
