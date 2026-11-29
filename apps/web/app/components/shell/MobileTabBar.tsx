import { useState, type ReactNode } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { MoreHorizontal } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import type { SessionUser } from '@crm/shared'
import { cn } from '@/lib/utils'
import { navItemForPath, type NavItem } from '@/lib/nav-model'
import { badgeName, formatBadge, useShellNav } from './use-shell-nav'
import { MoreSheet } from './MoreSheet'
import { SHELL_CONTENT_ID } from './shell-ids'

interface MobileTabBarProps {
  user: SessionUser
  /** Task 0.12 mounts quick-add here; Wave 1 mounts the upload pill. Empty in Task 0.9. */
  quickAdd?: ReactNode
  uploads?: ReactNode
  avatarEnabled?: boolean
}

const TAB_CELL =
  'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 pt-1.5 text-[10.5px] leading-[13px] font-medium text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

/**
 * Phone tab bar (< 640; shell-v2 §2): 4 destinations + «Ще», 50 px + the bottom safe area.
 * Navigation only: quick-add and the upload pill float above it.
 */
export function MobileTabBar({ user, quickAdd, uploads, avatarEnabled }: MobileTabBarProps) {
  const { t, i18n } = useLingui()
  const { tabs, more, badgeOf } = useShellNav(user)
  const [moreOpen, setMoreOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const current = navItemForPath(pathname)
  const moreActive = current !== undefined && more.includes(current)
  const moreBadge = more.reduce((sum, item) => sum + badgeOf(item), 0)

  // Re-tapping the active tab scrolls the content back to the top.
  const onTabClick = (item: NavItem) => {
    if (current?.id !== item.id) return
    document.getElementById(SHELL_CONTENT_ID)?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  return (
    <>
      {quickAdd || uploads ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(50px+var(--safe-bottom)+16px)] z-40 [&>*]:pointer-events-auto">
          {uploads}
          {quickAdd}
        </div>
      ) : null}
      <nav
        aria-label={t`Основна навігація`}
        data-testid="mobile-tab-bar"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 pb-[var(--safe-bottom)] backdrop-blur-[20px] [@media(prefers-reduced-transparency:reduce)]:bg-card"
      >
        <ul className="flex h-[49px] items-stretch">
          {tabs.map((item) => {
            const label = i18n._(item.label)
            const badge = badgeOf(item)
            return (
              <li key={item.id} className="flex min-w-0 flex-1">
                <Link
                  to={item.to}
                  {...(item.activeOptions ? { activeOptions: item.activeOptions } : {})}
                  onClick={() => onTabClick(item)}
                  aria-label={badge ? badgeName(i18n, label, badge) : undefined}
                  className={cn(
                    TAB_CELL,
                    'group data-[status=active]:font-[650] data-[status=active]:text-foreground',
                  )}
                >
                  <span className="relative">
                    <item.icon className="h-6 w-6 group-data-[status=active]:text-primary" />
                    {badge ? <TabBadge count={badge} /> : null}
                  </span>
                  <span className="max-w-full truncate px-1">{label}</span>
                </Link>
              </li>
            )
          })}
          <li className="flex min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              aria-current={moreActive ? 'page' : undefined}
              aria-label={moreBadge ? badgeName(i18n, t`Ще`, moreBadge) : t`Ще`}
              data-testid="tab-more"
              className={cn(TAB_CELL, 'cursor-pointer', moreActive && 'font-[650] text-foreground')}
            >
              <span className="relative">
                <MoreHorizontal className={cn('h-6 w-6', moreActive && 'text-primary')} />
                {moreBadge ? <TabBadge count={moreBadge} /> : null}
              </span>
              <span aria-hidden>{t`Ще`}</span>
            </button>
          </li>
        </ul>
      </nav>
      <MoreSheet
        open={moreOpen}
        onOpenChange={setMoreOpen}
        user={user}
        items={more}
        badgeOf={badgeOf}
        avatarEnabled={avatarEnabled}
      />
    </>
  )
}

function TabBadge({ count }: { count: number }) {
  return (
    <span
      aria-hidden
      className="absolute -top-1 -right-2.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold tabular-nums text-primary-foreground"
    >
      {formatBadge(count)}
    </span>
  )
}
