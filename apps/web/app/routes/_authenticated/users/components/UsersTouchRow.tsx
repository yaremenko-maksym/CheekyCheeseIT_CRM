import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { Archive, ArchiveRestore, Ban, Loader2, MoreHorizontal, Pencil } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { TECHNICAL_ROLE_LABELS, formatDate, type UserProfileDto } from '@crm/shared'
import { Badge, badgeVariants } from '@/components/ui/badge'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ROLE_LABEL_MESSAGES } from '@/components/ui/role-select'
import { EmailText, TelegramText } from '@/components/user-profile/RecordSection'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useRowFocus } from '@/hooks/use-restored-rows'
import { useGuardedUnarchive } from '@/hooks/use-user-profile'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { getUserRowActions } from '../row-actions'
import { searchMatchReason, usersRelativeDate } from '../users-search'
import { SwipeRow, type SwipeAction } from './SwipeRow'

export interface UsersTouchRowProps {
  /** The two-line row of a phone; otherwise the one of a tablet. */
  phone: boolean
  user: UserProfileDto
  meId: string
  query: string
  /** The list is sorted by the added date, so the row shows it. */
  showAdded: boolean
  /** The one row the list was asked to show (foundation: one selection cue). */
  selected: boolean
  /** Brought back on this screen: the row stays and says so. */
  restored: boolean
  onRestored: (user: UserProfileDto) => void
  onEdit: (user: UserProfileDto) => void
  onArchive: (user: UserProfileDto) => void
  /** In the list pane beside the detail: a press shows the user there, and «⋯» has the actions. */
  onPick?: ((user: UserProfileDto) => void) | undefined
}

/** «Архівувати» of a «⋯» menu; to oneself it says why not. */
export function ArchiveMenuItem({
  refused,
  onArchive,
}: {
  refused: boolean
  onArchive: () => void
}) {
  return (
    <DropdownMenuItem
      disabled={refused}
      onSelect={onArchive}
      // The reason keeps its full contrast: only the label is dimmed (DS-M-2).
      className="min-h-11 flex-col items-start justify-center data-[disabled]:opacity-100"
    >
      <span className={cn(refused && 'text-muted-foreground')}>
        <Trans>Архівувати</Trans>
      </span>
      {refused ? (
        <span className="text-xs text-muted-foreground">
          <Trans>Не можна архівувати себе</Trans>
        </span>
      ) : null}
    </DropdownMenuItem>
  )
}

const LONG_PRESS_MS = 500
/** A touch that travels further than this is a scroll, not a hold. */
const MOVE_TOLERANCE_PX = 10
/** Chips that fit the 196 px track of the tablet row; the rest fold into «+N». */
const TABLET_CHIPS = 2
// shortcut: a character budget stands in for measuring the 196 px track (two chips, «+N» and gaps); measure the rendered chips if labels in a wider script or font ever leave the track
const TABLET_CHIP_CHARS = 16

/** How many leading chips show whole: 0 when even the first is over the budget (it wraps then), two at most. */
function chipsThatFit(labels: readonly string[]): number {
  let used = 0
  let fit = 0
  for (const label of labels.slice(0, TABLET_CHIPS)) {
    used += label.length
    if (used > TABLET_CHIP_CHARS) break
    fit += 1
  }
  return fit
}

/** Amber initials on a dark amber disc (spec §2.2, `list-375`). */
export const AVATAR_TINT =
  // Stryker disable next-line StringLiteral: decorative tint of the initials, the same for every row and state; no test can see a colour in jsdom
  '[&>span]:bg-primary/15 [&>span]:text-sm [&>span]:font-semibold [&>span]:text-primary'

/** The keyboard focus ring of every control of the touch list. */
/** The tracks of a tablet row, loaded or loading. Under 768 px the contacts are its second line. */
export const TABLET_ROW =
  'grid min-h-[74px] grid-cols-[36px_minmax(0,1fr)_104px_44px] items-center gap-x-3 px-4 py-2 md:grid-cols-[36px_minmax(0,1fr)_196px_104px_44px]'
