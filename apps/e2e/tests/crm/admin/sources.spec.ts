/**
 * Redesign v2, Task 7.3: the list of job sources and one source on every width. What the server does
 * is proven elsewhere: here it only gives fixtures, holds a write, or refuses to answer.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { API_GLOB, mockAuthAs, test, USERS } from '../../fixtures'
import { centre, expectQuietStart, HANDS, press, takesPress } from '../../../fixtures/double-press'
import { jsonValid } from '../../fixtures/route-helpers'
import { jobSource, mockJobQueue, mockJobSources } from '../../../fixtures/job-queue'
import {
  expectNoAdminOverflow,
  heightsOnEveryWidth,
  resizeTo,
  SCROLLBARS,
  setScrollbar,
} from '../../../fixtures/viewport'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import {
  jobSourceDetailSchema,
  jobSourceOperationalListSchema,
  type JobSourceDetailDto,
} from '../../../../../packages/shared/src/schemas/job-source-admin'

const ID = '11111111-1111-4111-8111-111111111111'
const AT = '2026-12-05T10:00:00.000Z'

const SOURCE: JobSourceDetailDto['source'] = {
  id: ID,
  type: 'REMOTIVE_API',
  enabled: true,
  state: 'DEGRADED',
  reasonCode: 'NO_NEW_ITEMS',
  lastCollectedAt: AT,
  lastAttemptAt: AT,
  lastSuccessAt: AT,
  readiness: 'VERIFIED',
  readinessReason: null,
  consecutiveFailures: 3,
  cooldownUntil: null,
  newestItemPublishedAt: AT,
  profileSummary: null,
}
const ITEMS = [
  SOURCE,
  {
    ...SOURCE,
    id: '22222222-2222-4222-8222-222222222222',
    type: 'DOU_RSS' as const,
    enabled: false,
    state: 'BLOCKED' as const,
    reasonCode: null,
    readiness: 'BLOCKED' as const,
    readinessReason: 'NO_ADAPTER: no adapter wired',
    consecutiveFailures: 0,
    lastAttemptAt: null,
    lastSuccessAt: null,
    newestItemPublishedAt: null,
  },
]
const EVENT: JobSourceDetailDto['events'][number] = {
  id: '44444444-4444-4444-8444-444444444444',
  at: AT,
  kind: 'TRANSITION',
  fromState: 'HEALTHY',
  toState: 'DEGRADED',
  reasonCode: 'NO_NEW_ITEMS',
  adapterVersion: 'v14',
  configVersion: 2,
  httpStatus: 200,
  errorSample: 'x'.repeat(200),
  actorName: null,
  note: null,
  correlation: 'NO_CHANGE',
}
const DETAIL: JobSourceDetailDto = {
  source: SOURCE,
  events: [EVENT],
  runs: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      startedAt: AT,
      endedAt: AT,
      outcome: 'SUCCEEDED',
      received: 40,
      created: 5,
      invalid: 0,
      requestCount: 2,
      bytesRead: 1234,
      lastHttpStatus: 200,
      newestItemPublishedAt: AT,
      adapterVersion: 'v14',
      configVersion: 2,
    },
  ],
}

const HEALTH_URL = `${API_GLOB}/job-sourcing/admin/sources/health`
const DETAIL_URL = `${API_GLOB}/job-sourcing/admin/sources/${ID}`
const serverDown = { statusCode: 500, code: 'GENERIC', message: 'Down' }

const serveList = (page: Page) =>
  page.route(HEALTH_URL, (route) =>
    jsonValid(route, jobSourceOperationalListSchema, { items: ITEMS, sourcingNotice: null }),
  )
const serveDetail = (page: Page) =>
  page.route(DETAIL_URL, (route) => jsonValid(route, jobSourceDetailSchema, DETAIL))

const box = async (locator: Locator) => (await locator.boundingBox())!

const SIZES = [
  [1440, 900],
  [1024, 768],
  [768, 1024],
  [375, 812],
  [320, 640],
] as const

test('the list stands on one grid on every width, with 44 px targets for touch', async ({
  asAdmin: page,
}) => {
  await serveList(page)
  await page.goto('/admin/sources')
  const rows = page.getByTestId('job-source-health-row')
  await expect(rows).toHaveCount(2)
  for (const [width, height] of SIZES) {
    await resizeTo(page, width, height)
    await expectNoAdminOverflow(page)
    const switches = await Promise.all(
      (await rows.getByTestId('job-source-enable-switch').all()).map(box),
    )
    expect(new Set(switches.map(({ x }) => x)).size).toBe(1)
    const pills = await Promise.all(
      [
        rows.first().getByText('Погіршення'),
        rows.nth(1).getByText('Заблоковано', { exact: true }),
      ].map(box),
    )
    expect(pills[0]!.x).toBe(pills[1]!.x)
    // The facts stand under the name on a phone, under the status on a tablet, beside it after.
    const name = await box(rows.first().getByText('REMOTIVE_API', { exact: true }).first())
    const attempt = await box(rows.first().getByText(/^Остання спроба/))
    const success = await box(rows.first().getByText(/^Остання успішна спроба/))
    expect([success.x, success.y > attempt.y]).toEqual([attempt.x, true])
    const under = { [pills[0]!.x]: 'status', [name.x]: 'name' }
    expect(under[attempt.x] ?? 'beside').toBe(
      width < 640 ? 'name' : width < 1024 ? 'status' : 'beside',
    )
    expect((await box(page.getByTestId('job-source-admin-list'))).width).toBeLessThanOrEqual(880)
    const links = await Promise.all((await rows.getByRole('link').all()).map(box))
    expect(Math.min(...links.map(({ height: tall }) => tall))).toBeGreaterThanOrEqual(44)
  }
})

test('one source fits every width and keeps its keys in one column', async ({ asAdmin: page }) => {
  await serveDetail(page)
  await page.goto(`/admin/sources/${ID}`)
  await expect(page.getByRole('heading', { level: 2, name: 'REMOTIVE_API' })).toBeVisible()
  for (const [width, height] of SIZES) {
    await resizeTo(page, width, height)
    await expectNoAdminOverflow(page)
    const values = await page.getByTestId('job-source-facts').getByRole('definition').all()
    const boxes = await Promise.all(values.map(box))
    expect(boxes).toHaveLength(5)
    expect(new Set(boxes.map(({ x }) => x)).size).toBe(1)
    await expect(page.getByTestId('back-button')).toHaveCount(width < 640 ? 0 : 1)
    // Polled: a button changes its height over 150 ms when the width crosses a breakpoint.
    const save = page.getByRole('button', { name: 'Зберегти нотатку' })
    await expect.poll(async () => (await box(save)).height).toBe(width < 1024 ? 44 : 36)
  }
})

/** Without the lines that are only sometimes there: they have no placeholder. */
const PLAIN: JobSourceDetailDto['source'] = {
  ...SOURCE,
  state: 'HEALTHY',
  reasonCode: null,
  consecutiveFailures: 0,
}

