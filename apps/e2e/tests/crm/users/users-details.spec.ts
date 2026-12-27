/**
 * Details of the Users list, the user form and the own profile that only a browser can measure:
 * what fits, what wraps and where, and what a finger can reach.
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect, USERS, buildSelfView, mockAuthAs } from '../../fixtures'
import { answerable } from '../../fixtures/question'
import { answerUsersList } from '../../fixtures/user-form'
import { jsonValid } from '../../fixtures/route-helpers'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import { archiveImpactSchema } from '../../../../../packages/shared/src/schemas/projects'
import { userWithPermissionsResponseSchema } from '../../../../../packages/shared/src/schemas/users'
import { assertInCatalog, loadMessages } from '../../../fixtures/catalog'

let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

const box = async (at: Locator) => {
  await expect(at).toBeVisible()
  return (await at.boundingBox())!
}

/** The text of `at`, one entry per line on the screen. */
const lines = (at: Locator) =>
  at.evaluate((el) => {
    const found = new Map<number, string>()
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
      for (let i = 0; i < node.data.length; i++) {
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const top = Math.round(range.getBoundingClientRect().top)
        found.set(top, (found.get(top) ?? '') + node.data[i])
      }
    }
    return [...found.values()]
  })

const JUNIOR = USERS.junior
const LONG = {
  ...JUNIOR,
  email: 'oleksandra.verkhovenko@verkhovenko.people.example.com',
  telegram: '@oleksandra_verkhovenko_dev',
}

for (const width of [375, 768])
  test(`${width} px: the cross stands inside the chip of the role filter`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 812 })
    await page.goto('/users?role=HR')
    const chip = page.getByTestId('users-role-chip')
    const around = await box(chip)
    const cross = await box(chip.getByRole('button').last())
    expect(cross.width).toBeGreaterThanOrEqual(44)
    expect(cross.height).toBeGreaterThanOrEqual(44)
    expect(cross.x + cross.width).toBeLessThanOrEqual(around.x + around.width + 0.5)
    // One shape around both: the outline belongs to the chip, not to the first button.
    expect(await chip.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
  })

test('768 px: the menu of the sort keeps the margin of the page', async ({ asAdmin: page }) => {
  await page.setViewportSize({ width: 768, height: 1024 })
  await page.goto('/users')
  await page.getByRole('button', { name: /^Сортування/ }).click()
  const menu = await box(page.getByRole('menu'))
  expect(768 - menu.x - menu.width).toBeGreaterThanOrEqual(15)
})

test('375 px, offline: a card between the filters and the count', async ({
  asAdmin: page,
  context,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/users')
  await expect(page.getByTestId(`user-row-${JUNIOR.id}`)).toBeVisible()
  await context.setOffline(true)
  const line = await box(page.getByTestId('users-offline-line'))
  const filters = await box(page.getByTestId('users-filter-row'))
  const count = await box(page.getByTestId('users-count'))
  expect(line.x).toBe(16)
  // Without the scrollbar, where it takes a place of its own.
  const room = await page.locator('#app-content').evaluate((el) => el.clientWidth)
  expect(line.width).toBe(room - 32)
  expect(line.y).toBeGreaterThanOrEqual(filters.y + filters.height)
  expect(line.y + line.height).toBeLessThanOrEqual(count.y)
})

for (const width of [320, 375, 768])
  test(`${width} px: the country of a phone is as tall as its number`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/profile')
    await page.getByTestId('profile-edit-contacts').click()
    const number = page.locator('input[type=tel]')
    const country = page
      .locator('button', { has: page.locator('svg') })
      .and(number.locator('xpath=preceding-sibling::button'))
    expect((await box(number)).height).toBe(44)
    expect((await box(country)).height).toBe(44)
  })

