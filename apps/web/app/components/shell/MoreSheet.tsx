import { Link } from '@tanstack/react-router'
import { ChevronRight, LogOut } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SessionUser } from '@crm/shared'
import { NAV_GROUPS, type NavItem } from '@/lib/nav-model'
import { useLogout } from '@/lib/use-logout'
import { ResponsiveSheet } from '@/components/ui/responsive-sheet'
import { useRoleLabel } from '@/components/ui/role-select'
import { UserAvatar } from '@/components/users/UserAvatar'
import { badgeName, formatBadge } from './use-shell-nav'

interface MoreSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  user: SessionUser
  /** `moreItemsFor(role, ctx)`: the profile first, then every destination the tabs do not hold. */
  items: readonly NavItem[]
  badgeOf: (item: NavItem) => number
  avatarEnabled?: boolean | undefined
}

const ROW =
  // Stryker disable next-line StringLiteral: base row layout, present in every state; no behaviour reads it.
  'flex min-h-14 items-center gap-3 px-4 text-[17px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-accent'

/** «Ще» (shell-v2 §2 «More sheet»): profile row, grouped destinations, sign-out. Phone only. */
export function MoreSheet({
  open,
  onOpenChange,
  user,
  items,
  badgeOf,
  avatarEnabled = true,
}: MoreSheetProps) {
  const { t, i18n } = useLingui()
  const roleLabel = useRoleLabel(user.role)
  const handleLogout = useLogout()
  const close = () => onOpenChange(false)
  const profile = items.find((item) => item.group === null)

  return (
    <ResponsiveSheet open={open} onOpenChange={onOpenChange} title={t`Ще`} detents={['full']}>
      <div data-testid="more-sheet" className="flex flex-col gap-5 pb-4">
        {profile ? (
          <Link
            to={profile.to}
            onClick={close}
            data-testid="more-profile-row"
            // OD-1: the chevron is what says «profile», so the accessible name carries it.
            aria-label={[user.displayName, roleLabel, i18n._(profile.label)].join(', ')}
            // Stryker disable next-line StringLiteral: profile row card styling only.
            className={`${ROW} min-h-16 rounded-2xl border border-border bg-card`}
          >
            <UserAvatar
              avatarDocumentId={avatarEnabled ? (user.avatarDocumentId ?? null) : null}
              avatarUrl={user.avatarUrl}
              displayName={user.displayName}
              className="h-11 w-11 shrink-0"
            />
            <span className="min-w-0 flex-1 leading-tight">
              <span data-line className="block truncate font-semibold">
                {user.displayName}
              </span>
              <span data-line className="block truncate text-sm text-muted-foreground">
                {roleLabel}
              </span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          </Link>
        ) : null}

        {NAV_GROUPS.map((group) => {
          const rows = items.filter((item) => item.group === group.id)
          if (rows.length === 0) return null
          const heading = i18n._(group.label)
          return (
            <section key={group.id} aria-label={heading}>
              <h2 className="px-1 pb-2 text-[13px] font-semibold uppercase tracking-wider text-muted-foreground">
                {heading}
              </h2>
              <ul className="overflow-hidden rounded-2xl border border-border bg-card">
                {rows.map((item) => {
                  const label = i18n._(item.label)
                  const badge = badgeOf(item)
                  return (
                    <li
                      key={item.id}
                      // OD-5: the divider is inset to the label (16 px padding + 24 px icon + 12 px gap).
                      // Stryker disable next-line StringLiteral: divider drawing only; the inset is asserted in the test.
                      className="relative [&+li]:before:absolute [&+li]:before:top-0 [&+li]:before:right-0 [&+li]:before:left-[52px] [&+li]:before:h-px [&+li]:before:bg-border/60"
                    >
                      <Link
                        to={item.to}
                        // Stryker disable next-line ObjectLiteral: the only item with activeOptions is «Дашборд» at `/`, which the router already matches exactly.
                        {...(item.activeOptions ? { activeOptions: item.activeOptions } : {})}
                        onClick={close}
                        aria-label={badge ? badgeName(i18n, label, badge) : undefined}
                        // Stryker disable next-line StringLiteral: active row weight only; the active state is aria-current, set by the router.
                        className={`${ROW} data-[status=active]:font-semibold`}
                      >
                        {/* OD-5: a bare 24 px icon, no filled tile (more-sheet-admin-375). */}
                        <item.icon className="h-6 w-6 shrink-0" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        {badge ? (
                          <span
                            aria-hidden
                            className="flex h-6 min-w-6 items-center justify-center rounded-full border border-primary/40 bg-primary/15 px-2 text-sm font-semibold tabular-nums text-primary"
                          >
                            {formatBadge(badge)}
                          </span>
                        ) : null}
                        <ChevronRight
                          className="h-5 w-5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}

        <button
          type="button"
          onClick={handleLogout}
          data-testid="header-user-menu-logout"
          // Stryker disable next-line StringLiteral: sign-out row styling only.
          className={`${ROW} w-full cursor-pointer rounded-2xl border border-border bg-card text-destructive`}
        >
          <LogOut className="h-6 w-6 shrink-0" aria-hidden />
          <Trans>Вийти з акаунта</Trans>
        </button>
      </div>
    </ResponsiveSheet>
  )
}