/** Heights on every width: of the placeholder first, then of what replaces it. */
for (const bar of SCROLLBARS) {
  test(`nothing jumps when the list arrives, scrollbar ${bar}`, async ({ asAdmin: page }) => {
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    // The age is a word («21 день тому»): a fixed date would give another length every day.
    const at = new Date(Date.now() - 21 * 24 * 60 * 60_000).toISOString()
    const aged = { ...PLAIN, lastAttemptAt: at, lastSuccessAt: at, newestItemPublishedAt: at }
    await page.route(HEALTH_URL, async (route) => {
      await held
      await jsonValid(route, jobSourceOperationalListSchema, {
        items: [aged, ITEMS[1]!],
        sourcingNotice: null,
      })
    })
    await page.goto('/admin/sources')
    await setScrollbar(page, bar)
    const skeleton = page.getByTestId('job-source-skeleton-row')
    await expect(skeleton.first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const before = await heightsOnEveryWidth(page, skeleton.first(), SIZES)
    answer()
    const row = page.getByTestId('job-source-health-row')
    await expect(row).toHaveCount(2)
    await page.evaluate(() => document.fonts.ready.then(() => null))
    expect(await heightsOnEveryWidth(page, row.first(), SIZES)).toEqual(before)
  })
}

for (const [bar, locale] of [
  [0, 'uk'],
  [0, 'en'],
  [15, 'uk'],
  [15, 'en'],
] as const) {
  test(`nothing jumps when the facts of a source arrive, ${locale}, scrollbar ${bar}`, async ({
    page,
  }) => {
    await mockAuthAs(page, { ...USERS.admin, locale })
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    await page.route(DETAIL_URL, async (route) => {
      await held
      await jsonValid(route, jobSourceDetailSchema, { ...DETAIL, source: PLAIN })
    })
    await page.goto(`/admin/sources/${ID}`)
    await setScrollbar(page, bar)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    const skeleton = page.getByTestId('job-source-skeleton-facts')
    await expect(skeleton).toBeAttached()
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const rows = 'div:has(> dd)'
    const before = await heightsOnEveryWidth(page, skeleton.locator(rows), SIZES)
    expect(before[0]).toHaveLength(4)
    answer()
    const facts = page.getByTestId('job-source-facts')
    await expect(facts).toBeVisible()
    expect(await heightsOnEveryWidth(page, facts.locator(rows), SIZES)).toEqual(before)
  })
}

for (const width of [375, 1440]) {
  test(`${width}: a note is sent once, the button keeps its size, and a lost answer is told`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serveDetail(page)
    const sent: unknown[] = []
    let drop = () => {}
    const held = new Promise<void>((done) => (drop = done))
    await page.route(`${DETAIL_URL}/notes`, async (route) => {
      sent.push(route.request().postDataJSON())
      await held
      await route.abort('connectionreset')
    })
    await page.goto(`/admin/sources/${ID}`)
    const field = page.getByRole('textbox', { name: 'Додати нотатку' })
    await field.fill('Провайдер змінив формат')
    const save = page.getByRole('button', { name: 'Зберегти нотатку' })
    await save.scrollIntoViewIfNeeded()
    // A font that arrives between the two measurements changes the size by itself.
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const before = await box(save)
    await save.dblclick()
    await expect(save).toHaveAttribute('aria-busy', 'true')
    await expect(save).toBeFocused()
    const after = await box(save)
    expect([after.width, after.height]).toEqual([before.width, before.height])
    drop()
    await expect(page.getByText('Невідомо, чи нотатку додано.', { exact: false })).toBeVisible()
    await expect(field).toHaveValue('Провайдер змінив формат')
    expect(sent).toEqual([{ note: 'Провайдер змінив формат' }])
  })
}

