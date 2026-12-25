/**
 * Redesign v2, Task 7.3: the list of job sources and one source on every width. What the server does
 * is proven elsewhere: here it only gives fixtures, holds a write, or refuses to answer.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { API_GLOB, test } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { resizeTo, SCROLLBARS, setScrollbar } from '../../../fixtures/viewport'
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

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
}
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
    await expectNoPageOverflow(page)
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
    await expectNoPageOverflow(page)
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
async function heightsOnEveryWidth(page: Page, rows: Locator): Promise<number[][]> {
  const all: number[][] = []
  for (const [width, height] of SIZES) {
    await resizeTo(page, width, height)
    all.push(
      await rows.evaluateAll((found) =>
        found.map((row) => Math.round(row.getBoundingClientRect().height)),
      ),
    )
  }
  return all
}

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
    const before = await heightsOnEveryWidth(page, skeleton.first())
    answer()
    const row = page.getByTestId('job-source-health-row')
    await expect(row).toHaveCount(2)
    await page.evaluate(() => document.fonts.ready.then(() => null))
    expect(await heightsOnEveryWidth(page, row.first())).toEqual(before)
  })
}

for (const bar of SCROLLBARS) {
  test(`nothing jumps when the facts of a source arrive, scrollbar ${bar}`, async ({
    asAdmin: page,
  }) => {
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    await page.route(DETAIL_URL, async (route) => {
      await held
      await jsonValid(route, jobSourceDetailSchema, { ...DETAIL, source: PLAIN })
    })
    await page.goto(`/admin/sources/${ID}`)
    await setScrollbar(page, bar)
    const skeleton = page.getByTestId('job-source-skeleton-row')
    await expect(skeleton.first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const before = (await heightsOnEveryWidth(page, skeleton)).map((one) => one.slice(0, 4))
    answer()
    const facts = page.getByTestId('job-source-facts')
    await expect(facts).toBeVisible()
    const rows = facts.locator('div:has(> dd)')
    expect(await heightsOnEveryWidth(page, rows)).toEqual(before)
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
