/**
 * The vacancies screens against mocked answers: layout on every device class, no request twice, no
 * request on a breakpoint change, no write without a question where the spec asks for one. The rules
 * of the server itself are in `vacancies.spec.ts`, on the real stack.
 */
import type { Page } from '@playwright/test'
import {
  vacancyApplicationSchema,
  vacancySchema,
  type Vacancy,
  type VacancyApplication,
} from '../../../../../packages/shared/src/schemas/vacancies'
import { test, expect } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { doubleTaps, tapTwice } from '../../fixtures/double-tap'
import { onEveryWidth } from '../../fixtures/screen-check'
import { compare, scan } from '../../../fixtures/a11y-ratchet'
import { answerable } from '../../../fixtures/question'
import { holdThrough, longQuiet, loud } from '../../../fixtures/quiet-undo'
import { settled } from '../../../fixtures/settled'

const vacancy = (n: number, overrides: Partial<Vacancy> = {}): Vacancy => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  slug: `invented-role-${n}`,
  title: `Invented role ${n}`,
  domain: 'AI',
  seniority: 'SENIOR',
  employmentType: 'FULL_TIME',
  location: 'Remote',
  publishedAt: null,
  descriptionMd: 'An invented description.',
  status: 'DRAFT',
  closedAt: null,
  applicationsCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  translations: null,
  skills: null,
  experienceMonths: null,
  qualifications: null,
  responsibilities: null,
  jobBenefits: null,
  workHours: null,
  salaryMin: '3000.00',
  salaryMax: '5000.00',
  salaryCurrency: 'USDT',
  salaryPeriod: 'MONTH',
  ...overrides,
})

const DRAFT = vacancy(1)
const PUBLISHED = vacancy(2, {
  title: 'Invented role with a name so long that it needs a second line on a phone',
  status: 'PUBLISHED',
  publishedAt: '2026-02-03T00:00:00.000Z',
  applicationsCount: 12,
})
const CLOSED = vacancy(3, { status: 'CLOSED', salaryPeriod: 'HOUR' })

/** A server of three vacancies that remembers its writes; `sent` lists every call in order. */
async function serve(page: Page, start: Vacancy[] = [DRAFT, PUBLISHED, CLOSED]) {
  const state = { list: start, sent: [] as string[] }
  await page.route('**/api/vacancies', (route) => {
    const method = route.request().method()
    state.sent.push(method)
    if (method === 'GET') return jsonValid(route, vacancySchema.array(), state.list)
    const dto = route.request().postDataJSON() as Partial<Vacancy>
    const created = vacancy(9, { title: dto.title!, slug: dto.slug! })
    state.list = [created, ...state.list]
    return jsonValid(route, vacancySchema, created, 201)
  })
  await page.route('**/api/vacancies/*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    const body = route.request().postData()
    state.sent.push(`${route.request().method()} ${body}`)
    const saved = {
      ...state.list.find((v) => v.id === id)!,
      ...(JSON.parse(body ?? '{}') as Partial<Vacancy>),
    }
    state.list = state.list.map((v) => (v.id === id ? saved : v))
    return jsonValid(route, vacancySchema, saved)
  })
  return state
}

const reads = (sent: string[]) => sent.filter((call) => call === 'GET').length
const writes = (sent: string[]) => sent.filter((call) => call !== 'GET')

async function openMenu(page: Page, id: string) {
  await page.getByTestId(`vacancy-more-${id}`).click()
}

test('the list fits every width and is read once', async ({ asAdmin: page }) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  await expect(page.getByTestId('vacancies-list')).toBeVisible()
  await onEveryWidth(page, 'vacancies-list', page.getByTestId('vacancies-page'), async (width) => {
    const row = await page.getByTestId(`vacancy-card-${PUBLISHED.id}`).boundingBox()
    expect(row!.height, `row at ${width}`).toBeGreaterThanOrEqual(width < 1024 ? 96 : 44)
    const least = width < 1024 ? 44 : 32
    for (const id of [`vacancy-more-${DRAFT.id}`, 'vacancies-status-filter-DRAFT']) {
      const box = await page.getByTestId(id).boundingBox()
      expect(box!.height, `${id} at ${width}`).toBeGreaterThanOrEqual(least)
    }
    if (width >= 1024) return
    // The tracks do not follow the status: every title has the same room and every pill one edge.
    const boxes = (prefix: string) =>
      Promise.all(
        [DRAFT, PUBLISHED, CLOSED].map(
          async ({ id }) => (await page.getByTestId(`${prefix}-${id}`).boundingBox())!,
        ),
      )
    const titles = await boxes('vacancy-title-link')
    const pills = await boxes('vacancy-status-badge')
    expect(new Set(titles.map((box) => Math.round(box.width))).size, `titles at ${width}`).toBe(1)
    expect(titles[0]!.width, `titles at ${width}`).toBeGreaterThanOrEqual(140)
    expect(new Set(pills.map((box) => Math.round(box.x + box.width))).size).toBe(1)
    pills.forEach((pill, i) =>
      expect(pill.y, `pill at ${width}`).toBeGreaterThanOrEqual(titles[i]!.y + titles[i]!.height),
    )
  })
  expect(reads(server.sent)).toBe(1)
})

