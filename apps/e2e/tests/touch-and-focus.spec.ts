/**
 * Shared UI parts: the touch size of the small segmented toggle, the select focus ring, and where
 * the focus goes when a dialog closes: its opener, the menu of its opener, or the next row. Also the
 * look of a "Download" button that waits: it is aria-disabled, so it can keep the focus.
 */
import type { Locator, Page } from '@playwright/test'
import { adminActiveTransactionSchema } from '../../../packages/shared/src/schemas/admin'
import { documentSchema } from '../../../packages/shared/src/schemas/documents'
import { totalEarnedSchema } from '../../../packages/shared/src/schemas/finance/payout'
import { vacancySchema } from '../../../packages/shared/src/schemas/vacancies'
import { test, expect, USERS } from './fixtures'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'
import { API_RE, jsonValid } from './fixtures/route-helpers'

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
    // An empty list: the shared package has no transaction schema, and no row is needed here.
    await page.route(
      new RegExp(`${API_RE}/users/${USERS.senior.id}/transactions(\\?.*)?$`),
      (route) => jsonValid(route, adminActiveTransactionSchema.array().max(0), []),
    )
    // Not mocked, the real API answers 401 and the app leaves for the sign-in.
    await page.route(
      new RegExp(`${API_RE}/balances/total-earned/${USERS.senior.id}(\\?.*)?$`),
      (route) =>
        jsonValid(route, totalEarnedSchema, {
          userId: USERS.senior.id,
          role: 'SENIOR',
          totalEarned: 0,
          currency: 'USD',
          breakdown: {},
        }),
    )
    await page.goto(`/profile/${USERS.senior.id}`)
    const sections = page.getByRole('navigation', {
      name: assertInCatalog(uk, 'Розділи профілю'),
    })
    await tall(sections.getByRole('button'))
    await page.setViewportSize({ width: 375, height: 812 })
    const contacts = page.getByTestId('profile-contacts').getByRole('link')
    await tall(contacts)
    // A value on two lines keeps the room under it that a value on one line has.
    await page.setViewportSize({ width: 320, height: 812 })
    const under = (link: Locator) =>
      link.evaluate((el) => {
        const text = document.createRange()
        text.selectNodeContents(el)
        const row = el.closest('dl > div')!.getBoundingClientRect()
        return Math.round(row.bottom - text.getBoundingClientRect().bottom)
      })
    const oneLine = await under(contacts.first())
    await contacts.first().evaluate((el) => {
      el.textContent = `${'oleksandra.'.repeat(4)}@example.com`
    })
    expect((await contacts.first().boundingBox())!.height).toBeGreaterThan(44)
    expect(await under(contacts.first())).toBe(oneLine)
    await page.goto(`/profile/${USERS.senior.id}?tab=finance`)
    await page.getByRole('searchbox', { name: assertInCatalog(uk, 'Пошук') }).fill('немає такого')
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

// #1846 in the redesigned form: the question about a new email comes with the save, not with leaving
// the field, so every other way out meets the question about unsaved changes instead.
const changeEmail = async (page: Page) => {
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'PATCH') writes.push(r.url())
  })
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
  const email = page.getByTestId('user-dialog-email')
  await expect(email).toBeEnabled()
  await email.fill('senior-changed@cheekycheese.dev')
  return { email, writes, dialog: page.getByTestId('user-dialog') }
}

test('leaving a changed email asks nothing: the focus goes on to the next field', async ({
  asAdmin: page,
}) => {
  const { email, dialog } = await changeEmail(page)
  await email.press('Tab')
  await expect(page.getByTestId('email-change-warning')).toHaveCount(0)
  await expect(dialog.locator(':focus')).toHaveCount(1)
  await expect(email).not.toBeFocused()
})

test('the email warning gives the focus to the edit dialog when no field was named', async ({
  asAdmin: page,
}) => {
  const { email, writes, dialog } = await changeEmail(page)
  // What Safari does for a click on a button: the focus leaves for nowhere.
  await email.evaluate((el) => el.blur())
  await page.getByTestId('user-dialog-submit').dispatchEvent('click')
  // The rest of a double press is no answer: the question takes one half a second later.
  await expect(page.getByTestId('email-change-warning-act')).toBeEnabled()
  await page.getByTestId('email-change-warning-safe').press('Enter')
  await expect(page.getByTestId('email-change-warning')).toHaveCount(0)
  await expect(dialog).toBeFocused()
  expect(writes).toEqual([])
})

