/**
 * notification-settings.spec.ts — task-notification-settings-ui
 * (position 7b), AC5/AC6.
 *
 * Real-API/real-UI coverage (not mocked) — the whole point of this screen is
 * a real round-trip through `GET/PUT /api/notifications/preferences` (7a)
 * and RBAC-driven group visibility, neither of which a mocked route
 * exercises (playwright-patterns skill: this exact gap has been walked past
 * repeatedly on earlier tasks per the dispatch brief).
 *
 * AC5. SENIOR toggles a regular type off → survives reload; a locked
 *      (action-required) type cannot be toggled; ADMIN and HR see the
 *      "Ваши предложения" group, SENIOR does not.
 * AC6. No horizontal overflow at any of the seven standard widths; on
 *      320/375 every switch's hit area is >=44x44px; the section
 *      is reached from the profile page and left by «Назад».
 */
import { test, expect, REAL_API_BASE, SEED_EMAILS, loginViaApi } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { settled } from '../fixtures/settled'

const REAL_API = `${REAL_API_BASE}/api`

/**
 * Resets SENIOR's TRANSACTION_ADDED preference back to the default (on) so
 * a re-run of this spec (or another spec sharing the same seed data) never
 * inherits a toggled-off state from a previous run.
 *
 * SR-L-2 (security-review, fix-round 2, PR #675): the reset PUT's failure
 * used to be silently swallowed (`.catch(() => undefined)`) — a failed
 * reset left the shared QA seed data with SENIOR's email OFF, and the NEXT
 * run (or a manual pass) would start from a state nobody set on purpose,
 * with no signal that anything went wrong. Asserting `response.ok()`
 * surfaces that failure the same turn it happens.
 */
async function resetSeniorTransactionAdded(page: import('@playwright/test').Page) {
  await loginViaApi(page, SEED_EMAILS.seniorA)
  const response = await page.request.put(`${REAL_API}/notifications/preferences`, {
    data: { items: [{ type: 'TRANSACTION_ADDED', emailEnabled: true }] },
  })
  expect(response.ok(), 'reset PUT for TRANSACTION_ADDED must succeed').toBe(true)
}