test('a filter changes the rows without a request and moves nothing above them', async ({
  asAdmin: page,
}) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  const filter = page.getByTestId('vacancies-status-filter')
  // with the rows, their counts and the font of the page, which all have a width of their own
  await expect(page.locator('[data-testid^="vacancy-card-"]')).not.toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  await settled(page)
  const before = await filter.boundingBox()
  await page.getByTestId('vacancies-status-filter-CLOSED').click()
  await expect(page.locator('[data-testid^="vacancy-card-"]')).toHaveCount(1)
  expect(await filter.boundingBox()).toEqual(before)
  expect(reads(server.sent)).toBe(1)
})

test('the filter lives in the address: a reload, a link and Back keep it', async ({
  asAdmin: page,
}) => {
  await serve(page, [DRAFT, PUBLISHED])
  await serveApplications(page)
  const rows = page.locator('[data-testid^="vacancy-card-"]')
  const radio = (value: string) =>
    page.getByTestId(`vacancies-status-filter-${value}`).getByRole('radio')
  await page.goto('/vacancies')
  await expect(rows).toHaveCount(2)
  await page.getByTestId('vacancies-status-filter-PUBLISHED').click()
  await expect(page).toHaveURL(/\/vacancies\?status=PUBLISHED$/)
  await expect(rows).toHaveCount(1)
  await page.reload()
  await expect(radio('PUBLISHED')).toBeChecked()
  await expect(rows).toHaveCount(1)
  await page.getByTestId(`vacancy-title-link-${PUBLISHED.id}`).click()
  await expect(page.getByTestId('vacancy-detail-edit')).toBeVisible()
  await page.goBack()
  await expect(radio('PUBLISHED')).toBeChecked()
  await expect(rows).toHaveCount(1)

  // The button of the empty view leaves the address clean and the focus on the page.
  await page.getByTestId('vacancies-status-filter-CLOSED').click()
  await page.getByRole('button', { name: 'Показати всі' }).click()
  await expect(page).toHaveURL(/\/vacancies$/)
  await expect(rows).toHaveCount(2)
  await expect(page.getByTestId('vacancies-page')).toBeFocused()

  await page.goto('/vacancies?status=ARCHIVED')
  await expect(radio('ALL')).toBeChecked()
  await expect(rows).toHaveCount(2)
})

test('a filter does not ask about the text typed in the form beside it', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serve(page)
  await page.goto('/vacancies')
  await page.getByTestId('vacancy-create-button').click()
  const title = page.getByTestId('vacancy-form-title')
  await title.fill('Typed beside the list')
  await page.getByTestId('vacancies-status-filter-CLOSED').click()
  await expect(page).toHaveURL(/status=CLOSED$/)
  await expect(page.getByTestId('form-discard')).toHaveCount(0)
  await expect(title).toHaveValue('Typed beside the list')
})

test('publish asks first, sends one request, and the row says so', async ({ asAdmin: page }) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  await openMenu(page, DRAFT.id)
  await page.getByTestId(`vacancy-publish-${DRAFT.id}`).click()
  await expect(page.getByTestId('vacancy-publish-confirm')).toContainText(DRAFT.title)
  expect(writes(server.sent)).toEqual([])
  await answerable(page.getByTestId('vacancy-publish-confirm'))
  await page.getByTestId('vacancy-publish-confirm-act').dblclick()
  await expect(page.getByTestId(`vacancy-status-badge-${DRAFT.id}`)).toHaveText('Опублікована')
  expect(writes(server.sent)).toEqual(['PATCH {"status":"PUBLISHED"}'])
})

test('close saves at once and its undo publishes again', async ({ asAdmin: page }) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  const badge = page.getByTestId(`vacancy-status-badge-${PUBLISHED.id}`)
  await openMenu(page, PUBLISHED.id)
  await page.getByTestId(`vacancy-close-${PUBLISHED.id}`).click()
  await expect(badge).toHaveText('Закрита')
  await page.getByRole('button', { name: 'Скасувати' }).click()
  await expect(badge).toHaveText('Опублікована')
  // the badge does not wait for the server, and an undo reads the vacancy before it writes
  await expect
    .poll(() => writes(server.sent))
    .toEqual(['PATCH {"status":"CLOSED"}', 'PATCH {"status":"PUBLISHED"}'])
})

test('an edit sends only the changed field', async ({ asAdmin: page }) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  await openMenu(page, DRAFT.id)
  await page.getByTestId(`vacancy-edit-${DRAFT.id}`).click()
  await page.getByTestId('vacancy-form-title').fill('Renamed role')
  await page.getByTestId('vacancy-sheet-submit').click()
  await expect(page.getByTestId('vacancy-sheet')).toHaveCount(0)
  await expect(page.getByTestId(`vacancy-title-link-${DRAFT.id}`)).toHaveText('Renamed role')
  expect(writes(server.sent)).toEqual(['PATCH {"title":"Renamed role"}'])
})

