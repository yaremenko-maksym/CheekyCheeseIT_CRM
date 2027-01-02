import { useRef, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  WifiOff,
  X,
} from 'lucide-react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { Skeleton } from '@/components/ui/skeleton'
import { ROLES, type Role } from '@/components/users/constants'
import { useOnline } from '@/hooks/use-online'
import { useSearchText } from '@/hooks/use-search-text'
import { cn } from '@/lib/utils'
import {
  hasActiveFilters,
  sortParts,
  type UsersSearch,
  type UsersSearchPatch,
  type UsersSort,
  type UsersStatus,
} from '../users-search'
import { OptionPicker } from './OptionPicker'
import { FOCUS_RING, TABLET_ROW, UsersTouchRow } from './UsersTouchRow'

export interface UsersTouchListProps {
  device: 'mobile' | 'tablet'
  meId: string
  search: UsersSearch
  onSearchChange: (patch: UsersSearchPatch, opts?: { replace?: boolean }) => void
  /** Every user of the chosen status; `undefined` until the first load. */
  users: readonly UserProfileDto[] | undefined
  /** `users` after the search, the role filter and the sort. */
  filtered: readonly UserProfileDto[]
  pending: boolean
  showSkeleton: boolean
  failed: boolean
  onRetry: () => void
  onCreate: () => void
  /** Who was brought back on this screen: their rows stay and say so. */
  restored: ReadonlySet<string>
  onRestored: (user: UserProfileDto) => void
  onEdit: (user: UserProfileDto) => void
  onArchive: (user: UserProfileDto) => void
  /** The row that is shown as chosen: the one a «Показати в списку» led to. */
  selectedId: string | null
  /** Between the title and the toolbar (spec §2.9.1). */
  banners?: ReactNode
  /** The list is the 360 px pane beside the detail of the picked user (spec §2.3, from 900 px). */
  onPick?: (user: UserProfileDto) => void
}

// Module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
export const USERS_COUNT = msg`{n, plural, one {# користувач} few {# користувачі} many {# користувачів} other {# користувача}}`

const ACTIVE_COUNT = msg`{n, plural, one {# активний} few {# активні} many {# активних} other {# активного}}`
export const STATUSES: ReadonlyArray<{ value: UsersStatus; label: MessageDescriptor }> = [
  { value: 'active', label: msg`Активні` },
  { value: 'archived', label: msg`Архів` },
  { value: 'all', label: msg`Усі` },
]

const A_TO_Z = msg`А → Я`
const Z_TO_A = msg`Я → А`
export const SORTS: ReadonlyArray<{
  value: UsersSort
  label: MessageDescriptor
  key: MessageDescriptor
  dir: MessageDescriptor
}> = [
  { value: 'name', label: msg`За ім’ям`, key: msg`Ім’я`, dir: A_TO_Z },
  { value: '-name', label: msg`За ім’ям`, key: msg`Ім’я`, dir: Z_TO_A },
  { value: 'role', label: msg`За роллю`, key: msg`Роль`, dir: A_TO_Z },
  { value: '-role', label: msg`За роллю`, key: msg`Роль`, dir: Z_TO_A },
  { value: '-added', label: msg`Додано`, key: msg`Додано`, dir: msg`Спочатку нові` },
  { value: 'added', label: msg`Додано`, key: msg`Додано`, dir: msg`Спочатку старі` },
]

// Stryker disable next-line StringLiteral: equivalent, any value outside the role set works as the «all roles» sentinel
export const ALL_ROLES = 'ALL'
const SKELETON_ROWS = 8
/** The length the `q` address parameter accepts (`users-search.ts`); a longer value is dropped. */
export const SEARCH_MAX_LENGTH = 200
/** The grouped-rows card of the list, the same frame for rows and skeleton (finance `LIST_CARD`). */
const LIST_CARD =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'mx-4 mt-2 overflow-hidden rounded-2xl border border-border bg-card max-[359px]:mx-0 max-[359px]:rounded-none max-[359px]:border-x-0'

const CHIP_LAYOUT =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'flex shrink-0 items-center gap-1 rounded-full px-4 text-sm font-medium'
const SORT_LAYOUT =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'flex shrink-0 items-center gap-1 rounded-full px-3 text-sm font-medium'