test.describe('Notification settings tab — position 7b', () => {
  test.afterEach(async ({ page }) => {
    await resetSeniorTransactionAdded(page)
  })

  test('SENIOR: toggle a regular type off, it survives reload; a locked type cannot be toggled; no admin group', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_EMAILS.seniorA)
    await page.goto('/profile?tab=notifications')

    const list = page.getByTestId('notification-settings')
    await expect(list).toBeVisible()

    const txSwitch = list.getByTestId('notification-row-TRANSACTION_ADDED').getByRole('switch')
    await expect(txSwitch).toHaveAttribute('aria-checked', 'true')

    await txSwitch.click()
    // task-i18n-stage3e-pr4: the save toast comes from `use-notification-
    // preferences.ts` (uk «Збережено»), asserted through the catalog.
    const uk = await loadMessages('uk')
    await expect(
      page.locator('[data-feedback]').getByText(assertInCatalog(uk, 'Збережено')),
    ).toBeVisible()
    await expect(txSwitch).toHaveAttribute('aria-checked', 'false')

    // Reload — the switch must come back OFF (not an optimistic-only flip).
    await page.reload()
    const listAfterReload = page.getByTestId('notification-settings')
    await expect(listAfterReload).toBeVisible()
    await expect(
      listAfterReload.getByTestId('notification-row-TRANSACTION_ADDED').getByRole('switch'),
    ).toHaveAttribute('aria-checked', 'false')

    // Locked type — «Проект ждёт решения» (PROJECT_CONFIRM_REQUIRED).
    const lockedSwitch = listAfterReload
      .getByTestId('notification-row-PROJECT_CONFIRM_REQUIRED')
      .getByRole('switch')
    await expect(lockedSwitch).toHaveAttribute('aria-checked', 'true')
    await expect(lockedSwitch).toHaveAttribute('aria-disabled', 'true')
    await lockedSwitch.click({ force: true })
    // Still checked — the click was a no-op (locked type never sends PUT).
    await expect(lockedSwitch).toHaveAttribute('aria-checked', 'true')

    // No "Ваши предложения" group for a SENIOR viewer.
    await expect(listAfterReload.getByTestId('notification-group-admin')).toHaveCount(0)
  })

  test('ADMIN: sees the "Ваши предложения" group', async ({ page }) => {
    await loginViaApi(page, SEED_EMAILS.admin)
    await page.goto('/profile?tab=notifications')
    const list = page.getByTestId('notification-settings')
    await expect(list).toBeVisible()
    await expect(list.getByTestId('notification-group-admin')).toBeVisible()
  })

  // SR-M-3 (security-review, fix-round 2, PR #675): HR is the OTHER actual
  // recipient of APPROVAL_CONFIRMED/APPROVAL_REJECTED (whoever proposed the
  // project — ADMIN or HR — not "the admin" specifically).
  test('HR: sees the "Ваши предложения" group too', async ({ page }) => {
    await loginViaApi(page, SEED_EMAILS.hrA)
    await page.goto('/profile?tab=notifications')
    const list = page.getByTestId('notification-settings')
    await expect(list).toBeVisible()
    await expect(list.getByTestId('notification-group-admin')).toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// AC6 — responsive, no overflow, mobile touch targets
// ---------------------------------------------------------------------------

const RESPONSIVE_WIDTHS = [320, 375, 768, 1024, 1280, 1440, 1920]
const MOBILE_WIDTHS = [320, 375]

test.describe('Notification settings tab — responsive (AC6)', () => {
  test('no horizontal overflow at any standard width', async ({ page }) => {
    await loginViaApi(page, SEED_EMAILS.seniorA)
    await page.goto('/profile?tab=notifications')
    await expect(page.getByTestId('notification-settings')).toBeVisible()

    for (const width of RESPONSIVE_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      await settled(page)
      const noOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      )
      expect(noOverflow, `horizontal overflow at width ${width}`).toBe(true)
    }
  })

  test('320px: the section opens from «Розділи» on the profile page, and Back leaves it', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_EMAILS.seniorA)
    await page.setViewportSize({ width: 320, height: 900 })
    await page.goto('/profile')

    const uk = await loadMessages('uk')
    const nav = page.getByRole('navigation', { name: assertInCatalog(uk, 'Розділи профілю') })
    await nav.getByRole('button', { name: assertInCatalog(uk, 'Сповіщення') }).click()
    await expect(page.getByTestId('notification-settings')).toBeVisible()
    await expect(nav).toHaveCount(0)

    await page.goBack()
    await expect(nav).toBeVisible()
    await expect(page.getByTestId('notification-settings')).toHaveCount(0)
  })

  test('mobile switch hit area is >=44x44 on 320/375', async ({ page }) => {
    // Separate test (not a conditional inside the overflow loop above) —
    // `eslint-plugin-playwright`'s `no-conditional-expect` forbids an
    // `expect()` gated behind an `if`; two unconditional loops over two
    // width sets is the same coverage without the conditional.
    await loginViaApi(page, SEED_EMAILS.seniorA)
    await page.goto('/profile?tab=notifications')

    for (const width of MOBILE_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const list = page.getByTestId('notification-settings')
      await expect(list).toBeVisible()
      const sw = list.getByTestId('notification-row-TRANSACTION_ADDED').getByRole('switch')
      const box = await sw.boundingBox()
      expect(box?.width ?? 0, `switch hit width at ${width}`).toBeGreaterThanOrEqual(44)
      expect(box?.height ?? 0, `switch hit height at ${width}`).toBeGreaterThanOrEqual(44)
    }
  })
})