for (const path of ['/admin/sources', '/job-queue'])
  test(`${path}: an Enter that is held down switches a source once`, async ({ asAdmin: page }) => {
    const writes: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'PATCH') writes.push(request.url())
    })
    await mockJobQueue(page)
    await mockJobSources(page, jobSource({ id: ID }))
    await page.route(HEALTH_URL, (route) =>
      jsonValid(route, jobSourceOperationalListSchema, {
        items: [{ ...PLAIN, enabled: writes.length % 2 === 0 }],
        sourcingNotice: null,
      }),
    )
    await page.goto(path)
    if (path === '/job-queue') await page.getByTestId('job-source-section-title').click()
    const toggle = page.getByRole('switch')
    await expect(toggle).toBeChecked()
    await toggle.focus()
    for (let ms = 0; ms < 800; ms += 50) {
      await page.keyboard.down('Enter')
      await page.waitForTimeout(50)
    }
    await page.keyboard.up('Enter')
    await expect(toggle).not.toBeChecked()
    expect(writes).toHaveLength(1)
    // The next press counts.
    await page.keyboard.press('Enter')
    await expect(toggle).toBeChecked()
    expect(writes).toHaveLength(2)
  })

test('a list that cannot be loaded says so and loads on request', async ({ asAdmin: page }) => {
  let down = true
  await page.route(HEALTH_URL, (route) =>
    down
      ? jsonValid(route, apiErrorEnvelopeSchema, serverDown, 500)
      : jsonValid(route, jobSourceOperationalListSchema, { items: ITEMS, sourcingNotice: null }),
  )
  await page.goto('/admin/sources')
  const failure = page.getByTestId('job-source-admin-error')
  await expect(failure).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Джерел ще не налаштовано.')).toHaveCount(0)
  down = false
  await failure.getByRole('button', { name: 'Повторити' }).click()
  await expect(page.getByTestId('job-source-health-row')).toHaveCount(2)
  await expect(failure).toHaveCount(0)
})

for (const { viewport, hasTouch } of HANDS)
  test.describe(`${viewport.width}: a second press on the reset of the failures`, () => {
    test.use({ viewport, hasTouch })
    test('does not close the form', async ({ asAdmin: page }) => {
      await page.route(HEALTH_URL, (route) =>
        jsonValid(route, jobSourceOperationalListSchema, {
          items: [{ ...ITEMS[0]!, consecutiveFailures: 3 }],
          sourcingNotice: null,
        }),
      )
      test.slow()
      const question = page.getByRole('dialog', { name: /^Скинути помилки джерела/ })
      await expectQuietStart(page, hasTouch, {
        open: async () => {
          await page.goto('/admin/sources')
          const opener = page.getByTestId('job-source-reset-trigger')
          await opener.scrollIntoViewIfNeeded()
          return centre(opener)
        },
        question,
        answer: question.getByRole('button', { name: 'Скасувати' }),
        writes: [],
      })
    })
  })

for (const width of [375, 768, 1440])
  test(`${width}: a source that does not exist is told so, with one way back`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serveList(page)
    await page.route(DETAIL_URL, (route) =>
      jsonValid(
        route,
        apiErrorEnvelopeSchema,
        { statusCode: 404, code: 'GENERIC', message: 'Not found' },
        404,
      ),
    )
    await page.goto(`/admin/sources/${ID}`)
    await expect(page.getByText('Такого джерела немає')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Повторити' })).toHaveCount(0)
    await expect(page.getByTestId('topbar-back')).toHaveCount(width < 640 ? 1 : 0)
    await expect(page.getByTestId('back-button')).toHaveCount(width < 640 ? 0 : 1)
    await page.getByRole('link', { name: 'До списку джерел' }).click()
    await expect(page).toHaveURL(/\/admin\/sources$/)
  })

