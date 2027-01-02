import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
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
import { TECHNICAL_ROLE_LABELS, formatDate, type UserProfileDto } from '@crm/shared'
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
import { EmailText, TelegramText } from '@/components/user-profile/RecordSection'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useOnline } from '@/hooks/use-online'
import { useSearchText } from '@/hooks/use-search-text'
import { useRowFocus } from '@/hooks/use-restored-rows'
import { useGuardedUnarchive } from '@/hooks/use-user-profile'
import { useLocale } from '@/lib/i18n'
import { useSearchShortcut, useShortcut } from '@/lib/shortcuts'
import { safeTelegramHref } from '@/lib/tg-url'
import { cn } from '@/lib/utils'
import { TRACK, chipsWithinBudget, deskColumns, type DeskColumns } from '../desk-columns'
import { getUserRowActions } from '../row-actions'
import { useCoarsePointer, useElementWidth } from '../use-desk-layout'
import {
  searchMatchReason,
  usersRelativeDate,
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
  usersStateKind,
  useUsersCount,
} from './UsersTouchList'
import { AVATAR_TINT, FOCUS_RING, Highlight, MoreChips, RestoreIconButton } from './UsersTouchRow'

const CREATE_LABEL = msg`Додати користувача`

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
  onCreate: () => void
  /** `opener` is the test id of the control that asked, so the route can return the focus to it. */
  /** Who was brought back on this screen: their rows stay and say so. */
  restored: ReadonlySet<string>
  onRestored: (user: UserProfileDto) => void
  onEdit: (user: UserProfileDto, opener: string) => void
  onArchive: (user: UserProfileDto, opener: string) => void
}

const SKELETON_ROWS = 10
/** More chips than the widest «Технології» track (344 px) holds: the rest is never measured. */
const TECH_CHIPS = 10
/** The narrowest track without its cell padding: the budget until the cell itself is measured. */
const TECH_BUDGET_PX = TRACK.tech - 24

const ASCENDING = msg`за зростанням`
const DESCENDING = msg`за спаданням`

// Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
const TH = 'h-9 px-3 text-left text-xs font-medium text-muted-foreground'
// The row densities of the frames (the 1 px divider included): 49 px, 63 px with the email under
// the name, 53 px under a coarse pointer; a coarse stacked row is as tall as its two 44 px links.
const TD =
  // Stryker disable next-line StringLiteral: these classes set the row height of every density; jsdom computes no layout, so the E2E case «skeleton rows have the pitch of loaded rows» (users-refactor.spec.ts) measures them in the browser
  'h-[49px] px-3 py-2 align-middle group-data-[density=stacked]/table:h-[63px] group-data-[density=touch]/table:h-[53px] group-data-[density=touch-stacked]/table:h-[61px]'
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
const SKELETON_LINE = 'flex items-center'
/** A link of the stacked name cell: its own 44 px target under a coarse pointer. */
const STACKED_TARGET =
  'group-data-[density=touch-stacked]/table:flex group-data-[density=touch-stacked]/table:min-h-11 group-data-[density=touch-stacked]/table:items-center'

/**
 * The technology chips of a row on one line: every chip is measured as drawn, as many as fit show
 * whole and the rest is folded into «+N». When not even the first fits, its name wraps, «+N» stands
 * under it and the row grows: a name is never cut, and a row never says «+N» without one.
 */