function StateBlock({
  title,
  body,
  action,
  alert,
}: {
  title?: string
  body?: ReactNode
  action?: ReactNode
  alert?: boolean
}) {
  return (
    <div
      role={alert ? 'alert' : undefined}
      className="flex flex-col items-start gap-2 px-4 pt-4 text-left"
    >
      {title ? <h2 className="text-lg font-semibold">{title}</h2> : null}
      {body ? (
        <div className="max-w-sm text-sm text-muted-foreground lg:max-w-none">{body}</div>
      ) : null}
      {action ? <div className="pt-2">{action}</div> : null}
    </div>
  )
}

/**
 * The status filter: a radiogroup of three, one of them in the tab order; the arrow keys step,
 * wrap and move the focus. The look is the caller's (pills on touch, a segmented bar on desktop).
 */
export function UsersStatusRadios({
  status,
  onChange,
  groupClassName,
  radioClassName,
}: {
  status: UsersStatus
  onChange: (next: UsersStatus) => void
  groupClassName: string
  radioClassName: string
}) {
  const { t, i18n } = useLingui()
  return (
    <div
      role="radiogroup"
      // The test ids of the legacy status tabs, kept for the E2E specs.
      data-testid="users-status-tabs"
      aria-label={t`Статус`}
      className={groupClassName}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
        if (step === 0) return
        e.preventDefault()
        const at = STATUSES.findIndex((s) => s.value === status)
        const next = (at + step + STATUSES.length) % STATUSES.length
        onChange(STATUSES[next]!.value)
        ;(e.currentTarget.children[next] as HTMLElement).focus()
      }}
    >
      {STATUSES.map((s) => (
        <button
          key={s.value}
          type="button"
          role="radio"
          data-testid={s.value === 'archived' ? 'users-toggle-archived' : undefined}
          aria-checked={s.value === status}
          tabIndex={s.value === status ? 0 : -1}
          onClick={() => onChange(s.value)}
          className={radioClassName}
        >
          {i18n._(s.label)}
        </button>
      ))}
    </div>
  )
}

export type UsersStateKind = 'offline' | 'error' | 'no-results' | 'empty-archive' | 'empty'

/** Which state block stands in for the rows; `null` while loading and when there are rows. */
export function usersStateKind(args: {
  users: readonly UserProfileDto[] | undefined
  filtered: readonly UserProfileDto[]
  search: UsersSearch
  online: boolean
  failed: boolean
}): UsersStateKind | null {
  if (!args.users) return !args.online ? 'offline' : args.failed ? 'error' : null
  if (args.filtered.length > 0) return null
  if (hasActiveFilters(args.search)) return 'no-results'
  return args.search.status === 'archived' ? 'empty-archive' : 'empty'
}

/**
 * The count line of the list: the filtered share, the archive size or the plain total. Who was
 * brought back keeps the row in the archive, but is not one of the archived.
 */
export function useUsersCount(
  users: readonly UserProfileDto[] | undefined,
  filtered: readonly UserProfileDto[],
  search: UsersSearch,
  restored: ReadonlySet<string>,
): string {
  const { t, i18n } = useLingui()
  if (!users) return ''
  const archive = search.status === 'archived'
  const count = (rows: readonly UserProfileDto[]) =>
    archive ? rows.filter(({ id }) => !restored.has(id)).length : rows.length
  if (hasActiveFilters(search)) return t`${count(filtered)} з ${count(users)}`
  if (archive) return t`${count(filtered)} в архіві`
  if (filtered.length === 0) return ''
  return i18n._(USERS_COUNT.id, { n: filtered.length })
}

/**
 * The state block of the list (spec §3), one copy for every device class. `buttonClassName` is the
 * action's size: 44 px on touch, 32 px in the desktop table card.
 */
