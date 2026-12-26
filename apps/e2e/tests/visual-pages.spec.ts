/**
 * A picture of a few stable pages at 1440 and 375, compared with the committed image.
 *
 * The images are made by the CI browser on Linux, so outside CI this spec is skipped on other
 * systems; in CI it always runs. There a missing image fails (`updateSnapshots` in `playwright.config.ts`), and every failed comparison
 * leaves the new picture in `test-results/visual-new/`, which the CI job uploads. How to update
 * the images: `apps/e2e/COVERAGE.md`.
 */
import { basename, resolve } from 'node:path'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { DESKTOP, PHONE, pinAfterLoad, pinBeforeLoad } from '../fixtures/pinned-page'
import { settled } from '../fixtures/settled'
import { expect, mockAuthAs, PROJECTS, test } from './fixtures'
import { mockRolePages, openRolePage, PROJECT_ID, ROLE_USERS } from './fixtures/role-pages'

test.skip(
  !process.env['CI'] && process.platform !== 'linux',
  'visual-pages: the images are Linux images made by CI, so on this system nothing is compared',
)

test.use({ timezoneId: 'Europe/Kyiv', locale: 'uk-UA', colorScheme: 'dark' })

const TOLERANCE = { threshold: 0, maxDiffPixels: 0 }

/*
 * Each function below opens its page, proves that the page's own content is there (so an empty
 * page or an error never becomes an image), and says what to take.
 */
/** No mock answers here, so the app is signed out. */
async function login(page: Page): Promise<Page> {
  await page.goto('/login')
  await expect(page.getByTestId('login-google-button')).toBeVisible()
  // a dev server lists real accounts here: that must never reach a committed image
  await expect(page.getByTestId('dev-login-section')).toHaveCount(0)
  return page
}

async function usersList(page: Page): Promise<Page> {
  await mockRolePages(page, 'ADMIN')
  await openRolePage(page, 'ADMIN', '/users')
  return page
}

async function financeCreateDialog(page: Page): Promise<Page> {
  await mockRolePages(page, 'ADMIN')
  await openRolePage(page, 'ADMIN', '/finance')
  await page.getByTestId('finance-create-transaction-button').click()
  const sheet = page.getByTestId('create-transaction-dialog')
  await expect(sheet.getByTestId('create-transaction-kind-trigger')).toBeVisible()
  await expect(sheet.getByTestId('receipt-block')).toBeVisible()
  await expect(sheet.getByTestId('create-transaction-submit')).toBeVisible()
  return page
}

async function projectDetail(page: Page): Promise<Page> {
  await mockRolePages(page, 'ADMIN')
  await page.goto(`/projects/${PROJECT_ID}`)
  const company = PROJECTS[0]!.companyName
  await expect(page.getByRole('heading', { level: 1, name: company })).toBeVisible()
  await expect(page.locator('#app-content a[href^="/profile/"]').first()).toBeVisible()
  return page
}

async function pendingEmpty(page: Page): Promise<Page> {
  await mockAuthAs(page, ROLE_USERS.JUNIOR)
  await page.goto('/pending')
  await expect(page.getByTestId('pending-empty')).toBeVisible()
  return page
}

/** The sidebar at 1440, the «Ще» sheet at 375. */
async function shell(page: Page, width: number): Promise<Page | Locator> {
  await mockRolePages(page, 'ADMIN')
  await openRolePage(page, 'ADMIN', '/users')
  if (width === DESKTOP) return page.getByTestId('desktop-sidebar')
  await page.getByTestId('tab-more').click()
  await expect(page.getByTestId('more-sheet').getByRole('link').first()).toBeVisible()
  return page
}

const PICTURES: Record<string, (page: Page, width: number) => Promise<Page | Locator>> = {
  login,
  'users-list': usersList,
  'finance-create-dialog': financeCreateDialog,
  'project-detail': projectDetail,
  'pending-empty': pendingEmpty,
  shell,
}

async function show(page: Page, name: string, width: number): Promise<Page | Locator> {
  // registered first, so every mock wins over it: no picture depends on an API that answers
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (r) => r.abort(),
  )
  await pinBeforeLoad(page, width)
  const target = await PICTURES[name]!(page, width)
  await pinAfterLoad(page)
  await settled(page)
  return target
}

/** The picture to commit, taken as the compared one is: two equal shots in a row. */
async function writeShot(target: Page | Locator, path: string): Promise<void> {
  const options = { animations: 'disabled', caret: 'hide', scale: 'css' } as const
  let previous = await target.screenshot(options)
  await expect
    .poll(
      async () => {
        const next = await target.screenshot({ ...options, path })
        const same = next.equals(previous)
        previous = next
        return same
      },
      { message: 'the page never gave the same picture twice', intervals: [100, 250, 500] },
    )
    .toBe(true)
}

async function compare(target: Page | Locator, name: string, info: TestInfo): Promise<void> {
  try {
    await expect(target as Page).toHaveScreenshot(name, TOLERANCE)
  } catch (error) {
    // with updates off Playwright writes no picture for a missing image, and CI has to upload one
    const file = basename(info.snapshotPath(name))
    await writeShot(target, resolve(info.project.outputDir, 'visual-new', file)).catch(() => {})
    throw error
  }
}

for (const width of [DESKTOP, PHONE]) {
  for (const name of Object.keys(PICTURES)) {
    test(`visual: ${name} at ${width}`, async ({ page }, info) => {
      const target = await show(page, name, width)
      await expect(page.locator('.animate-pulse').filter({ visible: true })).toHaveCount(0)
      await compare(target, `${name}-${width}.png`, info)
    })
  }
}

test('visual: the comparison fails when one button moves its label by 2px', async ({
  page,
}, info) => {
  await show(page, 'login', DESKTOP)
  const image = `login-${DESKTOP}.png`
  // the same page matches first, so the style below is the only difference
  await compare(page, image, info)
  await page.addStyleTag({
    content: '[data-testid="login-google-button"] { padding-left: 36px !important; }',
  })
  await expect(page).not.toHaveScreenshot(image, TOLERANCE)
})
