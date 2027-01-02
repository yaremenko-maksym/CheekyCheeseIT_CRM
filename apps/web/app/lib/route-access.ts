import type { SessionUser } from '@crm/shared'

/**
 * route-access: single source of truth for role-based visibility of CRM routes.
 *
 * Used both by the side navigation (NAV_ITEMS builds its `roles` from here) and by
 * the declarative route guard in CrmLayout (`isRouteAllowed`). There is one map,
 * not duplicated between the menu component and the guard (task §4).
 *
 * The role check here is defense-in-depth ON TOP OF backend RBAC: the frontend
 * guard redirects so that a JUNIOR cannot open other roles' pages by direct URL;
 * the backend must still return 403/404 on data calls (do NOT weaken it).
 */

export type Role = SessionUser['role']

// MANAGER (manager-role plan PR 2) is default-deny: he is listed only where ALL_ROLES is used, i.e.
// his self routes /profile, /onboarding and /pending. Each later grant adds him to its own entry:
// PR 3 opens /team and /projects (his teams and projects, scoped by the API) and /routing; PR 3b
// opens /interviews, /vacancies, /job-queue and /documents (API scope: #1580, #1579, #1581).
const ALL_ROLES: readonly Role[] = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER']

/**
 * Roles that see the dashboard nav item (it leads to the root `/`).
 *
 * This is NOT a route-access entry: `/` itself is fail-open (open to everyone, see
 * ROUTE_ACCESS), while the menu item is hidden from JUNIOR (they have their own
 * project hub). The set repeats the roles of the removed `/dashboard` route. Source
 * of truth for the NAV_ITEMS dashboard item.
 */
export const DASHBOARD_NAV_ROLES: readonly Role[] = ['ADMIN', 'SENIOR', 'HR', 'DROP']

/**
 * Per-page `useRoleGuard` lists (defense-in-depth under ROUTE_ACCESS). They must admit every role
 * the route map admits, or a role the map opened is bounced by the page (manager-role plan PR 3).
 * JUNIOR is listed on top of the map: the layout guard redirects him before the page renders.
 */
export const TEAM_PAGE_ROLES: readonly Role[] = [
  'ADMIN',
  'SENIOR',
  'JUNIOR',
  'HR',
  'DROP',
  'MANAGER',
]
export const PROJECTS_PAGE_ROLES: readonly Role[] = ['ADMIN', 'SENIOR', 'HR', 'JUNIOR', 'MANAGER']

/** Who creates and manages projects on /projects (design §5: a MANAGER creates his own). */
export function canManageProjects(role: Role | undefined): boolean {
  return role === 'ADMIN' || role === 'HR' || role === 'MANAGER'
}

/**
 * Map: CRM route prefix → roles that may open the section.
 *
 * Entry order does not matter: `resolveRouteAccess` takes the LONGEST matching prefix
 * (longest-prefix match), so a sub-route can narrow or override its parent when
 * needed. Sub-routes (`/projects/$id`, `/team/$id`) inherit the parent's access
 * through the prefix match and need no entry of their own.
 *
 * The roles stay in sync with the side navigation: NAV_ITEMS imports
 * `navRolesFor()` from here (see nav-sidebar.tsx).
 */
export const ROUTE_ACCESS: ReadonlyArray<{ prefix: string; roles: readonly Role[] }> = [
  // JUNIOR hub + legend: JUNIOR only.
  { prefix: '/project', roles: ['JUNIOR'] },
  { prefix: '/legend', roles: ['JUNIOR'] },

  // Deprecated DROP hub URL: the route only redirects to `/`, which sends each role to its home and
  // makes no API call. MANAGER (manager-role plan PR 3) is granted it per the RBAC audit.
  { prefix: '/routing', roles: ['DROP', 'MANAGER'] },

  // The dashboard is consolidated on the root `/` (index.tsx), which renders
  // role-dependent content (DROP → payment hub, HR → recruiting hub, ADMIN/SENIOR →
  // generic). `/` has NO entry in the map on purpose: the root is a fail-open service
  // path (like /login), open to ALL authenticated roles including DROP (AC5).
  // index.tsx redirects a JUNIOR on `/` → /project.
  // The visibility of the dashboard nav item is set by DASHBOARD_NAV_ROLES (its roles
  // != route access: the item is hidden from JUNIOR, but `/` itself is no 403 for them).
  // The separate `/dashboard` route no longer exists, so its entry is removed.

  // Users: ADMIN only.
  { prefix: '/users', roles: ['ADMIN'] },
  // Stats — ADMIN (whole company); MANAGER sees only the manager's own partner account (manager-role plan PR 9).
  { prefix: '/stats', roles: ['ADMIN', 'MANAGER'] },

  // Team: no JUNIOR (a DROP sees their own team).
  { prefix: '/team', roles: ['ADMIN', 'SENIOR', 'HR', 'DROP', 'MANAGER'] },

  // Projects (list + $projectId detail): no JUNIOR/DROP.
  { prefix: '/projects', roles: ['ADMIN', 'SENIOR', 'HR', 'MANAGER'] },

  // Interviews: no JUNIOR/DROP.
  { prefix: '/interviews', roles: ['ADMIN', 'SENIOR', 'HR', 'MANAGER'] },
  // The unmatched-recordings inbox is ADMIN only (its page guard and the recorder API).
  { prefix: '/interviews/unmatched', roles: ['ADMIN'] },

  // Finance: all roles. (The company account is now a card on this page for
  // ADMIN, with no separate route: Phase 8 v2.)
  { prefix: '/finance', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },

  // Documents: all roles including DROP (a DROP sees their own documents page, not a profile tab).
  { prefix: '/documents', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },

  // Vacancies (task-crm-vacancies-ui): the public hiring channel for new SENIORs,
  // managed by ADMIN/HR/MANAGER (the backend RolesGuard also gates /api/vacancies).
  { prefix: '/vacancies', roles: ['ADMIN', 'HR', 'MANAGER'] },

  // r5 Task 7.2 — external vacancy queue: HR works it, ADMIN supervises
  // (backend `/api/job-queue` RolesGuard gates the same two roles).
  { prefix: '/job-queue', roles: ['ADMIN', 'HR', 'MANAGER'] },

  // Profile (own + another $userId): all roles (the backend decides what RBAC shows).
  { prefix: '/profile', roles: ALL_ROLES },

  // /payments: removed — no route file exists under routes/_authenticated/payments/**
  // (dead entry; was used for payment initiation which was merged into /finance).
  // Keeping it would silently allow any future /payments/* route for all roles.

  // Admin templates (contracts / ToS): ADMIN only.
  { prefix: '/admin', roles: ['ADMIN'] },

  // Onboarding: open to every authenticated role (the status gate is separate).
  { prefix: '/onboarding', roles: ALL_ROLES },

  // Pending decisions (task-pending-screen, item 7c): open to all roles. Each has at
  // least a contract to sign (JUNIOR/HR), a project or a share (SENIOR/DROP), or the
  // section of decisions others owe (ADMIN).
  { prefix: '/pending', roles: ALL_ROLES },
]

