import { expect, test, type Locator, type Page } from '@playwright/test'
import { loginViaApi } from './fixtures/api-helpers/auth'
import { SEED_EMAILS } from './fixtures/api-helpers/common'

const roles = {
  ADMIN: SEED_EMAILS.admin,
  SENIOR: SEED_EMAILS.seniorA,
  JUNIOR: SEED_EMAILS.juniorA,
  HR: SEED_EMAILS.hrA,
  DROP: 'marta.drop@cheekycheese.dev',
}

async function destinations(page: Page, mobile: boolean) {
  const chrome = page.getByTestId(mobile ? 'mobile-tab-bar' : 'desktop-sidebar')
  await expect(chrome).toBeVisible({ timeout: 30_000 })
  const links = await chrome
    .getByRole('link')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')))
  if (mobile) {
    await chrome.getByRole('button', { name: /^Ще/ }).click()
    links.push(
      ...(await page
        .getByTestId('more-sheet')
        .getByRole('link')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')))),
    )
  }
  return new Set([
    ...links.filter((path): path is string => path?.startsWith('/') === true),
    '/profile',
  ])
}

const dialogTriggers: Record<string, (content: Locator) => Locator> = {
  '/documents': (content) => content.getByTestId('documents-upload-button'),
  '/finance': (content) => content.getByTestId('finance-create-transaction-button'),
  '/interviews': (content) => content.getByRole('button', { name: 'Нова співбесіда' }),
  '/job-queue': (content) => content.getByTestId('job-queue-bookmarklet-open'),
  '/projects': (content) => content.getByRole('button', { name: 'Новий проєкт' }),
  '/team': (content) => content.getByRole('button', { name: 'Створити сеньйора' }),
  '/users': (content) => content.getByTestId('users-create-button'),
  '/vacancies': (content) => content.getByTestId('vacancy-create-button'),
}

for (const width of [375, 1440]) {
  test.describe(`legacy pages at ${width}px`, () => {
    test.use({
      viewport: { width, height: width === 375 ? 812 : 900 },
      contextOptions: { reducedMotion: 'reduce' },
    })
    for (const [role, email] of Object.entries(roles)) {
      test(`${role} can open legacy dialogs within the shell`, async ({ page }, info) => {
        test.skip(width === 1440 && info.project.name !== 'chromium')
        test.setTimeout(120_000)
        await loginViaApi(page, email)
        await page.goto('/pending')
        const paths = await destinations(page, width === 375)
        expect(paths.size).toBeGreaterThan(1)
        for (const path of paths) {
          await test.step(path, async () => {
            await page.goto(path)
            await expect(page).toHaveURL((url) =>
              path === '/' ? url.pathname === path : url.pathname.startsWith(path),
            )
            const content = page.getByTestId('app-content')
            await expect(content.locator(':scope > *').first()).toBeVisible({ timeout: 20_000 })
            // A route may still redirect once its data lands (DROP /team -> /team/<id>); let it
            // settle so the redirect cannot interrupt the next step's navigation.
            await page.waitForLoadState('networkidle')
            const dialog = page.getByRole('dialog').last()
            // Some routes open their first-run dialog by themselves (job-queue bookmarklet).
            if (!(await dialog.isVisible())) {
              const trigger = dialogTriggers[path]?.(content).first()
              if (!trigger || !(await trigger.isVisible())) return
              await trigger.click()
            }
            await expect(dialog).toBeVisible()
            await expect
              .poll(() =>
                dialog.evaluate((node) => {
                  const rect = node.getBoundingClientRect()
                  const viewport = window.visualViewport
                  const left = viewport?.offsetLeft ?? 0
                  const top = viewport?.offsetTop ?? 0
                  const right = left + (viewport?.width ?? window.innerWidth)
                  const bottom = top + (viewport?.height ?? window.innerHeight)
                  const tabBar = document.querySelector('[data-testid="mobile-tab-bar"]')
                  const availableBottom = Math.min(
                    bottom,
                    tabBar?.getBoundingClientRect().top ?? bottom,
                  )
                  return Math.max(
                    left - rect.left,
                    top - rect.top,
                    rect.right - right,
                    rect.bottom - availableBottom,
                  )
                }),
              )
              .toBeLessThanOrEqual(1)
            await page.keyboard.press('Escape')
            await expect(dialog).toBeHidden()
          })
        }
      })
    }
  })
}

for (const slow of [false, true]) {
  test(`pending content keeps its box during a ${slow ? 'slow' : 'fast'} load`, async ({
    page,
  }) => {
    await loginViaApi(page, SEED_EMAILS.admin)
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/api/pending', async (route) => {
      if (slow) await gate
      await route.fulfill({ json: { mine: [], proposedByMe: [] } })
    })
    await page.addInitScript(() => {
      const record = document.createElement('meta')
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="pending-loading"]')) {
          record.dataset.seen = 'true'
          if (!record.isConnected) document.head.append(record)
        }
      }).observe(document, { childList: true, subtree: true })
    })
    await page.goto('/pending')
    const shell = page.getByTestId('app-content')
    await expect(shell).toBeVisible()
    if (slow) await expect(page.getByTestId('pending-loading')).toBeVisible()
    const before = await page.getByTestId('pending-page').boundingBox()
    release()
    await expect(page.getByTestId('pending-empty')).toBeVisible()
    expect(before).not.toBeNull()
    expect(await page.getByTestId('pending-page').boundingBox()).toEqual(before)
    await expect(page.locator('meta[data-seen=true]')).toHaveCount(slow ? 1 : 0)
  })
}