export function UsersStateBlock({
  kind,
  search,
  buttonClassName,
  onRetry,
  onSearchChange,
  onCreate,
  takeFocus,
}: {
  kind: UsersStateKind
  search: UsersSearch
  buttonClassName: string
  onRetry: () => void
  onSearchChange: (patch: UsersSearchPatch) => void
  onCreate: () => void
  /** The pressed button goes away with this block: where the focus goes instead. */
  takeFocus: () => void
}) {
  const { t, i18n } = useLingui()
  const query = (search.q ?? '').trim()
  const roleLabel = search.role ? i18n._(ROLE_LABEL_MESSAGES[search.role]) : null
  // Stryker disable next-line StringLiteral: equivalent, the role-only message is drawn only when a role is chosen, so the empty stand-in never shows
  const roleName = roleLabel ?? ''
  const change = (patch: UsersSearchPatch) => {
    takeFocus()
    onSearchChange(patch)
  }
  const retry = (
    <Button
      variant="secondary"
      className={buttonClassName}
      onClick={() => {
        takeFocus()
        onRetry()
      }}
    >
      <RefreshCw aria-hidden className="h-4 w-4" />
      <Trans>Повторити</Trans>
    </Button>
  )
  if (kind === 'offline')
    return (
      <StateBlock
        title={t`Немає з’єднання`}
        body={t`Список ще не завантажувався. Щойно з’єднання повернеться, він завантажиться сам.`}
        action={retry}
      />
    )
  if (kind === 'error')
    return (
      <StateBlock
        alert
        title={t`Не вдалося завантажити користувачів`}
        body={t`Спробуйте ще раз трохи пізніше.`}
        action={retry}
      />
    )
  if (kind === 'no-results')
    return (
      <StateBlock
        title={t`Нічого не знайдено`}
        body={
          query && roleLabel
            ? t`Немає користувачів, що відповідають пошуку «${query}» і ролі «${roleLabel}».`
            : query
              ? t`Немає користувачів, що відповідають пошуку «${query}».`
              : t`Немає користувачів із роллю «${roleName}».`
        }
        action={
          <Button
            variant="secondary"
            className={buttonClassName}
            onClick={() => change({ q: undefined, role: undefined })}
          >
            <RotateCcw aria-hidden className="h-4 w-4" />
            <Trans>Скинути фільтри</Trans>
          </Button>
        }
      />
    )
  if (kind === 'empty-archive')
    return (
      <StateBlock
        title={t`В архіві нікого немає`}
        body={t`Тут з’являться архівовані користувачі. Будь-кого з них можна відновити.`}
        action={
          <Button
            variant="secondary"
            className={buttonClassName}
            onClick={() => change({ status: 'active' })}
          >
            <Trans>Показати активних</Trans>
          </Button>
        }
      />
    )
  return (
    <StateBlock
      title={t`Користувачів ще немає`}
      body={
        <ol className="list-decimal space-y-0.5 pl-5">
          <li>
            <Trans>Додайте користувача.</Trans>
          </li>
          <li>
            <Trans>Виберіть роль і заповніть профіль.</Trans>
          </li>
        </ol>
      }
      action={
        <Button variant="secondary" className={buttonClassName} onClick={onCreate}>
          <Trans>Додати користувача</Trans>
        </Button>
      }
    />
  )
}

/**
 * The Users list on a phone and a tablet (spec `docs/design/screens/users/users.md` §2.1 to §2.3,
 * states §3). Data, URL state and the dialogs stay in the route; this draws them.
 */
