import { describe, expect, it } from 'vitest'
import type { Role } from './route-access'
import {
  canManageProjects,
  DASHBOARD_NAV_ROLES,
  PROJECTS_PAGE_ROLES,
  isRouteAllowed,
  navRolesFor,
  resolveRoleHome,
  resolveRouteAccess,
  ROUTE_ACCESS,
  TEAM_PAGE_ROLES,
} from './route-access'

const ALL: Role[] = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER']

describe('route-access · resolveRoleHome', () => {
  it('JUNIOR → /project', () => {
    expect(resolveRoleHome('JUNIOR')).toBe('/project')
  })
  // Dashboard consolidation: home для всех ролей (вкл. DROP/HR) — корень
  // /, который рендерит роль-зависимый дашборд. Отдельного /dashboard больше нет.
  it('DROP → /', () => {
    expect(resolveRoleHome('DROP')).toBe('/')
  })
  it('ADMIN/SENIOR/HR → /', () => {
    for (const r of ['ADMIN', 'SENIOR', 'HR'] as Role[]) {
      expect(resolveRoleHome(r)).toBe('/')
    }
  })
  // Exhaustive (manager-role plan PR 2): `Record<Role, …>` fails typecheck on a new role.
  it('every role has its home; MANAGER → /profile', () => {
    const expected: Record<Role, string> = {
      ADMIN: '/',
      SENIOR: '/',
      JUNIOR: '/project',
      HR: '/',
      DROP: '/',
      MANAGER: '/profile',
    }
    for (const [role, home] of Object.entries(expected)) {
      expect(resolveRoleHome(role as Role)).toBe(home)
    }
  })
  it('a role outside the map (stale retired session) → /profile, never /', () => {
    expect(resolveRoleHome('ACCOUNTANT' as Role)).toBe('/profile')
  })
})

describe('route-access · MANAGER (manager-role plan PR 2 default-deny + PR 3 grants)', () => {
  it('MANAGER reaches his self routes, the PR 3 routes and the PR 3b modules only', () => {
    const allowed = ROUTE_ACCESS.filter((e) => e.roles.includes('MANAGER')).map((e) => e.prefix)
    expect([...allowed].sort()).toEqual(
      [
        '/documents',
        '/finance',
        '/interviews',
        '/job-queue',
        '/onboarding',
        '/pending',
        '/profile',
        '/projects',
        '/routing',
        '/stats',
        '/team',
        '/vacancies',
      ].sort(),
    )
    expect(isRouteAllowed('/team/t-1', 'MANAGER')).toBe(true)
    expect(isRouteAllowed('/projects/p-1', 'MANAGER')).toBe(true)
    // /routing is the deprecated redirect route (to /, then the role home): PR 3 grant.
    expect(isRouteAllowed('/routing', 'MANAGER')).toBe(true)
    // PR 3b: the modules whose API the 3b parts granted (#1580, #1579, #1581).
    for (const path of [
      '/interviews',
      '/vacancies',
      '/vacancies/v-1',
      '/job-queue',
      '/documents',
      // Manager-role plan PR 7a (item 9): his scoped money list.
      '/finance',
      // Manager-role plan PR 9: the manager's own partner account.
      '/stats',
    ]) {
      expect(isRouteAllowed(path, 'MANAGER'), path).toBe(true)
    }
    for (const path of [
      '/users',
      '/project',
      '/admin',
      '/admin/contracts',
      '/admin/job-sourcing',
      '/legend',
      '/interviews/unmatched',
    ]) {
      expect(isRouteAllowed(path, 'MANAGER'), path).toBe(false)
    }
  })

  it('the nav entries of the PR 3b modules list MANAGER', () => {
    for (const prefix of ['/interviews', '/vacancies', '/job-queue', '/documents']) {
      expect(navRolesFor(prefix), prefix).toContain('MANAGER')
    }
  })
})

