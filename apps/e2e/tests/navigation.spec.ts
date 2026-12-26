/**
 * navigation.spec.ts
 *
 * Tests SPA navigation via the sidebar for every role.
 * Each test clicks a sidebar link and verifies the correct page renders
 * WITHOUT a full page reload, logout, or redirect to landing/login.
 *
 * This is the guard against the bug where navigating to /interviews
 * via the sidebar triggered a logout + redirect to the landing page.
 */

import { test, expect, API_GLOB, mockAuthAs, USERS } from './fixtures'
import type { MockUser } from './fixtures/mock-data'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'

// ---------------------------------------------------------------------------
// Routes visible to ALL roles (except JUNIOR for interviews)
// ---------------------------------------------------------------------------

// Generic page h1 headings were removed (§1 detitle refactor).
// Navigation is now verified by URL + page-specific testid anchors where available.
// Routes without a unique testid rely on URL assertion in assertStayedInCrm.
const COMMON_ROUTES: { label: string; href: string; testid?: string }[] = [
  // Dashboard — role-specific component, verified by URL.
  { label: 'Дашборд', href: '/' },
  // Profile — h1 is user display name (identity, not nav-dup); verified by URL.
  { label: 'Профіль', href: '/profile' },
  // Team list — h1 removed; verify by URL (SENIOR redirects to detail with team h1).
  { label: 'Команда', href: '/team' },
  // Projects — h1 removed; verify by URL.
  { label: 'Проєкти', href: '/projects' },
  // Finance — h1 removed; data-testid="finance-page" added.
  { label: 'Фінанси', href: '/finance', testid: 'finance-page' },
  // Documents — h1 removed; data-testid="documents-page" added.
  { label: 'Документи', href: '/documents', testid: 'documents-page' },
]

// ---------------------------------------------------------------------------
// Helper: assert we are NOT bounced to login after navigation.
// (After the /crm re-root the CRM lives at root, so the dashboard IS `/` —
//  there is no in-app landing to fall back to; the marketing landing moved to
//  apps/landing. The auth-regression guard is "not redirected to login" plus
//  "reached the target path".)
// ---------------------------------------------------------------------------
async function assertStayedInCrm(page: import('@playwright/test').Page, route: string) {
  const url = page.url()
  expect(url, `Navigating to ${route} should not redirect to login`).not.toMatch(/\/login/)
  expect(url, `URL should contain the target path`).toContain(route.replace('/', ''))
}

/**
 * Split a route table by whether the route declares a testid anchor.
 *
 * The §1 detitle refactor removed the generic page `h1`s and only some pages
 * gained a replacement anchor, so `testid` is optional — but it is a STATIC
 * property of these tables, known at test-generation time, not a runtime
 * outcome. Partitioning here lets each group run a body with no branch in it
 * at all.
 *
 * An earlier revision instead moved `if (route.testid) await expect(...)` into
 * a helper with an early return. That kept the behaviour but put the branch
 * out of `no-conditional-expect`'s sight rather than removing it
 * (code-review MED-4) — the one place in this PR where a rule was satisfied by
 * relocation. In a change whose whole subject is assertions that quietly do
 * not run, that is the wrong shape to leave behind.
 */
type NavRoute = { label: string; href: string; testid?: string }
type AnchoredRoute = NavRoute & { testid: string }

const anchored = (routes: NavRoute[]): AnchoredRoute[] =>
  routes.filter((r): r is AnchoredRoute => typeof r.testid === 'string')

const unanchored = (routes: NavRoute[]): NavRoute[] =>
  routes.filter((r) => typeof r.testid !== 'string')

/** Anchor assertion for a route that HAS one — no optionality, no branch. */
async function assertAnchor(page: import('@playwright/test').Page, testid: string) {
  await expect(page.getByTestId(testid).first()).toBeVisible({ timeout: 10_000 })
}

/**
 * Click a sidebar nav link by href, scoped to the desktop `<aside>` sidebar so it
 * never collides with the header logo link (which is also `<a href="/">` after
 * the dashboard→/crm consolidation). Strict-mode safe.
 */
function clickSidebarLink(page: import('@playwright/test').Page, href: string) {
  return page.locator(`aside a[href="${href}"]`).first().click()
}