test('a click outside straight from the changed email asks first and keeps the dialog', async ({
  asAdmin: page,
}) => {
  const { email, writes, dialog } = await changeEmail(page)
  await page.mouse.click(5, 5)
  const question = page.getByTestId('user-dialog-leave')
  await expect(question).toBeVisible()
  await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
  await page.getByTestId('user-dialog-leave-safe').click()
  await expect(question).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await expect(dialog.locator(':focus').or(dialog.and(page.locator(':focus')))).toHaveCount(1)
  await expect(email).toHaveValue('senior-changed@cheekycheese.dev')
  await page.mouse.click(5, 5)
  await page.getByTestId('user-dialog-leave-act').click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual([])
})

test('Escape straight from the changed email asks first and keeps the dialog', async ({
  asAdmin: page,
}) => {
  const { email, writes, dialog } = await changeEmail(page)
  await email.press('Escape')
  const question = page.getByTestId('user-dialog-leave')
  await expect(question).toBeVisible()
  await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
  await page.getByTestId('user-dialog-leave-safe').click()
  await expect(question).toHaveCount(0)
  await expect(email).toHaveValue('senior-changed@cheekycheese.dev')
  await expect(email).toBeFocused()
  await email.press('Escape')
  await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
  await page.getByTestId('user-dialog-leave-act').click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual([])
})

test('the corner X straight from a wrong email asks at the first click', async ({
  asAdmin: page,
}) => {
  const { email, writes, dialog } = await changeEmail(page)
  await email.fill('senior-changed')
  // Between the press and the release, as a hand does: the error line had the time to appear.
  await dialog.getByTestId('dialog-close').click({ delay: 100 })
  await expect(page.getByTestId('user-dialog-leave')).toBeVisible()
  await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
  await page.getByTestId('user-dialog-leave-act').click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual([])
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
  test('on Save opens the warning first, and nothing is sent', async ({ asAdmin: page }) => {
    const { email, writes, dialog } = await changeEmail(page)
    const button = dialog.getByTestId('user-dialog-submit')
    await button.tap()
    const warning = page.getByTestId('email-change-warning')
    await expect(warning).toContainText(USERS.senior.displayName)
    await expect(warning).toContainText(USERS.senior.email)
    await expect(warning).toContainText('senior-changed@cheekycheese.dev')
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('email-change-warning-act')).toBeEnabled()
    await page.getByTestId('email-change-warning-safe').tap()
    await expect(warning).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(email).toHaveValue(USERS.senior.email)
    await expect(button).toBeFocused()
    expect(writes).toEqual([])
  })

  for (const [name, testId] of [
    ['Cancel', 'user-dialog-cancel'],
    ['the close button', 'dialog-close'],
  ] as const) {
    test(`on ${name} asks about the unsaved changes, and nothing is sent`, async ({
      asAdmin: page,
    }) => {
      const { writes, dialog } = await changeEmail(page)
      const button = dialog.getByTestId(testId)
      await button.tap()
      const question = page.getByTestId('user-dialog-leave')
      await expect(question).toBeVisible()
      await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
      await page.getByTestId('user-dialog-leave-safe').tap()
      await expect(question).toHaveCount(0)
      await expect(dialog).toBeVisible()
      await expect(button).toBeFocused()
      expect(writes).toEqual([])
    })
  }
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
  for (const [view, testId] of [
    ['documents-view-grid', 'document-download'],
    ['documents-view-list', 'document-row-download'],
  ] as const) {
    await page.getByTestId(view).click()
    const button = page.getByTestId(testId)
    await button.press('Enter')
    await expect(button, view).toHaveCSS('opacity', '0.5')
    await expect(button, view).toHaveCSS('pointer-events', 'none')
    await expect(button, view).toBeFocused()
  }
  // In the details it waits for the preview.
  await page.getByTestId('document-row-title').click()
  const button = page.getByTestId('document-detail-download')
  await expect(button).toHaveCSS('opacity', '0.5')
  await expect(button).toHaveCSS('pointer-events', 'none')
  await button.focus()
  await expect(button).toBeFocused()
})
