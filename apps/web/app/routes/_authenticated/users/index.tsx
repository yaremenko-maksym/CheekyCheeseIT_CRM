import { useRestoredRows } from '@/hooks/use-restored-rows'
import { useRoutePending } from '@/hooks/use-route-pending'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TECHNICAL_ROLE_LABELS, type UserProfileDto } from '@crm/shared'
import { Trans, useLingui } from '@lingui/react/macro'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { Button } from '@/components/ui/button'
import { ArchiveUserConfirmDialog } from '@/components/users/ArchiveUserConfirmDialog'
import { replaceOpenForm } from '@/components/users/open-form'
import { UserDialog } from '@/components/users/UserDialog'
import { UserWriteBanners } from '@/components/users/UserWriteBanners'
import { dropWrite, mayStillRun } from '@/lib/user-writes'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { useLocale } from '@/lib/i18n'
import { PageHeader } from '@/components/crm/StickyPageHeader'
import { ByDevice } from '@/hooks/use-device-class'
import { useMediaQuery } from '@/hooks/use-media-query'
import { TwoPane } from '@/components/ui/two-pane'
import { UsersDeskTable } from './components/UsersDeskTable'
import { UserPane, UserPaneEmpty } from './components/UserPane'
import { UsersTouchList } from './components/UsersTouchList'
import { archiveTarget, canOpenUsersScreen, getUserRowActions } from './row-actions'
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

