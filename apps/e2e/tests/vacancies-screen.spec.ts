/**
 * The vacancies screens against mocked answers: layout on every device class, no request twice, no
 * request on a breakpoint change, no write without a question where the spec asks for one. The rules
 * of the server itself are in `vacancies.spec.ts`, on the real stack.
 */
import type { Page } from '@playwright/test'
import { vacancySchema, type Vacancy } from '../../../packages/shared/src/schemas/vacancies'
import { test, expect } from './fixtures'
import { jsonValid } from './fixtures/route-helpers'
import { onEveryWidth } from './fixtures/screen-check'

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
  })
  expect(reads(server.sent)).toBe(1)
})

test('a filter changes the rows without a request and moves nothing above them', async ({
  asAdmin: page,
}) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  const filter = page.getByTestId('vacancies-status-filter')
  const before = await filter.boundingBox()
  await page.getByTestId('vacancies-status-filter-CLOSED').click()
  await expect(page.locator('[data-testid^="vacancy-card-"]')).toHaveCount(1)
  expect(await filter.boundingBox()).toEqual(before)
  expect(reads(server.sent)).toBe(1)
})

test('publish asks first, sends one request, and the row says so', async ({ asAdmin: page }) => {
  const server = await serve(page)
  await page.goto('/vacancies')
  await openMenu(page, DRAFT.id)
  await page.getByTestId(`vacancy-publish-${DRAFT.id}`).click()
  await expect(page.getByTestId('vacancy-publish-confirm')).toContainText(DRAFT.title)
  expect(writes(server.sent)).toEqual([])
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
  expect(writes(server.sent)).toEqual(['PATCH {"status":"CLOSED"}', 'PATCH {"status":"PUBLISHED"}'])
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
  await page.setViewportSize({ width: 375, height: 720 })
  await page.goto('/vacancies')
  await page.getByTestId('vacancy-create-button').click()
  const title = page.getByTestId('vacancy-form-title')
  await title.fill('Typed on a phone')
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(title).toHaveValue('Typed on a phone')
  }
  expect(reads(server.sent)).toBe(1)
  await page.goBack()
  await expect(page.getByTestId('form-discard')).toBeVisible()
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
