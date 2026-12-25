/**
 * Redesign v2, Task 7.1: the integrations and the company details on every width. What the server
 * does is proven elsewhere (`admin-company-details.spec.ts` runs against the real one).
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { API_GLOB, test } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import {
  expectNoAdminOverflow,
  heightsOnEveryWidth,
  resizeTo,
  SCROLLBARS,
  setScrollbar,
} from '../../../fixtures/viewport'
import {
  companyDetailsResponseSchema,
  type CompanyDetailsResponse,
} from '../../../../../packages/shared/src/schemas/company-details'
import {
  meetingRecorderConnectionSchema,
  meetingRecorderMediaTokenResponseSchema,
  type MeetingRecorderConnectionDto,
} from '../../../../../packages/shared/src/schemas/meeting-recorder'

const ID = '11111111-1111-4111-8111-111111111111'
const AT = '2026-12-04T16:20:00.000Z'
// The shape the schema asks for, and nothing a server ever gave out.
const TOKEN = `mrmt_${'a'.repeat(43)}`

const CONNECTION: MeetingRecorderConnectionDto = {
  id: ID,
  name: 'Співбесіди, офіс',
  enabled: true,
  secretSet: true,
  mediaProvisioned: true,
  mediaTokenUpdatedAt: AT,
  expectedSource: null,
  signingSecretUpdatedAt: AT,
  lastVerifiedAt: AT,
  lastEventAt: null,
  createdAt: AT,
  updatedAt: AT,
  webhookPath: `/api/integrations/meeting-recorder/${ID}/webhook`,
}
const CONNECTIONS_URL = `${API_GLOB}/integrations/meeting-recorder/connections`

const serveConnections = (page: Page) =>
  page.route(CONNECTIONS_URL, (route) =>
    jsonValid(route, meetingRecorderConnectionSchema.array(), [
      CONNECTION,
      { ...CONNECTION, id: ID.replace(/^1/, '2'), name: 'Демо-кімната', secretSet: false },
    ]),
  )
const serveCompany = (page: Page, over: Partial<CompanyDetailsResponse> = {}) =>
  page.route(`${API_GLOB}/company-details`, (route) =>
    jsonValid(route, companyDetailsResponseSchema, {
      companyName: 'Test Company',
      companyLegalName: 'Test Company LLC',
      companyAddress: '1 Test Street',
      companyCountry: 'Testland',
      companyContactEmail: 'contracts@example.com',
      companyRegNumber: 'TEST-REG-000',
      companyVat: '',
      companyBank: 'Test Bank\nAccount TEST-000',
      companyAuthorityBasis: '',
      version: 3,
      updatedAt: AT,
      ...over,
    }),
  )

const box = async (locator: Locator) => (await locator.boundingBox())!

const SIZES = [
  [1440, 900],
  [1024, 768],
  [768, 1024],
  [375, 812],
  [320, 640],
] as const

for (const bar of SCROLLBARS) {
  test(`the connections keep their values in one column on every width, scrollbar ${bar}`, async ({
    asAdmin: page,
  }) => {
    await serveConnections(page)
    await page.goto('/admin/integrations')
    await setScrollbar(page, bar)
    const cards = page.getByTestId('connection-card')
    await expect(cards).toHaveCount(2)
    await expect(page.getByTestId('admin-content').getByRole('heading', { level: 2 })).toHaveText(
      'Інтеграції',
    )
    for (const [width, height] of SIZES) {
      await resizeTo(page, width, height)
      await expectNoAdminOverflow(page)
      expect((await box(cards.first())).width).toBeLessThanOrEqual(760)
      const values = await Promise.all((await cards.getByRole('definition').all()).map(box))
      expect(values).toHaveLength(10)
      // On a phone the address stands under its name, over the whole card.
      const inColumn = values.filter((_, i) => width >= 640 || i % 5 > 0)
      expect(new Set(inColumn.map(({ x }) => x)).size).toBe(1)
      // As wide as the inside of the card, in the column less the names (112 px and a gap of 16).
      const inside = await cards.first().evaluate((card) => {
        const { paddingLeft, paddingRight } = getComputedStyle(card)
        return card.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      })
      const missing = values.map(
        (value) => inside - value.width - (inColumn.includes(value) ? 128 : 0),
      )
      expect(Math.max(...missing.map(Math.abs))).toBeLessThanOrEqual(0.5)
      // Polled: a button changes its height over 150 ms when the width crosses a breakpoint.
      const target = width < 1024 ? 44 : 36
      await expect
        .poll(async () => {
          const buttons = await Promise.all((await cards.getByRole('button').all()).map(box))
          return Math.min(...buttons.flatMap((one) => [one.width, one.height]))
        })
        .toBeGreaterThanOrEqual(target)
      const add = page.getByRole('button', { name: 'Додати підключення' })
      await expect.poll(async () => (await box(add)).height).toBe(target)
    }
  })
}

for (const bar of SCROLLBARS) {
  test(`nothing jumps when the connections arrive, with an address as long as the real one, scrollbar ${bar}`, async ({
    asAdmin: page,
  }) => {
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    await serveConnections(page)
    await page.route(CONNECTIONS_URL, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto('/admin/integrations')
    await setScrollbar(page, bar)
    const skeleton = page.getByRole('status', { name: 'Завантаження' })
    await expect(skeleton).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => null))
    // Both states get the origin: a page shows its own one, so the two addresses are equally long.
    const heights = async (rows: Locator) => {
      const address = rows.first().locator('code')
      await address.evaluate((code) => {
        code.textContent = code.textContent!.replace(
          location.origin,
          'https://crm.site.example.test',
        )
      })
      await expect(address).toHaveText(/^https:.{102}$/)
      // The head of the card first, then its rows.
      return rows.evaluateAll((all) => {
        const top = (el: Element) => el.getBoundingClientRect().top
        const head = top(all[0]!) - top(all[0]!.closest('.rounded-xl')!)
        return [head, ...all.map((row) => row.getBoundingClientRect().height)].map(Math.round)
      })
    }
    const before: number[][] = []
    for (const [width, height] of SIZES) {
      await resizeTo(page, width, height)
      before.push((await heights(skeleton.locator('.divide-y > div'))).slice(0, 6))
    }
    answer()
    const card = page.getByTestId('connection-card').first()
    await expect(card).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const after: number[][] = []
    for (const [width, height] of SIZES) {
      await resizeTo(page, width, height)
      after.push(await heights(card.locator('.divide-y > div')))
    }
    expect(after).toEqual(before)
  })
}

for (const width of [375, 1440]) {
  test(`${width}: a question opened by keyboard has the focus on its cancel, and gives it back`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serveConnections(page)
    await page.goto('/admin/integrations')
    const menu = page.getByRole('button', { name: 'Дії з підключенням' }).first()
    await menu.focus()
    await page.keyboard.press('Enter')
    await page
      .getByRole(width < 640 ? 'button' : 'menuitem', { name: 'Замінити media token' })
      .press('Enter')
    const question = page.getByRole('alertdialog', { name: 'Замінити media token?' })
    await expect(question.getByRole('button', { name: 'Скасувати' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(question).toHaveCount(0)
    await expect(menu).toBeFocused()
  })
}

test('a copied address says so without moving anything', async ({ asAdmin: page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await serveConnections(page)
  await page.goto('/admin/integrations')
  const cards = page.getByTestId('connection-card')
  await expect(cards).toHaveCount(2)
  // A font that arrives between the two measurements changes the size by itself.
  await page.evaluate(() => document.fonts.ready.then(() => null))
  const before = await box(cards.nth(1))
  await cards.first().getByRole('button', { name: 'Скопіювати Webhook URL' }).click()
  await expect(cards.first().getByText('Скопійовано')).toBeVisible()
  expect(await box(cards.nth(1))).toEqual(before)
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    CONNECTION.webhookPath,
  )
})

for (const width of [375, 1440]) {
  test(`${width}: a new media token is asked about, sent once and shown once`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    // A dialog that is still growing has no size to compare with.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await serveConnections(page)
    let sent = 0
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    await page.route(`${CONNECTIONS_URL}/${ID}/token`, async (route) => {
      sent += 1
      await held
      await jsonValid(route, meetingRecorderMediaTokenResponseSchema, { token: TOKEN })
    })
    await page.goto('/admin/integrations')
    await page.getByRole('button', { name: 'Дії з підключенням' }).first().click()
    await page
      .getByRole(width < 640 ? 'button' : 'menuitem', { name: 'Замінити media token' })
      .click()
    const question = page.getByRole('alertdialog', { name: 'Замінити media token?' })
    const replace = question.getByRole('button', { name: 'Замінити token' })
    // A font that arrives between the two measurements changes the size by itself.
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const before = await box(replace)
    expect(before.width).toBe((await box(question.getByTestId('cancel-button'))).width)
    await replace.dblclick()
    await expect(replace).toHaveAttribute('aria-busy', 'true')
    await expect(replace).toBeFocused()
    const after = await box(replace)
    expect([after.width, after.height]).toEqual([before.width, before.height])
    answer()

    const dialog = page.getByRole('dialog', { name: 'Media token для Meeting Recorder' })
    await expect(dialog.getByText(TOKEN)).toBeVisible()
    await expect(question).toHaveCount(0)
    await expectNoAdminOverflow(page)
    await dialog.getByRole('button', { name: 'Готово' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText(TOKEN)).toHaveCount(0)
    expect(sent).toBe(1)
    // The page can still be used: no layer of a closed dialog is left over it.
    await page.getByRole('button', { name: 'Дії з підключенням' }).first().click()
  })
}

test('the company form fits every width, its fields in one column', async ({ asAdmin: page }) => {
  await serveCompany(page)
  await page.goto('/admin/company')
  const form = page.getByTestId('company-details-form')
  await expect(form).toBeVisible()
  for (const [width, height] of SIZES) {
    await resizeTo(page, width, height)
    await expectNoAdminOverflow(page)
    expect((await box(form)).width).toBeLessThanOrEqual(760)
    const fields = await Promise.all((await form.getByRole('textbox').all()).map(box))
    expect(fields).toHaveLength(9)
    expect(new Set(fields.map(({ x }) => x)).size).toBe(1)
    expect(new Set(fields.map((one) => one.width)).size).toBe(1)
    const smallest = Math.min(...fields.map((one) => one.height))
    expect(smallest).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36)
  }
})

for (const bar of SCROLLBARS) {
  test(`nothing jumps when the company details arrive, scrollbar ${bar}`, async ({
    asAdmin: page,
  }) => {
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    // An empty optional field says so under itself, which no placeholder can know.
    await serveCompany(page, { companyVat: 'TEST-VAT', companyAuthorityBasis: 'Test basis' })
    await page.route(`${API_GLOB}/company-details`, async (route) => {
      await held
      await route.fallback()
    })
    const start = page.viewportSize()!
    await page.goto('/admin/company')
    await setScrollbar(page, bar)
    const skeleton = page.getByTestId('company-details-skeleton')
    await expect(skeleton).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const before = await box(skeleton)
    const ghosts = page.getByTestId('company-details-skeleton-row')
    const heights = await heightsOnEveryWidth(page, ghosts, SIZES)
    await resizeTo(page, start.width, start.height)
    answer()
    const form = page.getByTestId('company-details-form')
    await expect(form).toBeVisible()
    const { x, y, width } = await box(form)
    expect([x, y, width]).toEqual([before.x, before.y, before.width])
    expect(heights[0]).toHaveLength(9)
    const rows = form.locator('div:has(> label)')
    expect(await heightsOnEveryWidth(page, rows, SIZES)).toEqual(heights)
  })
}
