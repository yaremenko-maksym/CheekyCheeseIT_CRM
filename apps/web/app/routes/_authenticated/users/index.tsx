import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute } from '@tanstack/react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TECHNICAL_ROLE_LABELS, type UserProfileDto } from '@crm/shared'
import { Trans, useLingui } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { Button } from '@/components/ui/button'
import { ArchiveUserConfirmDialog } from '@/components/users/ArchiveUserConfirmDialog'
import { UserDialog } from '@/components/users/UserDialog'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { PageHeader } from '@/components/crm/StickyPageHeader'
import { ByDevice } from '@/hooks/use-device-class'
import { UsersDeskTable } from './components/UsersDeskTable'
import { UsersTouchList } from './components/UsersTouchList'
import { canOpenUsersScreen } from './row-actions'
import {
  deriveUsersList,
  isLegacyArchivedLink,
  parseUsersSearch,
  patchUsersSearch,
  usersArchivedKey,
  usersFetchParam,
  type UsersSearch,
  type UsersSearchPatch,
} from './users-search'

export const Route = createFileRoute('/_authenticated/users/')({
  // Spec §2.1 (M9): status, role, sort and search live in the URL; `?archived=true` maps to
  // `status=archived` and is rewritten below.
  validateSearch: parseUsersSearch,
  component: UsersPage,
})

async function fetchUsers(archivedQuery: '' | 'true' | 'all'): Promise<UserProfileDto[]> {
  const res = await api.get<UserProfileDto[]>(
    `/users${archivedQuery ? `?archived=${archivedQuery}` : ''}`,
  )
  return res.data
}

function UsersPage() {
  // Drop role - phase 1 fix (AC4): DROP must not access /users.
  // /api/users now returns 403 for DROP — without a route guard the page
  // would render the «Доступ только для администратора» panel since DROP is
  // not ADMIN, but a direct redirect is cleaner and matches the spec.
  useRoleGuard(['ADMIN', 'SENIOR', 'JUNIOR', 'HR'])
  const { user: me } = useAuth()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  // Old links keep working: the validated search already says `status=archived`; rewriting it
  // drops `archived` from the address bar without a history entry. Read from `window.location`
  // (the raw address), because the validated search no longer carries `archived`.
  useEffect(() => {
    const raw = Object.fromEntries(new URLSearchParams(window.location.search))
    if (isLegacyArchivedLink(raw)) void navigate({ search: (prev) => prev, replace: true })
  }, [navigate])

  if (!me) return null

  if (!canOpenUsersScreen(me.role)) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6">
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-24 text-center">
            <p className="text-sm font-medium text-muted-foreground">
              <Trans>Доступ лише для адміністратора</Trans>
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <UsersPageContent
      meId={me.id}
      search={search}
      onSearchChange={(patch, opts) => {
        // Typing in search replaces (no history entry per keystroke); every other change pushes.
        void navigate({
          search: (prev) => patchUsersSearch(prev, patch),
          replace: opts?.replace ?? false,
        })
      }}
    />
  )
}

function UsersPageContent({
  meId,
  search,
  onSearchChange,
}: {
  meId: string
  search: UsersSearch
  onSearchChange: (patch: UsersSearchPatch, opts?: { replace?: boolean }) => void
}) {
  const { i18n } = useLingui()
  const [createOpen, setCreateOpen] = useState(false)
  const [createKey, setCreateKey] = useState(0)
  const [editUser, setEditUser] = useState<UserProfileDto | null>(null)
  const [archiveUser, setArchiveUser] = useState<UserProfileDto | null>(null)
  // Manual focus restoration for the create-dialog: since the dialog is opened
  // programmatically (not via Radix DialogTrigger) it can't auto-restore focus
  // to the trigger on close — we refocus it ourselves.
  const createTriggerRef = useRef<HTMLButtonElement>(null)

  const archivedQuery = usersFetchParam(search)

  // One query key for every layout, unchanged: ['users-admin', { archived }] (spec §2.1).
  const {
    data: users,
    isLoading,
    isError,
    isPlaceholderData,
    refetch,
  } = useQuery({
    queryKey: ['users-admin', { archived: usersArchivedKey(search) }],
    queryFn: () => fetchUsers(archivedQuery),
    placeholderData: keepPreviousData,
  })

  const filtered = useMemo(
    () => deriveUsersList(users, search, (r) => i18n._(TECHNICAL_ROLE_LABELS[r])),
    // `i18n.locale` is a dep, not just `i18n`: the instance identity is stable across a
    // locale switch, and the technical-role labels the search matches are localized, so
    // without it a switch would keep filtering against the old language (SPEC-M-1).
    [users, search, i18n, i18n.locale],
  )

  const openCreate = () => {
    // Stryker disable next-line ArithmeticOperator: equivalent, any new key remounts the create dialog
    setCreateKey((k) => k + 1)
    setCreateOpen(true)
  }
  // No layout ever draws another status's rows: while the kept previous data stands in for an
  // uncached status the list is loading (or cold offline), with no rows, count or actions.
  const loading = useRoutePending(isLoading || isPlaceholderData)
  const listUsers = isPlaceholderData ? undefined : users
  const listProps = {
    meId,
    search,
    onSearchChange,
    users: listUsers,
    // Read only once `users` is defined, so the previous status's rows are never drawn.
    filtered,
    pending: loading.pending,
    showSkeleton: loading.showSkeleton,
    failed: isError,
    onRetry: () => void refetch(),
    onEdit: setEditUser,
    onArchive: setArchiveUser,
  }
  // Phone and tablet list on the v2 shell (Task 2.1 slice 2).
  const touchList = (device: 'mobile' | 'tablet') => (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <UsersTouchList device={device} onCreate={openCreate} {...listProps} />
    </div>
  )

  // Desktop table (Task 2.1 slice 3). The add button stays in the page: a route cannot fill the
  // shell top bar's action slot.
  const desktop = (
    <>
      <PageHeader className="px-[clamp(4px,calc((1152px-100%)*24),24px)]">
        <div className="flex justify-end">
          <Button ref={createTriggerRef} onClick={openCreate} data-testid="users-create-button">
            <Plus className="mr-2 h-4 w-4" />
            <Trans>Додати користувача</Trans>
          </Button>
        </div>
      </PageHeader>
      <UsersDeskTable {...listProps} selectedId={editUser?.id ?? archiveUser?.id ?? null} />
    </>
  )

  return (
    <div className="flex flex-col h-full">
      <ByDevice mobile={touchList('mobile')} tablet={touchList('tablet')} desktop={desktop} />

      <UserDialog
        mode="create"
        key={createKey}
        open={createOpen}
        onClose={() => {
          setCreateOpen(false)
          // Restore focus to the trigger so keyboard users land back on the
          // Add button after the dialog closes (mirrors Radix DialogTrigger).
          requestAnimationFrame(() => createTriggerRef.current?.focus())
        }}
      />
      <UserDialog mode="edit" user={editUser} onClose={() => setEditUser(null)} />
      <ArchiveUserConfirmDialog user={archiveUser} onClose={() => setArchiveUser(null)} />
    </div>
  )
}
