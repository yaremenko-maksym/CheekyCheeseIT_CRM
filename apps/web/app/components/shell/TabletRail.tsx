import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { LogOut, MoreHorizontal, UserCircle } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SessionUser } from '@crm/shared'
import { cn } from '@/lib/utils'
import { NAV_GROUPS, navItemForPath, type NavItem } from '@/lib/nav-model'
import { useLogout } from '@/lib/use-logout'
import { BrandMark } from '@/components/brand-mark'
import { UserAvatar } from '@/components/users/UserAvatar'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AttentionDot } from './AttentionDot'
import { formatBadge, navItemName, useShellNav } from './use-shell-nav'
import { RAIL_CLASS } from './shell-ids'

interface TabletRailProps {
  user: SessionUser
  /** Task 0.12 mounts the rail «+» here. Empty in Task 0.9. */
  quickAdd?: ReactNode
  avatarEnabled?: boolean
}

// One rail row: icon over a one-line label (OD-7). The fit is a height budget of whole rows.
const ROW_PX = 58

const RAIL_ITEM =
  // Stryker disable next-line StringLiteral: base Tailwind layout and colour of every rail row, present in every state; no behaviour reads it.
  'group relative flex w-[72px] flex-col items-center justify-center gap-1 rounded-xl px-1 text-center text-[10.5px] leading-[12px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * Tablet navigation rail (640–1023; shell-v2 §3): 80 px, every destination that fits by height
 * (the tab set first), «Ще» only on overflow, the avatar (account menu) at the bottom.
 */
