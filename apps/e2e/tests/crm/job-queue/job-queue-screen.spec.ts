/**
 * The job queue screen against mocked answers: layout on every device class, no request twice, no
 * request on a breakpoint change, and a hide that is asked, sent once and taken back. The rules of
 * the server itself are in `job-queue.spec.ts`, on the real stack.
 */
import type { Page } from '@playwright/test'
import {
  jobQueueCardResponseSchema,
  jobQueueDismissRequestSchema,
  jobQueueDismissalResponseSchema,
  jobQueueListResponseSchema,
  jobQueueUndoRequestSchema,
} from '../../../../../packages/shared/src/schemas/job-sourcing'
import { tailoredResumeRowSchema } from '../../../../../packages/shared/src/schemas/tailored-resume'
import {
  MOCK_IDS,
  card,
  jobSource,
  listItem,
  listResponse,
  mockJobQueue,
  mockJobSources,
  serverFailure,
} from '../../../fixtures/job-queue'
import { answerable } from '../../../fixtures/question'
import { holdThrough, longQuiet, loud } from '../../../fixtures/quiet-undo'
import { settled } from '../../../fixtures/settled'
import { test, expect } from '../../fixtures'
import { doubleTaps, tapTwice } from '../../fixtures/double-tap'
import { API_RE, jsonValid } from '../../fixtures/route-helpers'
import { onEveryWidth } from '../../fixtures/screen-check'

const OPP = MOCK_IDS.opportunity
const OTHER = MOCK_IDS.opportunity2
const ROW = `job-queue-row-${OPP}`

const FULL = listItem({
  title: 'Invented role with a name so long that it needs a second line on a phone',
  seniority: 'SENIOR',
  salary: { min: 4000, max: 5500, currency: 'EUR', period: 'MONTH' },
  alsoSeenOnCount: 2,
})
/** More of the stack than any phone has room for. */
const STACKED = {
  ...FULL,
  matchedKeywords: ['TypeScript', 'PostgreSQL', 'React', 'Node.js', 'Kubernetes'],
}
const PLAIN = listItem({ opportunityId: OTHER, title: 'Invented role 2' })

/** The queue of two rows whose first one can be hidden and brought back; `sent` is every call. */
async function serve(page: Page, first = FULL) {
  const state = { hidden: false, sent: [] as string[] }
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/job-queue'))
      state.sent.push(`${request.method()} ${pathname.slice('/api'.length)}`)
  })
  await mockJobQueue(page, { card: [card({ title: FULL.title })] })
  await page.route(new RegExp(`${API_RE}/job-queue(\\?|$)`), (route) =>
    jsonValid(
      route,
      jobQueueListResponseSchema,
      listResponse(state.hidden ? [PLAIN] : [first, PLAIN]),
    ),
  )
  await page.route(new RegExp(`${API_RE}/job-queue/${OPP}/tailored(\\?|$)`), (route) =>
    jsonValid(route, tailoredResumeRowSchema.array(), []),
  )
  const answer = (hidden: boolean, scope: 'TEAM' | 'STUDIO', version: number) => ({
    opportunityId: OPP,
    scope,
    reason: 'SPAM' as const,
    hidden,
    version,
  })
  await page.route(new RegExp(`${API_RE}/job-queue/${OPP}/dismiss$`), (route) => {
    const dto = jobQueueDismissRequestSchema.parse(route.request().postDataJSON())
    expect(dto.reason).toBe('SPAM')
    state.hidden = true
    return jsonValid(route, jobQueueDismissalResponseSchema, answer(true, dto.scope, 1))
  })
  await page.route(new RegExp(`${API_RE}/job-queue/${OPP}/undo$`), (route) => {
    const dto = jobQueueUndoRequestSchema.parse(route.request().postDataJSON())
    expect(dto.expectedVersion).toBe(1)
    state.hidden = false
    return jsonValid(route, jobQueueDismissalResponseSchema, answer(false, dto.scope, 2))
  })
  return state
}

const calls = (sent: string[], call: string) => sent.filter((one) => one === call).length

/** Answers the open question with «Спам» and waits for the row to go. */
async function confirmHide(page: Page, id: string = OPP) {
  const question = page.getByRole('alertdialog', { name: 'Чому приховати?' })
  await answerable(question)
  await question.getByRole('radio', { name: 'Спам' }).click()
  await page.getByTestId('job-queue-hide-act').click()
  await expect(question).toBeHidden()
  await expect(page.getByTestId(`job-queue-row-${id}`)).toHaveCount(0)
}

