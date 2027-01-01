/**
 * app-shell-responsive.spec.ts — the CRM app shell per device class (mocked auth).
 *
 * App shell v2 (redesign Task 0.9) replaced the PR #287 header (identity block, burger,
 * nav drawer). Covered now:
 *   R1 — Desktop (1280×720): the sidebar with the identity footer; no tab bar.
 *   R2 — Mobile (375×812): the tab bar, no sidebar; «Ще» opens the sheet with the profile.
 *   R3 — Overflow smoke: no horizontal scroll at 375 and 1280 on the root route.
 * The real-stack coverage per role and class is `shell-v2.spec.ts`.
 */

import { test, expect, USERS } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { settled } from '../fixtures/settled'

// ---------------------------------------------------------------------------
// R1 — Desktop ≥lg (1280×720). App shell v2 (Task 0.9): the identity lives in the
// sidebar footer; no phone tab bar is mounted.
// ---------------------------------------------------------------------------

test.describe('R1 — App-shell desktop (1280×720)', () => {
  test('sidebar with the identity footer, no tab bar', async ({ asSenior }) => {
    await asSenior.setViewportSize({ width: 1280, height: 720 })
    await asSenior.goto('/')

    const sidebar = asSenior.getByTestId('desktop-sidebar')
    await expect(sidebar).toBeVisible()
    await expect(sidebar.getByText(USERS.senior.displayName, { exact: true })).toBeVisible()
    await expect(asSenior.getByTestId('mobile-tab-bar')).toHaveCount(0)
  })
})

// ---------------------------------------------------------------------------
// R2 — Mobile (375×812): the tab bar replaces the sidebar; «Ще» holds the rest.
// ---------------------------------------------------------------------------

test.describe('R2 — App-shell mobile (375×812)', () => {
  test('tab bar visible, no sidebar', async ({ asSenior }) => {
    await asSenior.setViewportSize({ width: 375, height: 812 })
    await asSenior.goto('/')

    await expect(asSenior.getByTestId('mobile-tab-bar')).toBeVisible()
    await expect(asSenior.getByTestId('desktop-sidebar')).toHaveCount(0)
  })

  test('«Ще» opens a sheet with the profile and the remaining destinations', async ({
    asSenior,
  }) => {
    const uk = await loadMessages('uk')
    await asSenior.setViewportSize({ width: 375, height: 812 })
    await asSenior.goto('/')

    await asSenior.getByTestId('tab-more').click()
    const sheet = asSenior.getByRole('dialog', { name: assertInCatalog(uk, 'Ще') })
    await expect(sheet).toBeVisible()
    await expect(
      sheet.getByRole('link', { name: new RegExp(USERS.senior.displayName) }),
    ).toBeVisible()
    await expect(sheet.getByRole('link', { name: assertInCatalog(uk, 'Документи') })).toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// R3 — Overflow smoke (no horizontal scroll)
// ---------------------------------------------------------------------------

test.describe('R3 — No horizontal overflow', () => {
  test('no horizontal scroll at 375px on root route', async ({ asSenior }) => {
    await asSenior.goto('/')
    await asSenior.setViewportSize({ width: 375, height: 812 })
    await settled(asSenior)

    const overflows = await asSenior.evaluate(() => {
      return document.documentElement.scrollWidth <= document.documentElement.clientWidth
    })
    expect(overflows, 'horizontal scroll detected at 375px').toBe(true)
  })

  test('no horizontal scroll at 1280px on root route', async ({ asSenior }) => {
    await asSenior.goto('/')
    await asSenior.setViewportSize({ width: 1280, height: 720 })
    await settled(asSenior)

    const overflows = await asSenior.evaluate(() => {
      return document.documentElement.scrollWidth <= document.documentElement.clientWidth
    })
    expect(overflows, 'horizontal scroll detected at 1280px').toBe(true)
  })
})
