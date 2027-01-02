/**
 * A MANAGER's share of net profit on his profile: an ADMIN sees it, nobody else does (backlog 514).
 * Real API, no mocks: the rule lives in the API (`fields.managerShare`), a mocked profile would only
 * repeat what the test wrote into it.
 */

import { test, expect, type Page } from '@playwright/test'
import {
  acceptTosViaAPI,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  VALID_USDT_WALLET,
  loginViaApi,
} from './fixtures'
import { softCleanup } from './fixtures/finish-after-test'

const SHARE = 37

/** Opens a profile page and returns what the API answered for it. */
async function openProfile(page: Page, path: string, apiPath: string) {
  const answer = page.waitForResponse(
    (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === apiPath,
  )
  await page.goto(path)
  return answer
}

test('an ADMIN sees the share of a MANAGER on his profile, no other viewer does', async ({
  page,
}) => {
  test.setTimeout(60_000)
  const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const email = `e2e-mgr-share-${tag}@cheekycheese.dev`
  const card = page.getByTestId('profile-manager-share')

  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const created = await page.request.post(`${REAL_API_BASE}/api/users`, {
    data: {
      email,
      displayName: `E2E Manager Share ${tag}`,
      role: 'MANAGER',
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: VALID_USDT_WALLET,
      legalFullName: `E2E Manager Testovych ${tag}`,
      locale: 'uk',
      managerSharePercent: SHARE,
    },
  })
  expect(created.ok(), await created.text()).toBe(true)
  const body = (await created.json()) as { id?: string; user?: { id: string } }
  const id = body.id ?? body.user?.id ?? ''
  expect(id).not.toBe('')

  try {
    await test.step('ADMIN: the card shows the stored share', async () => {
      await openProfile(page, `/profile/${id}`, `/api/users/${id}`)
      await expect(card).toContainText(`${SHARE}%`)
    })

    await test.step('HR: the profile is refused, no share anywhere', async () => {
      await loginViaApi(page, SEED_EMAILS.hrA)
      const res = await openProfile(page, `/profile/${id}`, `/api/users/${id}`)
      expect(res.status()).toBe(403)
      expect(await res.text()).not.toContain('managerSharePercent')
      await expect(page.getByRole('heading', { name: 'Немає доступу до профілю' })).toBeVisible()
      await expect(card).toHaveCount(0)
    })

    await test.step('the MANAGER on his own profile: no share either', async () => {
      await loginViaApi(page, email)
      // a MANAGER signs no contract: accepting the ToS is his whole onboarding
      expect((await acceptTosViaAPI(page)).ok()).toBe(true)
      const res = await openProfile(page, '/profile', '/api/users/me')
      const { user } = (await res.json()) as { user: Record<string, unknown> }
      expect(user).toMatchObject({ id, role: 'MANAGER' })
      expect(user).not.toHaveProperty('managerSharePercent')
      // the card row is on the screen, so a missing share card is a real absence
      await expect(page.getByRole('heading', { name: 'Спосіб виплати' })).toBeVisible()
      await expect(card).toHaveCount(0)
    })
  } finally {
    await softCleanup('cleanup login', () => loginViaApi(page, SEED_ADMIN_EMAIL))
    const removed = await page.request.delete(`${REAL_API_BASE}/api/users/${id}`)
    // soft: a throw here would replace the failure of the test body
    expect.soft(removed.ok(), `cleanup of user ${id}: HTTP ${removed.status()}`).toBe(true)
  }
})
