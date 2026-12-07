import { useRef } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  User,
  WifiOff,
  X,
} from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  TECHNICAL_ROLE_LABELS,
  formatDate,
  formatRelativeTime,
  type UserProfileDto,
} from '@crm/shared'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { Skeleton } from '@/components/ui/skeleton'
import { ROLES, type Role } from '@/components/users/constants'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useUnarchiveUser } from '@/hooks/use-user-profile'
import { useLocale } from '@/lib/i18n'
import { useSearchShortcut } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'
import { getUserRowActions } from '../row-actions'
import {
  searchMatchReason,
  type UsersSearch,
  type UsersSearchPatch,
  type UsersSort,
  type UsersSortKey,
  type UsersStatus,
} from '../users-search'
import { OptionPicker } from './OptionPicker'
import {
  ALL_ROLES,
  SEARCH_MAX_LENGTH,
  SORTS,
  UsersStateBlock,
  UsersStatusRadios,
  useOnline,
  usersStateKind,
  useUsersCount,
} from './UsersTouchList'
import { AVATAR_TINT, FOCUS_RING, Highlight, MoreChips, RestoreIconButton } from './UsersTouchRow'

export interface UsersDeskTableProps {
  meId: string
  search: UsersSearch
  onSearchChange: (patch: UsersSearchPatch, opts?: { replace?: boolean }) => void
  /** Every user of the chosen status; `undefined` until that status has loaded. */
  users: readonly UserProfileDto[] | undefined
  /** `users` after the search, the role filter and the sort. */
  filtered: readonly UserProfileDto[]
  pending: boolean
  showSkeleton: boolean
  failed: boolean
  /** The row whose edit or archive container is open: the one selection cue of the table. */
  selectedId: string | null
  onRetry: () => void
  onEdit: (user: UserProfileDto) => void
  onArchive: (user: UserProfileDto) => void
}

const SKELETON_ROWS = 10
/** Spec §2.4 `techCell`: two chips at most inside the 170 px track (146 px after the cell padding). */
const TECH_CHIPS = 2
const TECH_BUDGET_PX = 146

/**
 * How many leading chips show whole on one line (spec §2.4, R4-05): each is estimated at 12 px
 * type, a 6 px gap sits between chips and 50 px stay free for «+N» while more labels follow.
 */
// shortcut: an estimate from the label length stands in for measuring the rendered chip; measure the chips if a wider script or font is ever cut
export function chipsWithinBudget(labels: readonly string[], max: number, budget: number): number {
  let used = 0
  let shown = 0
  for (const label of labels.slice(0, max)) {
    const more = labels.length > shown + 1 ? 50 : 0
    const gap = shown > 0 ? 6 : 0
    const width = Math.ceil(label.length * 6.6) + 18
    if (used + gap + width + more > budget) break
    used += gap + width
    shown += 1
  }
  return shown
}

// Spec §2.4 `tableCols`: Email is the one flexible track and never goes under 240 px; Telegram,
// Технології and Додано drop in that order until it fits, and when it still does not (the archive
// column at 1024) the email moves under the name. The widths are those of the page column, a size
// container: fixed tracks (220 + 124 + 84, plus 124 for «Архівовано») + 240, plus 10 for the column's own
// padding and the card border (the shell's main adds the rest of the frame's 24 px gutter).
const COLUMNS = {
  live: {
    // Stryker disable next-line StringLiteral: equivalent, the email track never drops without the archive column
    email: '',
    // Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
    added: 'hidden @min-[814px]:table-cell',
    // Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
    tech: 'hidden @min-[984px]:table-cell',
    // Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
    telegram: 'hidden @min-[1112px]:table-cell',
    sort: '@min-[814px]:hidden',
  },
  archive: {
    // Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
    email: 'hidden @min-[802px]:table-cell',
    // Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
    added: 'hidden @min-[938px]:table-cell',
    // Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
    tech: 'hidden @min-[1108px]:table-cell',
    // Stryker disable next-line StringLiteral: container-query track visibility; jsdom computes no layout, the per-width fidelity review checks the drop order
    telegram: 'hidden @min-[1236px]:table-cell',
    sort: '@min-[938px]:hidden',
  },
} as const
// Stryker disable next-line StringLiteral: container-query visibility of the stacked email, the mirror of the archive email track; jsdom computes no layout
const STACKED_EMAIL = '@min-[802px]:hidden'

// Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
const TH = 'h-9 px-3 text-left text-xs font-medium text-muted-foreground'
// Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
const TD = 'h-12 px-3 align-middle'
// Stryker disable next-line StringLiteral: a fixed track width of the table; jsdom computes no layout, the per-width fidelity review checks it
const W_USER = 'w-[220px]'
// Stryker disable next-line StringLiteral: a fixed track width of the table; jsdom computes no layout, the per-width fidelity review checks it
const W_ROLE = 'w-[124px]'
// Stryker disable next-line StringLiteral: a fixed track width of the table; jsdom computes no layout, the per-width fidelity review checks it
const W_ADDED = 'w-[136px]'
// Stryker disable next-line StringLiteral: a fixed track width of the table; jsdom computes no layout, the per-width fidelity review checks it
const W_TECH = 'w-[170px]'
// Stryker disable next-line StringLiteral: a fixed track width of the table; jsdom computes no layout, the per-width fidelity review checks it
const W_TELEGRAM = 'w-[128px]'
// Stryker disable next-line StringLiteral: a fixed track width of the table; jsdom computes no layout, the per-width fidelity review checks it
const W_ACTIONS = 'w-[84px] pointer-coarse:w-[108px]'
const CONTROL_LAYOUT =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[13px]'
const ICON_LAYOUT =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'flex shrink-0 items-center justify-center rounded-md text-muted-foreground'
/** Row and toolbar controls: 32 px under a fine pointer, 44 px under a coarse one (spec §2.4). */
const ICON_BUTTON = cn(
  ICON_LAYOUT,
  'h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11 hover:bg-accent hover:text-foreground',
  FOCUS_RING,
)
const STATE_BUTTON = 'h-8 pointer-coarse:h-11'
const LINK = cn('rounded-sm hover:text-foreground hover:underline', FOCUS_RING)