function TechChips({ labels }: { labels: readonly string[] }) {
  const box = useRef<HTMLDivElement>(null)
  const candidates = labels.slice(0, TECH_CHIPS)
  const total = labels.length
  const [fit, setFit] = useState(candidates.length)
  const key = labels.join('\u0000')
  useLayoutEffect(() => {
    const el = box.current!
    const measure = () => {
      const widths = Array.from(
        el.querySelectorAll<HTMLElement>('[data-chip]'),
        (chip) => chip.offsetWidth,
      )
      setFit(chipsWithinBudget(widths, total, el.clientWidth || TECH_BUDGET_PX))
    }
    measure()
    // A late web font or a column that changes width changes the fit.
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const chip of el.querySelectorAll('[data-chip]')) observer.observe(chip)
    return () => observer.disconnect()
  }, [key, total])
  const folded = labels.slice(Math.max(fit, 1))

  return (
    <div
      ref={box}
      data-testid="user-chips"
      className={cn(
        // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
        'relative flex w-full items-center gap-1.5',
        // A name that does not fit wraps and the row grows with it.
        fit === 0 ? 'min-h-6 flex-wrap py-1' : 'h-6',
      )}
    >
      {candidates.map((tech, at) => (
        // A folded candidate stays in the DOM, out of sight and out of the flow, so it can be measured again.
        <Badge
          key={tech}
          data-chip
          data-testid={at < fit ? 'user-chip' : 'user-chip-folded'}
          aria-hidden={at < fit ? undefined : true}
          variant="outline"
          size="compact"
          className={cn(
            // Stryker disable next-line StringLiteral: these classes keep a chip at its natural width, which the fold is measured from; jsdom computes no layout, so the E2E case «every row with technologies names at least one, inside its cell» (users-refactor.spec.ts) checks them in the browser
            'shrink-0 whitespace-nowrap',
            'group-data-[archived=true]:text-muted-foreground',
            at < fit ? undefined : 'invisible absolute',
          )}
        >
          {tech}
        </Badge>
      ))}
      {fit === 0 ? (
        <Badge
          data-testid="user-chip"
          variant="outline"
          size="compact"
          className="h-auto max-w-full [overflow-wrap:anywhere] group-data-[archived=true]:text-muted-foreground"
        >
          {labels[0]}
        </Badge>
      ) : null}
      {folded.length > 0 ? (
        <MoreChips
          folded={folded}
          className="-my-3 flex min-h-11 min-w-11 shrink-0 items-center justify-start rounded-md"
        />
      ) : null}
    </div>
  )
}

/** The name cell: the selected row's inset bar sits on its first cell. */
const NAME_TD = cn(TD, 'group-aria-selected:shadow-[inset_2px_0_0_var(--primary)]')

