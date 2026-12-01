/**
 * manager-role.spec.ts — manager-role plan PR 2, web side.
 *
 * Owner decision 2026-11-29: a MANAGER signs his own contract before he works (the MANAGER
 * contract template, manager-role plan contract PR). So:
 *   - a NON-onboarded MANAGER is sent to /onboarding from `/`;
 *   - a not-onboarded MANAGER whose contract ADMIN marked ready sees the contract step and its
 *     sign form (the real path over HTTP: `manager-onboarding.integration.spec.ts`);
 *   - an onboarded MANAGER (the "onboarded" fixture, the mock status) lands on his home
 *     `resolveRoleHome('MANAGER')` = /profile, and an ADMIN-only route sends him back there.
 *
 * Mock-based: the backend default deny is proved over real HTTP by the
 * `apps/api/src/**\/*.manager-deny.rbac.integration.spec.ts` specs.
 */

import { test, expect, type Page } from '@playwright/test'
import { USERS, PROJECTS, mockAuthAs, API_GLOB, API_RE } from './fixtures'
import type { MockUser } from './fixtures/mock-data'

const MANAGER = {
  ...USERS.junior,
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@cheekycheese.dev',
  displayName: 'Manager User',
  role: 'MANAGER',
} as unknown as MockUser

/** Every sidebar item outside his route map (`nav-sidebar.tsx` items). */
const HIDDEN_NAV = [
  '/',
  '/project',
  '/legend',
  '/users',
  '/admin',
  '/finance',
  '/stats',
  '/interviews',
  '/documents',
  '/vacancies',
  '/job-queue',
] as const

async function mockNotOnboarded(page: Page): Promise<void> {
  await page.unroute(`${API_GLOB}/onboarding/status`)
  await page.route(`${API_GLOB}/onboarding/status`, (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        requiresContract: true,
        requiresTos: true,
        contractReady: false,
        contractTemplate: null,
        tosVersion: null,
        tosUpdateAvailable: false,
        latestTosVersion: null,
      }),
    }),
  )
}