export function TabletRail({ user, quickAdd, avatarEnabled = true }: TabletRailProps) {
  const { t, i18n } = useLingui()
  const { rail, badgeOf, alertOf } = useShellNav(user)
  const handleLogout = useLogout()
  const listRef = useRef<HTMLUListElement>(null)
  const overflowRef = useRef<HTMLDivElement>(null)
  const [capacity, setCapacity] = useState<number | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const current = navItemForPath(pathname)

  useLayoutEffect(
    () => {
      const el = listRef.current
      // Stryker disable next-line ConditionalExpression: the ref is always attached when a layout effect runs; the guard only narrows the type.
      if (!el) return
      const measure = () => {
        const height = el.clientHeight
        // 0 = not laid out (tests, hidden): show everything rather than an empty rail.
        setCapacity(height > 0 ? Math.floor(height / ROW_PX) : null)
      }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(el)
      return () => observer.disconnect()
    },
    // Stryker disable next-line ArrayDeclaration: a constant dependency list also runs the effect once per mount.
    [],
  )

  const overflowing = capacity !== null && capacity < rail.length
  const visible = overflowing ? rail.slice(0, Math.max(capacity - 1, 0)) : rail
  // Stryker disable next-line ArrayDeclaration: without overflow nothing renders `hidden` (no «Ще», no dialog rows), so its content is unobservable.
  const hidden = overflowing ? rail.slice(visible.length) : []
  // Stryker disable next-line ConditionalExpression: `current !== undefined` only narrows the type; `includes(undefined)` is false for NavItem[] anyway.
  const moreActive = current !== undefined && hidden.includes(current)
  const moreBadge = hidden.reduce((sum, item) => sum + badgeOf(item), 0)
  const moreAlert = hidden.some(alertOf)
  const profile = { to: '/profile' as const }

  return (
    <aside data-testid="tablet-rail" className={RAIL_CLASS}>
      <BrandMark className="mb-3 h-8 w-8 shrink-0 text-primary" />
      {quickAdd ? <div className="mb-3 shrink-0">{quickAdd}</div> : null}
      <nav aria-label={t`Основна навігація`} className="flex min-h-0 w-full flex-1 flex-col">
        <ul ref={listRef} className="flex min-h-0 flex-1 flex-col items-center overflow-hidden">
          {visible.map((item) => (
            <li key={item.id}>
              <RailLink item={item} badge={badgeOf(item)} alert={alertOf(item)} />
            </li>
          ))}
          {overflowing ? (
            <li>
              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                aria-label={navItemName(i18n, t`Ще`, moreBadge, moreAlert)}
                data-testid="rail-more"
                className={cn(
                  RAIL_ITEM,
                  // Stryker disable next-line StringLiteral: pointer cursor only, no behaviour reads it.
                  'cursor-pointer',
                  moreOpen && 'ring-2 ring-inset ring-border',
                )}
                style={{ height: ROW_PX }}
              >
                <span
                  className={cn(
                    // Stryker disable next-line StringLiteral: the indicator's base layout classes, present in every state.
                    'relative flex h-8 w-14 items-center justify-center rounded-lg',
                    moreActive && 'bg-accent text-primary',
                  )}
                >
                  <MoreHorizontal className="h-6 w-6" />
                  {moreBadge ? <RailBadge count={moreBadge} /> : null}
                  {moreAlert && !moreBadge ? (
                    <AttentionDot className="absolute top-0 right-2.5" />
                  ) : null}
                </span>
                <span aria-hidden>{t`Ще`}</span>
              </button>
            </li>
          ) : null}
        </ul>
      </nav>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t`Меню профілю`}
            data-testid="header-user-menu-trigger"
            className="mt-2 inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <UserAvatar
              avatarDocumentId={avatarEnabled ? (user.avatarDocumentId ?? null) : null}
              avatarUrl={user.avatarUrl}
              displayName={user.displayName}
              className="h-11 w-11"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="end" className="w-56">
          <DropdownMenuLabel className="font-normal">
            <span className="block truncate font-medium">{user.displayName}</span>
            <span className="block break-all text-xs text-muted-foreground">{user.email}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link
              to={profile.to}
              data-testid="header-user-menu-profile"
              className="flex min-h-11 items-center gap-2"
            >
              <UserCircle className="h-4 w-4" />
              <Trans>Профіль</Trans>
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={handleLogout}
            data-testid="header-user-menu-logout"
            className="flex min-h-11 items-center gap-2"
          >
            <LogOut className="h-4 w-4" />
            <Trans>Вийти з акаунта</Trans>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent
          // Anchored beside the rail, bounded to the viewport 24 px above and below
          // (tablet-rail-more-768, R4-04), not centred.
          className="bottom-6 left-24 top-auto flex max-h-[calc(100dvh-48px)] w-[320px] translate-x-0 translate-y-0 flex-col gap-3 p-4 data-[state=closed]:animate-none data-[state=open]:animate-none"
          // R3-21: focus moves to the first row, not to «Закрити».
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            // Stryker disable next-line OptionalChaining: «Ще» exists only on overflow, so the open dialog always holds a row and the ref is attached; the chains only narrow the type.
            overflowRef.current?.querySelector('a')?.focus()
          }}
        >
          <DialogTitle>{t`Ще`}</DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>Розділи, що не вмістилися на панелі.</Trans>
          </DialogDescription>
          <div ref={overflowRef} className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
            {NAV_GROUPS.map((group) => {
              const rows = hidden.filter((item) => item.group === group.id)
              if (rows.length === 0) return null
              const heading = i18n._(group.label)
              return (
                <section key={group.id} aria-label={heading} className="pt-2 first:pt-0">
                  <h3 className="px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {heading}
                  </h3>
                  <ul>
                    {rows.map((item) => (
                      <li key={item.id}>
                        <OverflowRow
                          item={item}
                          badge={badgeOf(item)}
                          alert={alertOf(item)}
                          onNavigate={() => setMoreOpen(false)}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  )
}

function RailLink({ item, badge, alert }: { item: NavItem; badge: number; alert: boolean }) {
  const { i18n } = useLingui()
  const label = i18n._(item.label)
  const link = (
    <Link
      to={item.to}
      // Stryker disable next-line ObjectLiteral: the only item with activeOptions is «Дашборд» at `/`, which the router already matches exactly.
      {...(item.activeOptions ? { activeOptions: item.activeOptions } : {})}
      // The full name, also when the rail shows the short label (OD-7).
      aria-label={navItemName(i18n, label, badge, alert)}
      // Stryker disable next-line StringLiteral: active text colour only; the active state itself is aria-current, which the tests assert.
      className={cn(RAIL_ITEM, 'data-[status=active]:text-foreground')}
      style={{ height: ROW_PX }}
    >
      <span className="relative flex h-8 w-14 items-center justify-center rounded-lg group-data-[status=active]:bg-accent">
        <item.icon className="h-6 w-6 group-data-[status=active]:text-primary" />
        {badge ? <RailBadge count={badge} /> : null}
        {alert ? <AttentionDot className="absolute top-0 right-2.5" /> : null}
      </span>
      <span className="w-full whitespace-nowrap">
        {item.railLabel ? i18n._(item.railLabel) : label}
      </span>
    </Link>
  )
  if (!item.railLabel) return link
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}

function OverflowRow({
  item,
  badge,
  alert,
  onNavigate,
}: {
  item: NavItem
  badge: number
  alert: boolean
  onNavigate: () => void
}) {
  const { i18n } = useLingui()
  return (
    <Link
      to={item.to}
      // Stryker disable next-line ObjectLiteral: the only item with activeOptions is «Дашборд» at `/`, which the router already matches exactly.
      {...(item.activeOptions ? { activeOptions: item.activeOptions } : {})}
      onClick={onNavigate}
      aria-label={alert ? navItemName(i18n, i18n._(item.label), badge, alert) : undefined}
      className="relative flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:bg-accent before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-primary before:opacity-0 data-[status=active]:before:opacity-100"
    >
      <item.icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
      {/* OD-7: a menu item wraps, never «…». */}
      <span className="min-w-0 flex-1 py-2">{i18n._(item.label)}</span>
      {alert ? <AttentionDot /> : null}
      {badge ? (
        <span className="rounded-full bg-primary px-1.5 text-xs font-bold tabular-nums text-primary-foreground">
          {formatBadge(badge)}
        </span>
      ) : null}
    </Link>
  )
}

function RailBadge({ count }: { count: number }) {
  return (
    <span
      aria-hidden
      className="absolute -top-1 right-1 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold tabular-nums text-primary-foreground"
    >
      {formatBadge(count)}
    </span>
  )
}