// ---------------------------------------------------------------------------
// ADMIN sidebar navigation
// ---------------------------------------------------------------------------

test.describe('ADMIN sidebar navigation', () => {
  // Start from dashboard so we test SPA navigation, not direct URL load.
  async function assertNavigatedTo(page: import('@playwright/test').Page, href: string) {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    await clickSidebarLink(page, href)
    await page.waitForURL(`**${href}**`, { timeout: 8_000 })
    await page.waitForLoadState('networkidle')

    await assertStayedInCrm(page, href)
  }

  for (const route of anchored(COMMON_ROUTES)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asAdmin: page }) => {
      await assertNavigatedTo(page, route.href)
      await assertAnchor(page, route.testid)
    })
  }

  // No testid anchor exists for these pages (§1 detitle) — the URL assertion in
  // `assertStayedInCrm` IS the check, and it runs unconditionally.
  for (const route of unanchored(COMMON_ROUTES)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asAdmin: page }) => {
      await assertNavigatedTo(page, route.href)
    })
  }

  test('sidebar → Співбесіди stays in CRM', async ({ asAdmin: page }) => {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    await clickSidebarLink(page, '/interviews')
    await page.waitForURL('**/interviews**', { timeout: 8_000 })
    await page.waitForLoadState('networkidle')

    await assertStayedInCrm(page, '/interviews')
    await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
  })

  // ADMIN round-trip: skip interviews since sidebar link requires auth context to load
  test('full round-trip through all sidebar links without logout', async ({ asAdmin: page }) => {
    const allRoutes = [
      '/',
      '/team',
      '/projects',
      '/finance',
      '/profile',
      '/documents',
      '/interviews',
    ]

    await page.goto('/')
    await page.waitForLoadState('networkidle')

    for (const href of allRoutes) {
      // Interviews link is only in sidebar for ADMIN/SENIOR/HR — wait for it
      await page.locator(`aside a[href="${href}"]`).first().waitFor({ timeout: 10_000 })
      await clickSidebarLink(page, href)
      await page.waitForURL(`**${href}**`, { timeout: 10_000 })
      // Wait for SPA to settle before checking next link exists
      await page.waitForLoadState('domcontentloaded')

      const url = page.url()
      // CRM root is the dashboard after the /crm re-root — no in-app landing to
      // bounce to; only assert we weren't kicked to login.
      expect(url, `${href}: should not redirect to login`).not.toMatch(/\/login/)
    }
  })
})

// ---------------------------------------------------------------------------
// SENIOR sidebar navigation
// ---------------------------------------------------------------------------

test.describe('SENIOR sidebar navigation', () => {
  const seniorRoutes = COMMON_ROUTES.concat([
    { label: 'Співбесіди', href: '/interviews', testid: 'interviews-page' },
  ])

  // Deterministic readiness instead of `networkidle`: the SENIOR `/` дашборд
  // (#234) keeps a self-scoped finance query in flight (retry: 2), so the
  // network never goes fully idle within the test budget — wait for the sidebar
  // to render instead (playwright-patterns: avoid networkidle).
  async function assertNavigatedTo(
    page: import('@playwright/test').Page,
    href: string,
    urlPattern = `**${href}**`,
  ) {
    await page.goto('/')
    await page.locator(`aside a[href="${href}"]`).first().waitFor({ timeout: 10_000 })

    await clickSidebarLink(page, href)
    await page.waitForURL(urlPattern, { timeout: 8_000 })
    await assertStayedInCrm(page, href)
  }

  // `/team` is handled by its own test below: SENIOR with a single team is
  // redirected to the team DETAIL page, so both the URL pattern and the anchor
  // differ. Excluding it here keeps every loop body branch-free.
  const seniorSidebarRoutes = seniorRoutes.filter((r) => r.href !== '/team')

  for (const route of anchored(seniorSidebarRoutes)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asSenior: page }) => {
      await assertNavigatedTo(page, route.href)
      await assertAnchor(page, route.testid)
    })
  }

  for (const route of unanchored(seniorSidebarRoutes)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asSenior: page }) => {
      await assertNavigatedTo(page, route.href)
    })
  }

  test('sidebar → Команда stays in CRM', async ({ asSenior: page }) => {
    // Single-team SENIOR lands on the team DETAIL page. Its `h1` is the team
    // name — identity, NOT a nav duplicate — so it is a valid anchor even after
    // the §1 detitle refactor.
    await assertNavigatedTo(page, '/team', '**/team/**')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 10_000 })
  })
})

