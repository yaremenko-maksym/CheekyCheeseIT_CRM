/**
 * Onboarding in the new design (docs/design/screens/onboarding): the frame on three widths, and the
 * two legal writes when the network, the contract or the terms do not stay as they were.
 */
import { test, expect, type Page } from '@playwright/test'
import { USERS, mockAuthAs, API_GLOB } from '../../fixtures'
import { contractPdf, readContract } from '../../fixtures/read-contract'
import { jsonValid } from '../../fixtures/route-helpers'
import {
  signContractSchema,
  signedContractSchema,
} from '../../../../../packages/shared/src/schemas/contracts'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import { onboardingStatusSchema } from '../../../../../packages/shared/src/schemas/onboarding'
import {
  acceptTosSchema,
  tosAcceptanceSchema,
  tosVersionSchema,
} from '../../../../../packages/shared/src/schemas/tos'

const CRM_ROOT = /^https?:\/\/[^/]+\/?(\?.*)?$/
const id = (n: number) => `b0000000-0000-4000-8000-00000000000${n}`

const terms = (version: number) => ({
  id: id(version),
  version,
  bodyMarkdown: `# Terms\n\nText of version ${version}.\n\n${'A longer paragraph. '.repeat(200)}`,
  isActive: true,
  createdByUserId: id(9),
  createdAt: '2026-01-01T00:00:00.000Z',
})

/** The API as far as onboarding needs it; a test turns its switches while the page is open. */
async function mockOnboarding(page: Page, patch: Partial<Record<string, unknown>> = {}) {
  const api = {
    requiresContract: true,
    requiresTos: true,
    contractReady: true,
    terms: terms(1),
    textHash: 'hash-1',
    statusDown: false,
    /** The write is saved, but its answer never arrives. */
    loseAnswer: false,
    signs: [] as unknown[],
    accepts: [] as unknown[],
    ...patch,
  }
  await mockAuthAs(page, USERS.senior)
  await page.unroute(`${API_GLOB}/onboarding/status`)
  await page.route(`${API_GLOB}/onboarding/status`, (route) =>
    api.statusDown
      ? route.abort()
      : jsonValid(route, onboardingStatusSchema, {
          requiresContract: api.requiresContract,
          requiresTos: api.requiresTos,
          contractReady: api.contractReady,
          contractTemplate: null,
          tosVersion: api.requiresTos ? api.terms : null,
          tosUpdateAvailable: false,
          latestTosVersion: api.terms,
        }),
  )
  await page.route(`${API_GLOB}/onboarding/contract/pdf*`, (route) =>
    contractPdf(route, api.textHash),
  )
  await page.route(`${API_GLOB}/tos/current`, (route) =>
    jsonValid(route, tosVersionSchema, api.terms),
  )
  await page.route(`${API_GLOB}/contracts/sign`, (route) => {
    const body = signContractSchema.parse(route.request().postDataJSON())
    api.signs.push(body)
    if (body.textHash !== api.textHash)
      return jsonValid(
        route,
        apiErrorEnvelopeSchema,
        { statusCode: 409, code: 'CONTRACT_TEXT_CHANGED', message: 'The contract text changed' },
        409,
      )
    api.requiresContract = false
    if (api.loseAnswer) return route.abort()
    return jsonValid(
      route,
      signedContractSchema,
      {
        id: id(5),
        userId: USERS.senior.id,
        templateId: id(6),
        bodyMarkdownSnapshot: 'Contract',
        variablesFilled: {},
        signedTypedName: 'Test Senior',
        signedIp: null,
        signedUserAgent: null,
        signedAt: '2026-01-02T00:00:00.000Z',
        contractNumber: 'CHK-7F3A9C',
      },
      201,
    )
  })
  await page.route(`${API_GLOB}/tos/accept`, (route) => {
    const body = acceptTosSchema.parse(route.request().postDataJSON())
    api.accepts.push(body)
    if (body.tosVersionId !== api.terms.id)
      return jsonValid(
        route,
        apiErrorEnvelopeSchema,
        { statusCode: 409, code: 'TOS_VERSION_CHANGED', message: 'The terms have changed' },
        409,
      )
    api.requiresTos = false
    return jsonValid(
      route,
      tosAcceptanceSchema,
      {
        id: id(7),
        userId: USERS.senior.id,
        tosVersionId: api.terms.id,
        acceptedAt: '2026-01-02T00:00:00.000Z',
        acceptedIp: null,
        acceptedUserAgent: null,
      },
      201,
    )
  })
  return api
}

