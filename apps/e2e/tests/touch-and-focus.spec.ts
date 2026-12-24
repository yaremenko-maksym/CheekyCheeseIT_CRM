/**
 * Shared UI parts: the touch size of the small segmented toggle, the select focus ring, and where
 * the focus goes when a dialog closes: its opener, the menu of its opener, or the next row.
 */
import { vacancySchema } from '../../../packages/shared/src/schemas/vacancies'
import { test, expect, USERS } from './fixtures'
import { jsonValid } from './fixtures/route-helpers'

const TABS = [
  ['/projects', 'projects-status-tabs'],
  ['/documents', 'documents-status-tabs'],
  ['/vacancies', 'vacancies-status-filter'],
] as const

for (const width of [320, 375, 768, 1024, 1280]) {
  test(`${width}px: small segmented toggles`, async ({ asAdmin: page }) => {
    await page.setViewportSize({ width, height: 900 })
    // The shared mocks do not cover this list.
    await page.route('**/api/vacancies', (route) => jsonValid(route, vacancySchema.array(), []))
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

// The redesigned lists of users and teams have their own controls instead of the shared toggle.
for (const width of [320, 375, 768]) {
  test(`${width}px: the status controls of the users and team lists`, async ({ asAdmin: page }) => {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, testId, role] of [
      ['/users', 'users-status-tabs', 'radio'],
      ['/team', 'team-status-tabs', 'tab'],
    ] as const) {
      await page.goto(path)
      const chips = page.getByTestId(testId).getByRole(role)
      await expect(chips, path).toHaveCount(3)
      for (const chip of await chips.all()) {
        const box = (await chip.boundingBox())!
        expect(Math.min(box.width, box.height), path).toBeGreaterThanOrEqual(44)
      }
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

test('a dialog opened from the profile menu gives focus back to the menu button on Esc', async ({
  asAdmin: page,
}) => {
  await page.goto(`/profile/${USERS.junior.id}`)
  const trigger = page.getByTestId('admin-actions-trigger')
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Архівувати' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('after a delete the focus goes to the next card', async ({ asAdmin: page }) => {
  const [first, second, third] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`)
  const vacancy = (id: string | undefined) => ({
    id,
    slug: id,
    title: id,
    domain: 'AI',
    seniority: 'SENIOR',
    employmentType: 'FULL_TIME',
    location: 'Kyiv',
    publishedAt: null,
    descriptionMd: 'text',
    status: 'DRAFT',
    closedAt: null,
    applicationsCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    translations: null,
    skills: null,
    experienceMonths: null,
    responsibilities: null,
    qualifications: null,
    jobBenefits: null,
    workHours: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
  })
  let list = [first, second, third].map(vacancy)
  await page.route('**/api/vacancies', (route) => jsonValid(route, vacancySchema.array(), list))
  await page.route(`**/api/vacancies/${first}`, (route) => {
    list = list.filter((v) => v.id !== first)
    return route.fulfill({ status: 204 })
  })
  await page.goto('/vacancies')
  await page.getByTestId(`vacancy-delete-${first}`).press('Enter')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Видалити' }).click()
  await expect(page.getByTestId(`vacancy-card-${first}`)).toHaveCount(0)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page.getByTestId(`vacancy-title-link-${second}`)).toBeFocused()
})
