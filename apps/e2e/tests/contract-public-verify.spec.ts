/**
 * Public contract check page, the target of the QR code on a signed contract: opened without a
 * session, against a mocked API. The answer of the real endpoint is pinned in `apps/api`
 * (`contracts-verify.controller.spec.ts`, `contract-verify.realdb.integration.spec.ts`).
 */
import type { Page } from '@playwright/test'
import { apiErrorEnvelopeSchema } from '../../../packages/shared/src/schemas/api-errors'
import { contractVerifyResponseSchema } from '../../../packages/shared/src/schemas/contracts'
import { compare, scan } from '../fixtures/a11y-ratchet'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'
import { settled } from '../fixtures/settled'
import { API_RE, expect, test } from './fixtures'
import { jsonValid, noContent } from './fixtures/route-helpers'

const ID = '3f0f7c52-5d0a-4f0e-9a51-0d5f3f1f7a10'
const VERIFY = new RegExp(`${API_RE}/contracts/verify/[^/?]+$`)
const SIGNED = { signed: true, contractNumber: 'CHK-7F3A9C', signedOn: '2026-12-31' }

const NOT_FOUND = {
  statusCode: 404,
  code: 'SIGNED_CONTRACT_NOT_FOUND',
  message: 'Signed contract not found',
}

// Already the next year in Kyiv: the foot of the page shows the clock of the reader.
const CHECKED = '2026-12-31T22:30:00Z'
const RETRIED = '2026-12-31T22:35:00Z'

const COPY = {
  uk: {
    h1: 'Перевірка контракту',
    signed: 'Контракт підписано',
    day: /^31 грудня 2026/,
    notFound: 'Контракт не знайдено',
    failed: 'Не вдалося перевірити контракт',
    retry: 'Повторити',
    checked: '1 січ. 2027 р., 00:30',
    retried: '1 січ. 2027 р., 00:35',
  },
  en: {
    h1: 'Contract check',
    signed: 'Contract signed',
    day: /^31 December 2026/,
    notFound: 'Contract not found',
    failed: 'Could not check the contract',
    retry: 'Retry',
    checked: '1 Jan 2027, 00:30',
    retried: '1 Jan 2027, 00:35',
  },
} as const
type Locale = keyof typeof COPY

async function open(page: Page, locale: Locale, width: number): Promise<void> {
  await page
    .context()
    .addCookies([{ name: 'pref_locale', value: locale, domain: 'localhost', path: '/' }])
  await page.setViewportSize({ width, height: 800 })
  await page.clock.setFixedTime(CHECKED)
  await page.goto(`/contract/v/${ID}`)
}

/** The last line of the page: the product and the time of the answer. */
async function expectFoot(page: Page, time: string): Promise<void> {
  const foot = page.getByRole('contentinfo')
  await expect(foot.getByText('CheekyCheeseIT CRM', { exact: true })).toBeVisible()
  await expect(foot.getByText(time, { exact: true })).toBeVisible()
}

/** One h1, no sideways scroll, no axe violation. */
async function expectSoundPage(page: Page, h1: string): Promise<void> {
  await settled(page)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(h1)
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
  const { violations, passes } = await scan(page)
  expect(passes, 'rules that axe passed: 0 means that it saw no page').toBeGreaterThan(0)
  expect(compare('/contract/v/$id', violations)).toEqual([])
}