test('a typed form survives 375 to 1440 and back, and asks before it is lost', async ({
  asAdmin: page,
}) => {
  const server = await serve(page)
  await serveApplications(page)
  await page.setViewportSize({ width: 375, height: 720 })
  await page.goto('/vacancies')
  // A page of the CRM to go to: the entry before the list is the empty tab.
  await page.getByTestId(`vacancy-title-link-${PUBLISHED.id}`).click()
  await expect(page.getByTestId('vacancy-page')).toBeVisible()
  await page.goBack()
  await page.getByTestId('vacancy-create-button').click()
  const title = page.getByTestId('vacancy-form-title')
  await title.fill('Typed on a phone')
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(title).toHaveValue('Typed on a phone')
  }
  expect(reads(server.sent)).toBe(1)
  await page.goForward()
  await answerable(page.getByTestId('form-discard'))
  await page.getByTestId('form-discard-back').click()
  await expect(title).toHaveValue('Typed on a phone')
})

test('the form fits every width', async ({ asAdmin: page }) => {
  await serve(page)
  await page.goto('/vacancies')
  await page.getByTestId('vacancy-create-button').click()
  await onEveryWidth(page, 'vacancy-form', page.getByTestId('vacancy-sheet'))
  await expect(page.getByTestId('vacancy-form-step-more')).toBeHidden()
  await page.getByTestId('vacancy-form-more').click()
  await onEveryWidth(page, 'vacancy-form-more', page.getByTestId('vacancy-form-step-more'))
})

test('offline: a write is refused at the press and never sent later', async ({ asAdmin: page }) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  await expect(page.getByTestId('vacancies-list')).toBeVisible()
  await page.context().setOffline(true)
  await expect(page.getByTestId('offline-notice')).toBeVisible()
  await openMenu(page, PUBLISHED.id)
  await page.getByTestId(`vacancy-close-${PUBLISHED.id}`).click()
  await expect(page.getByText('Немає з’єднання. Нічого не надіслано.')).toBeVisible()
  await page.context().setOffline(false)
  await expect(page.getByTestId('offline-notice')).toHaveCount(0)
  await expect(page.getByTestId(`vacancy-status-badge-${PUBLISHED.id}`)).toHaveText('Опублікована')
  expect(writes(server.sent)).toEqual([])
})

// ── The page of one vacancy ─────────────────────────────────────────────────

const application = (n: number, overrides: Partial<VacancyApplication> = {}) =>
  ({
    id: `00000000-0000-4000-9000-00000000000${n}`,
    vacancyId: PUBLISHED.id,
    fullName: `Вигаданий Кандидат ${n}`,
    email: `invented-candidate-with-a-long-address-${n}@example.com`,
    telegram: '@invented_name',
    linkedinUrl: 'https://www.linkedin.com/in/invented-name-that-is-long-enough-to-wrap',
    githubUrl: 'https://github.com/invented-name',
    coverLetter: 'An invented letter about work. '.repeat(40),
    resumeSizeBytes: 12_345,
    status: 'NEW',
    createdAt: '2026-02-04T10:00:00.000Z',
    ...overrides,
  }) satisfies VacancyApplication

const FIRST = application(1)
const PURGED = application(2, { resumeSizeBytes: null, status: 'VIEWED' })

/** Adds the applications of PUBLISHED to `serve`; `sent` lists their calls in order. */
async function serveApplications(page: Page, start: VacancyApplication[] = [FIRST, PURGED]) {
  const state = { list: start, sent: [] as string[] }
  const url = `**/api/vacancies/${PUBLISHED.id}/applications`
  await page.route(url, (route) => {
    state.sent.push('GET')
    return jsonValid(route, vacancyApplicationSchema.array(), state.list)
  })
  await page.route(`${url}/*`, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    const body = route.request().postData()
    state.sent.push(`${route.request().method()} ${body}`)
    const saved = {
      ...state.list.find((a) => a.id === id)!,
      ...(JSON.parse(body ?? '{}') as Partial<VacancyApplication>),
    }
    state.list = state.list.map((a) => (a.id === id ? saved : a))
    return jsonValid(route, vacancyApplicationSchema, saved)
  })
  return state
}

const DETAIL = `/vacancies/${PUBLISHED.id}`