describe('route-access · isRouteAllowed (JUNIOR lockdown — task §4)', () => {
  // The core security guarantee: JUNIOR by direct URL must be denied these.
  const juniorForbidden = [
    '/projects',
    '/projects/abc-123',
    '/team',
    '/team/team-1',
    '/users',
    '/interviews',
    '/stats',
    '/admin/contracts',
    '/admin/company',
  ]
  for (const path of juniorForbidden) {
    it(`JUNIOR denied: ${path}`, () => {
      expect(isRouteAllowed(path, 'JUNIOR')).toBe(false)
    })
  }

  const juniorAllowed = [
    '/project',
    '/legend',
    '/finance',
    '/documents',
    '/profile',
    '/profile/some-user-id',
  ]
  for (const path of juniorAllowed) {
    it(`JUNIOR allowed: ${path}`, () => {
      expect(isRouteAllowed(path, 'JUNIOR')).toBe(true)
    })
  }
})

describe('route-access · isRouteAllowed (other roles not broken)', () => {
  it('the company details page is ADMIN only', () => {
    for (const role of ['SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] as const) {
      expect(isRouteAllowed('/admin/company', role), role).toBe(false)
    }
    expect(isRouteAllowed('/admin/company', 'ADMIN')).toBe(true)
  })

  it('ADMIN allowed everywhere in map', () => {
    for (const path of [
      '/projects',
      '/team',
      '/users',
      '/finance',
      '/interviews',
      '/stats',
      '/admin/tos/new',
      '/admin/company',
      '/', // consolidated dashboard root
    ]) {
      expect(isRouteAllowed(path, 'ADMIN')).toBe(true)
    }
  })

  it('SENIOR denied /project (junior hub) and /users/stats', () => {
    expect(isRouteAllowed('/project', 'SENIOR')).toBe(false)
    expect(isRouteAllowed('/users', 'SENIOR')).toBe(false)
    expect(isRouteAllowed('/stats', 'SENIOR')).toBe(false)
  })
  it('SENIOR allowed projects/team/interviews/finance/documents', () => {
    for (const path of ['/projects', '/team', '/interviews', '/finance', '/documents']) {
      expect(isRouteAllowed(path, 'SENIOR')).toBe(true)
    }
  })

  it('DROP allowed root/routing/team/finance/profile/documents, denied projects/interviews', () => {
    // Dashboard consolidation: DROP home — корень / (fail-open, доступен всем).
    // /routing — deprecated редирект-роут (→ /), остаётся DROP-only.
    // /documents — DROP имеет отдельную страницу документов (page-not-tab model).
    expect(isRouteAllowed('/', 'DROP')).toBe(true)
    expect(isRouteAllowed('/routing', 'DROP')).toBe(true)
    expect(isRouteAllowed('/team', 'DROP')).toBe(true)
    expect(isRouteAllowed('/finance', 'DROP')).toBe(true)
    expect(isRouteAllowed('/profile', 'DROP')).toBe(true)
    expect(isRouteAllowed('/documents', 'DROP')).toBe(true)
    expect(isRouteAllowed('/projects', 'DROP')).toBe(false)
    expect(isRouteAllowed('/interviews', 'DROP')).toBe(false)
    // /routing is DROP + MANAGER only: other roles denied.
    expect(isRouteAllowed('/routing', 'SENIOR')).toBe(false)
    expect(isRouteAllowed('/routing', 'ADMIN')).toBe(false)
    expect(isRouteAllowed('/routing', 'JUNIOR')).toBe(false)
  })

  it('HR allowed root/team/projects/interviews/finance/documents, denied users/stats/junior-hub', () => {
    for (const path of [
      '/', // consolidated dashboard root
      '/team',
      '/projects',
      '/interviews',
      '/finance',
      '/documents',
    ]) {
      expect(isRouteAllowed(path, 'HR')).toBe(true)
    }
    expect(isRouteAllowed('/users', 'HR')).toBe(false)
    expect(isRouteAllowed('/stats', 'HR')).toBe(false)
    expect(isRouteAllowed('/project', 'HR')).toBe(false)
  })
})

// Full ROUTE_ACCESS table, written out by hand. Retiring the accountant role (PR 1c) dropped it from
// /stats, /team, /projects, /finance, /documents, /profile, /onboarding, /pending and granted no role anything new.
// MANAGER (PR 2, default-deny) is in /profile, /onboarding and /pending; PR 3 adds /team, /projects
// and /routing.
const EXPECTED_TABLE: ReadonlyArray<{ prefix: string; roles: Role[] }> = [
  { prefix: '/project', roles: ['JUNIOR'] },
  { prefix: '/legend', roles: ['JUNIOR'] },
  { prefix: '/routing', roles: ['DROP', 'MANAGER'] },
  { prefix: '/users', roles: ['ADMIN'] },
  { prefix: '/stats', roles: ['ADMIN', 'MANAGER'] },
  { prefix: '/team', roles: ['ADMIN', 'SENIOR', 'HR', 'DROP', 'MANAGER'] },
  { prefix: '/projects', roles: ['ADMIN', 'SENIOR', 'HR', 'MANAGER'] },
  { prefix: '/interviews', roles: ['ADMIN', 'SENIOR', 'HR', 'MANAGER'] },
  { prefix: '/interviews/unmatched', roles: ['ADMIN'] },
  { prefix: '/finance', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },
  { prefix: '/documents', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },
  { prefix: '/vacancies', roles: ['ADMIN', 'HR', 'MANAGER'] },
  { prefix: '/job-queue', roles: ['ADMIN', 'HR', 'MANAGER'] },
  { prefix: '/profile', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },
  { prefix: '/admin', roles: ['ADMIN'] },
  { prefix: '/onboarding', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },
  { prefix: '/pending', roles: ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] },
]

