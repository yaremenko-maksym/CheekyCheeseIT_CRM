import { Link } from '@tanstack/react-router'
import { ChevronsUpDown, LogOut, PanelLeftClose, PanelLeftOpen, UserCircle } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SessionUser } from '@crm/shared'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { NAV_GROUPS, type NavItem } from '@/lib/nav-model'
import { useLogout } from '@/lib/use-logout'
import { BrandMark } from '@/components/brand-mark'
import { UserAvatar } from '@/components/users/UserAvatar'
import { useRoleLabel } from '@/components/ui/role-select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAnyDialogOpen } from '@/hooks/use-any-dialog-open'
import { AttentionDot } from '@/components/shell/AttentionDot'
import { formatBadge, navItemName, useShellNav } from '@/components/shell/use-shell-nav'
import { sidebarClass } from '@/components/shell/shell-ids'

interface NavSidebarProps {
  user: SessionUser
  collapsed: boolean
  onToggle: () => void
  /** Task 0.10 mounts the «Пошук або команда» button here. */
  palette?: ReactNode
  /** Suppress the avatar thumbnail query while onboarding is incomplete (403 otherwise). */
  avatarEnabled?: boolean
}

/**
 * Desktop sidebar (≥ 1024; shell-v2 §4): 248 px, grouped, collapsible to a 64 px icon rail.
 * Below 1024 the rail and the tab bar take over; this component is never mounted there.
 */