function DeskRow({
  user,
  meId,
  query,
  cols,
  archivedCol,
  selected,
  restored,
  onRestored,
  onEdit,
  onArchive,
}: {
  user: UserProfileDto
  meId: string
  query: string
  cols: DeskColumns
  archivedCol: boolean
  selected: boolean
  restored: boolean
  onRestored: (user: UserProfileDto) => void
  onEdit: (user: UserProfileDto, opener: string) => void
  onArchive: (user: UserProfileDto, opener: string) => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const reasonId = useId()
  const restore = useGuardedUnarchive(user.id, {
    name: user.displayName,
    role: user.role,
    onRestored: () => onRestored(user),
  })
  const actions = getUserRowActions(user, meId, restored)
  const row = useRowFocus<HTMLTableRowElement>(restored)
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
  const mailto = `mailto:${user.email}`
  // An invalid saved handle is text, never a link (the legacy row's guard).
  const telegramHref = user.telegram ? safeTelegramHref(user.telegram) : undefined
  const editId = `user-row-edit-${user.id}`
  const menuId = `user-row-menu-${user.id}`
  /** The menu closes for the form: its first field has the focus, the button must not take it back. */
  const opensForm = useRef(false)

  return (
    <tr
      ref={row}
      data-list-row
      data-testid={`user-row-${user.id}`}
      data-archived={user.archivedAt && !restored ? 'true' : undefined}
      data-self={actions.isSelf ? 'true' : undefined}
      aria-selected={selected}
      className="group border-b border-border/80 last:border-b-0 hover:bg-muted/30 aria-selected:bg-accent"
    >
      <td className={NAME_TD}>
        <div
          data-testid="user-name-cell"
          data-stacked={cols.stacked ? 'true' : undefined}
          // Stacked, the «Ви» pill sits right after the name (`touch-1024`); otherwise at the track's end.
          className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-x-2 data-[stacked=true]:grid-cols-[28px_fit-content(100%)_minmax(0,1fr)]"
        >
          <UserAvatar
            avatarDocumentId={user.avatarDocumentId}
            avatarUrl={user.avatarUrl}
            displayName={name}
            // The name stands beside it.
            aria-hidden
            data-testid="user-avatar"
            className={cn(
              AVATAR_TINT,
              // Stryker disable next-line StringLiteral: layout-only classes (size); jsdom computes no layout, the per-width fidelity review checks them
              'h-7 w-7 [&>span]:text-[11px]',
              'group-data-[archived=true]:[&>span]:bg-surface group-data-[archived=true]:[&>span]:text-muted-foreground',
            )}
          />
          <div className="min-w-0">
            <Link
              to="/profile/$userId"
              params={{ userId: user.id }}
              data-testid="user-name"
              aria-label={t`Відкрити профіль ${name}`}
              aria-describedby={reason ? reasonId : undefined}
              className={cn(
                // A long name wraps and the row grows (frames `long-1024`, `long-1440`): never cut.
                'break-words font-medium group-data-[archived=true]:text-muted-foreground',
                STACKED_TARGET,
                LINK,
              )}
            >
              {name}
            </Link>
            {reason ? (
              <span
                id={reasonId}
                data-testid="user-match"
                className="block break-words text-xs text-muted-foreground"
              >
                {reason.kind === 'tech' ? t`Технології` : 'Telegram'}:{' '}
                <Highlight text={reason.text} query={query} />
              </span>
            ) : null}
          </div>
          {actions.isSelf ? (
            <span
              data-testid="user-you-pill"
              className="shrink-0 justify-self-start rounded-full border border-primary/40 bg-primary/10 px-2 text-xs font-medium leading-5 text-primary"
            >
              <Trans>Ви</Trans>
            </span>
          ) : null}
          {cols.stacked ? (
            // Its own `mailto:` link under the name link, never part of the profile link (R7-14).
            <a
              data-testid="user-email-stacked"
              href={mailto}
              className={cn(
                'col-span-2 col-start-2 text-[13px] leading-[18px] text-muted-foreground [overflow-wrap:anywhere]',
                STACKED_TARGET,
                LINK,
              )}
            >
              <EmailText>{user.email}</EmailText>
            </a>
          ) : null}
        </div>
      </td>
      <td className={TD}>
        <span data-testid="user-role" className="group-data-[archived=true]:text-muted-foreground">
          {i18n._(ROLE_LABEL_MESSAGES[user.role])}
        </span>
      </td>
      {cols.stacked ? null : (
        <td className={TD}>
          <a
            data-testid="user-email"
            href={mailto}
            className={cn('text-muted-foreground [overflow-wrap:anywhere]', LINK)}
          >
            <EmailText>{user.email}</EmailText>
          </a>
        </td>
      )}
      {archivedCol ? (
        <td data-testid="user-archived" className={TD}>
          {restored ? (
            <Trans>Відновлено</Trans>
          ) : user.archivedAt ? (
            <span className="tabular-nums">{formatDate(user.archivedAt, locale)}</span>
          ) : null}
        </td>
      ) : null}
      {cols.added ? (
        <td className={TD}>
          <span
            data-testid="user-added"
            title={formatDate(user.createdAt, locale)}
            className="tabular-nums text-muted-foreground"
          >
            {usersRelativeDate(user.createdAt, locale, t`щойно`)}
          </span>
        </td>
      ) : null}
      {cols.tech ? (
        // Clipped: a folded candidate wider than the cell must not widen the scroll area.
        // Stryker disable next-line StringLiteral: layout only, the E2E checks that nothing scrolls sideways
        <td data-testid="user-tech" className={cn(TD, 'overflow-x-clip')}>
          {stack.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans>Немає</Trans>
            </span>
          ) : (
            <TechChips labels={stack} />
          )}
        </td>
      ) : null}
      {cols.telegram ? (
        <td data-testid="user-telegram" className={TD}>
          <span className="text-muted-foreground [overflow-wrap:anywhere]">
            {!user.telegram ? (
              <Trans>Не вказано</Trans>
            ) : telegramHref ? (
              <a href={telegramHref} target="_blank" rel="noopener noreferrer" className={LINK}>
                <TelegramText>{user.telegram}</TelegramText>
              </a>
            ) : (
              user.telegram
            )}
          </span>
        </td>
      ) : null}
      <td className="px-2 text-right align-middle">
        <div
          data-testid="user-actions-slot"
          className="flex items-center justify-end gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 group-aria-selected:opacity-100 pointer-coarse:opacity-100 has-[[data-state=open]]:opacity-100"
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
                data-testid={editId}
                aria-label={t`Редагувати ${name}`}
                onClick={() => onEdit(user, editId)}
                className={ICON_BUTTON}
              >
                <Pencil aria-hidden className="h-4 w-4" />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-testid={menuId}
                    aria-label={t`Дії: ${name}`}
                    className={ICON_BUTTON}
                  >
                    <MoreHorizontal aria-hidden className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  aria-label={t`Дії з користувачем`}
                  data-self={archiveRefused ? 'true' : undefined}
                  className="w-60 py-1 pointer-coarse:w-[280px] data-[self=true]:w-80"
                  onCloseAutoFocus={(e) => {
                    if (!opensForm.current) return
                    opensForm.current = false
                    e.preventDefault()
                    // Only now: a menu that is still closing takes the focus from a form beside it.
                    onEdit(user, menuId)
                  }}
                >
                  <DropdownMenuItem
                    asChild
                    className="min-h-9 px-3 pointer-coarse:min-h-11 pointer-coarse:text-base"
                  >
                    <Link to="/profile/$userId" params={{ userId: user.id }}>
                      <User aria-hidden className="h-4 w-4" />
                      <Trans>Відкрити профіль</Trans>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      opensForm.current = true
                    }}
                    className="min-h-9 px-3 pointer-coarse:min-h-11 pointer-coarse:text-base"
                  >
                    <Pencil aria-hidden className="h-4 w-4" />
                    <Trans>Редагувати</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    data-testid={`user-row-archive-${user.id}`}
                    disabled={archiveRefused}
                    onSelect={() => onArchive(user, menuId)}
                    // The reason keeps its full contrast: only the icon and the label are dimmed (spec §2.4).
                    className="min-h-9 px-3 text-destructive pointer-coarse:min-h-11 pointer-coarse:text-base focus:text-destructive data-[disabled]:opacity-100"
                  >
                    <span
                      data-testid="user-archive-label"
                      className={cn(
                        // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
                        'flex items-center gap-2',
                        archiveRefused && 'opacity-50',
                      )}
                    >
                      <Archive aria-hidden className="h-4 w-4" />
                      <Trans>Архівувати</Trans>
                    </span>
                    {archiveRefused ? (
                      // Beside the label, as `row-menu-self-1440` draws it.
                      <span className="ml-auto pl-3 text-xs text-muted-foreground">
                        <Trans>Не можна архівувати себе</Trans>
                      </span>
                    ) : null}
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
  onCreate,
  restored,
  onRestored,
  onEdit,
  onArchive,
}: UsersDeskTableProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const online = useOnline()
  const searchBox = useRef<HTMLInputElement>(null)
  const roleChip = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const searchField = useRef<HTMLDivElement>(null)
  useSearchShortcut(searchBox)
  // Its key is drawn on the page's «Додати користувача» button (spec §2.4).
  useShortcut({ key: 'c', label: CREATE_LABEL, group: 'general', run: onCreate })
  const status: UsersStatus = search.status ?? 'active'
  const { text, type } = useSearchText(search.q ?? '', (q) =>
    onSearchChange({ q: q || undefined }, { replace: true }),
  )
  // `searchMatchReason` and the highlight trim the query themselves.
  const query = search.q ?? ''
  const roleLabel = search.role ? i18n._(ROLE_LABEL_MESSAGES[search.role]) : null
  const sortValue: UsersSort = search.sort ?? 'name'
  // Stryker disable next-line StringLiteral: equivalent, an unmatched value falls back to SORTS[0], which is the name sort
  const sort = SORTS.find((s) => s.value === sortValue) ?? SORTS[0]!
  const descending = sortValue.startsWith('-')
  const sortedBy = (descending ? sortValue.slice(1) : sortValue) as UsersSortKey
  const countLine = useUsersCount(users, filtered, search, restored)
  const stateKind = usersStateKind({ users, filtered, search, online, failed })
  // «Архівовано» is a column of the status, never of the rows that came back: «Архів» and «Усі»
  // have it (also when every returned user is active), so loading, loaded, empty and failed states
  // of one status share one geometry.
  const archivedCol = status !== 'active'
  const coarse = useCoarsePointer()
  const cols = deskColumns(useElementWidth(card), { coarse, archivedCol })
  // The placeholder follows the width the field is drawn at (it gives way to the other controls),
  // not its nominal one: the short one under 300 px or a coarse pointer (spec §2.4, R3-22).
  const fieldWidth = useElementWidth(searchField) ?? cols.searchWidth
  const shortPlaceholder = coarse || fieldWidth < 300
  const density = cols.stacked
    ? cols.touch
      ? 'touch-stacked'
      : 'stacked'
    : cols.touch
      ? 'touch'
      : 'normal'
  // The date sorts name the order first and the field second (frame `sort-menu-1024`).
  const sortOptions = SORTS.map((s) =>
    s.value.endsWith('added')
      ? { value: s.value, label: i18n._(s.dir), hint: i18n._(s.label) }
      : { value: s.value, label: i18n._(s.label), hint: i18n._(s.dir) },
  )
  const sortSpoken =
    sortedBy === 'added' ? i18n._(sort.dir) : i18n._(descending ? DESCENDING : ASCENDING)
  const sortName = `${i18n._(sort.key)}, ${sortSpoken}`.toLocaleLowerCase(locale)
  // The tracks in order; a track without a width is the flexible one.
  const tracks: Array<{ key: string; width: number | undefined }> = [
    { key: 'user', width: cols.stacked ? undefined : TRACK.user },
    { key: 'role', width: cols.stacked && cols.touch ? TRACK.roleTouch : TRACK.role },
    ...(cols.stacked ? [] : [{ key: 'email', width: undefined }]),
    ...(archivedCol ? [{ key: 'archived', width: TRACK.archived }] : []),
    ...(cols.added ? [{ key: 'added', width: TRACK.added }] : []),
    ...(cols.tech ? [{ key: 'tech', width: cols.techWidth }] : []),
    ...(cols.telegram ? [{ key: 'telegram', width: TRACK.telegram }] : []),
    { key: 'actions', width: cols.touch ? TRACK.actionsTouch : TRACK.actions },
  ]

  const sortHeader = (key: UsersSortKey, label: string) => {
    const active = sortedBy === key
    const Icon = descending ? ArrowDown : ArrowUp
    return (
      <th
        scope="col"
        aria-sort={active ? (descending ? 'descending' : 'ascending') : 'none'}
        className={TH}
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
      className="flex min-h-0 w-full max-w-[1240px] flex-1 flex-col gap-3.5 px-[clamp(4px,calc((1152px-100cqw)*24),24px)] pb-6 pt-1"
    >
      <h1 className="sr-only">
        <Trans>Користувачі</Trans>
      </h1>
      {/* The field gives way down to 200 px. Under 900 px the count has a line of its own, with or
          without a role chosen, so a filter moves no control; it keeps its room while empty. */}
      <div className="@container">
        <div className="flex flex-wrap items-center gap-2">
          <div
            ref={searchField}
            data-testid="users-desk-search-field"
            className="relative min-w-[200px] flex-[1_1_200px]"
            style={{ maxWidth: cols.searchWidth }}
          >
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
              value={text}
              onChange={(e) => type(e.target.value)}
              placeholder={shortPlaceholder ? t`Ім’я, email` : t`Ім’я, email, Telegram`}
              aria-label={t`Пошук користувачів`}
              className="h-8 w-full rounded-lg border border-input-border bg-surface pl-8 pr-8 text-[13px] placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none pointer-coarse:h-11 pointer-coarse:pr-11 pointer-coarse:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {text ? (
              <button
                type="button"
                aria-label={t`Очистити пошук`}
                onClick={() => {
                  searchBox.current!.focus()
                  type('')
                }}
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
            ref={roleChip}
            data-testid="users-role-chip"
            data-active={roleLabel ? 'true' : undefined}
            className="group flex h-8 shrink-0 items-center rounded-lg border border-dashed border-input-border text-muted-foreground pointer-coarse:h-11 data-[active=true]:border-solid data-[active=true]:border-primary/40 data-[active=true]:bg-primary/10 data-[active=true]:text-primary"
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
                onClick={() => {
                  // This button goes away with the filter: the focus moves to the role picker first.
                  roleChip.current!.querySelector('button')!.focus()
                  onSearchChange({ role: undefined })
                }}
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
          {cols.added ? null : (
            <div data-testid="users-sort-slot" className="shrink-0">
              <OptionPicker<UsersSort>
                device="tablet"
                desk
                // Stryker disable next-line StringLiteral: the title is the phone sheet's; the anchored menu does not draw it
                title={t`Сортування`}
                listLabel={t`Сортування`}
                value={sort.value}
                options={sortOptions}
                onPick={(next) => onSearchChange({ sort: next })}
                triggerProps={{
                  'aria-label': t`Сортування: ${sortName}`,
                  className: cn(
                    CONTROL_LAYOUT,
                    // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
                    'h-8 border border-input-border text-muted-foreground hover:text-foreground',
                    'pointer-coarse:h-11',
                    FOCUS_RING,
                  ),
                }}
              >
                <ArrowUpDown aria-hidden className="h-3.5 w-3.5" />
                <Trans>Сортування</Trans>
              </OptionPicker>
            </div>
          )}
          <p
            data-testid="users-count"
            role="status"
            className="h-5 basis-full whitespace-nowrap text-[13px] leading-5 text-muted-foreground tabular-nums @[900px]:ml-auto @[900px]:min-w-[120px] @[900px]:shrink-0 @[900px]:basis-auto @[900px]:text-right"
          >
            {countLine}
          </p>
        </div>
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
      <div
        ref={card}
        // The scrollbar keeps its gutter, so the measured width (and the column set) is the same for
        // a short and a long list.
        className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card [scrollbar-gutter:stable]"
      >
        <table
          data-testid="users-desk-table"
          data-columns={archivedCol ? 'archive' : 'live'}
          data-density={density}
          aria-busy={pending || undefined}
          className="group/table w-full table-fixed border-collapse text-sm"
        >
          <colgroup>
            {tracks.map((track) => (
              <col
                key={track.key}
                data-testid="users-track"
                data-track={track.key}
                style={{ width: track.width }}
              />
            ))}
          </colgroup>
          <thead className="sticky top-0 z-[1] bg-card">
            <tr className="border-b border-border">
              {sortHeader('name', t`Користувач`)}
              {sortHeader('role', t`Роль`)}
              {cols.stacked ? null : (
                <th scope="col" className={TH}>
                  Email
                </th>
              )}
              {archivedCol ? (
                <th scope="col" className={TH}>
                  <Trans>Архівовано</Trans>
                </th>
              ) : null}
              {cols.added ? sortHeader('added', t`Додано`) : null}
              {cols.tech ? (
                <th scope="col" className={TH}>
                  <Trans>Технології</Trans>
                </th>
              ) : null}
              {cols.telegram ? (
                <th scope="col" className={TH}>
                  Telegram
                </th>
              ) : null}
              <th scope="col" className={TH}>
                <span className="sr-only">
                  <Trans>Дії</Trans>
                </span>
              </th>
            </tr>
          </thead>
          {users && !stateKind ? (
            // Busy rows keep their opacity: a background refetch must not lower the contrast of
            // rows that stay readable and operable.
            <tbody data-testid="users-list">
              {filtered.map((user) => (
                <DeskRow
                  key={user.id}
                  user={user}
                  meId={meId}
                  query={query}
                  cols={cols}
                  archivedCol={archivedCol}
                  selected={user.id === selectedId}
                  restored={restored.has(user.id)}
                  onRestored={onRestored}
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
                  className="border-b border-border/80 last:border-b-0"
                >
                  {tracks.map((track) => (
                    // The cells of the row the data will draw: same tracks, same density.
                    <td key={track.key} className={TD}>
                      {track.key === 'user' ? (
                        // The lines stand in boxes as tall as the name and email lines they replace,
                        // so a skeleton row has the pitch of a loaded one in every density.
                        <div className="grid grid-cols-[28px_minmax(0,1fr)] items-center gap-x-2">
                          <Skeleton
                            data-testid="users-skeleton-block"
                            className="h-7 w-7 rounded-full"
                          />
                          <div
                            data-testid="users-skeleton-line"
                            className={cn(SKELETON_LINE, 'h-5', STACKED_TARGET)}
                          >
                            <Skeleton data-testid="users-skeleton-block" className="h-3 w-3/5" />
                          </div>
                          {cols.stacked ? (
                            <div
                              data-testid="users-skeleton-line"
                              className={cn(SKELETON_LINE, 'col-start-2 h-[18px]', STACKED_TARGET)}
                            >
                              <Skeleton data-testid="users-skeleton-block" className="h-3 w-4/5" />
                            </div>
                          ) : null}
                        </div>
                      ) : track.key === 'actions' ? null : (
                        <Skeleton data-testid="users-skeleton-block" className="h-3 w-3/5" />
                      )}
                    </td>
                  ))}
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
            onCreate={onCreate}
            takeFocus={() => searchBox.current!.focus()}
          />
        ) : null}
      </div>
    </div>
  )
}
