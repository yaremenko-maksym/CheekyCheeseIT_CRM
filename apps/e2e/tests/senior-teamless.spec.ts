/**
 * senior-teamless.spec.ts — Drop role - phase 1 (AC5/AC7).
 *
 * Verifies the teamless-senior surfacing across:
 *   - `/profile` → banner + «Создать или выбрать команду» CTA
 *   - `/projects` → full-page empty state with rejoin CTA
 *   - `/interviews` → empty state with rejoin CTA
 *   - sidebar — Projects/Interviews entries should disappear for the
 *     teamless senior
 *
 * Mock-based — uses an authenticated senior whose `/api/teams` response
 * carries no team containing them as an active member.
 */

import { test as base, expect, mockAuthAs, USERS, DROP_TEAM_VACANT, API_RE } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'

let uk: Awaited<ReturnType<typeof loadMessages>>
base.beforeAll(async () => {
  uk = await loadMessages('uk')
})

/**
 * Authenticate as the orphan senior + serve a teams list where the senior
 * is absent. `useActiveTeam` will then resolve `isTeamless=true`.
 */
const test = base.extend<{ asTeamlessSenior: import('@playwright/test').Page }>({
  asTeamlessSenior: async ({ page }, use) => {
    await mockAuthAs(page, USERS.seniorOrphan)
    // Override `/teams` AFTER mockAuthAs so the orphan senior sees an
    // empty list — no active membership anywhere.
    await page.route(new RegExp(`${API_RE}/teams(\\?.*)?$`), (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      }),
    )
    await use(page)
  },
})

test.describe('Senior teamless surfaces — AC5/AC7', () => {
  test('Profile banner + rejoin CTA visible on /profile', async ({ asTeamlessSenior: page }) => {
    await page.goto('/profile')

    // Banner uses a dedicated testid (UserProfileShell:profile-teamless-banner).
    await expect(page.getByTestId('profile-teamless-banner')).toBeVisible({
      timeout: 8_000,
    })
    await expect(page.getByText(/У вас немає активної команди/i)).toBeVisible()
    await expect(page.getByTestId('profile-rejoin-button')).toBeVisible()
  })

  test('Clicking «Создать или выбрать команду» on profile opens the rejoin dialog', async ({
    asTeamlessSenior: page,
  }) => {
    await page.goto('/profile')

    await expect(page.getByTestId('profile-rejoin-button')).toBeVisible({ timeout: 8_000 })
    await page.getByTestId('profile-rejoin-button').click()

    const dialog = page.getByTestId('rejoin-team-dialog')
    await expect(dialog).toBeVisible()
    // Both team-mode options should surface.
    await expect(dialog.getByTestId('rejoin-team-mode-create-new')).toBeVisible()
    await expect(dialog.getByTestId('rejoin-team-mode-join-drop')).toBeVisible()
    // Backlog 554: the HR list reaches a SENIOR, and the only HR is preselected.
    await expect(dialog.getByText(USERS.hr.displayName)).toBeVisible()
  })

  for (const width of [320, 768])
    test(`${width} px: every control of the rejoin dialog and the day of the availability fit a finger`, async ({
      asTeamlessSenior: page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/profile')
      const height = async (one: import('@playwright/test').Locator) =>
        (await one.boundingBox())!.height
      await page.getByTestId('senior-availability-status-free').click()
      const day = page.getByTestId('senior-availability-from')
      await expect(day).toBeVisible()
      expect(await height(day)).toBeGreaterThanOrEqual(44)

      await page.getByTestId('profile-rejoin-button').click()
      const dialog = page.getByTestId('rejoin-team-dialog')
      await dialog.getByTestId('rejoin-team-mode-join-drop').click()
      await expect(dialog.getByTestId('rejoin-drop-team-trigger')).toBeVisible()
      const controls = [
        dialog.getByTestId('rejoin-drop-team-trigger'),
        dialog.getByTestId('rejoin-team-submit'),
        dialog.getByRole('button', { name: assertInCatalog(uk, 'Скасувати'), exact: true }),
        dialog.getByTestId('dialog-close'),
      ]
      for (const one of controls) expect(await height(one)).toBeGreaterThanOrEqual(44)
    })

  test('A senior who left a free drop team can join it again', async ({
    asTeamlessSenior: page,
  }) => {
    const sent = page.waitForRequest(/\/users\/me\/rejoin-team$/)
    await page.goto('/profile')
    await page.getByTestId('profile-rejoin-button').click()

    const dialog = page.getByTestId('rejoin-team-dialog')
    await dialog.getByTestId('rejoin-team-mode-join-drop').click()
    await dialog.getByTestId('rejoin-drop-team-trigger').click()
    await page.getByRole('option', { name: DROP_TEAM_VACANT.name }).click()
    await dialog.getByTestId('rejoin-team-submit').click()

    expect((await sent).postDataJSON()).toEqual({
      teamMode: 'JOIN_DROP_TEAM',
      dropTeamId: DROP_TEAM_VACANT.id,
    })
    await expect(dialog).toBeHidden()
  })

  test('/projects shows full-page empty state with rejoin CTA', async ({
    asTeamlessSenior: page,
  }) => {
    await page.goto('/projects')

    await expect(page.getByTestId('projects-teamless-empty-state')).toBeVisible({
      timeout: 8_000,
    })
    await expect(
      page.getByText(new RegExp(assertInCatalog(uk, 'У вас немає активної команди'), 'i')),
    ).toBeVisible()
    // Empty state CTA opens the same rejoin dialog.
    await page
      .getByRole('button', {
        name: new RegExp(assertInCatalog(uk, 'Створити або обрати команду'), 'i'),
      })
      .click()
    await expect(page.getByTestId('rejoin-team-dialog')).toBeVisible()
  })

  test('/interviews shows empty state with rejoin CTA', async ({ asTeamlessSenior: page }) => {
    await page.goto('/interviews')

    await expect(page.getByTestId('interviews-teamless-empty-state')).toBeVisible({
      timeout: 8_000,
    })
    await expect(
      page.getByText(new RegExp(assertInCatalog(uk, 'У вас немає активної команди'), 'i')),
    ).toBeVisible()
    await page
      .getByRole('button', {
        name: new RegExp(assertInCatalog(uk, 'Створити або обрати команду'), 'i'),
      })
      .click()
    await expect(page.getByTestId('rejoin-team-dialog')).toBeVisible()
  })

  test('Sidebar hides «Проекты» and «Собеседования» for the teamless senior', async ({
    asTeamlessSenior: page,
  }) => {
    await page.goto('/profile')
    // Wait for sidebar mount + `useActiveTeam` to resolve. Profile is
    // always present so its sidebar link serves as the anchor.
    await expect(page.locator('a[href="/profile"]').first()).toBeVisible({ timeout: 8_000 })

    // Projects + interviews links must be hidden — the sidebar gate uses
    // `useActiveTeam.isTeamless` to drop them for SENIOR.
    await expect(page.locator('a[href="/projects"]')).toHaveCount(0)
    await expect(page.locator('a[href="/interviews"]')).toHaveCount(0)

    // Team + Finance entries stay — the gate is scoped to projects/interviews.
    await expect(page.locator('a[href="/team"]').first()).toBeVisible()
    await expect(page.locator('a[href="/finance"]').first()).toBeVisible()
  })
})