test('the list, the card, the filters and the question hold on every width', async ({
  asHr: page,
}) => {
  await serve(page)
  await page.goto('/job-queue')
  await expect(page.getByTestId(ROW)).toBeVisible()
  await onEveryWidth(page, 'job-queue', page.getByTestId('job-queue-page'))

  await page.getByTestId(`job-queue-more-${OPP}`).click()
  await page.getByTestId(`job-queue-hide-${OPP}`).click()
  await onEveryWidth(page, 'job-queue-hide', page.getByRole('alertdialog'))
  await answerable(page.getByRole('alertdialog'))
  await page.getByTestId('job-queue-hide-back').click()

  await page.getByTestId('job-queue-filters-button').click()
  await expect(page.getByTestId('job-queue-filters-panel')).toBeVisible()
  await onEveryWidth(page, 'job-queue-filters', page.getByRole('dialog'))
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('job-queue-filters-panel')).toBeHidden()

  await page.getByTestId(ROW).click()
  await expect(page.getByTestId('job-queue-card')).toBeVisible()
  await onEveryWidth(page, 'job-queue-card', page.getByRole('dialog'))
})

test('the counts of the tabs come and go without moving the search', async ({ asHr: page }) => {
  await serve(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/job-queue')
  await expect(page.getByTestId(ROW)).toBeVisible()
  const search = page.getByTestId('job-queue-search')
  // The tabs before the search change their width with the font.
  await page.evaluate(() => document.fonts.ready)
  const before = await search.boundingBox()
  let open = () => {}
  const held = new Promise<void>((resolve) => (open = resolve))
  await page.route(new RegExp(`${API_RE}/job-queue\\?.*tab=SUBMITTED`), async (route) => {
    await held
    await route.fallback()
  })
  await page.getByTestId('job-queue-tab-SUBMITTED').click()
  await expect(page.getByTestId('job-queue-loading')).toBeVisible()
  expect(await search.boundingBox()).toEqual(before)
  open()
  await expect(page.getByTestId(ROW)).toBeVisible()
  expect(await search.boundingBox()).toEqual(before)
})

test('no request is sent twice on load, and a breakpoint change sends none', async ({
  asHr: page,
}) => {
  const state = await serve(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/job-queue')
  await page.getByTestId(ROW).click()
  await expect(page.getByTestId('job-queue-card')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect([...state.sent].sort()).toEqual([...new Set(state.sent)].sort())

  const before = state.sent.length
  for (const width of [768, 375, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByTestId('job-queue-card')).toBeVisible()
    await settled(page)
  }
  await page.waitForLoadState('networkidle')
  expect(state.sent.slice(before)).toEqual([])
  await expect(page).toHaveURL(new RegExp(`card=${OPP}`))
})

test('a docked card leaves the list in use: another row replaces it, Escape closes it', async ({
  asHr: page,
}) => {
  await serve(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/job-queue')
  await page.getByTestId(ROW).click()
  const panel = page.getByTestId('job-queue-card')
  await expect(panel).toHaveAttribute('data-presentation', 'docked')
  await settled(page)
  // the row ends where the card begins
  const row = (await page.getByTestId(ROW).boundingBox())!
  expect(row.x + row.width).toBeLessThanOrEqual((await panel.boundingBox())!.x)
  // the tools stay on one line
  const search = (await page.getByTestId('job-queue-search').boundingBox())!
  const sort = (await page.getByTestId('job-queue-sort').boundingBox())!
  expect(sort.y + sort.height / 2).toBeCloseTo(search.y + search.height / 2, 0)

  await page.getByTestId(`job-queue-row-${OTHER}`).click()
  await expect(page).toHaveURL(new RegExp(`card=${OTHER}`))
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(page).not.toHaveURL(/card=/)
})

test('a row is hidden with a reason, once, and the undo brings it back', async ({ asHr: page }) => {
  const state = await serve(page)
  await page.goto('/job-queue')
  await page.getByTestId(`job-queue-more-${OPP}`).click()
  await page.getByTestId(`job-queue-hide-${OPP}`).click()
  await confirmHide(page)
  await expect(page.getByTestId(`job-queue-row-${OTHER}`)).toBeVisible()
  expect(calls(state.sent, `POST /job-queue/${OPP}/dismiss`)).toBe(1)

  const toast = page
    .getByTestId('floating-stack')
    .getByRole('group', { name: 'Вакансію приховано', exact: true })
  await toast.getByRole('button', { name: 'Скасувати' }).click()
  await expect(page.getByTestId(ROW)).toBeVisible()
  expect(calls(state.sent, `POST /job-queue/${OPP}/undo`)).toBe(1)
})

test('a filter is a draft until it is applied, then it is in the URL', async ({ asHr: page }) => {
  const state = await serve(page)
  await page.goto('/job-queue')
  await expect(page.getByTestId(ROW)).toBeVisible()
  await page.waitForLoadState('networkidle')
  const lists = () => calls(state.sent, 'GET /job-queue')
  const before = lists()
  const button = page.getByTestId('job-queue-filters-button')

  await button.click()
  await page.getByRole('checkbox', { name: 'DOU' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('job-queue-filters-panel')).toBeHidden()
  expect(lists()).toBe(before)
  await expect(button).toHaveText('Фільтри')

  // the choice waits where it was left
  await button.click()
  await expect(page.getByRole('checkbox', { name: 'DOU' })).toBeChecked()
  await page.getByTestId('job-queue-filters-apply').click()
  await expect(button).toHaveText('Фільтри: 1')
  await expect(page).toHaveURL(/source=/)
  await expect(page.getByTestId('job-queue-applied')).toContainText('DOU')
  await expect.poll(lists).toBe(before + 1)
})

test('the filters stand beside the list, one panel at a time', async ({ asHr: page }) => {
  await serve(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/job-queue')
  await page.getByTestId('job-queue-filters-button').click()
  const filters = page.getByRole('dialog', { name: 'Фільтри' })
  await expect(filters).toHaveAttribute('data-presentation', 'docked')
  await settled(page)
  const row = (await page.getByTestId(ROW).boundingBox())!
  const panel = (await filters.boundingBox())!
  expect(panel.x - (row.x + row.width)).toBeGreaterThanOrEqual(24)

  await page.getByTestId(ROW).click()
  await expect(page.getByTestId('job-queue-card')).toBeVisible()
  await expect(filters).toHaveCount(0)
  await expect(page).toHaveURL(/card=/)
  await page.getByTestId('job-queue-filters-button').click()
  await expect(filters).toBeVisible()
  await expect(page.getByTestId('job-queue-card')).toHaveCount(0)
  await expect(page).not.toHaveURL(/card=/)
  // the page still gives the panel its room
  await settled(page)
  const after = (await page.getByTestId(ROW).boundingBox())!
  expect(after.x + after.width).toBeCloseTo(row.x + row.width, 0)
})

for (const by of ['mouse', 'keyboard'] as const)
  test(`the filters that take the place of a card take the focus too, by ${by}`, async ({
    asHr: page,
  }) => {
    await serve(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/job-queue')
    await page.getByTestId(ROW).click()
    await expect(page.getByTestId('job-queue-card')).toBeVisible()
    const button = page.getByTestId('job-queue-filters-button')
    if (by === 'mouse') await button.click()
    else await button.press('Enter')
    const filters = page.getByRole('dialog', { name: 'Фільтри' })
    await expect(filters).toBeVisible()
    await expect(page.getByTestId('job-queue-card')).toHaveCount(0)
    await settled(page)
    await expect(filters.locator('[data-panel-title]')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(filters).toHaveCount(0)
    await expect(button).toBeFocused()
  })

for (const width of [320, 1024, 1440])
  for (const [item, title] of [
    ['Призначити команді', 'Призначити вакансію команді'],
    ['Приховати для всіх', 'Приховати для всієї студії?'],
  ] as const)
    test(`a held Enter on «${item}» opens the question once and answers nothing at ${width}`, async ({
      asAdmin: page,
    }) => {
      const state = await serve(page)
      await mockJobSources(page, jobSource())
      await page.route(new RegExp(`${API_RE}/job-queue/${OPP}(\\?|$)`), (route) =>
        jsonValid(
          route,
          jobQueueCardResponseSchema,
          card({ title: FULL.title, eligibility: 'TRIAGE', triageGrantable: true }),
        ),
      )
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/job-queue')
      await page.getByTestId(ROW).click()
      await page.getByRole('button', { name: 'Дії адміністратора', exact: true }).click()
      await page.getByRole('menuitem', { name: item }).focus()
      const opened = await page.evaluateHandle(() => {
        const seen: string[] = []
        new MutationObserver((records) => {
          for (const { addedNodes } of records)
            for (const node of addedNodes)
              if (node instanceof Element && node.matches('[role="alertdialog"]')) seen.push('open')
        }).observe(document.body, { childList: true, subtree: true })
        return seen
      })
      // Without `up` between them these are the repeats of one held key.
      for (let i = 0; i < 25; i++) await page.keyboard.down('Enter')
      const question = page.getByRole('alertdialog', { name: title })
      await answerable(question)
      for (let i = 0; i < 10; i++) await page.keyboard.down('Enter')
      await page.keyboard.up('Enter')
      await expect(question).toBeVisible()
      expect(await opened.jsonValue()).toEqual(['open'])
      expect(state.sent.filter((call) => !call.startsWith('GET'))).toEqual([])
      // Let go and pressed again, the key answers.
      await question
        .getByRole('button', { name: /^(Не приховувати|Не призначати)$/ })
        .press('Enter')
      await expect(question).toHaveCount(0)
    })

for (const width of [320, 375, 768, 1024, 1440]) {
  test(`«Відкрити» of the row menu hands the focus to the card at ${width}`, async ({
    asHr: page,
  }) => {
    await serve(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/job-queue')
    await page.getByTestId(`job-queue-more-${OPP}`).click()
    await page.getByTestId(`job-queue-open-${OPP}`).click()
    const card = page.getByRole('dialog')
    await expect(card).toBeVisible()
    await expect(page.getByRole('menu')).toHaveCount(0)
    await settled(page)
    await expect(card.locator('[data-panel-title]')).toBeFocused()
  })
}

for (const [sourceType, name, most] of [
  ['HN_HIRING', 'Відкрити на Hacker News: Who is hiring', 84],
  // one line
  ['DOU_RSS', 'Відкрити на DOU', 44],
] as const) {
  test(`the buttons of a card from ${sourceType} keep inside it at every width`, async ({
    asAdmin: page,
  }) => {
    await serve(page)
    await mockJobSources(page, jobSource())
    const url = 'https://example.com/invented'
    const primarySource = { sourceRecordId: MOCK_IDS.source, sourceType, url }
    await page.route(new RegExp(`${API_RE}/job-queue/${OPP}(\\?|$)`), (route) =>
      jsonValid(route, jobQueueCardResponseSchema, card({ title: FULL.title, primarySource })),
    )
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`/job-queue?card=${OPP}`)
      const footer = page.getByTestId('job-queue-card-footer')
      await expect(footer).toBeVisible()
      await settled(page)
      const outer = (await footer.boundingBox())!
      const panel = (await page.getByRole('dialog').boundingBox())!
      expect(outer.x + outer.width).toBeLessThanOrEqual(panel.x + panel.width)
      for (const button of await footer.getByRole('button').all()) {
        const box = (await button.boundingBox())!
        const at = `${sourceType} at ${width}: ${await button.innerText()}`
        expect(box.x, at).toBeGreaterThanOrEqual(outer.x - 0.5)
        expect(box.x + box.width, at).toBeLessThanOrEqual(outer.x + outer.width + 0.5)
        expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth), at).toBe(true)
      }
      const original = (await footer.getByRole('button', { name }).boundingBox())!
      expect(original.height, `${sourceType} at ${width}`).toBeLessThanOrEqual(most)
    }
  })
}

test('from 1024 px every state of the queue stands in the bordered area of the rows', async ({
  asHr: page,
}) => {
  const failure = { status: 500, body: serverFailure(500) }
  for (const [path, testId, list] of [
    ['/job-queue', 'job-queue-empty', listResponse([])],
    ['/job-queue?search=nothing', 'job-queue-filtered-empty', listResponse([])],
    ['/job-queue', 'job-queue-error', failure],
  ] as const) {
    await mockJobQueue(page, { list: [list] })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(path)
    const block = page.getByTestId(testId)
    await expect(block).toBeVisible({ timeout: 15_000 })
    const border = () => block.evaluate((el) => getComputedStyle(el).borderTopWidth)
    for (const [width, line] of [
      [1440, '1px'],
      [1024, '1px'],
      [768, '0px'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(border, `${testId} at ${width}`).toBe(line)
    }
  }
})

test('at 320 the notice of a lost connection stands over the tools, in the first view', async ({
  asHr: page,
}) => {
  await serve(page)
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/job-queue')
  await expect(page.getByTestId(ROW)).toBeVisible()
  await page.context().setOffline(true)
  const notice = page.getByText('Немає з’єднання. Показуємо збережену чергу.')
  await expect(notice).toBeInViewport({ ratio: 1 })
  const search = (await page.getByTestId('job-queue-search').boundingBox())!
  const box = (await notice.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(search.y)
  await page.context().setOffline(false)
})

for (const width of [320, 375]) {
  test(`at ${width} no chip is cut and the rows stand in line with the search`, async ({
    asHr: page,
  }) => {
    await serve(page, STACKED)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/job-queue')
    const row = page.getByTestId(ROW)
    await expect(row).toBeVisible()
    await settled(page)
    const chips = row.getByTestId('job-queue-row-keyword')
    expect(await chips.count()).toBeGreaterThan(0)
    for (const chip of await chips.all())
      expect(await chip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const line = (await row.getByTestId('job-queue-row-marks').boundingBox())!
    const more = (await row.getByTestId('job-queue-row-keywords-more').boundingBox())!
    expect(more.x + more.width).toBeLessThanOrEqual(line.x + line.width)
    const shown = Number(
      (await row.getByTestId('job-queue-row-keywords-more').innerText()).match(/\d+/)![0],
    )
    expect(shown + (await chips.count())).toBe(STACKED.matchedKeywords.length)
    const tile = (await row.locator('span').first().boundingBox())!
    const search = (await page.getByTestId('job-queue-search').boundingBox())!
    expect(tile.x).toBeCloseTo(search.x, 0)
  })
}

doubleTaps((gap) => {
  test(`a double tap ${gap} ms apart hides nothing; a tap after it does`, async ({
    asHr: page,
  }) => {
    const state = await serve(page)
    await page.goto('/job-queue')
    await page.getByTestId(ROW).tap()
    const hide = page
      .getByTestId('job-queue-card-footer')
      .getByRole('button', { name: 'Приховати' })
    await expect(hide).toBeVisible()
    await settled(page)
    await tapTwice(page, hide, gap)
    const question = page.getByRole('alertdialog', { name: 'Чому приховати?' })
    await answerable(question)
    expect(calls(state.sent, `POST /job-queue/${OPP}/dismiss`)).toBe(0)
    await question.getByRole('radio', { name: 'Спам' }).tap()
    await page.getByTestId('job-queue-hide-act').tap()
    await expect(question).toBeHidden()
    expect(calls(state.sent, `POST /job-queue/${OPP}/dismiss`)).toBe(1)
  })
})

for (const width of [320, 375, 768, 1440]) {
  const touch = width < 1024
  test.describe(`two messages in the corner at ${width}`, () => {
    test.use({ viewport: { width, height: 812 }, hasTouch: touch, isMobile: touch })

    /** Hides both rows; the message of the first one stands below. */
    async function hideBoth(page: Page) {
      const hidden = new Set<string>()
      const undone: string[] = []
      await mockJobQueue(page, {})
      await page.route(new RegExp(`${API_RE}/job-queue(\\?|$)`), (route) =>
        jsonValid(
          route,
          jobQueueListResponseSchema,
          listResponse([FULL, PLAIN].filter((row) => !hidden.has(row.opportunityId))),
        ),
      )
      await page.route(new RegExp(`${API_RE}/job-queue/[^/]+/(dismiss|undo)$`), (route) => {
        const [id, call] = route.request().url().split('/').slice(-2) as [string, string]
        if (call === 'undo') undone.push(id)
        hidden[call === 'undo' ? 'delete' : 'add'](id)
        return jsonValid(route, jobQueueDismissalResponseSchema, {
          opportunityId: id,
          scope: 'STUDIO',
          reason: 'SPAM',
          hidden: call !== 'undo',
          version: 1,
        })
      })
      await page.goto('/job-queue')
      for (const id of [OPP, OTHER]) {
        await page.getByTestId(`job-queue-more-${id}`).click()
        await page.getByTestId(`job-queue-hide-${id}`).click()
        await confirmHide(page, id)
      }
      const undo = page.getByTestId('floating-stack').getByRole('button', { name: 'Скасувати' })
      await expect(undo).toHaveCount(2)
      await loud(undo.first())
      return { undo, undone }
    }
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

    for (const gap of [0, 100, 250, 450])
      test(`a second press on the lower «Скасувати» ${gap} ms later brings one row back; a later one the other`, async ({
        asHr: page,
      }) => {
        const { undo, undone } = await hideBoth(page)
        const box = (await undo.last().boundingBox())!
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
        const press = () => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
        const started = Date.now()
        await press()
        // The gap of a hand, not a wait for the page.
        await wait(gap - (Date.now() - started))
        await press()
        await expect(page.getByTestId(ROW)).toBeVisible()
        await wait(600)
        expect(undone).toEqual([OPP])
        await expect(undo).toHaveCount(1)
        await press()
        await expect(page.getByTestId(`job-queue-row-${OTHER}`)).toBeVisible()
        expect(undone).toEqual([OPP, OTHER])
      })

    if (!touch)
      test('Enter twice on the lower «Скасувати», reached from the upper one, brings one row back', async ({
        asHr: page,
      }) => {
        const { undo, undone } = await hideBoth(page)
        await undo.first().focus()
        await page.keyboard.press('Tab')
        await expect(undo.last()).toBeFocused()
        await page.keyboard.press('Enter')
        await page.keyboard.press('Enter')
        await expect(page.getByTestId(ROW)).toBeVisible()
        await wait(600)
        expect(undone).toEqual([OPP])
        await undo.focus()
        await page.keyboard.press('Enter')
        await expect(page.getByTestId(`job-queue-row-${OTHER}`)).toBeVisible()
        expect(undone).toEqual([OPP, OTHER])
      })
  })
}

test.describe('by touch', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })

  test('the second tap of a double tap does not bring the hidden row back; a later one does', async ({
    asHr: page,
  }) => {
    const state = await serve(page)
    await page.goto('/job-queue')
    const touch = await longQuiet(page)
    await page.getByTestId(`job-queue-more-${OPP}`).tap()
    await page.getByTestId(`job-queue-hide-${OPP}`).tap()
    await confirmHide(page)
    const undo = page.getByTestId('floating-stack').getByRole('button', { name: 'Скасувати' })
    await touch(undo)
    await expect(undo).toBeVisible()
    await loud(undo)
    expect(calls(state.sent, `POST /job-queue/${OPP}/undo`)).toBe(0)
    await touch(undo)
    await expect(page.getByTestId(ROW)).toBeVisible()
    expect(calls(state.sent, `POST /job-queue/${OPP}/undo`)).toBe(1)
  })

  test('a finger held on «Скасувати» of the corner from the start brings nothing back', async ({
    asHr: page,
  }) => {
    const state = await serve(page)
    await page.goto('/job-queue')
    await longQuiet(page)
    await page.getByTestId(`job-queue-more-${OPP}`).tap()
    await page.getByTestId(`job-queue-hide-${OPP}`).tap()
    await confirmHide(page)
    const undo = page.getByTestId('floating-stack').getByRole('button', { name: 'Скасувати' })
    await holdThrough(page, undo)
    await expect(undo).toBeVisible()
    expect(calls(state.sent, `POST /job-queue/${OPP}/undo`)).toBe(0)
  })

  test('a row moved aside offers «Приховати»; a tap on it puts it back', async ({ asHr: page }) => {
    await serve(page)
    await page.goto('/job-queue')
    const row = page.getByTestId(ROW)
    await expect(row).toBeVisible()
    // The finger comes down on «Дії» at the right edge: the swipe must not open its menu.
    const more = page.locator('[data-testid^="job-queue-more-"]').first()
    const swipe = async () => {
      const box = (await more.boundingBox())!
      const from = box.x + box.width / 2
      const y = box.y + box.height / 2
      const at = (x: number) => ({ touchPoints: [{ x, y }] })
      const touch = await page.context().newCDPSession(page)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(from) })
      for (const dx of [30, 70, 110])
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(from - dx) })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await touch.detach()
      await settled(page)
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
    const hide = page.getByTestId('job-queue-swipe-hide').first()

    await swipe()
    await expect(hide).not.toHaveAttribute('inert', /.*/)
    await page.touchscreen.tap(60, (await row.boundingBox())!.y + 20)
    await expect(hide).toHaveAttribute('inert', /.*/)
    // The row slides back under the next finger first.
    await settled(page)
    await expect(page).not.toHaveURL(/card=/)

    // Chromium may drop the click of a tap that comes soon after a quick swipe: the finger is enough.
    const clicks = (drop: boolean) =>
      page.evaluate((on) => {
        const w = window as Window & { dropClick?: (e: Event) => void }
        w.dropClick ??= (e) => e.stopImmediatePropagation()
        if (on) w.addEventListener('click', w.dropClick, true)
        else w.removeEventListener('click', w.dropClick, true)
      }, drop)
    await swipe()
    await clicks(true)
    await page.touchscreen.tap(60, (await row.boundingBox())!.y + 20)
    await expect(hide).toHaveAttribute('inert', /.*/)
    await settled(page)
    await clicks(false)
    await expect(page).not.toHaveURL(/card=/)

    await swipe()
    await hide.tap()
    await confirmHide(page)
  })
})
