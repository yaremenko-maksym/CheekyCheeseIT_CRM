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
const SIGNED = { signed: true, contractNumber: 'CHK-7F3A9C', signedOn: '2027-01-01' }

const NOT_FOUND = {
  statusCode: 404,
  code: 'SIGNED_CONTRACT_NOT_FOUND',
  message: 'Signed contract not found',
}

const COPY = {
  uk: {
    h1: 'Перевірка контракту',
    signed: 'Контракт підписано',
    day: /^1 січня 2027/,
    notFound: 'Контракт не знайдено',
    failed: 'Не вдалося перевірити контракт',
    retry: 'Спробувати ще раз',
  },
  en: {
    h1: 'Contract check',
    signed: 'Contract signed',
    day: /^1 January 2027/,
    notFound: 'Contract not found',
    failed: 'Could not check the contract',
    retry: 'Try again',
  },
} as const
type Locale = keyof typeof COPY

async function open(page: Page, locale: Locale, width: number): Promise<void> {
  await page
    .context()
    .addCookies([{ name: 'pref_locale', value: locale, domain: 'localhost', path: '/' }])
  await page.setViewportSize({ width, height: 800 })
  await page.goto(`/contract/v/${ID}`)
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
  for (const locale of ['uk', 'en'] as const) {
    const copy = COPY[locale]

    for (const width of [320, 375, 768, 1024, 1440]) {
      test(`a signed contract, ${locale} at ${width}: number and day, no session`, async ({
        page,
      }) => {
        const messages = await loadMessages(locale)
        await page.route(VERIFY, (route) => jsonValid(route, contractVerifyResponseSchema, SIGNED))
        await open(page, locale, width)

        const status = page.getByRole('status')
        await expect(
          status.getByRole('heading', { name: assertInCatalog(messages, copy.signed) }),
        ).toBeVisible()
        await expect(status.getByText(SIGNED.contractNumber)).toBeVisible()
        await expect(status.getByText(copy.day)).toBeVisible()
        await expect(page).toHaveURL(`/contract/v/${ID}`)
        await expectSoundPage(page, copy.h1)
      })
    }

    for (const width of [320, 1440]) {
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
        await expectSoundPage(page, copy.h1)
      })

      test(`the rate limit, ${locale} at ${width}: the check failed, and a retry answers`, async ({
        page,
      }) => {
        const messages = await loadMessages(locale)
        let calls = 0
        // The page reads the status of a failed answer, never its body.
        await page.route(VERIFY, (route) =>
          ++calls === 1
            ? noContent(route, 429)
            : jsonValid(route, contractVerifyResponseSchema, SIGNED),
        )
        await open(page, locale, width)

        await expect(
          page.getByRole('heading', { name: assertInCatalog(messages, copy.failed) }),
        ).toBeVisible()
        await expectSoundPage(page, copy.h1)
        const retry = page.getByRole('button', { name: assertInCatalog(messages, copy.retry) })
        expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        await retry.click()
        await expect(page.getByTestId('contract-verify-signed')).toBeVisible()
      })
    }
  }
})