test('1440 px: a Telegram name breaks only after «_», an email only at «@» or a dot', async ({
  asAdmin: page,
}) => {
  await page.route(/\/api\/users(\?.*)?$/, (route) =>
    route.request().method() === 'GET' ? answerUsersList(route, [LONG]) : route.fallback(),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/users')
  const name = page.getByTestId('user-telegram').getByText(/verkhovenko/)
  await expect(name).toBeVisible()
  const parts = await lines(name)
  expect(parts.join('')).toBe(LONG.telegram)
  for (const part of parts.slice(0, -1)) expect(part).toMatch(/_$/)
})

test('375 px: the question about a new email breaks it only at «@» or a dot', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/users')
  await page.getByTestId(`user-row-${JUNIOR.id}`).click({ button: 'right' })
  await page.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
  await expect(page.getByTestId('user-dialog-submit')).toBeEnabled()
  await page.getByTestId('user-dialog-email').fill(LONG.email)
  await page.getByTestId('user-dialog-submit').click()
  const now = page.getByTestId('email-change-warning').locator('dd').last()
  await expect(now).toBeVisible()
  const parts = await lines(now)
  expect(parts.join('')).toBe(LONG.email)
  expect(parts.length).toBeGreaterThan(1)
  parts.slice(1).forEach((part, at) => {
    expect(part.startsWith('@') || parts[at]!.endsWith('.')).toBe(true)
  })
})

test('375 px: «Телефон збережено» stands on one line beside its action', async ({
  asJunior: page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/profile')
  await page.getByTestId('profile-edit-contacts').click()
  await page.locator('input[type=tel]').fill('+380501112233')
  await page.getByTestId('section-edit-save').click()
  const text = page
    .getByTestId('floating-stack')
    .locator('span[id]')
    .getByText(assertInCatalog(uk, 'Телефон збережено'))
  await expect(text).toBeVisible()
  expect(await lines(text)).toHaveLength(1)
})

const OLD = `0x${'a1'.repeat(20)}`
const TYPED = `0x${'b2'.repeat(20)}`
const MOVED = `0x${'c3'.repeat(20)}`

/** The own profile of a person paid in USDT, with the address the server has now. */
async function paidTo(page: Page, address: () => string) {
  const view = buildSelfView(USERS.senior) as { user: object }
  await page.route(/\/api\/users\/me$/, (route) =>
    route.request().method() === 'GET'
      ? jsonValid(route, userWithPermissionsResponseSchema, {
          ...view,
          user: { ...view.user, paymentMethod: 'USDT_ERC20', walletUsdtErc20: address() },
        })
      : route.fallback(),
  )
}

for (const width of [320, 375, 768])
  test(`${width} px: the whole address of the wallet can be read in its field`, async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.senior)
    await paidTo(page, () => OLD)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/profile?tab=requisites')
    await page.getByTestId('profile-edit-requisites').click()
    const field = page.getByTestId('user-dialog-wallet')
    await expect(field).toHaveValue(OLD)
    const hidden = await field.evaluate((el) => [
      el.scrollWidth - el.clientWidth,
      el.scrollHeight - el.clientHeight,
    ])
    expect(Math.max(...hidden)).toBeLessThanOrEqual(0)
    expect((await box(field)).height).toBeGreaterThanOrEqual(44)
  })

for (const width of [375, 960, 1440])
  test(`${width} px: the archive question names the person while it counts, and nothing in it moves`, async ({
    asAdmin: page,
  }) => {
    let count = () => {}
    const counted = new Promise<void>((resolve) => (count = resolve))
    await page.route(new RegExp(`/api/users/${JUNIOR.id}/archive-impact$`), async (route) => {
      await counted
      return route.fallback()
    })
    await page.setViewportSize({ width, height: 812 })
    await page.goto(`/profile/${JUNIOR.id}`)
    await page.getByTestId('admin-actions-trigger').click()
    await page.getByRole('menuitem', { name: assertInCatalog(uk, 'Архівувати') }).click()
    const question = page.getByRole('alertdialog')
    await expect(question.getByText(JUNIOR.displayName, { exact: true })).toBeVisible()
    const bars = await question
      .getByTestId('archive-impact-loading')
      .locator('> *')
      .evaluateAll((all) =>
        all.map((one) => one.getBoundingClientRect()).map((r) => [r.y, r.height]),
      )
    expect(bars).toHaveLength(4)
    const gaps = bars.slice(1).map(([y], i) => Math.round(y! - bars[i]![0]! - bars[i]![1]!))
    expect(gaps).toEqual([8, 8, 8])
    await question.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const submit = question.getByTestId('archive-confirm-submit')
    const before = [await box(question), await box(submit)]
    count()
    await expect(question.getByTestId('archive-impact-loading')).toHaveCount(0)
    expect([await box(question), await box(submit)]).toEqual(before)
  })