test('the details fit every width; a long text opens in place', async ({ asAdmin: page }) => {
  const server = await serve(page, [
    { ...PUBLISHED, descriptionMd: 'A long invented line of the description. '.repeat(60) },
  ])
  const own = await serveApplications(page)
  await page.goto(DETAIL)
  await expect(page.getByTestId('vacancy-read-view')).toBeVisible()
  await onEveryWidth(page, 'vacancy-details', page.getByTestId('vacancy-page'), async (width) => {
    const least = width < 1024 ? 44 : 32
    for (const id of [
      'vacancy-detail-edit',
      `vacancy-more-${PUBLISHED.id}`,
      'vacancy-tab-details',
    ]) {
      const box = await page.getByTestId(id).boundingBox()
      expect(box!.height, `${id} at ${width}`).toBeGreaterThanOrEqual(least)
    }
  })
  const text = page.getByTestId('vacancy-description')
  await page.getByRole('button', { name: 'Читати повністю' }).click()
  // The sidebar has a button of this name too.
  const less = page.getByTestId('vacancy-page').getByRole('button', { name: 'Згорнути' })
  await expect(less).toBeVisible()
  await expect(text).toBeVisible()
  expect(reads(server.sent)).toBe(1)
  expect(own.sent).toEqual(['GET'])
})

test('the tabs live in the address and the title block stays where it is', async ({
  asAdmin: page,
}) => {
  await serve(page)
  const own = await serveApplications(page)
  await page.goto(DETAIL)
  const title = page.getByRole('heading', { level: 1 })
  const before = await title.boundingBox()
  await page.getByTestId('vacancy-tab-applications').click()
  await expect(page).toHaveURL(/tab=applications/)
  await expect(page.getByTestId('applications-list')).toBeVisible()
  expect(await title.boundingBox()).toEqual(before)
  await page.reload()
  await expect(page.getByTestId('applications-list')).toBeVisible()
  await page.getByTestId('vacancy-tab-details').click()
  await expect(page).toHaveURL(new RegExp(`${PUBLISHED.id}$`))
  expect(own.sent).toEqual(['GET', 'GET'])
})

test('the applications and the open one fit every width without another request', async ({
  asAdmin: page,
}) => {
  await serve(page)
  const own = await serveApplications(page)
  await page.goto(`${DETAIL}?tab=applications`)
  await expect(page.getByTestId('applications-list')).toBeVisible()
  await onEveryWidth(page, 'vacancy-applications', page.getByTestId('vacancy-page'), async (w) => {
    const box = await page.getByTestId(`candidate-more-${FIRST.id}`).boundingBox()
    expect(box!.height, `menu at ${w}`).toBeGreaterThanOrEqual(w < 1024 ? 44 : 32)
  })
  await page.getByTestId(`candidate-open-${FIRST.id}`).click()
  const panel = page.getByTestId('application-panel')
  await expect(panel).toBeVisible()
  await onEveryWidth(page, 'vacancy-application', panel, async (width) => {
    await settled(page)
    const [preview, download] = await Promise.all(
      ['preview', 'download'].map((action) =>
        page.getByTestId(`candidate-${action}-${FIRST.id}`).boundingBox(),
      ),
    )
    expect(preview!.width, `equal halves at ${width}`).toBeCloseTo(download!.width, 0)
    expect(preview!.height).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36)
  })
  expect(own.sent).toEqual(['GET'])
})

test('at 1440 the panel stands beside the table and another row takes its place', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serve(page)
  await serveApplications(page)
  await page.goto(`${DETAIL}?tab=applications`)
  await page.getByTestId(`candidate-open-${FIRST.id}`).click()
  await settled(page)
  const table = await page.getByTestId('applications-scroller').boundingBox()
  const panel = await page.getByRole('dialog').boundingBox()
  expect(panel!.x - (table!.x + table!.width)).toBeGreaterThanOrEqual(24)
  await page.getByTestId(`candidate-open-${PURGED.id}`).click()
  await expect(page.getByTestId(`candidate-resume-purged-${PURGED.id}`)).toBeVisible()
  await expect(page.getByTestId(`candidate-card-${PURGED.id}`)).toHaveAttribute(
    'aria-current',
    'true',
  )
})

test('a status is one request, and its undo another', async ({ asAdmin: page }) => {
  // Docked: a panel over the page is modal, and the undo waits under it until it closes.
  await page.setViewportSize({ width: 1440, height: 900 })
  await serve(page)
  const own = await serveApplications(page)
  await page.goto(`${DETAIL}?tab=applications`)
  await page.getByTestId(`candidate-open-${FIRST.id}`).click()
  const pill = page.getByTestId(`candidate-status-badge-${FIRST.id}`)
  await page.getByTestId(`candidate-status-${FIRST.id}-VIEWED`).dblclick()
  await expect(pill).toHaveText('Переглянуто')
  await page.getByRole('button', { name: 'Скасувати' }).click()
  await expect(pill).toHaveText('Новий')
  // The pill shows a status before its request is out.
  await expect
    .poll(() => writes(own.sent))
    .toEqual(['PATCH {"status":"VIEWED"}', 'PATCH {"status":"NEW"}'])
})

/** Enter as a hand holds it: the browser repeats the key until it is let go. */
async function holdEnter(page: Page) {
  for (let i = 0; i < 12; i++) {
    await page.keyboard.down('Enter')
    await page.evaluate(() => new Promise((done) => setTimeout(done, 40)))
  }
}

