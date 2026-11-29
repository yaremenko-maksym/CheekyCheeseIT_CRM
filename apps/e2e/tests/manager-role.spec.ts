/**
 * manager-role.spec.ts — manager-role plan PR 2, web side.
 *
 * Owner decision 2026-11-29: a MANAGER signs his own contract before he works; until that PR he
 * stays blocked by onboarding. So:
 *   - a NON-onboarded MANAGER is sent to /onboarding from `/`;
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
  test('not onboarded: `/` sends him to /onboarding', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await mockNotOnboarded(page)
    await page.goto('/')
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 10_000 })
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

  test('onboarded: a foreign profile sends him to his own /profile', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/profile/${USERS.senior.id}`)
    await expect(page).toHaveURL(/\/profile(\?|$)/, { timeout: 10_000 })
  })
})