// ---------------------------------------------------------------------------
// HR sidebar navigation
// ---------------------------------------------------------------------------

test.describe('HR sidebar navigation', () => {
  const hrRoutes = COMMON_ROUTES.concat([
    { label: 'Співбесіди', href: '/interviews', testid: 'interviews-page' },
  ])

  async function assertNavigatedTo(page: import('@playwright/test').Page, href: string) {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    await clickSidebarLink(page, href)
    await page.waitForURL(`**${href}**`, { timeout: 8_000 })
    await page.waitForLoadState('networkidle')

    await assertStayedInCrm(page, href)
  }

  for (const route of anchored(hrRoutes)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asHr: page }) => {
      await assertNavigatedTo(page, route.href)
      await assertAnchor(page, route.testid)
    })
  }

  for (const route of unanchored(hrRoutes)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asHr: page }) => {
      await assertNavigatedTo(page, route.href)
    })
  }
})

// ---------------------------------------------------------------------------
// JUNIOR sidebar navigation (phase 2 UX, extended by task-pending-screen)
// Дашборд / Команда / Проєкти / Співбесіди are HIDDEN for JUNIOR.
// Visible: Мій проект · Легенда · Ждут решения · Фінанси · Документи · Профіль.
// «Ждут решения» (task-pending-screen, task addendum: "пункт в сайдбаре у
// всех ролей — у каждой есть хотя бы контракт") is the one item on this list
// route-access.ts marks ALL_ROLES rather than a JUNIOR-specific allow-list —
// not tested below by name (pending.spec.ts covers the nav item generically,
// not per-role), but its presence is why this list is no longer "exactly 5".
// ---------------------------------------------------------------------------

// Routes that JUNIOR actually sees in the sidebar (junior-nav testid).
// Generic h1 headings removed (§1 detitle); anchors: junior-hub, finance-page, documents-page.
const JUNIOR_ROUTES: { label: string; href: string; testid?: string }[] = [
  { label: 'Мій проект', href: '/project', testid: 'junior-hub' },
  { label: 'Профіль', href: '/profile' },
  { label: 'Фінанси', href: '/finance', testid: 'finance-page' },
  { label: 'Документи', href: '/documents', testid: 'documents-page' },
]

test.describe('JUNIOR sidebar navigation', () => {
  async function assertNavigatedTo(page: import('@playwright/test').Page, href: string) {
    await page.goto('/project')
    await page.waitForLoadState('networkidle')

    await clickSidebarLink(page, href)
    await page.waitForURL(`**${href}**`, { timeout: 8_000 })
    await page.waitForLoadState('networkidle')

    await assertStayedInCrm(page, href)
  }

  for (const route of anchored(JUNIOR_ROUTES)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asJunior: page }) => {
      await assertNavigatedTo(page, route.href)
      await assertAnchor(page, route.testid)
    })
  }

  for (const route of unanchored(JUNIOR_ROUTES)) {
    test(`sidebar → ${route.label} stays in CRM`, async ({ asJunior: page }) => {
      await assertNavigatedTo(page, route.href)
    })
  }

  test('JUNIOR does not see Команда, Проєкти, Дашборд, Співбесіди in sidebar', async ({
    asJunior: page,
  }) => {
    // task-i18n-stage3a (Task 1), SPEC-H-1: assert against the live `uk`
    // catalog, not a literal that could drift from what nav-sidebar.tsx
    // actually renders after a future copy change.
    const uk = await loadMessages('uk')
    await page.goto('/project')
    const nav = page.getByTestId('junior-nav')
    await expect(nav).toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Команда'))).not.toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Проєкти'))).not.toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Дашборд'))).not.toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Співбесіди'))).not.toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// Regression: /interviews does NOT cause logout or landing redirect