test('a held Enter on «Скасувати» does not press the menu it returns to', async ({
  asAdmin: page,
}) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  const badge = page.getByTestId(`vacancy-status-badge-${PUBLISHED.id}`)
  await openMenu(page, PUBLISHED.id)
  await page.getByTestId(`vacancy-close-${PUBLISHED.id}`).press('Enter')
  await expect(badge).toHaveText('Закрита')
  await expect(page.getByRole('menu')).toHaveCount(0)
  const undo = page.getByRole('button', { name: 'Скасувати' })
  await expect(undo).toBeVisible()
  // A new message takes no press for its first half second.
  await page.waitForTimeout(600)
  await undo.focus()
  await holdEnter(page)
  await expect(badge).toHaveText('Опублікована')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.keyboard.up('Enter')
  await expect
    .poll(() => writes(server.sent))
    .toEqual(['PATCH {"status":"CLOSED"}', 'PATCH {"status":"PUBLISHED"}'])
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
})

test('a held Enter on «Скасувати» does not press the status it returns to', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serve(page)
  const own = await serveApplications(page)
  await page.goto(`${DETAIL}?tab=applications`)
  await page.getByTestId(`candidate-open-${FIRST.id}`).click()
  const pill = page.getByTestId(`candidate-status-badge-${FIRST.id}`)
  const viewed = page.getByTestId(`candidate-status-${FIRST.id}-VIEWED`)
  await viewed.press('Enter')
  await expect(pill).toHaveText('Переглянуто')
  const undo = page.getByRole('button', { name: 'Скасувати' })
  await expect(undo).toBeVisible()
  // A new message takes no press for its first half second.
  await page.waitForTimeout(600)
  await undo.focus()
  await holdEnter(page)
  await page.keyboard.up('Enter')
  await expect(pill).toHaveText('Новий')
  await expect
    .poll(() => writes(own.sent))
    .toEqual(['PATCH {"status":"VIEWED"}', 'PATCH {"status":"NEW"}'])
  await expect(viewed).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(pill).toHaveText('Переглянуто')
})

test('a typed edit asks before another page takes its place', async ({ asAdmin: page }) => {
  await serve(page)
  await serveApplications(page)
  await page.goto('/vacancies')
  await page.getByTestId(`vacancy-title-link-${PUBLISHED.id}`).click()
  await page.getByTestId('vacancy-detail-edit').click()
  const title = page.getByTestId('vacancy-form-title')
  await title.fill('Typed on the page')
  await page.goBack()
  await answerable(page.getByTestId('form-discard'))
  await page.getByTestId('form-discard-back').click()
  await expect(title).toHaveValue('Typed on the page')
  await expect(page.getByTestId('form-discard')).toHaveCount(0)
  await page.goBack()
  await answerable(page.getByTestId('form-discard'))
  await page.getByTestId('form-discard-act').click()
  await expect(page.getByTestId('vacancies-list')).toBeVisible()
})

// ── A panel, its focus and the messages ─────────────────────────────────────

doubleTaps((gap) => {
  test(`a double tap ${gap} ms apart deletes nothing; a tap after it does`, async ({
    asAdmin: page,
  }) => {
    const sent: string[] = []
    await serve(page, [DRAFT])
    await page.route(`**/api/vacancies/${DRAFT.id}`, (route) => {
      sent.push(route.request().method())
      return route.fulfill({ status: 204 })
    })
    await page.route(`**/api/vacancies/${DRAFT.id}/applications`, (route) =>
      jsonValid(route, vacancyApplicationSchema.array(), []),
    )
    await page.goto(`/vacancies/${DRAFT.id}`)
    const ask = page.getByTestId('vacancy-detail-delete')
    await ask.scrollIntoViewIfNeeded()
    // Where the button of the question will stand, as at the end of a long page.
    await settled(page)
    await tapTwice(page, ask, gap)
    const question = page.getByTestId('vacancy-delete-dialog')
    await answerable(question)
    expect(sent).toEqual([])
    await expect(page.getByTestId('vacancy-delete-dialog-back')).toBeFocused()
    await page.getByTestId(`vacancy-delete-confirm-${DRAFT.id}`).tap()
    await expect(page).toHaveURL(/\/vacancies$/)
    expect(sent).toEqual(['DELETE'])
  })
})

for (const width of [320, 1440]) {
  test(`after a delete on its own page the focus is on the title of the list at ${width}`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serve(page, [DRAFT, CLOSED])
    await page.route(`**/api/vacancies/${DRAFT.id}`, (route) => route.fulfill({ status: 204 }))
    await page.route(`**/api/vacancies/${DRAFT.id}/applications`, (route) =>
      jsonValid(route, vacancyApplicationSchema.array(), []),
    )
    await page.goto(`/vacancies/${DRAFT.id}`)
    await page.getByTestId('vacancy-detail-delete').click()
    await answerable(page.getByTestId('vacancy-delete-dialog'))
    await page.getByTestId(`vacancy-delete-confirm-${DRAFT.id}`).click()
    await expect(page.getByTestId('vacancies-list')).toBeVisible()
    await settled(page)
    await expect(page.getByRole('heading', { level: 1, name: 'Вакансії' })).toBeFocused()
  })
}

