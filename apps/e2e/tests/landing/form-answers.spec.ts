/**
 * landing/form-answers.spec.ts — what both public forms answer after a submit,
 * measured in a real browser (PR #1727, fix round 2): the answer is on the
 * screen of a phone and has focus, no request leaves without a captcha token,
 * the cover letter has the length the API counts, and no placeholder is cut.
 *
 * Every API response is mocked, so the file needs only a landing server:
 * a static build (`vite preview`) or the dev server, via `LANDING_BASE_URL`.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { blockTurnstile, passTurnstile, waitForTurnstileToken } from './turnstile-stub'

const SLUG = 'e2e-mock-vacancy'
const VACANCY = {
  slug: SLUG,
  title: 'E2E Mock Role',
  domain: 'AI',
  seniority: 'SENIOR',
  employmentType: 'FULL_TIME',
  location: 'Remote',
  publishedAt: '2026-12-01T00:00:00.000Z',
  isFallback: false,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryPeriod: null,
}
const VACANCY_DETAIL = {
  ...VACANCY,
  descriptionMd: '## About the role\n\n' + 'A paragraph about the work of the team.\n\n'.repeat(12),
  skills: null,
  experienceMonths: null,
  qualifications: null,
  responsibilities: null,
  jobBenefits: null,
  workHours: null,
  relatedVacancies: [],
}

async function mockVacancyApi(page: Page) {
  await page.route('**/api/public/vacancies*', (route) => route.fulfill({ json: [VACANCY] }))
  await page.route(`**/api/public/vacancies/${SLUG}*`, (route) =>
    route.fulfill({ json: VACANCY_DETAIL }),
  )
}

interface FormCase {
  form: string
  path: string
  endpoint: string
  submitName: string
  successText: string
  fill: (page: Page) => Promise<void>
}

const FORMS: FormCase[] = [
  {
    form: 'application form',
    path: `/careers/${SLUG}/`,
    endpoint: `**/api/public/vacancies/${SLUG}/apply`,
    submitName: 'Submit application',
    successText: 'Application received',
    fill: async (page) => {
      await page.getByLabel('Full name').fill('Ada Lovelace')
      await page.getByLabel('Email').fill('ada@example.com')
      await page.locator('input[type="file"]').setInputFiles({
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 fake'),
      })
    },
  },
  {
    form: 'contact form',
    path: '/',
    endpoint: '**/api/public/contact',
    submitName: 'Send message',
    successText: 'Message received',
    fill: async (page) => {
      await page.getByLabel('Name').fill('Ada Lovelace')
      await page.getByLabel('Email').fill('ada@example.com')
      await page.getByLabel('What are you building?').fill('We need a senior team.')
    },
  },
]

async function openForm(page: Page, path: string) {
  await mockVacancyApi(page)
  await page.goto(path)
  await page.waitForSelector('footer', { state: 'visible' })
}

/** Between the sticky header and the bottom edge of the screen, whole. */
async function expectOnScreen(page: Page, answer: Locator) {
  const header = page.locator('header').first()
  await expect
    .poll(async () => {
      const [box, bar] = [await answer.boundingBox(), await header.boundingBox()]
      const screenHeight = page.viewportSize()?.height ?? 0
      if (!box || !bar) return 'not rendered'
      if (box.y < bar.y + bar.height) return `top at ${box.y}, under the header or above the screen`
      if (box.y + box.height > screenHeight)
        return `bottom at ${box.y + box.height}, off the screen`
      return 'on screen'
    })
    .toBe('on screen')
}

const SCREENS = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]

