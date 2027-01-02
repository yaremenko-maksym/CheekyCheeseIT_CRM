import { msg } from '@lingui/core/macro'
import type { I18n } from '@lingui/core'
import type { SessionUser } from '@crm/shared'
import { useEffect } from 'react'
import { useActiveTeam } from '@/hooks/use-active-team'
import { usePendingItems } from '@/hooks/use-pending-items'
import { restoreWrites, useWrites } from '@/lib/user-writes'
import { moreItemsFor, navItemsFor, railItemsFor, tabItemsFor, type NavItem } from '@/lib/nav-model'

export interface ShellNav {
  nav: NavItem[]
  tabs: NavItem[]
  more: NavItem[]
  rail: NavItem[]
  /** The badge count of an item; 0 renders no badge. The pending count moves with its item. */
  badgeOf: (item: NavItem) => number
  /** «Користувачі» while a write of that screen, closed by now, is not settled. */
  alertOf: (item: NavItem) => boolean
}

/** The per-role nav sets every shell (sidebar, rail, tab bar, «Ще») renders. */
export function useShellNav(user: SessionUser): ShellNav {
  const { isTeamless } = useActiveTeam()
  // The /pending screen reads the same query, so react-query dedupes the request.
  const { mine } = usePendingItems()
  const unsettled = useWrites().some((write) => !write.open)
  useEffect(() => restoreWrites(user.id), [user.id])
  const ctx = { isTeamless }
  return {
    nav: navItemsFor(user.role, ctx),
    tabs: tabItemsFor(user.role, ctx),
    more: moreItemsFor(user.role, ctx),
    rail: railItemsFor(user.role, ctx),
    badgeOf: (item) => (item.id === 'pending' ? mine.length : 0),
    alertOf: (item) => unsettled && item.id === 'users',
  }
}

/** «99+» above 99, the exact number otherwise. */
export function formatBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}

// Module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const BADGE_NAME = msg`{label}, {n, plural, one {# нове} few {# нові} many {# нових} other {# нового}}`

/** The accessible name of a badged destination: «Ще, 3 нові» (the count is in the name). */
export function badgeName(i18n: I18n, label: string, n: number): string {
  return i18n._(BADGE_NAME.id, { label, n })
}

/** The accessible name of a destination: its label alone unless it has a count or needs attention. */
export function navItemName(i18n: I18n, label: string, badge: number, alert: boolean): string {
  const name = badge ? badgeName(i18n, label, badge) : label
  return alert ? i18n._(msg`${name}: є невирішені повідомлення`) : name
}