test.describe('MANAGER role (PR 2)', () => {
  // Manual QA round 4 QA-L-1: the onboarding gate wins before his home redirect, so he never passes
  // through /profile and no page asks the API anything his onboarding block would refuse (403).
  // PR 3 opens /team and /projects to him, so the route outside his map is /users here.
  for (const start of ['/', '/users']) {
    test(`not onboarded: ${start} sends him straight to /onboarding, no /profile, no team/project request`, async ({
      page,
    }) => {
      await mockAuthAs(page, MANAGER)
      await mockNotOnboarded(page)
      const visited: string[] = []
      page.on('framenavigated', (f) => {
        if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname)
      })
      // The API is mocked here and never answers 403; the real refusals are covered by the API
      // integration deny specs. This test asserts the requests that would be refused are never sent.
      const asked: string[] = []
      page.on('request', (r) => {
        const path = new URL(r.url()).pathname
        if (/^\/api\/(teams|projects)\b/.test(path)) asked.push(path)
      })
      await page.goto(start)
      await expect(page).toHaveURL(/\/onboarding/, { timeout: 10_000 })
      await expect(page.getByTestId('onboarding-title')).toBeVisible()
      expect(visited.filter((p) => p.startsWith('/profile'))).toEqual([])
      expect(asked).toEqual([])
    })
  }

  test('not onboarded, contract ready: /onboarding shows the contract step and its sign form', async ({
    page,
  }) => {
    await mockAuthAs(page, MANAGER)
    await page.unroute(`${API_GLOB}/onboarding/status`)
    await page.route(`${API_GLOB}/onboarding/status`, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requiresContract: true,
          requiresTos: true,
          contractReady: true,
          contractTemplate: null,
          tosVersion: null,
          tosUpdateAvailable: false,
          latestTosVersion: null,
        }),
      }),
    )
    await page.route(`${API_GLOB}/onboarding/contract/pdf`, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/pdf',
        body: Buffer.from('%PDF-1.4 mock'),
      }),
    )
    await page.goto('/')
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 10_000 })
    await expect(page.getByTestId('onboarding-step-contract')).toBeVisible()
    await expect(page.getByTestId('sign-contract-form')).toBeVisible({ timeout: 6000 })
    await expect(page.getByTestId('contract-wait-screen')).toHaveCount(0)
  })

  test('onboarded: `/` lands on /profile through resolveRoleHome', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto('/')
    await expect(page).toHaveURL(/\/profile(\?|$)/, { timeout: 10_000 })
  })

  test('onboarded: an ADMIN-only route sends him to /profile', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto('/users')
    await expect(page).toHaveURL(/\/profile(\?|$)/, { timeout: 10_000 })
  })

  // SPEC-M-1 + PR 3: the nav shows his self routes plus /projects and /team, and hides every other item.
  test('onboarded: the nav shows /pending, /profile, /projects and /team, every other item is hidden', async ({
    page,
  }) => {
    // v2 shell (#1532): the desktop sidebar holds the group nav, and /profile is its footer user
    // row, not a nav item. The sidebar as a whole is his nav set.
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockAuthAs(page, MANAGER)
    await page.goto('/profile')
    const sidebar = page.getByTestId('desktop-sidebar')
    const nav = sidebar.getByRole('navigation', { name: 'Основна навігація' })
    await expect(nav.locator('a[href="/pending"]')).toBeVisible({ timeout: 10_000 })
    await expect(nav.getByRole('link')).toHaveCount(3)
    await expect(sidebar.locator('a[href="/profile"]').first()).toBeVisible()
    for (const href of HIDDEN_NAV) {
      await expect(sidebar.locator(`a[href="${href}"]`), href).toHaveCount(0)
    }
    const hrefs = await sidebar
      .locator('a')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    expect([...new Set(hrefs)].sort()).toEqual(['/pending', '/profile', '/projects', '/team'])
  })

  test('onboarded: a foreign profile sends him to his own /profile', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/profile/${USERS.senior.id}`)
    await expect(page).toHaveURL(/\/profile(\?|$)/, { timeout: 10_000 })
  })
})

// manager-role plan PR 3 (design §5): his projects are the ones whose `managerId` is his. The API
// scopes the list and refuses a foreign project (403); the real refusals are proved by the
// `*.manager-scope.rbac.integration.spec.ts` specs. Here: the web opens his screens and controls.
test.describe('MANAGER role (PR 3): his projects', () => {
  const MINE = PROJECTS[0]!
  const FOREIGN = { ...MINE, id: 'project-foreign-id', name: 'Foreign Manager Project' }

  test('/team opens for him instead of sending him to his /profile', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto('/team')
    await expect(page.locator('[data-testid^="team-card-"]').first()).toBeVisible({
      timeout: 10_000,
    })
    await expect(page).toHaveURL(/\/team(\?|$)/)
  })

  test('/projects opens for him and lists only what the API gives him', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) =>
      r.request().method() === 'GET'
        ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([MINE]) })
        : r.fallback(),
    )
    await page.goto('/projects')
    await expect(page).toHaveURL(/\/projects(\?|$)/, { timeout: 10_000 })
    await expect(page.getByTestId(`project-card-${MINE.id}`)).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId(`project-card-${FOREIGN.id}`)).toHaveCount(0)
  })

  test('his project detail offers "add to the team" and opens the member dialog', async ({
    page,
  }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/projects/${MINE.id}`)
    const addMember = page
      .getByRole('button', { name: /додати до складу/i })
      .and(page.locator(':not([data-testid="credentials-add-btn"])'))
    await expect(addMember).toBeVisible({ timeout: 10_000 })
    await addMember.click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('his project detail shows the read-only finance tab (owner Q3)', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/projects/${MINE.id}`)
    await expect(page.getByTestId('tab-finance')).toBeVisible({ timeout: 10_000 })
  })

  test('a foreign project (API 403) shows nothing of it', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.route(`${API_GLOB}/projects/${FOREIGN.id}`, (r) =>
      r.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 403,
          code: 'MANAGER_PROJECT_OUT_OF_SCOPE',
          message: 'Project is outside your scope',
        }),
      }),
    )
    await page.goto(`/projects/${FOREIGN.id}`)
    await expect(page).not.toHaveURL(/\/login/)
    // QA-LOW-2: the refusal ends in the not-found state, not an endless skeleton
    await expect(page.getByTestId('project-not-found')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText(FOREIGN.name)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /додати до складу/i })).toHaveCount(0)
  })
})