const readyToSign = async (page: Page) => {
  await readContract(page)
  await page.getByTestId('confirm-checkbox').check()
  await expect(page.getByTestId('sign-button')).toBeEnabled()
}

/** The contract has to be opened before the consent; the terms stand on the page. */
const unlockConsent = async (page: Page, checkbox: string) => {
  // A font that arrives between the two measurements changes the size by itself.
  await page.evaluate(() => document.fonts.ready.then(() => null))
  const before = await page.getByTestId(checkbox).boundingBox()
  await expect(page.getByTestId(checkbox)).toBeDisabled()
  await expect(page.getByTestId('consent-hint')).toBeVisible()
  await readContract(page)
  await expect(page.getByTestId(checkbox)).toBeEnabled()
  // unlocking moves nothing
  expect(await page.getByTestId(checkbox).boundingBox()).toEqual(before)
}
const nothingToUnlock = async (page: Page, checkbox: string) => {
  await expect(page.getByTestId(checkbox)).toBeEnabled()
}

for (const [device, width, height] of [
  ['phone', 390, 844],
  ['narrow phone', 320, 640],
  ['tablet', 820, 1180],
  ['desktop', 1440, 900],
] as const) {
  test(`${device}: both steps fit, with the action in view and one way out`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const api = await mockOnboarding(page)
    await page.goto('/onboarding')
    for (const [form, checkbox, button, unlock] of [
      ['sign-contract-form', 'confirm-checkbox', 'sign-button', unlockConsent],
      ['accept-tos-form', 'accept-tos-checkbox', 'accept-tos-button', nothingToUnlock],
    ] as const) {
      await expect(page.getByTestId(form)).toBeVisible()
      await expect(page.getByTestId('onboarding-logout')).toHaveCount(1)
      // The web font replaces the system one after the page is drawn, and a paragraph can lose a
      // line then: that is the moment of the measurement, not the page.
      await page.evaluate(() => document.fonts.ready.then(() => null))
      await expect(page.getByTestId(button)).toBeInViewport({ ratio: 1 })
      const box = (await page.getByTestId(button).boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBe(0)
      await unlock(page, checkbox)
      await page.getByTestId(checkbox).check()
      await expect(page.getByTestId(button)).toBeEnabled()
      // ticking the box moves nothing
      expect(await page.getByTestId(button).boundingBox()).toEqual(box)
      await page.getByTestId(button).click()
    }
    await expect(page).toHaveURL(CRM_ROOT)
    expect(api.signs).toEqual([{ textHash: 'hash-1', userId: USERS.senior.id }])
    expect(api.accepts).toEqual([{ userId: USERS.senior.id, tosVersionId: id(1) }])
  })
}

test('the contract opens over the page and can be saved', async ({ page }) => {
  await mockOnboarding(page)
  await page.goto('/onboarding')
  await page.getByTestId('open-contract-button').click()
  await expect(page.getByTestId('contract-preview-dialog')).toBeVisible()
  await expect(page.getByTestId('contract-download')).toHaveAttribute('download', /\.pdf$/)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('contract-preview-dialog')).toHaveCount(0)
  await expect(page.getByTestId('open-contract-button')).toBeFocused()
})

test('a contract changed meanwhile is ticked again before it is signed', async ({ page }) => {
  const api = await mockOnboarding(page)
  await page.goto('/onboarding')
  await readyToSign(page)
  api.textHash = 'hash-2'
  await page.getByTestId('sign-button').click()
  await expect(page.getByTestId('contract-text-changed-alert')).toBeFocused()
  await expect(page.getByTestId('confirm-checkbox')).not.toBeChecked()
  await readyToSign(page)
  await page.getByTestId('sign-button').click()
  await expect(page.getByTestId('accept-tos-form')).toBeVisible()
  expect(api.signs).toEqual([
    { textHash: 'hash-1', userId: USERS.senior.id },
    { textHash: 'hash-2', userId: USERS.senior.id },
  ])
})

test('a signature whose answer is lost is found in the status, not sent again', async ({
  page,
}) => {
  const api = await mockOnboarding(page, { loseAnswer: true })
  await page.goto('/onboarding')
  await readyToSign(page)
  await page.getByTestId('sign-button').click()
  await expect(page.getByTestId('accept-tos-form')).toBeVisible()
  expect(api.signs).toHaveLength(1)
})