function DeskRow({
  user,
  meId,
  query,
  columns,
  archivedCol,
  selected,
  onEdit,
  onArchive,
}: {
  user: UserProfileDto
  meId: string
  query: string
  columns: (typeof COLUMNS)[keyof typeof COLUMNS]
  archivedCol: boolean
  selected: boolean
  onEdit: (user: UserProfileDto) => void
  onArchive: (user: UserProfileDto) => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const restore = useUnarchiveUser(user.id, { isSenior: user.role === 'SENIOR' })
  const actions = getUserRowActions(user, meId)
  const archiveRefused = actions.archive === 'disabled'
  const name = user.displayName
  const reason = searchMatchReason(user, query)
  // The legacy row's field choice: a SENIOR is described by technical roles, anyone else by the stack.
  const stack =
    user.role === 'SENIOR'
      ? user.technicalRoles.map((role) => i18n._(TECHNICAL_ROLE_LABELS[role]))
      : Array.isArray(user.techStack)
        ? (user.techStack as string[])
        : []
  const fit = chipsWithinBudget(stack, TECH_CHIPS, TECH_BUDGET_PX)
  const folded = stack.slice(fit)
  const mailto = `mailto:${user.email}`

  return (
    <tr
      data-testid={`user-row-${user.id}`}
      data-archived={user.archivedAt ? 'true' : undefined}
      data-self={actions.isSelf ? 'true' : undefined}
      aria-selected={selected}
      className="group border-b border-border/60 last:border-b-0 hover:bg-muted/30 aria-selected:bg-accent aria-selected:shadow-[inset_2px_0_0_var(--primary)]"
    >
      <td className={TD}>
        <div className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-2">
          <UserAvatar
            avatarDocumentId={user.avatarDocumentId}
            avatarUrl={user.avatarUrl}
            displayName={name}
            data-testid="user-avatar"
            className={cn(
              AVATAR_TINT,
              // Stryker disable next-line StringLiteral: layout-only classes (size); jsdom computes no layout, the per-width fidelity review checks them
              'h-7 w-7 [&>span]:text-[11px]',
              'group-data-[archived=true]:opacity-60',
            )}
          />
          <div className="min-w-0 group-data-[archived=true]:opacity-60">
            <Link
              to="/profile/$userId"
              params={{ userId: user.id }}
              className={cn(
                // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                'block truncate font-medium',
                LINK,
              )}
            >
              {name}
            </Link>
            {reason ? (
              <span
                data-testid="user-match"
                className="block truncate text-xs text-muted-foreground"
              >
                {reason.kind === 'tech' ? t`Технології` : 'Telegram'}:{' '}
                <Highlight text={reason.text} query={query} />
              </span>
            ) : null}
            {archivedCol ? (
              <a
                data-testid="user-email-stacked"
                href={mailto}
                title={user.email}
                className={cn(
                  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                  'block truncate text-[13px] text-muted-foreground',
                  STACKED_EMAIL,
                  LINK,
                )}
              >
                {user.email}
              </a>
            ) : null}
          </div>
          {actions.isSelf ? (
            <span
              data-testid="user-you-pill"
              className="shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2 text-xs font-medium leading-5 text-primary"
            >
              <Trans>Ви</Trans>
            </span>
          ) : null}
        </div>
      </td>
      <td data-testid="user-role" className={cn(TD, 'group-data-[archived=true]:opacity-60')}>
        {i18n._(ROLE_LABEL_MESSAGES[user.role])}
      </td>
      <td
        // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
        className={cn(TD, columns.email, 'text-muted-foreground')}
      >
        <a
          href={mailto}
          title={user.email}
          // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
          className={cn('block truncate', LINK)}
        >
          {user.email}
        </a>
      </td>
      {archivedCol ? (
        <td
          data-testid="user-archived"
          // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
          className={cn(TD, 'tabular-nums')}
        >
          {user.archivedAt ? formatDate(user.archivedAt, locale) : null}
        </td>
      ) : null}
      <td
        data-testid="user-added"
        // The relative date can be cut in the 136 px track; the full date is one hover away.
        title={formatDate(user.createdAt, locale)}
        // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
        className={cn(TD, columns.added, 'truncate tabular-nums text-muted-foreground')}
      >
        {formatRelativeTime(user.createdAt, locale)}
      </td>
      <td data-testid="user-tech" className={cn(TD, columns.tech)}>
        {stack.length === 0 ? (
          <span className="text-muted-foreground">
            <Trans>Немає</Trans>
          </span>
        ) : (
          <div className="flex h-6 items-center gap-1.5">
            {stack.slice(0, fit).map((tech) => (
              <Badge
                key={tech}
                data-testid="user-chip"
                variant="outline"
                size="compact"
                className="shrink-0 whitespace-nowrap"
              >
                {tech}
              </Badge>
            ))}
            {folded.length > 0 ? (
              <MoreChips
                folded={folded}
                // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                className="-my-3 flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md"
              />
            ) : null}
          </div>
        )}
      </td>
      <td
        data-testid="user-telegram"
        // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
        className={cn(TD, columns.telegram, 'truncate text-muted-foreground')}
      >
        {user.telegram ? (
          <a
            href={`https://t.me/${user.telegram.replace('@', '')}`}
            target="_blank"
            rel="noreferrer"
            className={LINK}
          >
            {user.telegram}
          </a>
        ) : (
          <Trans>Не вказано</Trans>
        )}
      </td>
      <td className="px-2 text-right align-middle">
        <div
          data-testid="user-actions-slot"
          className="flex h-8 items-center justify-end gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100 has-[[data-state=open]]:opacity-100"
        >
          {actions.restore ? (
            <RestoreIconButton
              name={name}
              pending={restore.isPending}
              // The one restore entry of the row: nothing is sent while a restore is pending.
              onRestore={() => {
                if (!restore.isPending) restore.mutate()
              }}
              className={ICON_BUTTON}
              iconClassName="h-4 w-4"
              testId={`user-row-unarchive-${user.id}`}
            />
          ) : actions.edit ? (
            <>
              <button
                type="button"
                data-testid={`user-row-edit-${user.id}`}
                aria-label={t`Редагувати ${name}`}
                onClick={() => onEdit(user)}
                className={ICON_BUTTON}
              >
                <Pencil aria-hidden className="h-4 w-4" />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-testid={`user-row-menu-${user.id}`}
                    aria-label={t`Дії: ${name}`}
                    className={ICON_BUTTON}
                  >
                    <MoreHorizontal aria-hidden className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-56">
                  <DropdownMenuItem asChild>
                    <Link to="/profile/$userId" params={{ userId: user.id }}>
                      <User aria-hidden className="h-4 w-4" />
                      <Trans>Відкрити профіль</Trans>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onEdit(user)}>
                    <Pencil aria-hidden className="h-4 w-4" />
                    <Trans>Редагувати</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    data-testid={`user-row-archive-${user.id}`}
                    disabled={archiveRefused}
                    onSelect={() => onArchive(user)}
                    // The reason line keeps its full contrast: only the label is dimmed (spec §2.4).
                    className="text-destructive focus:text-destructive data-[disabled]:opacity-100"
                  >
                    <Archive aria-hidden className="h-4 w-4 self-start" />
                    <span className="flex flex-col">
                      <span className={archiveRefused ? 'opacity-50' : undefined}>
                        <Trans>Архівувати</Trans>
                      </span>
                      {archiveRefused ? (
                        <span className="text-xs text-muted-foreground">
                          <Trans>Не можна архівувати себе</Trans>
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null}
        </div>
      </td>
    </tr>
  )
}

/**
 * The Users screen at 1024 px and wider (spec `docs/design/screens/users/users.md` §2.4, states
 * §3): toolbar, dense table, row actions. Data, URL state and the dialogs stay in the route.
 */
export function UsersDeskTable({
  meId,
  search,
  onSearchChange,
  users,
  filtered,
  pending,
  showSkeleton,
  failed,
  selectedId,
  onRetry,
  onEdit,
  onArchive,
}: UsersDeskTableProps) {
  const { t, i18n } = useLingui()
  const online = useOnline()
  const searchBox = useRef<HTMLInputElement>(null)
  useSearchShortcut(searchBox)
  const status: UsersStatus = search.status ?? 'active'
  // `searchMatchReason` and the highlight trim the query themselves.
  const query = search.q ?? ''
  const roleLabel = search.role ? i18n._(ROLE_LABEL_MESSAGES[search.role]) : null
  const sortValue: UsersSort = search.sort ?? 'name'
  // Stryker disable next-line StringLiteral: equivalent, an unmatched value falls back to SORTS[0], which is the name sort
  const sort = SORTS.find((s) => s.value === sortValue) ?? SORTS[0]!
  const descending = sortValue.startsWith('-')
  const sortedBy = (descending ? sortValue.slice(1) : sortValue) as UsersSortKey
  const countLine = useUsersCount(users, filtered, search)
  const stateKind = usersStateKind({ users, filtered, search, online, failed })
  // «Архівовано» shows whenever the results hold an archived row (spec §2.4, R6-15).
  const archivedCol = status === 'archived' || filtered.some((u) => u.archivedAt)
  const columns = archivedCol ? COLUMNS.archive : COLUMNS.live

  const sortHeader = (key: UsersSortKey, label: string, className: string) => {
    const active = sortedBy === key
    const Icon = descending ? ArrowDown : ArrowUp
    return (
      <th
        scope="col"
        aria-sort={active ? (descending ? 'descending' : 'ascending') : 'none'}
        className={cn(TH, className)}
      >
        <button
          type="button"
          onClick={() =>
            onSearchChange({
              sort: active
                ? descending
                  ? key
                  : `-${key}`
                : // The first order of a column, as the sort menu lists it: A to Z, newest first.
                  SORTS.find((s) => s.value.endsWith(key))!.value,
            })
          }
          className={cn(
            // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
            'inline-flex h-7 items-center gap-1 rounded-sm',
            'pointer-coarse:h-11 hover:text-foreground',
            FOCUS_RING,
          )}
        >
          {label}
          {active ? <Icon aria-hidden className="h-3 w-3" /> : null}
        </button>
      </th>
    )
  }

  return (
    // Gutter: 24px while the page fills the shell, 4px once the shell caps the page at 1152px (the
    // cap already leaves a margin, and the table needs the width for the Telegram column).
    <div
      data-testid="users-desktop"
      className="@container flex min-h-0 w-full max-w-[1240px] flex-1 flex-col gap-3.5 px-[clamp(4px,calc((1152px-100%)*24),24px)] pb-6 pt-1"
    >
      <h1 className="sr-only">
        <Trans>Користувачі</Trans>
      </h1>
      <div className="flex items-center gap-2">
        <div className="relative w-[300px] shrink @max-[908px]:w-60 @max-[760px]:w-44">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            ref={searchBox}
            type="search"
            data-testid="users-desk-search"
            enterKeyHint="search"
            maxLength={SEARCH_MAX_LENGTH}
            value={search.q ?? ''}
            onChange={(e) => onSearchChange({ q: e.target.value || undefined }, { replace: true })}
            placeholder={t`Ім’я, email, Telegram`}
            aria-label={t`Пошук користувачів`}
            className="h-8 w-full rounded-lg border border-input bg-surface pl-8 pr-8 text-[13px] placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none pointer-coarse:h-11 pointer-coarse:pr-11 pointer-coarse:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {search.q ? (
            <button
              type="button"
              aria-label={t`Очистити пошук`}
              onClick={() => onSearchChange({ q: undefined }, { replace: true })}
              className={cn(
                ICON_BUTTON,
                // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                'absolute right-0 top-0',
              )}
            >
              <X aria-hidden className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd
              aria-hidden
              className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border px-1.5 text-[11px] leading-4 text-muted-foreground pointer-coarse:hidden"
            >
              /
            </kbd>
          )}
        </div>
        <UsersStatusRadios
          status={status}
          onChange={(next) => onSearchChange({ status: next })}
          groupClassName="flex shrink-0 items-center gap-0.5 rounded-[9px] border border-border bg-surface p-0.5"
          radioClassName="h-[26px] shrink-0 rounded-[7px] px-3 text-[13px] font-semibold text-muted-foreground pointer-coarse:h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-foreground aria-checked:text-background"
        />
        <div
          data-testid="users-role-chip"
          data-active={roleLabel ? 'true' : undefined}
          className="group flex h-8 shrink-0 items-center rounded-lg border border-dashed border-muted-foreground/50 text-muted-foreground pointer-coarse:h-11 data-[active=true]:border-solid data-[active=true]:border-primary/40 data-[active=true]:bg-primary/10 data-[active=true]:text-primary"
        >
          <OptionPicker<Role | typeof ALL_ROLES>
            device="tablet"
            // Stryker disable next-line StringLiteral: the title is the phone sheet's; the anchored menu does not draw it
            title={t`Роль`}
            listLabel={t`Фільтр за роллю`}
            value={search.role ?? ALL_ROLES}
            options={[
              { value: ALL_ROLES, label: t`Усі ролі` },
              ...ROLES.map((role) => ({ value: role, label: i18n._(ROLE_LABEL_MESSAGES[role]) })),
            ]}
            onPick={(next) => onSearchChange({ role: next === ALL_ROLES ? undefined : next })}
            triggerProps={{
              className: cn(
                CONTROL_LAYOUT,
                // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                'h-full font-medium group-data-[active=true]:pr-1',
                FOCUS_RING,
              ),
            }}
          >
            {roleLabel ? (
              t`Роль: ${roleLabel}`
            ) : (
              <>
                <Plus aria-hidden className="h-3.5 w-3.5" />
                <Trans>Роль</Trans>
              </>
            )}
          </OptionPicker>
          {roleLabel ? (
            <button
              type="button"
              aria-label={t`Скинути роль`}
              onClick={() => onSearchChange({ role: undefined })}
              className={cn(
                ICON_LAYOUT,
                // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                'h-6 w-6 text-inherit',
                'pointer-coarse:h-11 pointer-coarse:w-11',
                FOCUS_RING,
              )}
            >
              <X aria-hidden className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        {/* «Додано» is not a column at this width, so its order lives in a menu (spec §2.4, P10). */}
        <div
          data-testid="users-sort-slot"
          // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
          className={cn('shrink-0', columns.sort)}
        >
          {users ? (
            <OptionPicker<UsersSort>
              device="tablet"
              // Stryker disable next-line StringLiteral: the title is the phone sheet's; the anchored menu does not draw it
              title={t`Сортування`}
              listLabel={t`Сортування`}
              value={sort.value}
              options={SORTS.map((s) => ({
                value: s.value,
                label: i18n._(s.label),
                hint: i18n._(s.dir),
              }))}
              onPick={(next) => onSearchChange({ sort: next })}
              triggerProps={{
                'aria-label': t`Сортування: ${i18n._(sort.key)}, ${i18n._(sort.dir)}`,
                className: cn(
                  CONTROL_LAYOUT,
                  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                  'h-8 border border-input text-muted-foreground hover:text-foreground',
                  'pointer-coarse:h-11',
                  FOCUS_RING,
                ),
              }}
            >
              <ArrowUpDown aria-hidden className="h-3.5 w-3.5" />
              <Trans>Сортування</Trans>
            </OptionPicker>
          ) : null}
        </div>
        <p
          data-testid="users-count"
          role="status"
          className="ml-auto min-w-0 truncate text-[13px] text-muted-foreground tabular-nums"
        >
          {countLine}
        </p>
      </div>
      {online || !users ? null : (
        <p
          data-testid="users-offline-line"
          className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground"
        >
          <WifiOff aria-hidden className="h-4 w-4 shrink-0" />
          <Trans>Немає з’єднання. Показано збережені дані.</Trans>
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card">
        <table
          data-testid="users-desk-table"
          data-columns={archivedCol ? 'archive' : 'live'}
          aria-busy={pending || undefined}
          className="group/table w-full table-fixed border-collapse text-sm"
        >
          <thead className="sticky top-0 z-[1] bg-card">
            <tr className="border-b border-border">
              {sortHeader('name', t`Користувач`, W_USER)}
              {sortHeader('role', t`Роль`, W_ROLE)}
              <th scope="col" className={cn(TH, columns.email)}>
                Email
              </th>
              {archivedCol ? (
                <th scope="col" className={cn(TH, W_ROLE)}>
                  <Trans>Архівовано</Trans>
                </th>
              ) : null}
              {sortHeader('added', t`Додано`, cn(columns.added, W_ADDED))}
              <th scope="col" className={cn(TH, columns.tech, W_TECH)}>
                <Trans>Технології</Trans>
              </th>
              <th scope="col" className={cn(TH, columns.telegram, W_TELEGRAM)}>
                Telegram
              </th>
              <th scope="col" className={cn(TH, W_ACTIONS)}>
                <span className="sr-only">
                  <Trans>Дії</Trans>
                </span>
              </th>
            </tr>
          </thead>
          {users && !stateKind ? (
            <tbody
              data-testid="users-list"
              className="transition-opacity group-aria-busy/table:opacity-60"
            >
              {filtered.map((user) => (
                <DeskRow
                  key={user.id}
                  user={user}
                  meId={meId}
                  query={query}
                  columns={columns}
                  archivedCol={archivedCol}
                  selected={user.id === selectedId}
                  onEdit={onEdit}
                  onArchive={onArchive}
                />
              ))}
            </tbody>
          ) : !stateKind && showSkeleton ? (
            <tbody data-testid="users-skeleton" aria-hidden>
              {Array.from({ length: SKELETON_ROWS }, (_, i) => (
                <tr
                  key={i}
                  data-testid="users-skeleton-row"
                  className="border-b border-border/60 last:border-b-0"
                >
                  <td className={TD}>
                    <div className="flex items-center gap-2">
                      <Skeleton className="h-7 w-7 shrink-0 rounded-full" />
                      <Skeleton className="h-3 w-3/5" />
                    </div>
                  </td>
                  <td className={TD}>
                    <Skeleton className="h-3 w-[70%]" />
                  </td>
                  <td className={cn(TD, columns.email)}>
                    <Skeleton className="h-3 w-3/4" />
                  </td>
                  {archivedCol ? (
                    <td className={TD}>
                      <Skeleton className="h-3 w-3/5" />
                    </td>
                  ) : null}
                  <td className={cn(TD, columns.added)}>
                    <Skeleton className="h-3 w-3/5" />
                  </td>
                  <td className={cn(TD, columns.tech)}>
                    <Skeleton className="h-3 w-4/5" />
                  </td>
                  <td className={cn(TD, columns.telegram)}>
                    <Skeleton className="h-3 w-[55%]" />
                  </td>
                  <td className={TD} />
                </tr>
              ))}
            </tbody>
          ) : null}
        </table>
        {!stateKind && !users && showSkeleton ? (
          <p role="status" aria-label={t`Завантаження користувачів`} className="sr-only" />
        ) : null}
        {stateKind ? (
          <UsersStateBlock
            kind={stateKind}
            search={search}
            buttonClassName={STATE_BUTTON}
            onRetry={onRetry}
            onSearchChange={onSearchChange}
          />
        ) : null}
      </div>
    </div>
  )
}