const SEARCH_FIELD = '[data-testid="users-desk-search"], [data-testid="users-touch-search"]'
/** From 900 px the tablet list has the detail of the picked user beside it (spec §2.3). */
const TWO_PANES = '(min-width: 56.25rem)'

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
  // The router puts the raw address under the checked one: a dropped bad value is still in it.
  const search = parseUsersSearch(Route.useSearch())
  const navigate = Route.useNavigate()

  // Old links keep working: the validated search already says `status=archived`; rewriting it
  // drops `archived` from the address bar without a history entry. Read from `window.location`
  // (the raw address), because the validated search no longer carries `archived`.
  useEffect(
    () => {
      const raw = Object.fromEntries(new URLSearchParams(window.location.search))
      if (isLegacyArchivedLink(raw)) void navigate({ search: parseUsersSearch, replace: true })
    },
    // Stryker disable next-line ArrayDeclaration: equivalent, the router keeps one navigate for the route
    [navigate],
  )

  if (!me) return null

  if (!canOpenUsersScreen(me.role)) {
    return (
      <div className="px-4 pt-6 sm:px-6">
        <h1 className="text-lg font-semibold">
          <Trans>Користувачі</Trans>
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          <Trans>Доступ лише для адміністратора</Trans>
        </p>
      </div>
    )
  }

  return (
    <UsersPageContent
      // Another account under the open page: a form the last one opened is not theirs to send.
      key={me.id}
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
  const locale = useLocale()
  const navigate = useNavigate()
  const [createOpen, setCreateOpen] = useState(false)
  const [editUser, setEditUser] = useState<UserProfileDto | null>(null)
  const [archiveUser, setArchiveUser] = useState<UserProfileDto | null>(null)
  // The user of the detail pane, as picked: a filter may take the row away, the pane stays.
  const [picked, setPicked] = useState<UserProfileDto | null>(null)
  const twoPanes = useMediaQuery(TWO_PANES)
  // Manual focus restoration for the create-dialog: since the dialog is opened
  // programmatically (not via Radix DialogTrigger) it can't auto-restore focus
  // to the trigger on close — we refocus it ourselves.
  const createTriggerRef = useRef<HTMLButtonElement>(null)
  // The test id of the row control that opened the edit or archive container (desktop). Kept here,
  // not in the container, so the focus return survives whatever replaces the dialogs.
  const rowOpener = useRef<string | null>(null)
  // The row control the focus was returned to, until that row leaves the list or the focus moves.
  // The opener the focus still has to go back to, set when a row container is told to close.
  const focusOwed = useRef<string | null>(null)
  const returnedTo = useRef<string | null>(null)

  const archivedQuery = usersFetchParam(search)

  // One query key for every layout, unchanged: ['users-admin', { archived }] (spec §2.1).
  const { data, isLoading, isError, isPlaceholderData, isFetching, dataUpdatedAt, refetch } =
    useQuery({
      queryKey: ['users-admin', { archived: usersArchivedKey(search) }],
      queryFn: () => fetchUsers(archivedQuery),
      placeholderData: keepPreviousData,
    })
  const {
    rows: users,
    restored,
    onRestored,
  } = useRestoredRows(data, JSON.stringify([search.status, search.role, search.q, search.sort]))

  const filtered = useMemo(
    () =>
      deriveUsersList(users, search, (r) => i18n._(TECHNICAL_ROLE_LABELS[r]), {
        locale,
        roleLabel: (role) => i18n._(ROLE_LABEL_MESSAGES[role]),
      }),
    // `i18n.locale` is a dep, not just `i18n`: the instance identity is stable across a
    // locale switch, and the labels the search matches and the sort compares are localized, so
    // without it a switch would keep the old language's result (SPEC-M-1).
    [users, search, i18n, i18n.locale, locale],
  )

  // Searched for by the whole email, as «Показати в списку» does: that one row is the chosen one.
  const wanted = search.q?.trim().toLowerCase()
  const shownId = filtered.find((user) => user.email.toLowerCase() === wanted)?.id ?? null

  const paneId = picked?.id ?? shownId
  const paneRow = users?.find((user) => user.id === paneId)
  const paneUser = paneRow ?? picked

  const openCreate = () => {
    setEditUser(null)
    setArchiveUser(null)
    setCreateOpen(true)
  }
  const onCreate = () => {
    if (!createOpen) replaceOpenForm(openCreate)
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
    restored,
    onRestored,
    // Busy also during an ordinary background refetch: the rows stay, assistive tech waits.
    pending: loading.pending || isFetching,
    showSkeleton: loading.showSkeleton,
    failed: isError,
    onRetry: () => void refetch(),
    onEdit: (user: UserProfileDto, opener?: string) => {
      // Their form is the open one.
      if (user.id === editUser?.id) return
      replaceOpenForm(() => {
        rowOpener.current = opener ?? null
        setCreateOpen(false)
        setEditUser(user)
      })
    },
    // The handler's own check: a row whose archive is refused (the viewer's) never opens the confirmation.
    onArchive: (user: UserProfileDto, opener?: string) =>
      replaceOpenForm(() => {
        rowOpener.current = opener ?? null
        setCreateOpen(false)
        setEditUser(null)
        setArchiveUser(archiveTarget(user, meId))
      }),
  }
  /** Closes a row container; the focus goes back to the control that opened it once it is closed. */
  const closeRowContainer = () => {
    setEditUser(null)
    setArchiveUser(null)
    focusOwed.current = rowOpener.current
    rowOpener.current = null
  }
  const containerOpen = Boolean(editUser ?? archiveUser)
  const focusFallback = () => {
    const pane = document.querySelector<HTMLElement>('[data-testid="user-pane"]')
    const field = pane ?? document.querySelector<HTMLElement>(SEARCH_FIELD)
    // Stryker disable next-line OptionalChaining: both layouts of the list have a search field; `?.` is for a switch between them in the same moment, which no test can time
    field?.focus()
  }
  // After the commit that closes the container, when its focus trap is released (a frame callback
  // can run before that commit, and the trap then pulls the focus back). The row may be gone
  // (archived, filtered out): then the pane beside the list, or the toolbar search, takes the focus,
  // never the page body.
  useEffect(() => {
    const opener = focusOwed.current
    // Nothing is owed while a container is open or after a close with no opener (the touch list).
    if (!opener) return
    focusOwed.current = null
    const row = document.querySelector<HTMLElement>(`[data-testid="${opener}"]`)
    if (row) row.focus()
    else focusFallback()
    // Remembered while the row control holds the focus: the refetch may still take the row away.
    returnedTo.current = row ? opener : null
  }, [containerOpen])
  // The row that got the focus back leaves the list (archived, then refetched): the focus would
  // fall to the page body, so the toolbar search takes it. A focus the viewer moved is left alone.
  useEffect(() => {
    const opener = returnedTo.current
    if (!opener || document.querySelector(`[data-testid="${opener}"]`)) return
    returnedTo.current = null
    // A removed element leaves the focus on the body (or, detached, nowhere).
    const active = document.activeElement ?? document.body
    if (!active.isConnected || active === document.body) focusFallback()
  }, [filtered])
  const openEdit = (user: UserProfileDto) => {
    setCreateOpen(false)
    setArchiveUser(null)
    setEditUser(user)
  }
  const openArchive = (user: UserProfileDto) => {
    setCreateOpen(false)
    setEditUser(null)
    setArchiveUser(user)
  }
  /**
   * The one way into a container for a person a banner names, a kept form included (R4-M-2). They
   * may have been archived or made an ADMIN since: then the profile has what can be done.
   */
  const openFor = (userId: string, open: typeof openEdit, kept?: UserProfileDto) => {
    const row =
      users?.find((user) => user.id === userId) ??
      // Who is not on the list of the archived ones is not archived.
      (search.status === 'archived' ? kept : undefined)
    if (row) {
      const may = getUserRowActions(row, meId)
      if (open === openEdit ? may.edit : may.archive === 'enabled') return open(row)
    }
    // Not on the list on the screen either (filtered by status).
    void navigate({ to: '/profile/$userId', params: { userId } })
  }
  const banners = (className: string) => (
    <UserWriteBanners
      className={className}
      users={users}
      onOpenUser={({ id, kind, userId }) =>
        replaceOpenForm(() => {
          // Kept while the server may still save it: the edit form then waits for it (H-1).
          if (kind !== 'edit' || !mayStillRun(userId)) dropWrite(id)
          openFor(userId, kind === 'archive' ? openArchive : openEdit)
        })
      }
      onShowInList={(email) => {
        setPicked(null)
        // A role filter would hide the row.
        onSearchChange({ q: email, status: 'all', role: undefined })
      }}
    />
  )
  // Phone and tablet list on the v2 shell (Task 2.1 slice 2).
  const touchList = (device: 'mobile' | 'tablet') => (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <UsersTouchList
        device={device}
        onCreate={onCreate}
        selectedId={shownId}
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        banners={banners('px-4 pt-2')}
        {...listProps}
      />
    </div>
  )

  const panes = (
    <div className="min-h-0 flex-1">
      <TwoPane
        listClassName="w-[360px]"
        list={
          <UsersTouchList
            device="tablet"
            onCreate={onCreate}
            selectedId={paneId}
            onPick={setPicked}
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            banners={banners('px-4 pt-2')}
            {...listProps}
          />
        }
        detail={
          paneUser && (
            <UserPane
              key={paneUser.id}
              row={paneUser}
              rowAt={paneRow ? dataUpdatedAt : 0}
              meId={meId}
              restored={restored.has(paneUser.id)}
              onRestored={onRestored}
              outside={listUsers !== undefined && !filtered.some((user) => user.id === paneId)}
              onClear={() => setPicked(null)}
              onEdit={listProps.onEdit}
              onArchive={listProps.onArchive}
            />
          )
        }
        emptyDetail={<UserPaneEmpty />}
      />
    </div>
  )

  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
  const deskBanners = banners('px-[clamp(4px,calc((1152px-100cqw)*24),24px)] pb-3')
  // Desktop table (Task 2.1 slice 3). The add button stays in the page: a route cannot fill the
  // shell top bar's action slot.
  const desktop = (
    // The side padding follows the page (`cqw`), not what is left beside the form: nothing moves.
    // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div
        // The docked form is 480 px wide at the right edge of the window. The list gives up only what
        // the form covers: beside the page is free half of the window less 1415 px (the page of 1152,
        // the sidebar of 248, the gutter of 15), so on a wide screen it hardly narrows (DS-L-4).
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        className="flex min-h-0 flex-1 flex-col group-data-form-open/users:min-[90rem]:pr-[clamp(0px,calc(480px-(100vw-1415px)/2),480px)]"
      >
        <PageHeader className="px-[clamp(4px,calc((1152px-100cqw)*24),24px)]">
          <div className="flex justify-end">
            <Button ref={createTriggerRef} onClick={onCreate} data-testid="users-create-button">
              <Plus className="mr-2 h-4 w-4" />
              <Trans>Додати користувача</Trans>
              <kbd
                aria-hidden
                className="ml-2 hidden rounded bg-primary-foreground/10 px-1.5 text-[11px] leading-4 pointer-fine:inline"
              >
                C
              </kbd>
            </Button>
          </div>
        </PageHeader>
        {deskBanners}
        <UsersDeskTable
          {...listProps}
          onCreate={onCreate}
          selectedId={editUser?.id ?? archiveUser?.id ?? shownId}
        />
      </div>
    </div>
  )

  return (
    <div
      data-testid="users-page"
      data-form-open={createOpen || editUser ? true : undefined}
      // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
      className="group/users flex h-full flex-col"
    >
      <ByDevice
        mobile={touchList('mobile')}
        // Stryker disable next-line StringLiteral: equivalent, whatever is not `mobile` is drawn as a tablet
        tablet={twoPanes ? panes : touchList('tablet')}
        desktop={desktop}
      />

      <UserDialog
        mode="create"
        docked
        open={createOpen}
        onClose={() => {
          setCreateOpen(false)
          // Restore focus to the trigger so keyboard users land back on the
          // Add button after the dialog closes (mirrors Radix DialogTrigger).
          requestAnimationFrame(() => createTriggerRef.current?.focus())
        }}
        onReopen={openCreate}
      />
      <UserDialog
        mode="edit"
        docked
        user={editUser}
        onClose={closeRowContainer}
        onReopen={(user) => user && openFor(user.id, openEdit, user)}
      />
      <ArchiveUserConfirmDialog
        user={archiveUser}
        // The undo is the archived row's own restore, so it has that row's gate.
        canRestore={(user) => getUserRowActions({ ...user, archivedAt: new Date() }, meId).restore}
        onClose={closeRowContainer}
        onReopen={(user) => replaceOpenForm(() => openFor(user.id, openArchive, user))}
      />
    </div>
  )
}