export const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const ICON_LAYOUT =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'relative z-10 flex shrink-0 items-center justify-center rounded-full text-muted-foreground'
const ICON_BUTTON = cn(ICON_LAYOUT, 'h-11 w-11 active:bg-accent', FOCUS_RING)
const SHEET_LAYOUT =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'flex flex-col justify-center rounded-lg px-2 text-left text-base'
const SHEET_ACTION = cn(SHEET_LAYOUT, 'min-h-12 active:bg-accent', FOCUS_RING)
const MORE_LAYOUT =
  // Stryker disable next-line StringLiteral: layout-only classes (no focus, size or state token); jsdom computes no layout, the per-width fidelity review checks them
  'relative z-10 -my-3 flex shrink-0 items-center justify-center rounded-md'

/** The first case-insensitive occurrence of the query, marked. */
export function Highlight({ text, query }: { text: string; query: string }) {
  // Stryker disable next-line MethodExpression: equivalent, the list passes the query already trimmed
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase())
  // Stryker disable next-line ConditionalExpression: the no-match branch is unreachable from the list, a reason line exists only when the query matches it; `at <= 0` is killed by the match-at-start test
  if (at < 0) return <>{text}</>
  // Stryker disable next-line MethodExpression: equivalent, the list passes the query already trimmed
  const end = at + query.trim().length
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-primary/25 text-foreground">{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  )
}

// Stryker disable next-line ObjectLiteral,StringLiteral: the look of the shared compact outline badge (border, size, type); no focus or state token, jsdom computes no layout
const MORE_BADGE = badgeVariants({ variant: 'outline', size: 'compact' })

