/**
 * create-wizard.spec.ts — the user form of `/users` in a browser: three create steps with one
 * POST at the end, the contract on demand, the money confirm of an edit, and a layout in which
 * nothing jumps.
 *
 * All tests use Playwright route mocks — no real backend required.
 */

import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { userProfileSchema } from '../../../../packages/shared/src/schemas/users'
import { USERS, mockAuthAs, API_RE } from '../fixtures'
import { jsonValid } from '../fixtures/route-helpers'
import { answerable } from '../fixtures/question'
import { fillPerson, openCreateForm, toStep } from '../fixtures/user-form'
import { profileUser } from '../fixtures/view-builders'

const NEW_USER_ID = 'b0000000-0000-4000-8000-000000000099'

const DRAFT_CONTRACT = {
  id: 'ac000001-0000-4000-8000-000000000001',
  userId: NEW_USER_ID,
  sourceTemplateId: 'ac000001-0000-4000-8000-000000000002',
  bodyMarkdown: '# Contract\n\nDraft body for wizard test.',
  status: 'DRAFT',
  signedContractId: null,
  createdByUserId: USERS.admin.id,
  createdAt: '2026-06-05T00:00:00.000Z',
  updatedAt: '2026-06-05T00:00:00.000Z',
}

/** `POST /users` answers the caller's read of the new user, cut to `userProfileSchema`. */
const createdAnswer = (route: Route) =>
  jsonValid(route, userProfileSchema, { ...profileUser(USERS.junior), id: NEW_USER_ID }, 201)

/** Answers the create and the contract of the created user; returns what was asked, in order. */
async function mockWrites(page: Page): Promise<string[]> {
  const asked: string[] = []
  await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), async (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    asked.push('POST /users')
    return createdAnswer(r)
  })
  await page.route(new RegExp(`${API_RE}/users/${NEW_USER_ID}/contract(/ready)?$`), async (r) => {
    const ready = r.request().url().endsWith('/ready')
    asked.push(`${r.request().method()} contract${ready ? '/ready' : ''}`)
    return r.fulfill({
      status: 200,
      json: { ...DRAFT_CONTRACT, status: ready ? 'READY_TO_SIGN' : 'DRAFT' },
    })
  })
  return asked
}

/** What a JUNIOR (the default role, paid by bank) needs on the last step. */
async function fillPayouts(page: Page): Promise<void> {
  await page.getByTestId('user-dialog-legal-full-name').fill('Юніор Тестовий Валентинович')
  await page.getByTestId('user-dialog-bank-recipient').fill('Юніор Тестовий')
  await page.getByTestId('user-dialog-bank-iban').fill('UA213223130000026007233566001')
  await page.getByTestId('user-dialog-bank-rnokpp').fill('1234567890')
  await page.getByTestId('amount-currency-amount-input').fill('1000')
}

async function boxOf(target: Locator) {
  const box = await target.boundingBox()
  expect(box).not.toBeNull()
  return box!
}

test.describe('Create user: three steps', () => {
  let asked: string[]

  test.beforeEach(async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    asked = await mockWrites(page)
    await page.goto('/users')
    await openCreateForm(page)
  })

  test('one POST on the last step, then the result; no contract row until it is asked for', async ({
    page,
  }) => {
    await expect(page.getByTestId('wizard-stepper')).toHaveAttribute('data-step', '1')
    await fillPerson(page)
    await toStep(page, 3)
    await fillPayouts(page)
    expect(asked).toEqual([])
    await page.getByTestId('user-dialog-submit').click()

    await expect(page.getByTestId('user-create-result')).toBeVisible()
    expect(asked).toEqual(['POST /users'])
    await expect(page.getByTestId('user-create-done')).toBeVisible()
    await answerable(page)
    await page.getByTestId('user-create-done').click()
    await expect(page.getByTestId('user-dialog')).toBeHidden()
    expect(asked).toEqual(['POST /users'])
  })

  test('a step with something to fix does not let go, and «Назад» keeps what was typed', async ({
    page,
  }) => {
    await page.getByTestId('wizard-next-btn').click()
    await expect(page.getByTestId('wizard-stepper')).toHaveAttribute('data-step', '1')
    await expect(page.getByTestId('user-dialog-name')).toBeFocused()

    await fillPerson(page, { name: 'Дарина Ярошенко', email: 'daryna@example.com' })
    await toStep(page, 3)
    await page.getByTestId('user-dialog-submit').click()
    await expect(page.getByTestId('user-dialog-legal-full-name')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(asked).toEqual([])
    await toStep(page, 1)
    await expect(page.getByTestId('user-dialog-email')).toHaveValue('daryna@example.com')
  })

  for (const [button, writes] of [
    ['wizard-mark-ready-btn', ['POST /users', 'POST contract/ready']],
    ['wizard-save-draft-btn', ['POST /users']],
  ] as const) {
    test(`the contract on demand: ${button}`, async ({ page }) => {
      await fillPerson(page)
      await toStep(page, 3)
      await fillPayouts(page)
      await page.getByTestId('user-dialog-submit').click()
      await expect(page.getByTestId('user-create-add-contract')).toBeVisible()
      await answerable(page)
      await page.getByTestId('user-create-add-contract').click()
      const end = page.getByTestId(button)
      await expect(end).toBeEnabled()
      await expect(page.getByTestId('user-dialog')).toContainText('Draft body for wizard test.')
      // For half a second after it opens the step takes no press: it could be a double one.
      await answerable(page)
      await end.click()
      await expect(page.getByTestId('user-dialog')).toBeHidden()
      // The saved contract is read once more for the profile, so only the writes are counted.
      expect(asked.filter((request) => request.startsWith('POST'))).toEqual([...writes])
    })
  }
})