/** Every source is on, and the page is longer than the screen: a switch can stand under any button. */
const MANY = Array.from({ length: 9 }, (_, n) => ({
  ...SOURCE,
  id: ID.replace(/^1/, String(n + 1)),
}))

for (const { viewport, hasTouch } of HANDS)
  test.describe(`${viewport.width}: a second press after the question about a reset`, () => {
    test.use({ viewport, hasTouch })

    /** The question of the first source, open and quiet no more; a switch behind its button. */
    async function ask(page: Page, button: string) {
      const writes: string[] = []
      page.on('request', (r) => {
        if (r.method() !== 'GET') writes.push(r.method())
      })
      await page.route(HEALTH_URL, (route) =>
        jsonValid(route, jobSourceOperationalListSchema, { items: MANY, sourcingNotice: null }),
      )
      for (const write of ['admin/sources/*/reset-failures', 'sources/*'])
        await page.route(`${API_GLOB}/job-sourcing/${write}`, (r) => r.fulfill({ status: 204 }))
      // The question stands in its place at once.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto('/admin/sources')
      const opener = page.getByTestId('job-source-reset-trigger').first()
      const switches = page.getByTestId('job-source-enable-switch')
      const question = page.getByRole('dialog', { name: /^Скинути помилки джерела/ })
      const answer = question.getByRole('button', { name: button, exact: true })
      await opener.press('Enter')
      const { x, y } = await centre(await takesPress(answer))
      await page.keyboard.press('Escape')
      await expect(question).toHaveCount(0)
      // On a phone the button is as wide as the page, so a switch can stand right behind it.
      let at = { x, y }
      if (viewport.width < 640) {
        const tops = await Promise.all(MANY.map((_, n) => centre(switches.nth(n))))
        const n = tops.findIndex((place) => place.y >= y)
        await page.mouse.move(x, 200)
        await page.mouse.wheel(0, tops[n]!.y - y)
        await expect
          .poll(async () => Math.abs((await centre(switches.nth(n))).y - y))
          .toBeLessThan(8)
        at = await centre(switches.nth(n))
      }
      await opener.evaluate((el) => (el as HTMLElement).click())
      await question.getByRole('textbox').fill('Перевірка')
      await takesPress(answer)
      writes.length = 0
      const closed = () =>
        page.waitForFunction(() => !document.querySelector('[role=dialog][data-state=open]'))
      return { at, writes, switches, closed, question }
    }

    for (const gap of [100, 250, 450])
      test(`after ${gap} ms it presses nothing behind the answer`, async ({ asAdmin: page }) => {
        const { at, writes, closed, question } = await ask(page, 'Скинути')
        await press(page, hasTouch, at)
        await closed()
        await page.waitForTimeout(gap)
        await press(page, hasTouch, at)
        await page.waitForTimeout(400)
        expect(writes).toEqual(['POST'])
        await expect(question).toHaveCount(0)
        await expect(page).toHaveURL(/\/admin\/sources$/)
      })

    test('nor behind the cancel', async ({ asAdmin: page }) => {
      const { at, writes, closed, question } = await ask(page, 'Скасувати')
      await press(page, hasTouch, at)
      await closed()
      await page.waitForTimeout(100)
      await press(page, hasTouch, at)
      await page.waitForTimeout(400)
      expect(writes).toEqual([])
      await expect(question).toHaveCount(0)
      await expect(page).toHaveURL(/\/admin\/sources$/)
    })

    test('on another place it counts at once', async ({ asAdmin: page }) => {
      const { at, writes, closed, switches } = await ask(page, 'Скинути')
      await press(page, hasTouch, at)
      await closed()
      await page.waitForTimeout(100)
      const places = await Promise.all(MANY.map((_, n) => centre(switches.nth(n))))
      const far = places.find(
        (p) => Math.hypot(p.x - at.x, p.y - at.y) > 60 && p.y > 60 && p.y < viewport.height - 70,
      )!
      await press(page, hasTouch, far)
      await expect.poll(() => writes).toEqual(['POST', 'PATCH'])
    })

    if (viewport.width < 640)
      for (const [how, wait] of [
        ['on the same place it counts after the half second', 600],
        ['after Escape it counts at once', 100],
      ] as const)
        test(how, async ({ asAdmin: page }) => {
          const { at, writes, closed } = await ask(page, 'Скинути')
          if (wait === 600) await press(page, hasTouch, at)
          else await page.keyboard.press('Escape')
          await closed()
          await page.waitForTimeout(wait)
          await press(page, hasTouch, at)
          await expect.poll(() => writes).toEqual(wait === 600 ? ['POST', 'PATCH'] : ['PATCH'])
        })
  })