for (const width of [320, 375, 768, 1024, 1440]) {
  test(`«Редагувати» of the row menu hands the focus to the form at ${width}`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serve(page)
    await page.goto('/vacancies')
    await openMenu(page, DRAFT.id)
    await page.getByTestId(`vacancy-edit-${DRAFT.id}`).click()
    await expect(page.getByTestId('vacancy-sheet')).toBeVisible()
    await expect(page.getByRole('menu')).toHaveCount(0)
    await settled(page)
    await expect(page.getByTestId('vacancy-form-title')).toBeFocused()
  })
}

test('an application opened with the mouse has the focus on its title', async ({
  asAdmin: page,
}) => {
  await serve(page)
  await serveApplications(page)
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`${DETAIL}?tab=applications`)
    await page.getByTestId(`candidate-open-${FIRST.id}`).click()
    const panel = page.getByRole('dialog')
    await expect(panel).toBeVisible()
    await settled(page)
    await expect(panel.locator('[data-panel-title]'), `at ${width}`).toBeFocused()
  }
})

/** The round add button stands at the same height as the messages; the board has it on a tablet too. */
for (const [path, name, widths] of [
  ['/vacancies', 'Нова вакансія', [320, 375]],
  ['/projects', 'Новий проєкт', [320, 375]],
  ['/interviews', 'Нова співбесіда', [320, 375, 768]],
] as const)
  for (const width of widths)
    test(`at ${width} a message leaves the add button of ${path} free`, async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width, height: 800 })
      await serve(page)
      await page.goto('/vacancies')
      await openMenu(page, PUBLISHED.id)
      await page.getByTestId(`vacancy-close-${PUBLISHED.id}`).click()
      const message = page.locator('[data-feedback]')
      // The pointer over the message keeps it on the screen; it goes along to the next page.
      await message.hover()
      await page.evaluate((to) => {
        window.history.pushState({}, '', to)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }, path)
      const add = page.getByRole('button', { name, exact: true })
      await expect(add).toBeVisible()
      await settled(page)
      const [button, box] = [(await add.boundingBox())!, (await message.boundingBox())!]
      const apart =
        box.x + box.width <= button.x ||
        box.x >= button.x + button.width ||
        box.y + box.height <= button.y ||
        box.y >= button.y + button.height
      expect(apart, JSON.stringify({ button, box })).toBe(true)
      await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2)
      await expect(page.getByRole('dialog')).toBeVisible()
    })

for (const width of [1440, 1920]) {
  test(`at ${width} the docked form leaves the header, a gutter and its buttons free`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const server = await serve(page)
    await page.goto('/vacancies')
    const right = async () => {
      const box = (await page.getByTestId('floating-stack').boundingBox())!
      return Math.round(width - (box.x + box.width))
    }
    const list = page.getByTestId('vacancies-list')
    await expect(list).toBeVisible()
    expect(await right()).toBe(24)
    await openMenu(page, PUBLISHED.id)
    await page.getByTestId(`vacancy-close-${PUBLISHED.id}`).click()
    const undo = page.getByRole('button', { name: 'Скасувати' })
    await expect(undo).toBeVisible()
    // The pointer over the message keeps it on the screen.
    await undo.hover()
    await page.getByTestId(`vacancy-more-${DRAFT.id}`).press('Enter')
    await page.getByTestId(`vacancy-edit-${DRAFT.id}`).press('Enter')
    const panel = page.getByRole('dialog')
    await expect(panel).toHaveAttribute('data-presentation', 'docked')
    await settled(page)

    const form = (await panel.boundingBox())!
    const table = (await list.boundingBox())!
    expect(form.x - (table.x + table.width)).toBeGreaterThanOrEqual(24)
    const header = (await page.locator('header').first().boundingBox())!
    expect(form.y).toBeGreaterThanOrEqual(header.y + header.height - 1)
    const stack = (await page.getByTestId('floating-stack').boundingBox())!
    expect(stack.x + stack.width).toBeLessThanOrEqual(form.x)
    expect(await right()).toBe(24 + 480)

    await page.getByTestId('vacancy-form-title').fill('Renamed role')
    await page.getByTestId('vacancy-sheet-submit').click()
    await expect(panel).toHaveCount(0)
    expect(writes(server.sent)).toEqual([
      'PATCH {"status":"CLOSED"}',
      'PATCH {"title":"Renamed role"}',
    ])
    expect(await right()).toBe(24)
  })
}

