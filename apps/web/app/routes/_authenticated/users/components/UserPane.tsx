import { useLayoutEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { ArchiveRestore, MoreHorizontal } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type UserProfileDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import {
  SectionFailed,
  SectionRowsSkeleton,
  StaleNotice,
} from '@/components/user-profile/ProfileStates'
import { ContactFields, WorkFields } from '@/components/user-profile/tabs/OverviewRecord'
import { RequisitesTab } from '@/components/user-profile/tabs/RequisitesTab'
import { PendingLabel } from '@/components/users/PendingLabel'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useHeldFocus } from '@/hooks/use-held-focus'
import { useGuardedUnarchive, useUser } from '@/hooks/use-user-profile'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { getUserRowActions } from '../row-actions'
import { usersRelativeDate } from '../users-search'
import { ArchiveMenuItem, AVATAR_TINT } from './UsersTouchRow'

const HEAD_BUTTON = 'h-11 px-3 text-base'

export function UserPaneEmpty() {
  return (
    <div data-testid="user-pane-empty" className="flex h-full flex-col justify-center gap-1 px-4">
      <h2 className="text-lg font-semibold">
        <Trans>Оберіть користувача</Trans>
      </h2>
      <p className="text-sm text-muted-foreground">
        <Trans>Профіль і контакти з’являться тут.</Trans>
      </p>
    </div>
  )
}

/**
 * The user picked in the list, beside it (users.md §2.3, from 900 px): the head and the contacts
 * come from the row at once, the payout details and the work from the profile request, whose answer
 * is kept for «Відкрити профіль».
 */
export function UserPane({
  row,
  meId,
  rowAt,
  outside,
  onClear,
  restored,
  onRestored,
  onEdit,
  onArchive,
}: {
  row: UserProfileDto
  meId: string
  /** When the list last said so, ms; 0 for a user it does not have. */
  rowAt: number
  /** A filter or a search has taken the user out of the list; the pane never closes by itself. */
  outside: boolean
  onClear: () => void
  /** Brought back on this screen: the row in the list stays too. */
  restored: boolean
  onRestored: (user: UserProfileDto) => void
  onEdit: (user: UserProfileDto, opener: string) => void
  onArchive: (user: UserProfileDto, opener: string) => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const query = useUser(row.id)
  const profile = query.data
  // Archived from here, the row leaves the list and only the profile knows it.
  const user = profile
    ? rowAt > query.dataUpdatedAt
      ? { ...profile.user, archivedAt: row.archivedAt, role: row.role }
      : profile.user
    : row
  const name = user.displayName
  const actions = getUserRowActions(user, meId, restored)
  // Like the profile, and unlike the row: who is archived, or just came back, can be edited too.
  const { edit } = getUserRowActions({ ...user, archivedAt: null }, meId)
  const restore = useGuardedUnarchive(user.id, {
    name,
    role: user.role,
    onRestored: () => onRestored(row),
  })
  const added = usersRelativeDate(user.createdAt, locale, t`щойно`)
  const archived = user.archivedAt ? formatDate(user.archivedAt, locale) : null

  const pane = useRef<HTMLElement>(null)
  // Archived or brought back, the user gets other actions: when the pressed one goes away, the pane
  // takes the focus.
  const held = useHeldFocus(pane)

  // «Зняти вибір» goes away with the pane, and so does «Архівувати»: the focus goes to the list.
  // A layout effect: its cleanup runs while the pane is still in the document.
  useLayoutEffect(
    () => {
      const own = pane.current!
      return () => {
        if (own.contains(document.activeElement))
          document.querySelector<HTMLElement>('[data-testid="users-touch-search"]')?.focus()
      }
    },
    // Stryker disable next-line ArrayDeclaration: equivalent, a constant list runs once
    [],
  )

  return (
    <section
      ref={pane}
      tabIndex={-1}
      data-focus-holder
      {...held}
      aria-label={name}
      data-testid="user-pane"
      className="flex h-full min-h-0 flex-col outline-none"
    >
      <div className="flex h-14 shrink-0 items-center justify-end gap-1 border-b border-border px-2">
        {edit ? (
          <Button
            variant="link"
            className={HEAD_BUTTON}
            data-testid="user-pane-edit"
            onClick={() => onEdit(user, 'user-pane-edit')}
          >
            <Trans>Редагувати</Trans>
          </Button>
        ) : null}
        {actions.archive !== 'hidden' ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-11"
                aria-label={t`Дії: ${name}`}
                data-testid="user-pane-more"
              >
                <MoreHorizontal aria-hidden className="size-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <ArchiveMenuItem
                refused={actions.archive === 'disabled'}
                onArchive={() => onArchive(user, 'user-pane-more')}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {restored ? (
          <span className="px-3 text-sm text-muted-foreground">
            <Trans>Відновлено</Trans>
          </span>
        ) : null}
        {actions.restore ? (
          <Button
            variant="link"
            className={HEAD_BUTTON}
            data-testid="user-pane-restore"
            aria-disabled={restore.isPending || undefined}
            aria-busy={restore.isPending || undefined}
            onClick={() => !restore.isPending && restore.mutate()}
          >
            <ArchiveRestore
              aria-hidden
              data-testid="user-pane-restore-icon"
              className={cn(
                // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
                'size-5',
                restore.isPending && 'invisible',
              )}
            />
            <PendingLabel pending={restore.isPending}>
              <Trans>Відновити з архіву</Trans>
            </PendingLabel>
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {profile && query.isError ? <StaleNotice query={query} /> : null}
        {outside ? (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card py-1 pl-4 pr-1 text-sm"
          >
            <Trans>Цього користувача немає в поточних результатах.</Trans>
            <Button variant="link" className="h-11 shrink-0 px-3" onClick={onClear}>
              <Trans>Зняти вибір</Trans>
            </Button>
          </div>
        ) : null}
        <div className="flex items-center gap-3">
          <UserAvatar
            avatarDocumentId={user.avatarDocumentId}
            avatarUrl={user.avatarUrl}
            displayName={name}
            // The name stands beside it.
            aria-hidden
            data-testid="user-pane-avatar"
            className={cn(
              // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
              'size-14 shrink-0',
              AVATAR_TINT,
              archived && 'opacity-60',
            )}
          />
          <div className="min-w-0">
            <h2 className="text-xl font-semibold leading-7 [overflow-wrap:anywhere]">{name}</h2>
            <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
              <span>{i18n._(ROLE_LABEL_MESSAGES[user.role])}</span>
              <span>{archived ? t`Архівовано ${archived}` : t`Додано ${added}`}</span>
            </p>
          </div>
        </div>
        <ContactFields user={user} />
        {profile ? (
          <>
            {profile.permissions.tabs.includes('requisites') ? (
              <RequisitesTab user={user} mode="view" permissions={profile.permissions} />
            ) : null}
            <WorkFields user={user} permissions={profile.permissions} />
          </>
        ) : query.isError ? (
          <SectionFailed query={query} />
        ) : (
          <SectionRowsSkeleton />
        )}
        {/* Under what is still loading it would be pushed down. */}
        {profile || query.isError ? (
          <div className="space-y-2">
            <Button asChild variant="secondary" className="h-11 px-5">
              <Link to="/profile/$userId" params={{ userId: user.id }}>
                <Trans>Відкрити профіль</Trans>
              </Link>
            </Button>
            <p className="text-sm text-muted-foreground">
              <Trans>Фінанси, контракти й документи є у профілі.</Trans>
            </p>
          </div>
        ) : null}
      </div>
    </section>
  )
}