// (This is the specific bug that was reported)
// ---------------------------------------------------------------------------

test.describe('Regression: interviews navigation bug', () => {
  test('ADMIN: direct URL /interviews loads correctly', async ({ asAdmin: page }) => {
    await page.goto('/interviews')
    await expect(page).toHaveURL(/\/interviews/)
    await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
  })

  test('SENIOR: direct URL /interviews loads correctly', async ({ asSenior: page }) => {
    await page.goto('/interviews')
    await expect(page).toHaveURL(/\/interviews/)
    await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
  })

  test('HR: direct URL /interviews loads correctly', async ({ asHr: page }) => {
    await page.goto('/interviews')
    await expect(page).toHaveURL(/\/interviews/)
    await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
  })

  test('ADMIN: /interviews with ?seniorId param loads correctly', async ({ asAdmin: page }) => {
    await page.goto('/interviews?seniorId=a0000000-0000-4000-8000-000000000002')
    await expect(page).toHaveURL(/\/interviews/)
    await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
  })

  test('no console errors on interviews page load', async ({ asAdmin: page }) => {
    const errors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      // Ignore favicon 404 — not an app error
      if (msg.text().includes('favicon')) return
      errors.push(msg.text())
    })

    await page.goto('/')
    await clickSidebarLink(page, '/interviews')
    await page.waitForURL('**/interviews**', { timeout: 8_000 })
    await page.waitForLoadState('networkidle')

    expect(errors, `Console errors on interviews page: ${errors.join('\n')}`).toHaveLength(0)
  })

  test('navigating interviews → finance → interviews does not crash', async ({ asAdmin: page }) => {
    await page.goto('/interviews')
    await page.waitForLoadState('domcontentloaded')

    await page.waitForSelector('a[href="/finance"]', { timeout: 10_000 })
    await clickSidebarLink(page, '/finance')
    await page.waitForURL('**/finance**', { timeout: 10_000 })
    await page.waitForLoadState('domcontentloaded')

    await page.waitForSelector('a[href="/interviews"]', { timeout: 10_000 })
    await clickSidebarLink(page, '/interviews')
    await page.waitForURL('**/interviews**', { timeout: 10_000 })

    await expect(page).toHaveURL(/\/interviews/)
    await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
  })
})

// ---------------------------------------------------------------------------
// Unauthenticated: all CRM routes redirect to /login (not landing)
// ---------------------------------------------------------------------------

test.describe('Unauthenticated redirect', () => {
  const ALL_CRM_ROUTES = [
    '/',
    '/team',
    '/projects',
    '/finance',
    '/interviews',
    '/profile',
    '/documents',
  ]

  for (const route of ALL_CRM_ROUTES) {
    test(`${route} → /login when not authenticated`, async ({ page }) => {
      await page.route(`${API_GLOB}/auth/me`, (r) =>
        r.fulfill({ status: 401, body: '{"message":"Unauthorized"}' }),
      )
      await page.goto(route)
      await expect(page).toHaveURL(/\/login/, { timeout: 8_000 })
    })
  }
})

// ---------------------------------------------------------------------------
// Backlog 197: a request that `mockAuthAs` does not answer goes to the real API without a cookie,
// gets 401 and sends the user to /login in the middle of an unrelated spec.
// ---------------------------------------------------------------------------
for (const user of [
  USERS.admin,
  USERS.senior,
  USERS.hr,
  USERS.junior,
  USERS.drop,
  { ...USERS.hr, role: 'MANAGER' } as unknown as MockUser,
]) {
  test(`mockAuthAs answers every request the layout sends for ${user.role}`, async ({ page }) => {
    const unmocked = new Set<string>()
    // Registered first, so it runs last: only what no mock has answered gets here.
    await page.route(`${API_GLOB}/**`, (r) => {
      unmocked.add(`${r.request().method()} ${new URL(r.request().url()).pathname}`)
      return r.abort()
    })
    await mockAuthAs(page, user)

    await page.goto('/profile')
    await expect(page.getByTestId('desktop-sidebar')).toBeVisible()
    await page.waitForLoadState('networkidle')

    expect([...unmocked]).toEqual([])
  })
}