describe('route-access · full table (role set per prefix)', () => {
  for (const { prefix, roles } of EXPECTED_TABLE) {
    it(`${prefix} → ${roles.join(', ')}`, () => {
      expect(resolveRouteAccess(prefix)).toEqual(roles)
      // a sub-path inherits the prefix's role set
      expect(resolveRouteAccess(`${prefix}/x`)).toEqual(roles)
    })
  }

  it('the whole ROUTE_ACCESS table equals the hand-written one (no extra prefix, no extra role)', () => {
    expect(ROUTE_ACCESS).toEqual(EXPECTED_TABLE)
  })

  it('no prefix outside the table exists (navRolesFor throws for an unknown prefix)', () => {
    expect(() => navRolesFor('/accountant')).toThrow()
  })
})

describe('route-access · uncovered paths — fail-open for service, fail-closed for CRM', () => {
  it('service paths / and /login remain fail-open for all roles', () => {
    for (const r of ALL) {
      // /login — pre-auth page outside _authenticated layout.
      expect(isRouteAllowed('/login', r)).toBe(true)
      // / root — role-dispatch dashboard; intentionally not in ROUTE_ACCESS
      // (accessible to all authenticated roles; per-role content in component).
      expect(isRouteAllowed('/', r)).toBe(true)
    }
  })

  it('unknown CRM path not in ROUTE_ACCESS is fail-CLOSED (security hardening)', () => {
    // Security fix (audit): previously any unmapped path returned `true` (fail-open).
    // Now: only explicit service paths (/ and /login) are exempted.
    // A forgotten ROUTE_ACCESS entry → denied at runtime, not silently opened.
    for (const r of ALL) {
      expect(isRouteAllowed('/unknown-crm-section', r)).toBe(false)
      expect(isRouteAllowed('/some/nested/path', r)).toBe(false)
    }
  })

  // Dashboard consolidation (AC5): корень / — единственная home-страница CRM и
  // рендерит роль-зависимый дашборд. Он ДОЛЖЕН быть доступен ВСЕМ аутентифицированным
  // ролям (вкл. DROP), иначе роль ловит 403/пустую страницу на собственном home.
  it('AC5: / root is allowed for ALL authenticated roles incl DROP', () => {
    for (const r of ALL) {
      expect(isRouteAllowed('/', r)).toBe(true)
      expect(isRouteAllowed('/', r)).toBe(true)
    }
    expect(isRouteAllowed('/', 'DROP')).toBe(true)
  })

  it('longest-prefix: /projects does NOT match /project (junior hub)', () => {
    // /project (JUNIOR) and /projects (no JUNIOR) must not collide.
    expect(isRouteAllowed('/projects', 'JUNIOR')).toBe(false)
    expect(isRouteAllowed('/project', 'JUNIOR')).toBe(true)
    // SENIOR opposite
    expect(isRouteAllowed('/projects', 'SENIOR')).toBe(true)
    expect(isRouteAllowed('/project', 'SENIOR')).toBe(false)
  })
})

