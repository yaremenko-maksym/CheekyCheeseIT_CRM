/**
 * Shared UI parts: the touch size of the small segmented toggle, the select focus ring, and where
 * the focus goes when a dialog closes: its opener, the menu of its opener, or the next row. Also the
 * look of a "Download" button that waits: it is aria-disabled, so it can keep the focus.
 */
import { documentSchema } from '../../../packages/shared/src/schemas/documents'
import { vacancySchema } from '../../../packages/shared/src/schemas/vacancies'
import { takesPress } from '../fixtures/double-press'
import { test, expect, USERS } from './fixtures'
import { jsonValid } from './fixtures/route-helpers'

const TABS = [
  ['/users', 'users-status-tabs'],
  ['/team', 'team-status-tabs'],
  ['/projects', 'projects-status-tabs'],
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

test('a select shows a 2px ring for the keyboard', async ({ asAdmin: page }) => {
  await page.goto('/users')
  const select = page.getByTestId('users-sort-key')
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

test('the email warning hands the focus on to the field the user was heading for', async ({
  asAdmin: page,
}) => {
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
  const email = page.getByTestId('user-dialog-email')
  await email.fill('senior-changed@cheekycheese.dev')
  await email.press('Tab')
  await page.getByTestId('email-change-confirm').press('Enter')
  await expect(page.getByTestId('email-change-warning')).toHaveCount(0)
  await expect(page.getByRole('dialog').locator(':focus')).toHaveCount(1)
  // The next field, not the email again: leaving it would open the warning once more.
  await expect(email).not.toBeFocused()
})

test('the email warning gives the focus to the edit dialog when no field was named', async ({
  asAdmin: page,
}) => {
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
  const email = page.getByTestId('user-dialog-email')
  await email.fill('senior-changed@cheekycheese.dev')
  // What Safari does for a click on a button: the focus leaves for nowhere.
  await email.evaluate((el) => el.blur())
  await page.getByTestId('email-change-confirm').press('Enter')
  await expect(page.getByTestId('email-change-warning')).toHaveCount(0)
  await expect(page.getByTestId('user-dialog')).toBeFocused()
})

test('a click outside straight from the changed email asks first and keeps the dialog', async ({
  asAdmin: page,
}) => {
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'PATCH') writes.push(r.url())
  })
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
  const dialog = page.getByTestId('user-dialog')
  await page.getByTestId('user-dialog-email').fill('senior-changed@cheekycheese.dev')
  await page.mouse.click(5, 5)
  const warning = page.getByTestId('email-change-warning')
  await expect(warning).toBeVisible()
  await warning.getByRole('button', { name: 'Скасувати' }).click()
  await expect(warning).toHaveCount(0)
  await expect(dialog).toBeFocused()
  await page.mouse.click(5, 5)
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual([])
})

