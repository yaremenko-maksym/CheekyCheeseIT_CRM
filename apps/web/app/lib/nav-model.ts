import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import {
  BarChart3,
  BookOpen,
  Briefcase,
  Clock,
  DollarSign,
  FileText,
  Home,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  Settings,
  UserCircle,
  UserPlus,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import type { FileRouteTypes } from '@/routeTree.gen'
import { DASHBOARD_NAV_ROLES, navRolesFor, type Role } from '@/lib/route-access'

/**
 * The one navigation source for every shell (app shell v2, docs/design/screens/_foundation/
 * shell-v2.md §1): the desktop sidebar, the tablet rail, the phone tab bar and «Ще» all read it.
 * Roles come from route-access (`navRolesFor`), so the menu and the route guard cannot disagree.
 */

export type NavGroupId = 'overview' | 'money' | 'people' | 'work' | 'hiring' | 'system'

export interface NavGroup {
  id: NavGroupId
  label: MessageDescriptor
}

// Sidebar and «Ще» group order (shell-v2 §1 «Groups»). Empty groups are hidden by the renderers.
export const NAV_GROUPS: readonly NavGroup[] = [
  { id: 'overview', label: msg`Огляд` },
  { id: 'money', label: msg`Гроші` },
  { id: 'people', label: msg`Люди` },
  { id: 'work', label: msg`Робота` },
  { id: 'hiring', label: msg`Найм` },
  { id: 'system', label: msg`Система` },
]

export interface NavItem {
  id: string
  label: MessageDescriptor
  icon: LucideIcon
  to: FileRouteTypes['to']
  roles: readonly Role[]
  /** `null` only for the profile, which lives in the shell's account entry, not in a group. */
  group: NavGroupId | null
  /**
   * The tablet rail's short label (tablet-rail-768), set only where `label` does not fit the 72 px
   * rail cell on one line (OD-7: never «…», never a wrap). `label` stays the tooltip and the
   * accessible name. Mapping: «Чекають рішення» → «Рішення», «Черга зовнішніх вакансій» → «Черга».
   */
  railLabel?: MessageDescriptor
  activeOptions?: { exact: boolean }
  /** The lists inside the section; a record of one goes back to it, not to the root of the section. */
  lists?: readonly FileRouteTypes['to'][]
}

// Ordered by group, then by position inside the group as drawn (desktop-sidebar-1440).
export const NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'project',
    label: msg`Мій проєкт`,
    icon: Home,
    to: '/project',
    roles: navRolesFor('/project'),
    group: 'overview',
  },
  {
    // «Дашборд» is the role-dependent hub at `/`; exact, or it would match every route.
    id: 'dashboard',
    label: msg`Дашборд`,
    icon: LayoutDashboard,
    to: '/',
    roles: DASHBOARD_NAV_ROLES,
    group: 'overview',
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: the router in use already matches a `/` link exactly (checked in the rail and sidebar tests); kept as the explicit contract.
    activeOptions: { exact: true },
  },
  {
    id: 'pending',
    label: msg`Чекають рішення`,
    railLabel: msg`Рішення`,
    icon: Clock,
    to: '/pending',
    roles: navRolesFor('/pending'),
    group: 'overview',
  },
  {
    id: 'finance',
    label: msg`Фінанси`,
    icon: DollarSign,
    to: '/finance',
    roles: navRolesFor('/finance'),
    group: 'money',
  },
  {
    id: 'stats',
    label: msg`Статистика`,
    icon: BarChart3,
    to: '/stats',
    roles: navRolesFor('/stats'),
    group: 'money',
  },
  {
    id: 'users',
    label: msg`Користувачі`,
    icon: Users,
    to: '/users',
    roles: navRolesFor('/users'),
    group: 'people',
  },
  {
    id: 'team',
    label: msg`Команда`,
    icon: UsersRound,
    to: '/team',
    roles: navRolesFor('/team'),
    group: 'people',
  },
  {
    id: 'projects',
    label: msg`Проєкти`,
    icon: Briefcase,
    to: '/projects',
    roles: navRolesFor('/projects'),
    group: 'work',
  },
  {
    id: 'interviews',
    label: msg`Співбесіди`,
    icon: KanbanSquare,
    to: '/interviews',
    roles: navRolesFor('/interviews'),
    group: 'work',
  },
  {
    id: 'documents',
    label: msg`Документи`,
    icon: FileText,
    to: '/documents',
    roles: navRolesFor('/documents'),
    group: 'work',
  },
  {
    id: 'legend',
    label: msg`Легенда`,
    icon: BookOpen,
    to: '/legend',
    roles: navRolesFor('/legend'),
    group: 'work',
  },
  {
    // UserPlus, not Briefcase (taken by «Проєкти»): a hiring channel at a glance.
    id: 'vacancies',
    label: msg`Вакансії`,
    icon: UserPlus,
    to: '/vacancies',
    roles: navRolesFor('/vacancies'),
    group: 'hiring',
  },
  {
    id: 'job-queue',
    label: msg`Черга зовнішніх вакансій`,
    railLabel: msg`Черга`,
    icon: Inbox,
    to: '/job-queue',
    roles: navRolesFor('/job-queue'),
    group: 'hiring',
  },
  {
    id: 'admin',
    label: msg`Адмін`,
    icon: Settings,
    to: '/admin',
    roles: navRolesFor('/admin'),
    group: 'system',
    lists: ['/admin/contracts', '/admin/sources', '/admin/tos'],
  },
  {
    id: 'profile',
    label: msg`Профіль`,
    icon: UserCircle,
    to: '/profile',
    roles: navRolesFor('/profile'),
    group: null,
  },
]

