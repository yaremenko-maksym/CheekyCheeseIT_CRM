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
import { USERS, mockAuthAs, API_GLOB } from './fixtures'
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
  '/team',
  '/projects',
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
  for (const start of ['/', '/team']) {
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

  // SPEC-M-1: the nav on his home shows his two self routes and hides every other item.
  test('onboarded: the nav shows only /pending and /profile, every other item is hidden', async ({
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
    await expect(nav.getByRole('link')).toHaveCount(1)
    await expect(sidebar.locator('a[href="/profile"]').first()).toBeVisible()
    for (const href of HIDDEN_NAV) {
      await expect(sidebar.locator(`a[href="${href}"]`), href).toHaveCount(0)
    }
    const hrefs = await sidebar
      .locator('a')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    expect([...new Set(hrefs)].sort()).toEqual(['/pending', '/profile'])
  })

  test('onboarded: a foreign profile sends him to his own /profile', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/profile/${USERS.senior.id}`)
    await expect(page).toHaveURL(/\/profile(\?|$)/, { timeout: 10_000 })
  })
})