test('with the status down too, only a check goes on', async ({ page }) => {
  const api = await mockOnboarding(page, { loseAnswer: true })
  await page.goto('/onboarding')
  await readyToSign(page)
  api.statusDown = true
  await page.getByTestId('sign-button').click()
  await expect(page.getByTestId('step-unknown')).toBeVisible()
  await expect(page.getByTestId('sign-button')).toHaveCount(0)
  api.statusDown = false
  await page.getByTestId('check-step-button').click()
  await expect(page.getByTestId('accept-tos-form')).toBeVisible()
  expect(api.signs).toHaveLength(1)
})

test('offline the signature is refused at the press and never sent by itself', async ({
  page,
  context,
}) => {
  const api = await mockOnboarding(page)
  await page.goto('/onboarding')
  await readyToSign(page)
  await context.setOffline(true)
  await page.getByTestId('sign-button').click()
  await expect(page.getByTestId('sign-contract-error')).toBeVisible()
  await context.setOffline(false)
  await expect(page.getByTestId('sign-button')).toBeEnabled()
  expect(api.signs).toEqual([])
  await page.getByTestId('sign-button').click()
  await expect(page.getByTestId('accept-tos-form')).toBeVisible()
})

test('terms published meanwhile are shown and ticked again before they are accepted', async ({
  page,
}) => {
  const api = await mockOnboarding(page, { requiresContract: false })
  await page.goto('/onboarding')
  const text = page.getByRole('region', { name: 'Текст умов' })
  await text.evaluate((box) => box.scrollTo(0, box.scrollHeight))
  expect(await text.evaluate((box) => box.scrollTop)).toBeGreaterThan(0)
  await page.getByTestId('accept-tos-checkbox').check()
  api.terms = terms(2)
  await page.getByTestId('accept-tos-button').click()
  await expect(page.getByTestId('accept-tos-error')).toBeVisible()
  await expect(page.getByRole('main')).toBeFocused()
  await expect(page.getByTestId('tos-step-text')).toContainText('Text of version 2.')
  // From its start, although the old one was read to the end.
  expect(await text.evaluate((box) => box.scrollTop)).toBe(0)
  await expect(page.getByTestId('accept-tos-checkbox')).not.toBeChecked()
  await page.getByTestId('accept-tos-checkbox').check()
  await page.getByTestId('accept-tos-button').click()
  await expect(page).toHaveURL(CRM_ROOT)
  expect(api.accepts).toEqual([
    { userId: USERS.senior.id, tosVersionId: id(1) },
    { userId: USERS.senior.id, tosVersionId: id(2) },
  ])
})

test('a status that cannot be read says so and can be asked again', async ({ page }) => {
  const api = await mockOnboarding(page, { statusDown: true })
  await page.goto('/onboarding')
  await expect(page.getByTestId('onboarding-status-failed')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByTestId('onboarding-logout')).toBeVisible()
  api.statusDown = false
  await page.getByTestId('onboarding-status-failed').getByRole('button').click()
  await expect(page.getByTestId('sign-contract-form')).toBeVisible()
})

test('the side panel shows the whole email, and the consent box looks empty until it is ticked', async ({
  page,
}) => {
  const api = await mockOnboarding(page, { requiresContract: false })
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/onboarding')
  const email = page.getByTestId('onboarding-user-email')
  await email.evaluate((el) => (el.textContent = 'a.very.long.address.of.one.person@example.com'))
  expect(await email.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)

  const box = page.getByTestId('accept-tos-checkbox')
  const look = () =>
    box.evaluate((el) => {
      const { appearance, backgroundColor, borderTopWidth } = getComputedStyle(el)
      return { appearance, backgroundColor, borderTopWidth }
    })
  const page_ = await page.locator('main').evaluate(() => {
    const probe = document.createElement('div')
    probe.className = 'bg-background'
    document.body.append(probe)
    const { backgroundColor } = getComputedStyle(probe)
    probe.remove()
    return backgroundColor
  })
  expect(await look()).toEqual({
    appearance: 'none',
    backgroundColor: page_,
    borderTopWidth: '1px',
  })
  await box.click()
  await expect(box).toBeChecked()
  await expect.poll(async () => (await look()).backgroundColor).not.toBe(page_)
  expect(api.accepts).toEqual([])
})