for (const c of FORMS) {
  for (const viewport of SCREENS) {
    test.describe(`${c.form} at ${viewport.width}x${viewport.height}`, () => {
      test.use({ viewport })

      test('QA-M-1: the error banner is on the screen and has focus', async ({ page }) => {
        await passTurnstile(page)
        await page.route(c.endpoint, (route) => route.fulfill({ status: 503, json: {} }))
        await openForm(page, c.path)
        await c.fill(page)
        const submit = page.getByRole('button', { name: c.submitName })
        await submit.scrollIntoViewIfNeeded()
        await waitForTurnstileToken(page)
        await submit.click()

        const banner = page.getByRole('main').getByRole('alert')
        await expect(banner).toBeFocused()
        await expectOnScreen(page, banner)
      })

      test('QA-M-1: the success card is on the screen and has focus', async ({ page }) => {
        await passTurnstile(page)
        await page.route(c.endpoint, (route) => route.fulfill({ status: 201, json: {} }))
        await openForm(page, c.path)
        await c.fill(page)
        const submit = page.getByRole('button', { name: c.submitName })
        await submit.scrollIntoViewIfNeeded()
        await waitForTurnstileToken(page)
        await submit.click()

        const card = page.getByRole('main').getByRole('status')
        await expect(card).toContainText(c.successText)
        await expect(card).toBeFocused()
        await expectOnScreen(page, card)
      })
    })
  }

  test.describe(`${c.form} without a captcha token`, () => {
    test('CR-M-1: blocked script: the form names the captcha and sends nothing', async ({
      page,
    }) => {
      await blockTurnstile(page)
      let requests = 0
      await page.route(c.endpoint, (route) => {
        requests += 1
        return route.fulfill({ status: 400, json: {} })
      })
      await openForm(page, c.path)
      await c.fill(page)
      await page.getByRole('button', { name: c.submitName }).click()

      await expect(page.getByRole('main').getByRole('alert')).toContainText(
        'The "I\'m not a robot" check didn\'t go through',
      )
      expect(requests).toBe(0)
    })
  })
}

test('QA-L-1: a letter with line breaks reaches the API at the length the form counted', async ({
  page,
}) => {
  await passTurnstile(page)
  let body = ''
  await page.route(`**/api/public/vacancies/${SLUG}/apply`, (route) => {
    body = route.request().postDataBuffer()?.toString('utf8') ?? ''
    return route.fulfill({ status: 201, json: {} })
  })
  await openForm(page, `/careers/${SLUG}/`)
  await FORMS[0]!.fill(page)
  const letter = page.getByLabel('Cover letter')
  const submit = page.getByRole('button', { name: 'Submit application' })

  // 1981 characters on the screen, 2001 for the API: refused before the send.
  await letter.fill('a\n'.repeat(20) + 'a'.repeat(1941))
  await submit.scrollIntoViewIfNeeded()
  await waitForTurnstileToken(page)
  await submit.click()
  await expect(
    page.getByText('Your cover letter can be at most 2000 characters long'),
  ).toBeVisible()
  expect(body).toBe('')

  // One character less is exactly the limit of the API.
  await letter.fill('a\n'.repeat(20) + 'a'.repeat(1940))
  await submit.click()
  await expect(page.getByRole('main').getByRole('status')).toContainText('Application received')
  const sent = /name="coverLetter"\r\n\r\n([\s\S]*?)\r\n--/.exec(body)?.[1]
  expect(sent).toHaveLength(2000)
})

test.describe('QA-L-2, QA-L-3: no placeholder is cut', () => {
  const LOCALE_PREFIXES = { en: '', uk: '/uk', ru: '/ru', es: '/es', pt: '/pt' }
  const WIDTHS = [320, 390, 1024, 1280, 1440]

  for (const [locale, prefix] of Object.entries(LOCALE_PREFIXES)) {
    test(`${locale}: every one-line field of both forms, ${WIDTHS.join('/')} px`, async ({
      page,
    }) => {
      await passTurnstile(page)
      const cut: string[] = []
      for (const path of [`${prefix}/`, `${prefix}/careers/${SLUG}/`]) {
        await openForm(page, path)
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 })
          const fields = await page.locator('main form input[placeholder]').evaluateAll((inputs) =>
            inputs.map((input) => {
              const field = input as HTMLInputElement
              const style = getComputedStyle(field)
              const context = document.createElement('canvas').getContext('2d')!
              context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
              // Not `clientWidth`: for an input, Chromium 161 leaves the padding out
              // of it and Chromium 147 did not.
              const edges = [
                style.borderLeftWidth,
                style.borderRightWidth,
                style.paddingLeft,
                style.paddingRight,
              ]
              const room = edges.reduce(
                (left, edge) => left - parseFloat(edge),
                field.getBoundingClientRect().width,
              )
              return {
                name: field.name,
                placeholder: field.placeholder,
                room,
                text: context.measureText(field.placeholder).width,
              }
            }),
          )
          expect(fields.length).toBeGreaterThan(0)
          for (const field of fields) {
            if (field.text > field.room) {
              cut.push(`${width}px: "${field.placeholder}" is ${field.text}px in ${field.room}px`)
            }
          }
        }
      }
      expect(cut).toEqual([])
    })
  }
})
