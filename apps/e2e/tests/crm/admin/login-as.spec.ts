/**
 * Redesign v2, Task 7.2: the list of accounts to log in as, and the question before it, on every
 * width. What happens to the session is proven by the unit tests and by the integration specs of the
 * API: here the server only holds the request or refuses it.
 */
import { expect } from '@playwright/test'
import { API_GLOB, USERS, test } from '../../fixtures'
import { centre, expectQuietStart, HANDS, takesPress } from '../../../fixtures/double-press'
import { userProfileSchema } from '../../../../../packages/shared/src/schemas/users'
import { expectNoAdminOverflow } from '../../../fixtures/viewport'
import { jsonValid } from '../../fixtures/route-helpers'
import { profileUser } from '../../fixtures/view-builders'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'

const { senior, junior } = USERS

test('the rows stand on one grid on every width, with 44 px targets for touch', async ({
  asAdmin: page,
}) => {
  await page.goto('/admin/login-as')
  const names = page.getByTestId('login-as-list').getByRole('listitem')
  await expect(names.first()).toBeVisible()
  for (const [width, target] of [
    [1440, 24],
    [1024, 24],
    [768, 44],
    [375, 44],
    [320, 44],
  ] as const) {
    await page.setViewportSize({ width, height: 900 })
    await expectNoAdminOverflow(page)
    const buttons = await names.getByRole('button').all()
    const boxes = await Promise.all(buttons.map(async (button) => (await button.boundingBox())!))
    expect(new Set(boxes.map((box) => `${box.x} ${box.width}`)).size).toBe(1)
    expect(Math.min(...boxes.map((box) => box.height))).toBeGreaterThanOrEqual(target)
    const page760 = (await page.getByTestId('login-as-page').boundingBox())!
    expect(page760.width).toBeLessThanOrEqual(760)
  }
})

for (const width of [375, 1440]) {
  test(`${width}: the question sends one request, keeps its size and stays until the answer`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    // A dialog that is still growing has no size to compare with.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const sent: unknown[] = []
    let refuse = () => {}
    const held = new Promise<void>((done) => (refuse = done))
    await page.route(`${API_GLOB}/auth/impersonate`, async (route) => {
      sent.push(route.request().postDataJSON())
      await held
      return jsonValid(
        route,
        apiErrorEnvelopeSchema,
        { statusCode: 404, code: 'USER_NOT_FOUND', message: 'User not found' },
        404,
      )
    })
    await page.goto('/admin/login-as')
    await page.getByTestId('login-as-search').fill(junior.email)
    await expect(page.getByTestId(`login-as-row-${senior.id}`)).toHaveCount(0)
    const row = page.getByRole('button', { name: `Увійти як ${junior.displayName}` })
    await row.click()
    const question = page.getByRole('dialog', { name: `Увійти як «${junior.displayName}»?` })
    const ok = question.getByTestId('login-as-confirm-ok')
    await expect(ok).toBeInViewport({ ratio: 1 })
    await expect(question).toHaveAttribute('data-state', 'open')
    // A font that arrives between the two measurements changes the size by itself.
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const width0 = (await ok.boundingBox())!.width
    await (await takesPress(ok)).dblclick()
    await expect(ok).toHaveAttribute('aria-busy', 'true')
    expect((await ok.boundingBox())!.width).toBe(width0)
    await page.keyboard.press('Escape')
    await expect(question).toBeVisible()
    await expectNoAdminOverflow(page)
    refuse()
    await expect(question).toBeHidden()
    await expect(page.getByText('Не вдалося увійти:')).toBeVisible()
    await expect(row).toBeFocused()
    await expect(page).toHaveURL(/\/admin\/login-as$/)
    expect(sent).toEqual([{ userId: junior.id }])
  })
}

for (const { viewport, hasTouch } of HANDS)
  test.describe(`${viewport.width}: a second press on a row`, () => {
    test.use({ viewport, hasTouch })
    test('does not answer the question', async ({ asAdmin: page }) => {
      const sent: string[] = []
      await page.route(`${API_GLOB}/auth/impersonate`, (route) => {
        sent.push(route.request().method())
        return route.abort('connectionreset')
      })
      test.slow()
      const question = page.getByRole('dialog', { name: `Увійти як «${junior.displayName}»?` })
      await expectQuietStart(page, hasTouch, {
        open: async () => {
          await page.goto('/admin/login-as')
          const opener = page.getByTestId(`login-as-btn-${junior.id}`)
          await opener.waitFor()
          return centre(opener)
        },
        question,
        answer: question.getByTestId('login-as-confirm-ok'),
        writes: sent,
      })
    })
  })

for (const width of [320, 360, 375])
  test(`${width}: a long email is one cut line, and a loaded row is as high as its grey one`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    const email = 'a.very_long.name_of.a_person@mail.of.a-long.example.com'
    await page.route(`${API_GLOB}/users`, async (route) => {
      await held
      return jsonValid(route, userProfileSchema.array(), [
        profileUser({ ...senior, email }),
        profileUser(junior),
      ])
    })
    await page.goto('/admin/login-as')
    const list = page.getByTestId('login-as-list')
    const grey = list.locator('[aria-hidden]').first()
    await expect(grey).toBeVisible()
    const before = (await grey.boundingBox())!.height
    answer()
    const row = page.getByTestId(`login-as-row-${senior.id}`)
    await expect(row).toBeVisible()
    const line = row.getByText('a.very_long')
    const cut = await line.evaluate((el) => ({
      high: el.getBoundingClientRect().height,
      cut: el.scrollWidth > el.clientWidth,
      end: getComputedStyle(el).textOverflow,
    }))
    expect(cut).toEqual({ high: 18, cut: true, end: 'ellipsis' })
    expect(Math.abs((await row.boundingBox())!.height - before)).toBeLessThanOrEqual(1)
  })