for (const [width, end] of [
  [320, 'archive-failed'],
  [375, 'archive-failed'],
  [320, 'archive-unknown'],
  [375, 'archive-unknown'],
] as const)
  test(`${width} px: the sheet of a plain archive has one height, from the counting to ${end}`, async ({
    asAdmin: page,
  }) => {
    let next = () => {}
    const held = () => new Promise<void>((resolve) => (next = resolve))
    let answer = held()
    await page.route(new RegExp(`/api/users/${USERS.hr.id}/archive-impact$`), async (route) => {
      await answer
      return jsonValid(route, archiveImpactSchema, {
        type: 'user',
        role: 'HR',
        teamsCount: 0,
        pendingTransactions: [],
      })
    })
    await page.route(new RegExp(`/api/users/${USERS.hr.id}$`), async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      await answer
      if (end === 'archive-unknown') return route.abort('connectionreset')
      return jsonValid(
        route,
        apiErrorEnvelopeSchema,
        { statusCode: 403, code: 'FORBIDDEN_INSUFFICIENT_ROLE', message: 'English' },
        403,
      )
    })
    await page.setViewportSize({ width, height: 812 })
    await page.goto(`/profile/${USERS.hr.id}`)
    await page.getByTestId('admin-actions-trigger').click()
    await page.getByRole('menuitem', { name: assertInCatalog(uk, 'Архівувати') }).click()
    const sheet = page.getByRole('alertdialog')
    const submit = sheet.getByTestId('archive-confirm-submit')
    await expect(sheet.getByTestId('archive-impact-loading')).toBeVisible()
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const heights = [(await box(sheet)).height]
    next()
    await expect(sheet.getByTestId('archive-plain-confirm')).toBeVisible()
    heights.push((await box(sheet)).height)

    await answerable(page)
    // The first press asks for the consequences again, then archives: both wait here.
    answer = held()
    await submit.click()
    await expect(submit).toHaveAttribute('aria-busy', 'true')
    heights.push((await box(sheet)).height)
    next()
    await expect(sheet.getByTestId(end)).toBeVisible()
    heights.push((await box(sheet)).height)
    expect(heights).toEqual(heights.map(() => heights[0]))
  })

for (const width of [375, 1440])
  test(`${width} px: payout details changed meanwhile are not written over`, async ({ page }) => {
    await mockAuthAs(page, USERS.senior)
    let stored = OLD
    await paidTo(page, () => stored)
    const sent: unknown[] = []
    await page.route(/\/api\/users\/me\/requisites$/, (route) => {
      sent.push(route.request().postDataJSON())
      return route.fallback()
    })
    await page.setViewportSize({ width, height: 812 })
    await page.goto('/profile?tab=requisites')
    await page.getByTestId('profile-edit-requisites').click()
    const field = page.getByTestId('user-dialog-wallet')
    await expect(field).toHaveValue(OLD)

    stored = MOVED
    const save = async () => {
      await field.fill(TYPED)
      await page.getByTestId('section-edit-save').click()
      await answerable(page)
      await page.getByTestId('user-dialog-money-confirm-act').click()
    }
    await save()
    const notice = page.getByTestId('payout-moved')
    await expect(notice).toBeInViewport()
    await expect(notice).toContainText(
      assertInCatalog(uk, 'Реквізити змінили, поки форма була відкрита'),
    )
    await expect(page.getByTestId('user-dialog-money-confirm')).toHaveCount(0)
    await expect(field).toHaveValue(MOVED)
    await expect(page.getByTestId('field-note-walletUsdtErc20')).toContainText(TYPED)
    expect(sent).toEqual([])

    await save()
    await expect(page.getByTestId('section-edit-save')).toHaveCount(0)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ paymentMethod: 'USDT_ERC20', walletUsdtErc20: TYPED })
  })