export function UsersTouchList({
  device,
  meId,
  search,
  onSearchChange,
  users,
  filtered,
  pending,
  showSkeleton,
  failed,
  onRetry,
  onCreate,
  restored,
  onRestored,
  onEdit,
  onArchive,
  selectedId,
  banners,
  onPick,
}: UsersTouchListProps) {
  const { t, i18n } = useLingui()
  const heading = useRef<HTMLHeadingElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const { text, type } = useSearchText(search.q ?? '', (q) =>
    onSearchChange({ q: q || undefined }, { replace: true }),
  )
  const rolePicker = useRef<HTMLDivElement>(null)
  const online = useOnline()
  const mobile = device === 'mobile'
  // The pane is as narrow as a phone, so it has the rows of one.
  const phoneRows = mobile || onPick !== undefined
  const status: UsersStatus = search.status ?? 'active'
  // Stryker disable next-line StringLiteral: equivalent, words that match nothing name no field either
  const query = (search.q ?? '').trim()
  const roleLabel = search.role ? i18n._(ROLE_LABEL_MESSAGES[search.role]) : null
  // Stryker disable next-line StringLiteral: equivalent, an unmatched value falls back to SORTS[0], which is the name sort
  const sort = SORTS.find((s) => s.value === (search.sort ?? 'name')) ?? SORTS[0]!
  const sortDir = sortParts(search.sort).dir
  const SortIcon = sortDir === 'asc' ? ArrowUp : ArrowDown

  const countLine = useUsersCount(users, filtered, search, restored)

  // The large-title subtitle (spec §2.2): the active total, the filtered share of it, or the count line.
  const subtitle = (): string => {
    if (!users) return ''
    if (status === 'archived' && users.length === 0) return t`Архів порожній`
    if (status !== 'active') return countLine
    const active = i18n._(ACTIVE_COUNT.id, { n: users.length })
    if (hasActiveFilters(search)) return t`${filtered.length} з ${active}`
    return filtered.length === 0 ? '' : active
  }

  const statusPills = (
    <UsersStatusRadios
      key="status"
      status={status}
      onChange={(next) => onSearchChange({ status: next })}
      groupClassName="flex shrink-0 items-center gap-2"
      radioClassName="h-11 shrink-0 rounded-full border border-input-border bg-card px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent aria-checked:border-transparent aria-checked:bg-foreground aria-checked:text-background max-[359px]:px-3"
    />
  )
  const roleChip = (
    <div
      key="role"
      ref={rolePicker}
      data-testid="users-role-chip"
      data-active={roleLabel ? 'true' : undefined}
      // The cross stands inside the chip. A ring, not a border: the buttons keep the whole 44 px.
      className="group flex shrink-0 items-center rounded-full ring-inset max-[359px]:order-first data-[active=true]:bg-primary/10 data-[active=true]:ring-1 data-[active=true]:ring-primary/60"
    >
      <OptionPicker<Role | typeof ALL_ROLES>
        device={device}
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
            CHIP_LAYOUT,
            'h-11 border border-dashed border-input-border active:bg-accent',
            'group-data-[active=true]:border-transparent group-data-[active=true]:pr-0',
            FOCUS_RING,
          ),
        }}
      >
        {roleLabel ?? (
          <>
            <Trans>Роль</Trans>
            <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground" />
          </>
        )}
      </OptionPicker>
      {roleLabel ? (
        <button
          type="button"
          aria-label={t`Скинути роль`}
          onClick={() => {
            // This button goes away with the filter: the focus moves to the role picker first.
            rolePicker.current!.querySelector('button')!.focus()
            onSearchChange({ role: undefined })
          }}
          className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  )

  const stateKind = usersStateKind({ users, filtered, search, online, failed })
  const body = (): ReactNode => {
    if (stateKind)
      return (
        <UsersStateBlock
          kind={stateKind}
          search={search}
          buttonClassName="h-11"
          onRetry={onRetry}
          onSearchChange={onSearchChange}
          onCreate={onCreate}
          takeFocus={() => heading.current!.focus()}
        />
      )
    if (!users) {
      if (!showSkeleton) return null
      return (
        <>
          <p role="status" aria-label={t`Завантаження користувачів`} className="sr-only" />
          <div data-testid="users-skeleton" aria-hidden className={LIST_CARD}>
            {Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <div
                key={i}
                data-testid="users-skeleton-row"
                className={cn(
                  phoneRows ? 'flex min-h-[84px] items-center gap-3 px-4' : TABLET_ROW,
                  'relative [&+div]:before:absolute [&+div]:before:left-16 group-data-[rows=phone]/users:[&+div]:before:left-[68px] [&+div]:before:right-0 [&+div]:before:top-0 [&+div]:before:h-px [&+div]:before:bg-border/60',
                )}
              >
                <Skeleton className="h-9 w-9 shrink-0 rounded-full group-data-[rows=phone]/users:h-10 group-data-[rows=phone]/users:w-10" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton className="h-4 w-2/5" />
                  <Skeleton className="h-3 w-3/5" />
                </div>
                {phoneRows ? null : (
                  // The cells of the loaded row: contacts, then the date over the role.
                  <>
                    <div className="col-start-2 row-start-2 flex h-10 flex-col justify-center gap-2 md:col-start-3 md:row-start-1">
                      <Skeleton className="h-3 w-24" />
                      <Skeleton className="h-4 w-32" />
                    </div>
                    <div className="col-start-3 row-start-1 flex h-[46px] flex-col items-end justify-center gap-2 md:col-start-4">
                      <Skeleton className="h-3 w-16" />
                      <Skeleton className="h-5 w-20 rounded-full" />
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )
    }
    return (
      <ul
        data-testid="users-list"
        aria-busy={pending || undefined}
        // Busy rows keep their opacity: a background refetch must not dim rows that stay operable.
        className={LIST_CARD}
      >
        {filtered.map((user) => (
          <UsersTouchRow
            key={user.id}
            phone={phoneRows}
            user={user}
            meId={meId}
            query={query}
            selected={user.id === selectedId}
            showAdded={sort.value === 'added' || sort.value === '-added'}
            restored={restored.has(user.id)}
            onRestored={onRestored}
            onEdit={onEdit}
            onArchive={onArchive}
            onPick={onPick}
          />
        ))}
      </ul>
    )
  }

  return (
    <div
      data-testid="users-touch-list"
      data-device={device}
      data-rows={phoneRows ? 'phone' : undefined}
      className="group/users flex min-h-full flex-col pb-4 data-[device=mobile]:pb-[88px]"
    >
      {mobile ? (
        <div className="px-4 pt-1">
          <h1 ref={heading} tabIndex={-1} className="text-[28px] font-bold leading-9 outline-none">
            <Trans>Користувачі</Trans>
          </h1>
          <p
            data-testid="users-subtitle"
            className="h-5 text-sm text-muted-foreground tabular-nums"
          >
            {subtitle()}
          </p>
        </div>
      ) : (
        <h1 ref={heading} tabIndex={-1} className="sr-only">
          <Trans>Користувачі</Trans>
        </h1>
      )}
      {banners}
      <div className="sticky top-0 z-20 flex flex-col gap-2 bg-background pt-3">
        <div className="flex items-center gap-3 px-4">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            />
            <input
              ref={searchBox}
              type="search"
              data-testid="users-touch-search"
              enterKeyHint="search"
              maxLength={SEARCH_MAX_LENGTH}
              value={text}
              onChange={(e) => type(e.target.value)}
              placeholder={t`Ім’я, email, Telegram`}
              aria-label={t`Пошук користувачів`}
              className="h-11 w-full rounded-full border border-input-border bg-card pl-9 pr-11 text-base placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {text ? (
              <button
                type="button"
                aria-label={t`Очистити пошук`}
                onClick={() => {
                  searchBox.current!.focus()
                  type('')
                }}
                className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X aria-hidden className="h-4 w-4" />
              </button>
            ) : null}
          </div>
          {mobile ? null : (
            <Button
              onClick={onCreate}
              aria-label={t`Додати користувача`}
              className={cn('h-11 shrink-0', onPick && 'w-11 px-0')}
            >
              <Plus aria-hidden className="h-4 w-4" />
              {onPick ? null : <Trans>Додати користувача</Trans>}
            </Button>
          )}
        </div>
        <div
          data-testid="users-filter-row"
          className={cn(
            // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
            'flex items-center gap-2 px-4',
            // In the pane it wraps, so the last pill and the chosen role stay in sight.
            onPick ? 'flex-wrap' : 'overflow-x-auto [scrollbar-width:none]',
          )}
        >
          {roleLabel ? [roleChip, statusPills] : [statusPills, roleChip]}
        </div>
        {online || !users ? null : (
          <p
            data-testid="users-offline-line"
            className="mx-4 flex items-start gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-sm"
          >
            <WifiOff aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <Trans>Немає з’єднання. Показано збережені дані.</Trans>
          </p>
        )}
        <div className="flex h-11 items-center justify-between gap-3 pl-4 pr-2">
          <p
            data-testid="users-count"
            role="status"
            className="min-w-0 truncate text-sm text-muted-foreground tabular-nums"
          >
            {countLine}
          </p>
          {users ? (
            <OptionPicker<UsersSort>
              device={device}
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
                'data-dir': sortDir,
                className: cn(SORT_LAYOUT, 'h-11 active:bg-accent', FOCUS_RING),
              }}
            >
              <SortIcon aria-hidden className="h-4 w-4 text-muted-foreground" />
              {i18n._(sort.key)}
            </OptionPicker>
          ) : null}
        </div>
      </div>
      {body()}
      {mobile ? (
        <button
          type="button"
          aria-label={t`Додати користувача`}
          onClick={onCreate}
          className="fixed bottom-[calc(var(--modal-bottom)+16px)] right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-95"
        >
          <Plus aria-hidden className="h-6 w-6" />
        </button>
      ) : null}
    </div>
  )
}
