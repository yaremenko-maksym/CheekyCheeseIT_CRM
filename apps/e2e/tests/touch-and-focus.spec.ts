/**
 * Shared UI parts: the touch size of the small segmented toggle, the select focus ring, and the
 * focus return of a dialog opened by state.
 */
import { test, expect, USERS } from './fixtures'

const TABS = [
  ['/team', 'team-status-tabs'],
  ['/projects', 'projects-status-tabs'],
  ['/documents', 'documents-status-tabs'],
  ['/vacancies', 'vacancies-status-filter'],
] as const

for (const width of [320, 375, 768, 1024, 1280]) {
  test(`${width}px: small segmented toggles`, async ({ asAdmin: page }) => {
    await page.setViewportSize({ width, height: 900 })
    // The shared mocks do not cover this list.
    await page.route('**/api/vacancies', (route) => route.fulfill({ json: [] }))
    for (const [path, testId] of TABS) {
      await page.goto(path)
      const toggle = page.locator(`[role="tablist"][data-testid^="${testId}"]:visible`)
      await expect(toggle, path).toHaveCount(1)
      const tabs = await toggle.evaluate((list) => {
        const box = list.getBoundingClientRect()
        return [...list.querySelectorAll('[role="tab"]')].map((tab) => {
          const b = tab.getBoundingClientRect()
          return { w: b.width, h: b.height, inside: b.left >= box.left && b.right <= box.right }
        })
      })
      expect(tabs.length, path).toBeGreaterThan(1)
      for (const tab of tabs) {
        expect(tab.inside, `${path} tab inside its track`).toBe(true)
        // Touch size below the laptop width; the dense laptop size is unchanged.
        const sized = width < 1024 ? tab.h >= 44 && tab.w >= 44 : tab.h === 24
        expect(sized, `${path} tab ${tab.w}×${tab.h}`).toBe(true)
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, path).toBeLessThanOrEqual(0)
    }
  })
}

// The redesigned users list has a radio group of chips instead of the shared toggle.
for (const width of [320, 375, 768]) {
  test(`${width}px: the status chips of the users list`, async ({ asAdmin: page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/users')
    const chips = page.getByTestId('users-status-tabs').getByRole('radio')
    await expect(chips).toHaveCount(3)
    for (const chip of await chips.all()) {
      const box = (await chip.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    }
  })
}

test('a select shows a 2px ring for the keyboard', async ({ asAdmin: page }) => {
  await page.goto('/projects')
  const select = page.getByTestId('projects-sort-key')
  const ring = () => select.evaluate((el) => getComputedStyle(el).boxShadow)
  await select.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(select).toBeFocused()
  await expect.poll(ring).toContain('0px 0px 0px 2px')
})

for (const way of ['Escape', 'the close button'] as const) {
  test(`a dialog opened by state gives focus back to its opener (${way})`, async ({
    asAdmin: page,
  }) => {
    await page.goto('/users')
    const opener = page.getByTestId(`user-row-edit-${USERS.senior.id}`)
    await opener.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    if (way === 'Escape') await page.keyboard.press('Escape')
    else await dialog.getByTestId('dialog-close').click()
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
  })
}
