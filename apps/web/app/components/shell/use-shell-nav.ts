import type { SessionUser } from '@crm/shared'
import { useActiveTeam } from '@/hooks/use-active-team'
import { usePendingItems } from '@/hooks/use-pending-items'
import { moreItemsFor, navItemsFor, railItemsFor, tabItemsFor, type NavItem } from '@/lib/nav-model'

export interface ShellNav {
  nav: NavItem[]
  tabs: NavItem[]
  more: NavItem[]
  rail: NavItem[]
  /** The badge count of an item; 0 renders no badge. The pending count moves with its item. */
  badgeOf: (item: NavItem) => number
}

/** The per-role nav sets every shell (sidebar, rail, tab bar, «Ще») renders. */
export function useShellNav(user: SessionUser): ShellNav {
  const { isTeamless } = useActiveTeam()
  // The /pending screen reads the same query, so react-query dedupes the request.
  const { mine } = usePendingItems()
  const ctx = { isTeamless }
  return {
    nav: navItemsFor(user.role, ctx),
    tabs: tabItemsFor(user.role, ctx),
    more: moreItemsFor(user.role, ctx),
    rail: railItemsFor(user.role, ctx),
    badgeOf: (item) => (item.id === 'pending' ? mine.length : 0),
  }
}

/** «99+» above 99, the exact number otherwise. */
export function formatBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}