/**
 * The home of a role: where to redirect when a role lands on a forbidden route.
 * JUNIOR → the project hub; ADMIN / SENIOR / HR / DROP → the root `/`, which renders
 * the role-dependent dashboard (routing consolidation). MANAGER → `/profile` (manager-role plan PR 2:
 * no dashboard of their own yet). `Record<Role, …>` so a new role fails typecheck until it is placed.
 */
const ROLE_HOME: Record<Role, string> = {
  ADMIN: '/',
  SENIOR: '/',
  HR: '/',
  DROP: '/',
  JUNIOR: '/project',
  MANAGER: '/profile',
}

/** A role outside the map (a stale session of a retired role) goes to its own profile, never `/`. */
export function resolveRoleHome(role: Role): string {
  return ROLE_HOME[role] ?? '/profile'
}

/**
 * Finds the roles that may open a path, by longest-prefix match.
 * Returns `null` when the map does not cover the path; `isRouteAllowed` then denies it
 * unless it is an open service path. Add new sections here.
 *
 * Exported for the coverage invariant (route-access.spec.ts): the test checks that
 * every route file under routes/_authenticated/** has an entry in ROUTE_ACCESS, so a
 * forgotten entry is a red test (LOW-7).
 */
export function resolveRouteAccess(pathname: string): readonly Role[] | null {
  let best: { prefix: string; roles: readonly Role[] } | null = null
  for (const entry of ROUTE_ACCESS) {
    const matches = pathname === entry.prefix || pathname.startsWith(`${entry.prefix}/`)
    if (matches && (best === null || entry.prefix.length > best.prefix.length)) {
      best = entry
    }
  }
  return best?.roles ?? null
}

/**
 * Service-level paths that live OUTSIDE the `/_authenticated/` layout and are
 * intentionally fail-open. The root `/` is the role-dispatch dashboard (all
 * authenticated roles land here; per-role content rendered in component) and is
 * not a ROUTE_ACCESS entry by design — see the comment block above.
 * `/login` and `/` are the only unauthenticated/service-level paths the guard
 * ever sees; everything else that lacks a ROUTE_ACCESS entry is a missing mapping
 * and should be treated as denied (fail-closed).
 */
const OPEN_SERVICE_PATHS = new Set(['/', '/login'])

/**
 * Whether the role may open the given CRM path.
 *
 * Security: fail-closed for unmapped paths.
 * - Explicitly exempted service paths (/ root index, /login) → `true` (fail-open).
 * - Path in the map → role membership check.
 * - Path NOT in the map and NOT a service path → `false` (fail-closed).
 *   Any new CRM section that forgets an entry in ROUTE_ACCESS is denied by
 *   default, not silently opened. Add the entry to ROUTE_ACCESS to fix.
 */
export function isRouteAllowed(pathname: string, role: Role): boolean {
  const allowed = resolveRouteAccess(pathname)
  if (allowed === null) return OPEN_SERVICE_PATHS.has(pathname)
  return allowed.includes(role)
}

/**
 * Roles for one nav route: the source for NAV_ITEMS.roles.
 * Throws when the route is not in the map (guards against drift: a new nav item
 * without a ROUTE_ACCESS entry fails a test instead of silently showing the item).
 */
export function navRolesFor(navTo: string): readonly Role[] {
  const entry = ROUTE_ACCESS.find((e) => e.prefix === navTo)
  if (!entry) {
    throw new Error(`route-access: no access entry for nav route "${navTo}"`)
  }
  return entry.roles
}