test('Escape straight from the changed email asks first and keeps the dialog', async ({
  asAdmin: page,
}) => {
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
  const dialog = page.getByTestId('user-dialog')
  const email = page.getByTestId('user-dialog-email')
  await email.fill('senior-changed@cheekycheese.dev')
  await email.press('Escape')
  const warning = page.getByTestId('email-change-warning')
  await expect(warning).toContainText('senior-changed@cheekycheese.dev')
  await warning.getByRole('button', { name: 'Скасувати' }).click()
  await expect(warning).toHaveCount(0)
  await expect(email).toHaveValue(USERS.senior.email)
  await expect(dialog.getByTestId('dialog-close')).toBeFocused()
  await dialog.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('the corner X straight from the changed email asks first and keeps the dialog', async ({
  asAdmin: page,
}) => {
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
  const dialog = page.getByTestId('user-dialog')
  await page.getByTestId('user-dialog-email').fill('senior-changed@cheekycheese.dev')
  await dialog.getByTestId('dialog-close').click()
  const warning = page.getByTestId('email-change-warning')
  await expect(warning).toContainText('senior-changed@cheekycheese.dev')
  await warning.getByRole('button', { name: 'Скасувати' }).click()
  await expect(warning).toHaveCount(0)
  await dialog.getByTestId('dialog-close').click()
  await expect(dialog).toHaveCount(0)
})

test('the corner X closes a dialog with a wrong field at the first click', async ({
  asAdmin: page,
}) => {
  // High enough for the dialog to grow when the error line appears: that moved the X away.
  await page.setViewportSize({ width: 1440, height: 1300 })
  await page.goto('/finance')
  await page.getByRole('button', { name: 'Нова транзакція' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Витрата компанії або спільна з менеджером' }).click()
  await dialog.getByTestId('amount-currency-amount-input').fill('1 0')
  // Between the press and the release, as a hand does: the error line had the time to appear.
  await dialog.getByTestId('dialog-close').click({ delay: 100 })
  await expect(dialog).toHaveCount(0)
})

test.describe('a tap straight from the changed email', () => {
  test.use({ hasTouch: true })
  for (const name of ['Save', 'Cancel', 'the close button'] as const) {
    test(`on ${name} opens the warning first, and nothing is sent`, async ({ asAdmin: page }) => {
      const writes: string[] = []
      page.on('request', (r) => {
        if (r.method() === 'PATCH') writes.push(r.url())
      })
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
      const dialog = page.getByTestId('user-dialog')
      const email = page.getByTestId('user-dialog-email')
      await email.fill('senior-changed@cheekycheese.dev')
      const button = {
        Save: dialog.getByTestId('user-dialog-submit'),
        Cancel: dialog.getByText('Скасувати', { exact: true }),
        'the close button': dialog.getByTestId('dialog-close'),
      }[name]
      await button.tap()

      const warning = page.getByTestId('email-change-warning')
      await expect(warning).toContainText(USERS.senior.displayName)
      await expect(warning).toContainText(USERS.senior.email)
      await expect(warning).toContainText('senior-changed@cheekycheese.dev')
      await expect(dialog).toBeVisible()
      await warning.getByRole('button', { name: 'Скасувати' }).tap()
      await expect(warning).toHaveCount(0)
      await expect(dialog).toBeVisible()
      await expect(email).toHaveValue(USERS.senior.email)
      await expect(button).toBeFocused()
      expect(writes).toEqual([])
    })
  }
})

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

test('a "Download" button that waits looks disabled and keeps the focus', async ({
  asAdmin: page,
}) => {
  const id = '00000000-0000-4000-8000-000000000001'
  await page.route('**/api/documents', (route) =>
    jsonValid(route, documentSchema.array(), [
      {
        id,
        ownerId: USERS.admin.id,
        projectId: null,
        category: 'SCAN',
        name: 'scan.pdf',
        originalName: 'scan.pdf',
        thumbnailS3Key: null,
        sizeBytes: 1024,
        mimeType: 'application/pdf',
        uploadedBy: USERS.admin.id,
        uploadedByDisplayName: null,
        deletedAt: null,
        deletedBy: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]),
  )
  // The link never comes.
  await page.route(`**/api/documents/${id}/download`, () => undefined)
  await page.goto('/documents')
  // In a row the action is an item of the menu, which closes and hands the focus back.
  const menu = page.getByTestId('document-row-menu')
  const item = page.getByTestId('document-row-download')
  await menu.press('Enter')
  await item.press('Enter')
  await expect(item).toHaveCount(0)
  await expect(menu).toBeFocused()
  // The Enter that chose the item is over with the menu: the same key counts again half a second later.
  await (await takesPress(menu)).press('Enter')
  await expect(item).toHaveCSS('opacity', '0.5')
  await expect(item).toHaveCSS('pointer-events', 'none')
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  // In the details it waits for the preview.
  await page.getByTestId('document-row-title').click()
  const button = page.getByTestId('document-detail-download')
  await expect(button).toHaveCSS('opacity', '0.5')
  await expect(button).toHaveCSS('pointer-events', 'none')
  await button.focus()
  await expect(button).toBeFocused()
})