for (const width of [375, 1024, 1440]) {
  test(`at ${width} the answer for one application comes while another is open`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serve(page)
    const own = await serveApplications(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(`**/api/vacancies/${PUBLISHED.id}/applications/${FIRST.id}`, async (route) => {
      await held
      return route.fallback()
    })
    await page.goto(`${DETAIL}?tab=applications`)
    await page.getByTestId(`candidate-open-${FIRST.id}`).click()
    await page.getByTestId(`candidate-status-${FIRST.id}-VIEWED`).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.getByTestId(`candidate-open-${PURGED.id}`).click()
    await expect(page.getByRole('dialog')).toContainText(PURGED.fullName)
    release()
    const corner = page.getByTestId('floating-stack')
    await expect(corner).toContainText(`Статус відгуку змінено: ${FIRST.fullName}`)
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Скасувати' })).toHaveCount(0)

    await page.keyboard.press('Escape')
    await corner.getByRole('button', { name: 'Скасувати' }).click()
    await expect
      .poll(() => writes(own.sent))
      .toEqual(['PATCH {"status":"VIEWED"}', 'PATCH {"status":"NEW"}'])
  })
}

for (const width of [320, 768, 1280]) {
  test(`at ${width} a status changed in the panel is undone in the panel`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serve(page)
    const own = await serveApplications(page)
    await page.goto(`${DETAIL}?tab=applications`)
    await page.getByTestId(`candidate-open-${FIRST.id}`).click()
    const viewed = page.getByTestId(`candidate-status-${FIRST.id}-VIEWED`)
    const beside = await viewed.evaluate((button) => {
      const word = button.querySelector('span')!.getBoundingClientRect()
      return word.left - button.getBoundingClientRect().left
    })
    expect(beside, 'the longest word has room in its button').toBeGreaterThanOrEqual(8)
    await viewed.click()
    const line = page.getByTestId('application-undo')
    await expect(line).toContainText(`Статус відгуку змінено: ${FIRST.fullName}`)
    await expect(line).toBeInViewport({ ratio: 1 })
    await line.getByRole('button', { name: 'Скасувати' }).click()
    await expect(line).not.toContainText('Статус')
    await expect(page.getByRole('dialog').locator('[data-panel-title]')).toBeFocused()
    await expect
      .poll(() => writes(own.sent))
      .toEqual(['PATCH {"status":"VIEWED"}', 'PATCH {"status":"NEW"}'])
  })
}

for (const width of [320, 375, 768]) {
  test(`at ${width} the longest name of a vacancy is read whole while it is typed`, async ({
    asAdmin: page,
  }) => {
    await serve(page)
    await page.setViewportSize({ width, height: 720 })
    await page.goto('/vacancies')
    await page.getByTestId('vacancy-create-button').click()
    const title = page.getByTestId('vacancy-form-title')
    await expect(title).toBeVisible()
    await settled(page)
    const height = async () => (await title.boundingBox())!.height
    expect(await height()).toBe(48)
    // 120 characters is the most a name can have.
    for (const length of [60, 90, 120]) {
      await title.fill(
        'Senior Invented Engineer of Long Names '.repeat(4).slice(0, length - 1) + 'x',
      )
      const [inside, shown] = await title.evaluate((el) => [el.scrollHeight, el.clientHeight])
      expect(inside, `${length} characters`).toBeLessThanOrEqual(shown!)
      // whole lines of 24 px in a field of 48 for one
      expect(((await height()) - 48) % 24, `${length} characters`).toBe(0)
    }
  })
}

test('the tabs stand where their skeleton stood', async ({ asAdmin: page }) => {
  await serveApplications(page)
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/vacancies', async (route) => {
      await held
      return jsonValid(route, vacancySchema.array(), [
        CLOSED,
        { ...PUBLISHED, title: 'Short role' },
      ])
    })
    await page.goto(DETAIL)
    const bar = page
      .getByTestId('vacancy-detail-skeleton')
      .locator('> div')
      .first()
      .locator('> :last-child')
    await expect(bar).toBeVisible()
    const before = (await bar.boundingBox())!.y
    release()
    const tabs = page.getByRole('tablist', { name: 'Розділи вакансії' })
    await expect(tabs).toBeVisible()
    await settled(page)
    expect((await tabs.boundingBox())!.y, `at ${width}`).toBeCloseTo(before, 0)
    await page.unroute('**/api/vacancies')
  }
})

test('the page of a vacancy has no accessibility violation', async ({ asAdmin: page }) => {
  await serve(page)
  await serveApplications(page)
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [tab, content] of [
      ['', 'vacancy-detail'],
      ['?tab=applications', 'applications-list'],
    ] as const) {
      await page.goto(`${DETAIL}${tab}`)
      await expect(page.getByTestId(content)).toBeVisible()
      await settled(page)
      const { violations, passes } = await scan(page)
      expect(passes).toBeGreaterThan(0)
      // The search button of the sidebar, which the baseline has for every page at this width.
      const known = width === 1440 ? { 'label-content-name-mismatch': 1 } : {}
      expect(compare(`vacancy${tab} @${width}`, violations, known)).toEqual([])
    }
  }
})