/** «+N»: a focusable chip named with the folded items; its popover lists them (touch and keyboard). */
export function MoreChips({ folded, className }: { folded: readonly string[]; className: string }) {
  const { t } = useLingui()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t`Ще ${folded.length}: ${folded.join(', ')}`}
          className={cn(className, FOCUS_RING)}
        >
          {/* A span: a button cannot hold the shared Badge's div. */}
          <span className={MORE_BADGE}>+{folded.length}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={t`Ще ${folded.length}`}
        className="w-auto max-w-64 p-3 text-sm"
      >
        <ul className="flex flex-col gap-1">
          {folded.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/**
 * «Відновити з архіву {name}»: the label never changes while pending; the spinner, `aria-busy`
 * and a separate status line say it. The caller owns the mutation and its pending guard.
 */
export function RestoreIconButton({
  name,
  pending,
  onRestore,
  className,
  iconClassName,
  testId,
}: {
  name: string
  pending: boolean
  onRestore: () => void
  className: string
  iconClassName: string
  testId?: string
}) {
  const { t } = useLingui()
  return (
    <>
      <button
        type="button"
        data-testid={testId}
        aria-label={t`Відновити з архіву ${name}`}
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        onClick={onRestore}
        className={className}
      >
        {pending ? (
          // Stryker disable next-line StringLiteral: the spin is motion only; jsdom runs no animation, and the pending state is asserted through aria-busy and the status line
          <Loader2 aria-hidden className={cn(iconClassName, 'animate-spin')} />
        ) : (
          <ArchiveRestore aria-hidden className={iconClassName} />
        )}
      </button>
      {pending ? (
        <span role="status" className="sr-only">
          <Trans>Відновлення</Trans>
        </span>
      ) : null}
    </>
  )
}

/**
 * A held touch or a context-menu gesture opens the row actions. One pointer owns the gesture from
 * its `pointerdown` to its `pointerup`: another pointer cancels the hold and cannot end it, a move
 * beyond the tolerance cancels it, and it opens the actions at most once. Only the release click of
 * a gesture that opened them is swallowed; a keyboard activation passes and does not spend it, and
 * the next `pointerdown` forgets a release click that never came.
 */
function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // `id` is null while no touch is down.
  // Stryker disable next-line BooleanLiteral: equivalent, both flags are read only while a touch is down and the `pointerdown` that starts one rewrites them
  const press = useRef({ id: null as number | null, x: 0, y: 0, cancelled: false, opened: false })
  const swallow = useRef(false)
  const cancel = () => {
    clearTimeout(timer.current)
    press.current.cancelled = true
  }
  const open = () => {
    clearTimeout(timer.current)
    const owner = press.current
    if (owner.id !== null) {
      if (owner.cancelled || owner.opened) return
      owner.opened = true
      swallow.current = true
    }
    onLongPress()
  }
  const end = (e: PointerEvent) => {
    if (press.current.id !== e.pointerId) return
    clearTimeout(timer.current)
    press.current.id = null
  }
  // Stryker disable next-line ArrowFunction,ArrayDeclaration: unmount cleanup of a pending hold timer; a timer firing after unmount only sets state on an unmounted row, which nothing can observe
  useEffect(() => () => clearTimeout(timer.current), [])
  return {
    onPointerDown: (e: PointerEvent) => {
      // A second pointer while the first still holds: not a hold any more. A press that already
      // opened the actions is over, even when its release never reached the row.
      if (press.current.id !== null && !press.current.opened) return cancel()
      swallow.current = false
      if (e.pointerType === 'mouse') return
      press.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        cancelled: false,
        opened: false,
      }
      timer.current = setTimeout(open, LONG_PRESS_MS)
    },
    onPointerMove: (e: PointerEvent) => {
      const owner = press.current
      if (owner.id !== e.pointerId) return
      if (Math.hypot(e.clientX - owner.x, e.clientY - owner.y) > MOVE_TOLERANCE_PX) cancel()
    },
    onPointerUp: end,
    onPointerCancel: end,
    onPointerLeave: (e: PointerEvent) => {
      if (press.current.id === e.pointerId) cancel()
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault()
      open()
    },
    onClick: (e: MouseEvent) => {
      // `detail` is 0 for a click made from the keyboard.
      if (e.detail === 0 || !swallow.current) return
      swallow.current = false
      e.preventDefault()
    },
  }
}

const PHONE_ROW =
  'flex min-w-0 flex-1 select-none items-center gap-3 self-stretch py-3 pl-4 pr-2 [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-accent'