test.describe('Public contract check', () => {
  test.use({ timezoneId: 'Europe/Kyiv' })

  for (const locale of ['uk', 'en'] as const) {
    const copy = COPY[locale]

    for (const width of [320, 375, 768, 1024, 1440]) {
      test(`a signed contract, ${locale} at ${width}: number and day, no session`, async ({
        page,
      }) => {
        const messages = await loadMessages(locale)
        await page.route(VERIFY, (route) => jsonValid(route, contractVerifyResponseSchema, SIGNED))
        await open(page, locale, width)

        const main = page.getByRole('main')
        await expect(
          main.getByRole('heading', { name: assertInCatalog(messages, copy.signed) }),
        ).toBeVisible()
        await expect(main.getByText(SIGNED.contractNumber)).toBeVisible()
        await expect(main.getByText(copy.day)).toBeVisible()
        await expectFoot(page, copy.checked)
        await expect(page).toHaveURL(`/contract/v/${ID}`)
        await expectSoundPage(page, copy.h1)
      })
    }

    for (const width of [320, 1440]) {
      test(`the skeleton, ${locale} at ${width}: the cards and the foot take their place without a move`, async ({
        page,
      }) => {
        let answer = () => {}
        const held = new Promise<void>((resolve) => (answer = resolve))
        await page.route(VERIFY, async (route) => {
          await held
          return jsonValid(route, contractVerifyResponseSchema, SIGNED)
        })
        const foot = page.getByText('CheekyCheeseIT CRM', { exact: true })
        const boxes = (testId: string) =>
          page.getByTestId(testId).evaluate((state) =>
            [...state.children, document.querySelector('footer p')!].map((part) => {
              const { top, height } = part.getBoundingClientRect()
              return { top, height }
            }),
          )
        await open(page, locale, width)
        await expect(page.getByTestId('contract-verify-loading')).toBeVisible()
        await settled(page)
        const skeleton = await boxes('contract-verify-loading')
        expect(skeleton).toHaveLength(3)
        await expect(foot).toBeHidden()

        answer()
        await expect(page.getByTestId('contract-verify-signed')).toBeVisible()
        expect(await boxes('contract-verify-signed')).toEqual(skeleton)
        await expectFoot(page, copy.checked)
      })

      test(`an unknown id, ${locale} at ${width}: a neutral page with nothing to retry`, async ({
        page,
      }) => {
        const messages = await loadMessages(locale)
        await page.route(VERIFY, (route) =>
          jsonValid(route, apiErrorEnvelopeSchema, NOT_FOUND, 404),
        )
        await open(page, locale, width)

        await expect(
          page.getByRole('heading', { name: assertInCatalog(messages, copy.notFound) }),
        ).toBeVisible()
        await expect(page.getByRole('button')).toHaveCount(0)
        await expectFoot(page, copy.checked)
        await expectSoundPage(page, copy.h1)
      })

      test(`the rate limit, ${locale} at ${width}: the check failed, and a retry holds its button until the answer`, async ({
        page,
      }) => {
        const messages = await loadMessages(locale)
        let calls = 0
        let answerRetry = () => {}
        const held = new Promise<void>((resolve) => (answerRetry = resolve))
        await page.route(VERIFY, async (route) => {
          calls += 1
          // The page reads the status of a failed answer, never its body.
          if (calls === 1) return noContent(route, 429)
          await held
          return jsonValid(route, contractVerifyResponseSchema, SIGNED)
        })
        await open(page, locale, width)

        await expect(
          page.getByRole('heading', { name: assertInCatalog(messages, copy.failed) }),
        ).toBeVisible()
        await expectFoot(page, copy.checked)
        await expectSoundPage(page, copy.h1)
        const retry = page.getByRole('button', { name: assertInCatalog(messages, copy.retry) })
        const before = (await retry.boundingBox())!
        expect(before.height).toBeGreaterThanOrEqual(44)

        await page.clock.setFixedTime(RETRIED)
        await retry.focus()
        await page.keyboard.press('Enter')
        await expect(retry).toHaveAttribute('aria-disabled', 'true')
        await page.keyboard.press('Enter')
        await expect(retry).toBeFocused()
        expect(await retry.boundingBox()).toEqual(before)
        expect(calls).toBe(2)
        await expectFoot(page, copy.checked)

        answerRetry()
        await expect(page.getByTestId('contract-verify-signed')).toBeVisible()
        await expect(page.getByRole('main')).toBeFocused()
        await expectFoot(page, copy.retried)
        expect(calls).toBe(2)
      })
    }
  }
})
