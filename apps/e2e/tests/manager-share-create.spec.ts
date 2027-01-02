/**
 * manager-share-create.spec.ts — task-manager-share-slider, AC 6 + AC 10.
 *
 * A MANAGER has no salary and no contract: the ADMIN create dialog shows a share-of-net-profit
 * slider in place of the salary, ends in one step, and sends the share in the same POST /users.
 *
 * Pattern: REAL stack. `loginViaApi` plants a real JWT cookie; the stored value is read back from
 * the live API, so a backend that dropped the share cannot be masked by a fixture. Needs a running
 * API + web pair against a SCRATCH database, never `crm_db` (`live-db-access.md`); see
 * `tests/fixtures/api-helpers/common.ts` for the four env vars.
 */
import type { Page, Request } from '@playwright/test'
import {
  test,
  expect,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  VALID_USDT_WALLET,
  loginViaApi,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { softCleanup } from './fixtures/finish-after-test'

/** One run must not collide with the next: every created manager gets its own address. */
function uniqueEmail(tag: string): string {
  return `e2e.mgrshare.${tag}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}@cheekycheese.dev`
}

/** Archives a user created by a test, so the next run starts from the same state. */
async function archiveUserViaApi(page: Page, id: string): Promise<void> {
  await softCleanup('cleanup: archive the created manager', async () => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const res = await page.request.delete(`${REAL_API_BASE}/api/users/${id}`)
    expect(res.status()).toBeLessThan(400)
  })
}

async function openCreateAsManager(page: Page, email: string): Promise<void> {
  const uk = await loadMessages('uk')
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  await page.goto('/users')
  await expect(page.getByTestId('users-list')).toBeVisible()
  await page.getByTestId('users-create-button').click()
  await page.getByPlaceholder('user@cheekycheese.dev').fill(email)
  await page.getByTestId('user-dialog-name').fill('Manager Share E2E')
  await page.getByTestId('user-dialog-role-trigger').click()
  await page.getByRole('option', { name: assertInCatalog(uk, 'Менеджер') }).click()
}

const shareSlider = (page: Page) =>
  page.getByRole('slider', { name: 'Частка менеджера у відсотках' })

test.describe('MANAGER create — share of net profit instead of a salary', () => {
  test('ADMIN creates a MANAGER at 40 %: one POST, the share is stored, no contract request', async ({
    page,
  }) => {
    const contractRequests: string[] = []
    const track = (req: Request) => {
      // API calls only: the dev server also serves source modules whose paths say "contract".
      const { pathname } = new URL(req.url())
      if (pathname.startsWith('/api/') && pathname.includes('contract'))
        contractRequests.push(req.url())
    }

    await openCreateAsManager(page, uniqueEmail('create'))
    // A MANAGER signs no contract (owner 2026-12-09), so the dialog asks no legal name.
    await expect(page.getByTestId('user-dialog-legal-full-name')).toHaveCount(0)
    // A MANAGER is not USDT-only, so the payout method starts on the FOP tab.
    await page.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
    await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

    // One step: no wizard, no salary, the slider starts at 0.
    await expect(page.getByTestId('wizard-next-btn')).toHaveCount(0)
    await expect(page.getByTestId('amount-currency-amount-input')).toHaveCount(0)
    await expect(shareSlider(page)).toHaveValue('0')

    // Only the create itself is watched for contract calls: the list page may read others.
    page.on('request', track)
    await shareSlider(page).fill('40')
    const created = page.waitForResponse(
      (res) => /\/api\/users(\?|$)/.test(res.url()) && res.request().method() === 'POST',
    )
    await page.getByTestId('user-dialog-submit').click()
    const response = await created
    expect(response.status(), 'POST /users').toBeLessThan(400)
    const id = ((await response.json()) as { id: string }).id
    try {
      await expect(page.getByTestId('user-dialog-submit')).toHaveCount(0)
      page.off('request', track)
      expect(contractRequests).toEqual([])

      const profile = await page.request.get(`${REAL_API_BASE}/api/users/${id}`)
      expect(profile.status()).toBe(200)
      const body = (await profile.json()) as {
        user: { role: string; managerSharePercent?: number | null; monthlySalary?: unknown }
      }
      expect(body.user.role).toBe('MANAGER')
      expect(body.user.managerSharePercent).toBe(40)
    } finally {
      page.off('request', track)
      await archiveUserViaApi(page, id)
    }
  })

  for (const width of [375, 768, 1440]) {
    test(`the MANAGER create dialog fits at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await openCreateAsManager(page, uniqueEmail(`w${width}`))
      await expect(shareSlider(page)).toBeVisible()

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, 'no horizontal page scroll').toBeLessThanOrEqual(0)
      const box = await shareSlider(page).boundingBox()
      expect(box, 'the slider has a box').not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      await shareSlider(page).scrollIntoViewIfNeeded()
      await expect(page.getByRole('listbox')).toHaveCount(0)
      const runId = process.env['GITHUB_RUN_ID'] ?? 'local'
      await page.screenshot({ path: `/tmp/autotest-${runId}/manager-share-${width}.png` })
    })
  }

  test('at 375px every split-bar label fits inside its segment', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 900 })
    await openCreateAsManager(page, uniqueEmail('labels'))
    // 12 is where a segment first renders its labelled form; 50 and 88 cover the middle and the far side.
    for (const share of [12, 50, 88]) {
      await shareSlider(page).fill(String(share))
      for (const [pct, title] of [
        [share, `${share}% менеджера`],
        [100 - share, `${100 - share}% компанії`],
      ] as const) {
        const segment = page.getByTitle(title, { exact: true })
        await expect(segment).toBeVisible()
        // innerText skips the `display:none` form, so an empty or hidden label fails here, not just the clip check.
        await expect(segment, `label "${title}" renders its text`).toHaveText(
          new RegExp(`^${pct}\\s?%`),
          { useInnerText: true },
        )
        // The segment animates its width, so measure it at rest.
        const { scrollWidth, clientWidth } = await segment.evaluate(async (el) => {
          await Promise.allSettled(el.getAnimations().map((a) => a.finished))
          return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }
        })
        expect(scrollWidth, `label "${title}" is not clipped`).toBeLessThanOrEqual(clientWidth)
      }
    }
  })
})