/** One user of the phone or tablet list (spec §2.1 phone row, §2.3 tablet row). */
export function UsersTouchRow({
  phone,
  user,
  meId,
  query,
  showAdded,
  selected,
  restored,
  onRestored,
  onEdit,
  onArchive,
  onPick,
}: UsersTouchRowProps) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const restore = useGuardedUnarchive(user.id, {
    name: user.displayName,
    role: user.role,
    onRestored: () => onRestored(user),
  })
  const row = useRowFocus<HTMLLIElement>(restored)
  const [sheetOpen, setSheetOpen] = useState(false)
  const longPress = useLongPress(() => setSheetOpen(true))

  const actions = getUserRowActions(user, meId, restored)
  // Stryker disable next-line ConditionalExpression,LogicalOperator: equivalent under getUserRowActions, where a live row has edit exactly when archive is not hidden
  const hasActions = actions.edit || actions.archive !== 'hidden' || actions.restore
  const archiveRefused = actions.archive === 'disabled'
  const roleLabel = i18n._(ROLE_LABEL_MESSAGES[user.role])
  const archived = user.archivedAt && !restored ? formatDate(user.archivedAt, locale) : null
  const reason = searchMatchReason(user, query)
  const reasonLabel = reason?.kind === 'tech' ? t`Технології` : 'Telegram'
  const added = usersRelativeDate(user.createdAt, locale, t`щойно`)
  const name = user.displayName

  /** The one restore entry of the row: the icon and the sheet action share its pending guard. */
  const restoreNow = () => {
    if (!restore.isPending) restore.mutate()
  }
  const restoreButton = (
    <RestoreIconButton
      name={name}
      pending={restore.isPending}
      onRestore={restoreNow}
      className={ICON_BUTTON}
      iconClassName="h-5 w-5 text-primary"
    />
  )

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={t`Дії: ${name}`} className={ICON_BUTTON}>
          <MoreHorizontal aria-hidden className="h-5 w-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild className="min-h-11">
          <Link to="/profile/$userId" params={{ userId: user.id }}>
            <Trans>Відкрити профіль</Trans>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11" onSelect={() => onEdit(user)}>
          <Trans>Редагувати</Trans>
        </DropdownMenuItem>
        <ArchiveMenuItem refused={archiveRefused} onArchive={() => onArchive(user)} />
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const rowProps = {
    ref: row,
    'data-list-row': true,
    'data-testid': `user-row-${user.id}`,
    'data-archived': archived ? 'true' : undefined,
    'data-self': actions.isSelf ? 'true' : undefined,
    'data-selected': selected ? 'true' : undefined,
  }
  const you = (
    <span
      data-testid="user-you-pill"
      className="ml-auto shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2 text-xs font-medium leading-5 text-primary"
    >
      <Trans>Ви</Trans>
    </span>
  )

  if (!phone) {
    // The legacy row's field choice: a SENIOR is described by technical roles, anyone else by the stack.
    const stack =
      user.role === 'SENIOR'
        ? user.technicalRoles.map((role) => i18n._(TECHNICAL_ROLE_LABELS[role]))
        : Array.isArray(user.techStack)
          ? (user.techStack as string[])
          : []
    const fit = chipsThatFit(stack)
    const wraps = fit === 0 && stack.length > 0
    const shown = stack.slice(0, Math.max(fit, 1))
    const folded = stack.slice(shown.length)
    // The handle and the whole chips are on the row; anything else that matched is named (M13).
    const hidden =
      reason?.kind === 'tech' &&
      !shown.some((chip) => chip.toLowerCase().includes(query.toLowerCase()))
    return (
      <li
        {...rowProps}
        // Under 768 px the contacts go under the name: beside it they left the name 68 px (DS-H-1).
        className={cn(
          TABLET_ROW,
          'group relative data-[selected=true]:bg-accent data-[selected=true]:shadow-[inset_2px_0_0_var(--primary)] [&+li]:before:absolute [&+li]:before:left-16 [&+li]:before:right-0 [&+li]:before:top-0 [&+li]:before:h-px [&+li]:before:bg-border/60',
        )}
      >
        <div data-testid="user-dim" className="group-data-[archived=true]:opacity-60">
          <UserAvatar
            avatarDocumentId={user.avatarDocumentId}
            avatarUrl={user.avatarUrl}
            displayName={name}
            // The name stands beside it.
            aria-hidden
            // Stryker disable next-line StringLiteral: layout-only classes (size); jsdom computes no layout, the per-width fidelity review checks them
            className={cn('h-9 w-9', AVATAR_TINT)}
          />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Link
              to="/profile/$userId"
              params={{ userId: user.id }}
              aria-current={selected || undefined}
              className="min-w-0 font-medium [overflow-wrap:anywhere] group-data-[archived=true]:text-muted-foreground after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            >
              {name}
            </Link>
            {actions.isSelf ? you : null}
          </div>
          <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {restored ? (
              <Trans>Відновлено</Trans>
            ) : archived ? (
              t`Архівовано ${archived}`
            ) : (
              <EmailText>{user.email}</EmailText>
            )}
          </div>
          {hidden ? (
            <div
              data-testid="user-match"
              className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
            >
              {reasonLabel}: <Highlight text={reason.text} query={query} />
            </div>
          ) : null}
        </div>
        <div
          data-testid="user-contacts"
          data-empty={!user.telegram && stack.length === 0 ? 'true' : undefined}
          className="col-start-2 row-start-2 min-w-0 max-md:data-[empty=true]:hidden md:col-start-3 md:row-start-1"
        >
          <div className="min-h-5 text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {user.telegram ? <TelegramText>{user.telegram}</TelegramText> : null}
          </div>
          <div
            data-testid="user-chips"
            className={cn(
              // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
              'flex items-center gap-1',
              // The 44 px of «+N» on a line of its own end with the row, not in the next one.
              wraps ? 'min-h-5 flex-wrap pb-1' : 'h-5',
            )}
          >
            {shown.map((tech) => (
              <Badge
                key={tech}
                data-testid="user-chip"
                variant="outline"
                size="compact"
                className={
                  wraps
                    ? 'h-auto max-w-full [overflow-wrap:anywhere]'
                    : 'shrink-0 whitespace-nowrap'
                }
              >
                {tech}
              </Badge>
            ))}
            {folded.length > 0 ? (
              <MoreChips
                folded={folded}
                className={cn(MORE_LAYOUT, 'min-h-11 min-w-11', wraps && 'justify-start')}
              />
            ) : null}
          </div>
        </div>
        <div className="col-start-3 row-start-1 flex min-w-0 flex-col items-end gap-1 md:col-start-4">
          <span className="h-5 max-w-full truncate text-xs text-muted-foreground tabular-nums">
            {added}
          </span>
          <span
            data-testid="user-role-pill"
            className="whitespace-nowrap rounded-full border border-border bg-muted/40 px-2 text-xs font-medium leading-5"
          >
            {roleLabel}
          </span>
        </div>
        <div
          data-testid="user-actions-slot"
          className={cn(
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            'col-start-4 row-start-1 flex h-11 w-11 items-center justify-center md:col-start-5',
            // The place of the button: a second press there does not open the profile.
            restored && 'relative z-10',
          )}
        >
          {actions.restore ? restoreButton : hasActions ? menu : null}
        </div>
      </li>
    )
  }

  const closeSheet = () => setSheetOpen(false)

  const swipeActions: SwipeAction[] = []
  if (actions.edit)
    swipeActions.push({
      // Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's t() macro must read this descriptor as a literal at compile time; an instrumented literal misses the en entry and the dry run fails before any mutant
      label: t({ context: 'user row action', message: 'Змінити' }),
      icon: Pencil,
      run: () => onEdit(user),
    })
  if (actions.archive !== 'hidden')
    swipeActions.push(
      archiveRefused
        ? { label: t`Не можна архівувати себе`, icon: Ban }
        : {
            label: t`Архівувати`,
            icon: Archive,
            tone: 'destructive',
            run: () => onArchive(user),
          },
    )
  if (actions.restore)
    swipeActions.push({
      label: t`Відновити`,
      icon: ArchiveRestore,
      run: restoreNow,
    })

  // The row has no name of its own: a spoken one must hold every word that is seen (WCAG 2.5.3).
  const summary = (
    <>
      <UserAvatar
        avatarDocumentId={user.avatarDocumentId}
        avatarUrl={user.avatarUrl}
        displayName={name}
        // The name stands beside it.
        aria-hidden
        data-testid="user-avatar"
        className={cn(
          // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
          'h-10 w-10 shrink-0',
          'group-data-[archived=true]:opacity-60',
          AVATAR_TINT,
        )}
      />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block font-medium [overflow-wrap:anywhere] group-data-[archived=true]:text-muted-foreground">
          {name}
        </span>
        {reason ? (
          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {reasonLabel}: <Highlight text={reason.text} query={query} />
          </span>
        ) : null}
        <span className="block text-sm text-muted-foreground">{roleLabel}</span>
        <span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {restored ? (
            <Trans>Відновлено</Trans>
          ) : archived ? (
            t`Архівовано ${archived}`
          ) : (
            <EmailText>{user.email}</EmailText>
          )}
        </span>
      </span>
      {actions.isSelf ? you : null}
    </>
  )

  return (
    <li
      {...rowProps}
      className="group relative flex [&+li]:before:absolute [&+li]:before:left-[68px] [&+li]:before:right-0 [&+li]:before:top-0 [&+li]:before:z-10 [&+li]:before:h-px [&+li]:before:bg-border/60"
    >
      <SwipeRow
        actions={onPick ? [] : swipeActions}
        className="flex min-h-[84px] items-center bg-card pr-2 group-data-[selected=true]:bg-accent group-data-[selected=true]:shadow-[inset_2px_0_0_var(--primary)]"
      >
        {onPick ? (
          <button
            type="button"
            aria-current={selected || undefined}
            onClick={() => onPick(user)}
            // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
            className={cn(PHONE_ROW, 'text-left')}
          >
            {summary}
          </button>
        ) : (
          <Link
            to="/profile/$userId"
            params={{ userId: user.id }}
            aria-current={selected || undefined}
            aria-haspopup={hasActions ? 'dialog' : undefined}
            {...(hasActions ? longPress : {})}
            className={PHONE_ROW}
          >
            {summary}
          </Link>
        )}
        {/* In the pane the date stands beside, in the detail. */}
        {showAdded && !onPick ? (
          <span
            data-testid={`user-added-${user.id}`}
            className="shrink-0 px-2 text-xs text-muted-foreground tabular-nums"
          >
            {added}
          </span>
        ) : null}
        {actions.restore ? (
          restoreButton
        ) : restored ? (
          // The place of the button: the text beside it keeps its width.
          <span className="size-11 shrink-0" />
        ) : onPick && hasActions ? (
          menu
        ) : null}
      </SwipeRow>
      {/* Opened only by a hold, which a row without actions and a row of the pane do not have. */}
      <BottomSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        title={
          <>
            <span className="block text-sm font-normal text-muted-foreground">
              <Trans>Дії з користувачем</Trans>
            </span>
            <span className="block [overflow-wrap:anywhere]">{name}</span>
          </>
        }
      >
        <div className="flex flex-col pb-2">
          <Link
            to="/profile/$userId"
            params={{ userId: user.id }}
            onClick={closeSheet}
            className={SHEET_ACTION}
          >
            <Trans>Відкрити профіль</Trans>
          </Link>
          {actions.edit ? (
            <button
              type="button"
              className={SHEET_ACTION}
              onClick={() => {
                closeSheet()
                onEdit(user)
              }}
            >
              <Trans>Редагувати</Trans>
            </button>
          ) : null}
          {actions.archive !== 'hidden' ? (
            <button
              type="button"
              className={SHEET_ACTION}
              aria-disabled={archiveRefused || undefined}
              onClick={() => {
                if (archiveRefused) return
                closeSheet()
                onArchive(user)
              }}
            >
              <span className={archiveRefused ? 'text-muted-foreground' : 'text-destructive'}>
                <Trans>Архівувати користувача</Trans>
              </span>
              {archiveRefused ? (
                <span className="text-sm text-muted-foreground">
                  <Trans>Не можна архівувати себе</Trans>
                </span>
              ) : null}
            </button>
          ) : null}
          {actions.restore ? (
            <button
              type="button"
              className={SHEET_ACTION}
              aria-disabled={restore.isPending || undefined}
              aria-busy={restore.isPending || undefined}
              onClick={() => {
                if (restore.isPending) return
                closeSheet()
                restoreNow()
              }}
            >
              <span className="flex items-center gap-2">
                <Trans>Відновити з архіву</Trans>
                {restore.isPending ? (
                  <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
                ) : null}
              </span>
            </button>
          ) : null}
        </div>
      </BottomSheet>
    </li>
  )
}
