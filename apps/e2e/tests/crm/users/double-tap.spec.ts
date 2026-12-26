/**
 * Real taps on a phone: what comes up under the finger does not take the second tap of a double one.
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect, USERS, API_RE, mockAuthAs } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { loadMessages, assertInCatalog } from '../../../fixtures/catalog'
import { archiveImpactSchema } from '../../../../../packages/shared/src/schemas/projects'

const HR = USERS.hr

let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })

async function doubleTap(page: Page, target: Locator, gap: number) {
  await expect(target).toBeInViewport({ ratio: 1 })
  const { x, y, width, height } = (await target.boundingBox())!
  const at = [x + width / 2, y + height / 2] as const
  await page.touchscreen.tap(...at)
  // The time between the two taps is what the case is about.
  await page.waitForTimeout(gap)
  await page.touchscreen.tap(...at)
}

function writesOf(page: Page) {
  const writes: { method: string; body: unknown }[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /\/api\/users\//.test(r.url()))
      writes.push({ method: r.method(), body: r.postDataJSON() })
  })
  return writes
}

for (const gap of [0, 100, 250, 450]) {
  test(`the question about the archive is not answered by a second tap after ${gap} ms`, async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.admin)
    await page.route(new RegExp(`${API_RE}/users/${HR.id}/archive-impact$`), (r) =>
      jsonValid(r, archiveImpactSchema, {
        type: 'user',
        role: 'HR',
        teamsCount: 0,
        pendingTransactions: [],
      }),
    )
    const writes = writesOf(page)
    await page.goto('/users')
    await page
      .getByTestId(`user-row-${HR.id}`)
      .getByRole('link')
      .first()
      .dispatchEvent('contextmenu')
    const item = page.getByRole('button', { name: assertInCatalog(uk, 'Архівувати користувача') })
    // The sheet of actions stands still before it is pressed.
    await item.click({ trial: true })
    await doubleTap(page, item, gap)

    const submit = page.getByTestId('archive-confirm-submit')
    await expect(page.getByTestId('archive-plain-confirm')).toBeVisible()
    await page.waitForTimeout(600)
    expect(writes).toEqual([])
    await expect(submit).toBeVisible()
    await submit.tap()
    await expect.poll(() => writes.map(({ method }) => method)).toEqual(['DELETE'])
  })
}

for (const gap of [100, 250, 450]) {
  test(`a second tap on «Зберегти» after ${gap} ms does not take the save back`, async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.junior)
    const writes = writesOf(page)
    await page.goto('/profile')
    await page.getByRole('button', { name: assertInCatalog(uk, 'Змінити контакти') }).tap()
    await page.getByLabel('Telegram').fill('@e2e_double_tap')
    const save = page.getByTestId('section-edit-save')
    await save.click({ trial: true })
    await doubleTap(page, save, gap)

    const undo = page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') })
    await expect(page.getByText(assertInCatalog(uk, 'Telegram збережено')).last()).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.waitForTimeout(600)
    expect(writes).toEqual([{ method: 'PATCH', body: { telegram: '@e2e_double_tap' } }])
    await undo.tap()
    await expect.poll(() => writes.length).toBe(2)
  })
}