test.describe('by touch at 375', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })

  test('after two changes a double tap on «Скасувати» takes back one; a later tap the other', async ({
    asAdmin: page,
  }) => {
    await serve(page)
    const own = await serveApplications(page)
    await page.goto(`${DETAIL}?tab=applications`)
    const touch = await longQuiet(page)
    await page.getByTestId(`candidate-open-${FIRST.id}`).tap()
    const status = (to: string) => page.getByTestId(`candidate-status-${FIRST.id}-${to}`)
    const sent = ['PATCH {"status":"VIEWED"}', 'PATCH {"status":"REJECTED"}']
    const undo = page.getByTestId('application-undo').getByRole('button', { name: 'Скасувати' })
    await status('VIEWED').tap()
    await expect(undo).toBeVisible()
    await expect(status('REJECTED')).toBeEnabled()
    await status('REJECTED').tap()
    await expect.poll(() => writes(own.sent)).toEqual(sent)
    await expect(page.getByTestId('floating-stack').getByText('Скасувати')).toHaveCount(2)
    await loud(undo)
    await touch(undo)
    await touch(undo)
    await loud(undo)
    sent.push('PATCH {"status":"VIEWED"}')
    await expect.poll(() => writes(own.sent)).toEqual(sent)
    await touch(undo)
    sent.push('PATCH {"status":"NEW"}')
    await expect.poll(() => writes(own.sent)).toEqual(sent)
  })

  test('the button of a message at the top takes no tap in its first moment; a later one it does', async ({
    asAdmin: page,
  }) => {
    await serve(page)
    const own = await serveApplications(page)
    await page.goto(`${DETAIL}?tab=applications`)
    const touch = await longQuiet(page)
    await page.getByTestId(`candidate-open-${FIRST.id}`).tap()
    await page.getByTestId(`candidate-status-${FIRST.id}-VIEWED`).tap()
    const undo = page.getByTestId('application-undo').getByRole('button', { name: 'Скасувати' })
    await expect(undo).toBeVisible()
    // Somebody else gave it a third status, so the undo sends nothing and says so.
    own.list = own.list.map((a) => (a.id === FIRST.id ? { ...a, status: 'REJECTED' } : a))
    await loud(undo)
    await touch(undo)
    const message = page.locator('[data-sonner-toast]').filter({ hasText: 'вже змінили' })
    const close = message.getByRole('button', { name: 'Закрити сповіщення' })
    // It slides in: a tap by place would miss a button that still moves.
    await expect(message).toHaveAttribute('data-mounted', 'true')
    await message.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    // What was closed still fades for a moment, so the press itself is asked for.
    await close.evaluate((el) =>
      el.addEventListener('click', () => el.setAttribute('data-pressed', '')),
    )
    await touch(close)
    await loud(close)
    await expect(close).toBeVisible()
    await expect(close).not.toHaveAttribute('data-pressed')
    await touch(close)
    await expect(message).toHaveCount(0)
  })
})

for (const width of [320, 375])
  test.describe(`a held finger at ${width}`, () => {
    test.use({ viewport: { width, height: 812 }, hasTouch: true, isMobile: true })

    test('that came down on «Скасувати» at once takes nothing back; a later tap does', async ({
      asAdmin: page,
    }) => {
      await serve(page)
      const own = await serveApplications(page)
      await page.goto(`${DETAIL}?tab=applications`)
      const touch = await longQuiet(page)
      await page.getByTestId(`candidate-open-${FIRST.id}`).tap()
      await page.getByTestId(`candidate-status-${FIRST.id}-VIEWED`).tap()
      const undo = page.getByTestId('application-undo').getByRole('button', { name: 'Скасувати' })
      await holdThrough(page, undo)
      await expect(undo).toBeVisible()
      expect(writes(own.sent)).toEqual(['PATCH {"status":"VIEWED"}'])
      await touch(undo)
      await expect
        .poll(() => writes(own.sent))
        .toEqual(['PATCH {"status":"VIEWED"}', 'PATCH {"status":"NEW"}'])
    })
  })

test.describe('by touch at 320', () => {
  test.use({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true })

  test('the second tap of a double tap does not take a new status back; a later one does', async ({
    asAdmin: page,
  }) => {
    await serve(page)
    const own = await serveApplications(page)
    await page.goto(`${DETAIL}?tab=applications`)
    const touch = await longQuiet(page)
    await page.getByTestId(`candidate-open-${FIRST.id}`).tap()
    await page.getByTestId(`candidate-status-${FIRST.id}-VIEWED`).tap()
    const undo = page.getByTestId('application-undo').getByRole('button', { name: 'Скасувати' })
    await touch(undo)
    await expect(undo).toBeVisible()
    await loud(undo)
    expect(writes(own.sent)).toEqual(['PATCH {"status":"VIEWED"}'])
    await touch(undo)
    await expect
      .poll(() => writes(own.sent))
      .toEqual(['PATCH {"status":"VIEWED"}', 'PATCH {"status":"NEW"}'])
  })
})
