/**
 * Shared UI parts: the touch size of the small segmented toggle, the select focus ring, and where
 * the focus goes when a dialog closes: its opener, the menu of its opener, or the next row.
 */
import type { Locator } from '@playwright/test'
import { vacancySchema } from '../../../packages/shared/src/schemas/vacancies'
import { test, expect, USERS } from './fixtures'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'
import { jsonValid } from './fixtures/route-helpers'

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

// DS-L-1 (PR #1857): the controls of the profile are 44 px tall for a finger, on an iPad too.
test.describe('the profile under a finger', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true })

  const heights = async (controls: Locator) =>
    Promise.all((await controls.all()).map(async (one) => (await one.boundingBox())!.height))
  const tall = async (controls: Locator) => {
    await expect(controls.first()).toBeVisible()
    for (const height of await heights(controls)) expect(height).toBeGreaterThanOrEqual(44)
  }

  test('the sections beside the profile, the contacts and «Скинути»', async ({ asAdmin: page }) => {
    const uk = await loadMessages('uk')
    await page.goto(`/profile/${USERS.senior.id}`)
    const sections = page.getByRole('navigation', {
      name: assertInCatalog(uk, 'Розділи профілю'),
    })
    await tall(sections.getByRole('button'))
    await page.setViewportSize({ width: 375, height: 812 })
    await tall(page.getByTestId('profile-contacts').getByRole('link'))
    await page.goto(`/profile/${USERS.senior.id}?tab=finance`)
    await page.getByRole('textbox', { name: assertInCatalog(uk, 'Пошук') }).fill('немає такого')
    await tall(page.getByRole('button', { name: assertInCatalog(uk, 'Скинути') }))
  })

  test('«Повторити» of the notification settings', async ({ asAdmin: page }) => {
    test.slow()
    await page.route('**/api/notifications/preferences', (route) => route.abort())
    await page.goto('/profile?tab=notifications')
    const failed = page.getByTestId('notification-settings-error')
    await expect(failed).toBeVisible({ timeout: 20_000 })
    await tall(failed.getByRole('button'))
  })
})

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