describe('route-access · navRolesFor (nav sync source-of-truth)', () => {
  it('returns roles for known nav routes', () => {
    expect(navRolesFor('/project')).toEqual(['JUNIOR'])
    expect(navRolesFor('/legend')).toEqual(['JUNIOR'])
    expect(navRolesFor('/users')).toEqual(['ADMIN'])
  })

  // r5 Task 7.2: the external vacancy queue is ADMIN + HR only.
  it('/job-queue nav roles = ADMIN + HR, and only they may open it (or a sub-path)', () => {
    expect(navRolesFor('/job-queue')).toEqual(['ADMIN', 'HR', 'MANAGER'])
    expect(isRouteAllowed('/job-queue', 'ADMIN')).toBe(true)
    expect(isRouteAllowed('/job-queue', 'HR')).toBe(true)
    for (const role of ['SENIOR', 'JUNIOR', 'DROP'] as const) {
      expect(isRouteAllowed('/job-queue', role)).toBe(false)
      expect(isRouteAllowed('/job-queue/x', role)).toBe(false)
    }
  })
  // Dashboard consolidation: nav-пункт «Дашборд» ведёт на корень /; его роли —
  // отдельная константа DASHBOARD_NAV_ROLES (не route-access запись, т.к. / —
  // fail-open). Пункт виден всем, кроме JUNIOR (у них свой хаб «Мой проект»).
  it('DASHBOARD_NAV_ROLES: «Дашборд» visible to ADMIN+DROP, hidden for JUNIOR', () => {
    expect(DASHBOARD_NAV_ROLES).toContain('ADMIN')
    expect(DASHBOARD_NAV_ROLES).toContain('SENIOR')
    expect(DASHBOARD_NAV_ROLES).toContain('HR')
    expect(DASHBOARD_NAV_ROLES).toContain('DROP')
    expect(DASHBOARD_NAV_ROLES).not.toContain('JUNIOR')
  })
  // «Статистика» nav item: ADMIN + MANAGER (own partner account, PR 9); hidden for everyone else.
  it('/stats nav roles = ADMIN + MANAGER only', () => {
    const statsRoles = navRolesFor('/stats')
    expect(statsRoles).toEqual(['ADMIN', 'MANAGER'])
    for (const r of ['SENIOR', 'JUNIOR', 'HR', 'DROP'] as Role[]) {
      expect(statsRoles).not.toContain(r)
    }
  })
  it('throws for nav route missing from the map (drift guard)', () => {
    expect(() => navRolesFor('/does-not-exist')).toThrow(/no access entry/)
  })
})