export function NavSidebar({
  user,
  collapsed,
  onToggle,
  palette,
  avatarEnabled = true,
}: NavSidebarProps) {
  const { t, i18n } = useLingui()
  const { nav, badgeOf, alertOf } = useShellNav(user)
  // backlog #137: chrome tooltips never open while a modal is up (they would steal its Escape).
  const dialogOpen = useAnyDialogOpen()
  const handleLogout = useLogout()
  const roleLabel = useRoleLabel(user.role)
  const profile = nav.find((item) => item.group === null)
  const toggleLabel = collapsed ? t`Розгорнути` : t`Згорнути`

  return (
    <aside data-testid="desktop-sidebar" className={sidebarClass(collapsed)}>
      <div
        className={cn(
          // Stryker disable next-line StringLiteral: base header layout classes, present in every state; no behaviour reads them.
          'flex shrink-0 items-center gap-2 px-3 pt-4 pb-3',
          // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: collapsed header stacking is layout only; collapse itself is asserted via the wordmark and the toggle name.
          collapsed && 'flex-col px-2',
        )}
      >
        <BrandMark className="h-8 w-8 shrink-0 text-primary" />
        {!collapsed && (
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-sm font-semibold">Cheeky Cheese</p>
            <p className="text-xs text-muted-foreground">CRM</p>
          </div>
        )}
        <ChromeTooltip label={toggleLabel} disabled={dialogOpen}>
          <button
            type="button"
            onClick={onToggle}
            aria-label={toggleLabel}
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11"
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </ChromeTooltip>
      </div>

      {palette ? <div className="shrink-0 px-2 pb-2">{palette}</div> : null}

      {/* The role testids span the nav and the profile footer: together they are the role's nav set. */}
      <div
        data-testid={
          user.role === 'JUNIOR' ? 'junior-nav' : user.role === 'DROP' ? 'drop-nav' : undefined
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        <nav
          aria-label={t`Основна навігація`}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3"
        >
          {NAV_GROUPS.map((group) => {
            const items = nav.filter((item) => item.group === group.id)
            if (items.length === 0) return null
            const heading = i18n._(group.label)
            return (
              <section key={group.id} aria-label={heading} className="mt-3 first:mt-0">
                <h2
                  className={cn(
                    // Stryker disable next-line StringLiteral: heading typography only, present in every state.
                    'px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground',
                    collapsed && 'sr-only',
                  )}
                >
                  {heading}
                </h2>
                <ul className="flex flex-col gap-0.5">
                  {items.map((item) => (
                    <li key={item.id}>
                      <SidebarLink
                        item={item}
                        badge={badgeOf(item)}
                        alert={alertOf(item)}
                        collapsed={collapsed}
                        dialogOpen={dialogOpen}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </nav>

        <div
          className={cn(
            // Stryker disable next-line StringLiteral: footer layout classes, present in every state.
            'flex shrink-0 items-center gap-1 border-t border-border p-2 pb-3',
            // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: collapsed footer stacking is layout only; the collapsed profile link is asserted by its name.
            collapsed && 'flex-col',
          )}
        >
          {profile ? (
            <Link
              to={profile.to}
              aria-label={collapsed ? `${user.displayName}, ${roleLabel}` : undefined}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:bg-accent"
            >
              <UserAvatar
                avatarDocumentId={avatarEnabled ? (user.avatarDocumentId ?? null) : null}
                avatarUrl={user.avatarUrl}
                displayName={user.displayName}
                className="h-8 w-8 shrink-0"
              />
              {!collapsed && (
                <span className="min-w-0 leading-tight">
                  <span className="block truncate text-sm font-medium">{user.displayName}</span>
                  <span className="block truncate text-xs text-muted-foreground">{roleLabel}</span>
                </span>
              )}
            </Link>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t`Меню профілю`}
                data-testid="header-user-menu-trigger"
                className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11"
              >
                <ChevronsUpDown className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="end" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <span className="block truncate font-medium">{user.displayName}</span>
                <span className="block break-all text-xs text-muted-foreground">{user.email}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {profile ? (
                <DropdownMenuItem asChild>
                  <Link
                    to={profile.to}
                    data-testid="header-user-menu-profile"
                    className="flex items-center gap-2"
                  >
                    <UserCircle className="h-4 w-4" />
                    <Trans>Профіль</Trans>
                  </Link>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onSelect={handleLogout}
                data-testid="header-user-menu-logout"
                className="flex items-center gap-2"
              >
                <LogOut className="h-4 w-4" />
                <Trans>Вийти з акаунта</Trans>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </aside>
  )
}

function ChromeTooltip({
  label,
  disabled,
  children,
}: {
  label: string
  disabled: boolean
  children: React.ReactElement
}) {
  if (disabled) return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}

function SidebarLink({
  item,
  badge,
  alert,
  collapsed,
  dialogOpen,
}: {
  item: NavItem
  badge: number
  alert: boolean
  collapsed: boolean
  dialogOpen: boolean
}) {
  const { i18n } = useLingui()
  const label = i18n._(item.label)
  const link = (
    <Link
      to={item.to}
      {...(item.activeOptions ? { activeOptions: item.activeOptions } : {})}
      aria-label={
        alert ? navItemName(i18n, label, 0, true) : badge ? `${label}, ${badge}` : undefined
      }
      className={cn(
        // Stryker disable next-line StringLiteral: link styling only (the active state itself is aria-current, set by the router); no behaviour reads it.
        'group relative flex h-9 items-center gap-2.5 rounded-md text-sm font-medium text-muted-foreground pointer-coarse:h-11',
        // Stryker disable next-line StringLiteral: link styling only (the active state itself is aria-current, set by the router); no behaviour reads it.
        'transition-colors duration-150 hover:bg-accent/60 hover:text-foreground',
        // Stryker disable next-line StringLiteral: link styling only (the active state itself is aria-current, set by the router); no behaviour reads it.
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        // Stryker disable next-line StringLiteral: link styling only (the active state itself is aria-current, set by the router); no behaviour reads it.
        'data-[status=active]:bg-accent data-[status=active]:font-semibold data-[status=active]:text-foreground',
        // Stryker disable next-line StringLiteral: link styling only (the active state itself is aria-current, set by the router); no behaviour reads it.
        'before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary before:opacity-0 data-[status=active]:before:opacity-100',
        // Stryker disable next-line StringLiteral: collapsed vs expanded link padding is layout only; collapse is asserted via the visible label.
        collapsed ? 'mx-auto w-11 justify-center' : 'px-2.5',
      )}
    >
      <item.icon className="h-4 w-4 shrink-0 group-data-[status=active]:text-primary" />
      {!collapsed && <span className="truncate">{label}</span>}
      {alert ? (
        <AttentionDot
          // Stryker disable next-line StringLiteral,ConditionalExpression: layout only; happy-dom computes no layout
          className={collapsed ? 'absolute top-1 right-2' : 'ml-auto'}
        />
      ) : null}
      {badge ? (
        <span
          aria-hidden
          data-testid="nav-pending-badge"
          className={cn(
            'flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold tabular-nums text-primary-foreground',
            collapsed ? 'absolute -top-0.5 -right-0.5' : 'ml-auto',
          )}
        >
          {formatBadge(badge)}
        </span>
      ) : null}
    </Link>
  )
  if (!collapsed || dialogOpen) return link
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}