for (const width of [375, 1440])
  test(`the contract step at ${width}: two buttons, the main one on one line`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockAuthAs(page, USERS.admin)
    await mockWrites(page)
    await page.goto('/users')
    await openCreateForm(page)
    await fillPerson(page)
    await toStep(page, 3)
    await fillPayouts(page)
    await page.getByTestId('user-dialog-submit').click()
    await expect(page.getByTestId('user-create-add-contract')).toBeVisible()
    await answerable(page)
    await page.getByTestId('user-create-add-contract').click()
    const draft = page.getByTestId('wizard-save-draft-btn')
    await expect(draft).toBeEnabled()
    await expect(page.getByTestId('wizard-back-btn')).toHaveCount(0)
    const label = page.getByTestId('wizard-mark-ready-btn').getByText('Позначити готовим')
    const tops = await label.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
    })
    expect(tops).toBe(1)
    const main = await boxOf(page.getByTestId('wizard-mark-ready-btn'))
    expect(main.height).toBe((await boxOf(draft)).height)
    // The message stands in the corner, not over the title of the page.
    await answerable(page)
    await draft.click()
    await expect(
      page.locator('[data-feedback]').getByText('Користувача створено, контракт збережено'),
    ).toBeVisible()
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  })

test.describe('The user form: nothing jumps', () => {
  for (const width of [375, 768, 1024, 1440]) {
    test(`create at ${width}: the footer stays through the steps and a pending save`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockAuthAs(page, USERS.admin)
      let answer = () => {}
      const held = new Promise<void>((resolve) => (answer = resolve))
      await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), async (r) => {
        if (r.request().method() !== 'POST') return r.fallback()
        await held
        return createdAnswer(r)
      })
      await page.goto('/users')
      await openCreateForm(page)
      const dialog = page.getByTestId('user-dialog')
      await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      // A font that comes later makes the button a pixel wider.
      await page.evaluate(() => document.fonts.ready.then(() => {}))

      const first = await boxOf(page.getByTestId('wizard-next-btn'))
      await page.getByTestId('wizard-next-btn').click()
      await expect(page.getByTestId('user-dialog-name')).toHaveAttribute('aria-invalid', 'true')
      expect(await boxOf(page.getByTestId('wizard-next-btn'))).toEqual(first)

      await fillPerson(page)
      await toStep(page, 2)
      const second = await boxOf(page.getByTestId('wizard-next-btn'))
      expect(second.y).toBe(first.y)
      await toStep(page, 3)
      await fillPayouts(page)
      const submit = page.getByTestId('user-dialog-submit')
      const idle = await boxOf(submit)
      expect(idle.y).toBe(first.y)
      // Every container ends at the right edge of the window and pads its footer by at least 16.
      expect(idle.x + idle.width, 'inside the panel').toBeLessThanOrEqual(width - 16)

      await submit.click()
      await expect(submit).toHaveAttribute('aria-busy', 'true')
      expect(await boxOf(submit)).toEqual(idle)
      await expect(submit).toContainText('Створити користувача')
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, 'no horizontal page scroll').toBeLessThanOrEqual(0)
      answer()
      await expect(page.getByTestId('user-create-result')).toBeVisible()
    })
  }

  test('edit: the footer stays when the full profile arrives', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route(new RegExp(`${API_RE}/users/${USERS.junior.id}$`), async (r) => {
      if (r.request().method() === 'GET') await held
      return r.fallback()
    })
    await page.goto('/users')
    await page.getByTestId(`user-row-edit-${USERS.junior.id}`).click()
    const dialog = page.getByTestId('user-dialog')
    await expect(page.getByTestId('user-edit-loading')).toBeVisible()
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const cancel = await boxOf(page.getByTestId('user-dialog-cancel'))
    const save = await boxOf(page.getByTestId('user-dialog-submit'))
    answer()
    await expect(page.getByTestId('user-edit-loading')).toHaveCount(0)
    await expect(page.getByTestId('user-dialog-submit')).toBeEnabled()
    expect(await boxOf(page.getByTestId('user-dialog-cancel'))).toEqual(cancel)
    expect(await boxOf(page.getByTestId('user-dialog-submit'))).toEqual(save)
  })
})

test.describe('Edit user: money', () => {
  test('a changed share is shown as «Було» and «Стане» before the PATCH', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    const patches: unknown[] = []
    page.on('request', (r) => {
      if (r.method() === 'PATCH') patches.push(r.postDataJSON())
    })
    await page.goto('/users')
    await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
    const share = page.getByRole('spinbutton', { name: 'Частка сеньйора у відсотках' })
    await expect(share).toBeEnabled()
    await share.fill('33')
    await share.blur()
    await page.getByTestId('user-dialog-submit').click()

    const row = page.getByTestId('money-change-seniorSharePercent')
    await expect(row).toContainText('33%')
    expect(patches).toEqual([])
    await page.getByTestId('user-dialog-money-confirm-act').click()
    await expect(page.getByTestId('user-dialog')).toBeHidden()
    expect(patches).toEqual([expect.objectContaining({ seniorSharePercent: 33 })])
  })
})