// ── LOW-7 / Security-hardening: ROUTE_ACCESS coverage invariant ─────────────
// After the fail-closed fix (audit), unmapped routes return false at runtime.
// This invariant catches the mapping gap at test time (before push), while the
// runtime guard catches it in production: a forgotten map entry now denies the
// page instead of silently opening it to every role. Both layers are needed:
// tests give a clear "Add an entry to ROUTE_ACCESS" message; runtime denies if
// tests weren't run. This invariant enumerates every route FILE under
// routes/_authenticated/** and asserts each navigable route is mapped.
describe('route-access · ROUTE_ACCESS coverage invariant (no silent fail-open)', () => {
  // Enumerate route modules at build time (Vite glob). Keys are absolute-ish
  // module paths under app/routes/_authenticated (the pathless auth-shell layout
  // that wraps the whole CRM after the /crm/* → /* re-root).
  const routeFiles = Object.keys(
    import.meta.glob('../routes/_authenticated/**/*.{ts,tsx}', { eager: false }),
  )

  // Files that legitimately do NOT need a ROUTE_ACCESS entry:
  //  - `route.tsx`      → pathless layout wrapper, not a navigable leaf
  //  - `_authenticated/index.tsx` → `/` role-dispatch dashboard (fail-open by
  //    design — доступен всем аутентифицированным ролям; per-role контент в компоненте)
  //  - non-route modules colocated under routes/ (api/constants/hooks/sort/
  //    components/__tests__) — not navigable routes
  const isExempt = (rel: string): boolean => {
    if (rel.endsWith('/route.tsx')) return true
    if (rel === '_authenticated/index.tsx') return true // / root role-dispatch dashboard (fail-open)
    if (/\/(components|__tests__)\//.test(rel)) return true
    if (/\.(spec|test)\.tsx?$/.test(rel)) return true
    // Colocated non-route helpers (finance/api.ts, interviews/constants.ts, …).
    if (/\/(api|constants|sort|hooks)\.(ts|tsx)$/.test(rel)) return true
    if (rel.endsWith('.ts') && !rel.endsWith('index.ts')) return true
    return false
  }

  /**
   * Translate a TanStack file-based route path into a representative URL the
   * guard would see. The pathless `_authenticated/` layout segment is stripped
   * (it never appears in the URL). We only need the TOP-LEVEL section to assert
   * prefix coverage, so dynamic/flat segments collapse to a concrete-ish sample.
   *   _authenticated/stats.tsx                → /stats
   *   _authenticated/projects/$projectId.tsx  → /projects/sample
   *   _authenticated/admin/contracts.index.tsx → /admin/contracts
   *   _authenticated/team/$teamId.tsx         → /team/sample
   */
  const toPathname = (rel: string): string => {
    // Drop the pathless layout segment — it does not contribute a URL part.
    let p = rel.replace(/^_authenticated\//, '')
    p = p.replace(/\.tsx?$/, '')
    p = p.replace(/\/index$/, '') // index → parent dir
    // flat-route dots → path separators (contracts.index, initiate.$incomeId)
    p = p.replace(/\./g, '/').replace(/\/index$/, '')
    // dynamic params → a concrete sample segment
    p = p.replace(/\$[^/]+/g, 'sample')
    return `/${p}`
  }

  const navigableRoutes = routeFiles
    .map((f) => f.replace(/^\.\.\/routes\//, '')) // → _authenticated/stats.tsx
    .filter((rel) => !isExempt(rel))

  it('discovers a non-trivial set of crm route files (glob sanity)', () => {
    // Guard against the glob silently matching nothing (which would make the
    // whole invariant vacuously pass).
    expect(navigableRoutes.length).toBeGreaterThanOrEqual(10)
  })

  for (const rel of navigableRoutes) {
    const pathname = toPathname(rel)
    it(`route ${rel} (${pathname}) has a ROUTE_ACCESS entry`, () => {
      expect(
        resolveRouteAccess(pathname),
        `No ROUTE_ACCESS entry covers "${pathname}" (file routes/${rel}). ` +
          `Add a { prefix, roles } entry to ROUTE_ACCESS or mark the file exempt.`,
      ).not.toBeNull()
    })
  }
})

describe('route-access · page guards (manager-role plan PR 3)', () => {
  it.each([
    ['/team', TEAM_PAGE_ROLES],
    ['/projects', PROJECTS_PAGE_ROLES],
  ] as const)(
    'the %s page admits every role its route admits, plus JUNIOR',
    (prefix, pageRoles) => {
      const routeRoles = resolveRouteAccess(prefix) ?? []
      expect(routeRoles.length).toBeGreaterThan(0)
      expect([...pageRoles].sort()).toEqual([...new Set([...routeRoles, 'JUNIOR'])].sort())
    },
  )

  it('ADMIN, HR and MANAGER manage projects; no one else, and no session neither', () => {
    const managers = ALL.filter((r) => canManageProjects(r))
    expect(managers).toEqual(['ADMIN', 'HR', 'MANAGER'])
    expect(canManageProjects(undefined)).toBe(false)
  })
})