export interface NavContext {
  /** From `useActiveTeam()`: a teamless SENIOR loses /projects and /interviews. */
  isTeamless: boolean
}

/**
 * NavItem ids per role in priority order (shell-v2 §1). The first 4 present in `navItemsFor`
 * become the phone tabs; the rest is the fallback when a context removes one (teamless SENIOR).
 * `Record<Role, …>`: a new role is a compile error here until its tab set is designed.
 */
export const TAB_BAR: Record<Role, readonly string[]> = {
  ADMIN: ['finance', 'users', 'stats', 'admin', 'dashboard'],
  SENIOR: ['dashboard', 'finance', 'team', 'projects', 'documents'],
  JUNIOR: ['project', 'finance', 'legend', 'documents', 'pending'],
  HR: ['dashboard', 'interviews', 'vacancies', 'team', 'finance'],
  DROP: ['dashboard', 'finance', 'documents', 'team', 'pending'],
  // MANAGER (#1530 + scope PR #1551): /profile, /onboarding, /pending, /team and /projects are open
  // and his home is /profile. His phone tab set is not designed yet: /team and /projects sit in «Ще».
  MANAGER: ['profile', 'pending'],
}

const TAB_COUNT = 4
const TEAM_ONLY_ROUTES: readonly string[] = ['/projects', '/interviews']

/** NAV_ITEMS the role may open in this context, in NAV_ITEMS order. */
export function navItemsFor(role: Role, ctx: NavContext): NavItem[] {
  return NAV_ITEMS.filter((item) => {
    if (!item.roles.includes(role)) return false
    return !(role === 'SENIOR' && ctx.isTeamless && TEAM_ONLY_ROUTES.includes(item.to))
  })
}

/** The phone tabs: the first 4 ids of `TAB_BAR[role]` the role may open here. */
export function tabItemsFor(role: Role, ctx: NavContext): NavItem[] {
  const nav = navItemsFor(role, ctx)
  return TAB_BAR[role]
    .map((id) => nav.find((item) => item.id === id))
    .filter((item): item is NavItem => item !== undefined)
    .slice(0, TAB_COUNT)
}

/** Everything «Ще» holds: `navItemsFor` minus the tabs, in NAV_ITEMS order (profile included). */
export function moreItemsFor(role: Role, ctx: NavContext): NavItem[] {
  const tabs = tabItemsFor(role, ctx)
  return navItemsFor(role, ctx).filter((item) => !tabs.includes(item))
}

/** The tablet rail order: the tab set first, then the rest in group order; the profile is the avatar. */
export function railItemsFor(role: Role, ctx: NavContext): NavItem[] {
  return [...tabItemsFor(role, ctx), ...moreItemsFor(role, ctx)].filter(
    (item) => item.group !== null,
  )
}

/** The nav item a pathname belongs to (longest `to` prefix), or undefined. */
export function navItemForPath(pathname: string): NavItem | undefined {
  let best: NavItem | undefined
  for (const item of NAV_ITEMS) {
    const hit =
      item.to === '/'
        ? pathname === '/'
        : pathname === item.to || pathname.startsWith(`${item.to}/`)
    // Stryker disable next-line ConditionalExpression,EqualityOperator: no two NAV_ITEMS hit the same path today, so the longest-prefix tie-break is unreachable; the hit branch itself is asserted.
    if (hit && (!best || item.to.length > best.to.length)) best = item
  }
  return best
}

/** The list a pushed screen goes back to without history, or undefined outside the nav. */
export function parentForPath(
  pathname: string,
  role: Role | undefined,
): FileRouteTypes['to'] | undefined {
  const item = navItemForPath(pathname)
  // Somebody's profile is no step under one's own: it belongs to the list of people the role has.
  const people =
    item?.id === 'profile'
      ? NAV_ITEMS.find(
          ({ id, roles }) => ['users', 'team'].includes(id) && roles.some((r) => r === role),
        )
      : undefined
  const list = item?.lists?.find((to) => pathname.startsWith(`${to}/`))
  return people?.to ?? list ?? item?.to
}
