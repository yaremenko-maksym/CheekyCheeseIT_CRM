/**
 * What the user form and the archive confirm show when something went wrong (spec `users.md` §2.5,
 * §2.9): every state fits every device class and its texts can be read (WCAG 1.4.3).
 */
import type { Page, Route } from '@playwright/test'
import { test, expect, USERS, mockAuthAs } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { onEveryWidth, stickingOut } from '../../fixtures/screen-check'
import { fillPerson, openCreateForm, toStep } from '../../fixtures/user-form'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import { archiveImpactSchema } from '../../../../../packages/shared/src/schemas/projects'
import { loadMessages, assertInCatalog } from '../../../fixtures/catalog'

const JUNIOR = USERS.junior
const HR = USERS.hr

let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

/** Answers every `method` request to `url` with `how`. */
const answer = (page: Page, method: string, url: RegExp, how: (route: Route) => Promise<void>) =>
  page.route(url, (route) => (route.request().method() === method ? how(route) : route.fallback()))
const lose = (route: Route) => route.abort('connectionreset')
const forbid = (route: Route) =>
  jsonValid(
    route,
    apiErrorEnvelopeSchema,
    { statusCode: 403, code: 'FORBIDDEN_INSUFFICIENT_ROLE', message: 'English' },
    403,
  )
/** The answer of the API's `zod-exception.filter`. Raw: the error envelope does not cover it. */
const refuseFields = (errors: object[]) => (route: Route) =>
  route.fulfill({
    status: 400,
    json: { statusCode: 400, message: 'Validation failed', errors },
  })
/** The proxy answers instead of the API. */
const gatewayDown = (route: Route) =>
  route.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' })
const form = (page: Page) => page.getByTestId('user-dialog')

async function saveName(page: Page, how: (route: Route) => Promise<void>) {
  await answer(page, 'PATCH', new RegExp(`/api/users/${JUNIOR.id}$`), how)
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${JUNIOR.id}`).click()
  await expect(page.getByTestId('user-dialog-submit')).toBeEnabled()
  await page.getByTestId('user-dialog-name').fill('Junior Renamed')
  await page.getByTestId('user-dialog-submit').click()
}

async function create(
  page: Page,
  person = { email: 'daryna@example.com', name: 'Дарина Ярошенко' },
) {
  await page.goto('/users')
  await openCreateForm(page)
  await fillPerson(page, person)
  await toStep(page, 3)
  await page.getByTestId('user-dialog-legal-full-name').fill('Ярошенко Дарина Іванівна')
  await page.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
  await page.getByTestId('user-dialog-wallet').fill('0x' + '0'.repeat(40))
  await page.getByTestId('amount-currency-amount-input').fill('1000')
}

test.describe('Users: states of the form', () => {
  test('an edit without an answer: «Перевірити» in the place of «Зберегти»', async ({
    asAdmin: page,
  }) => {
    await saveName(page, lose)
    await expect(page.getByTestId('user-edit-unknown')).toBeFocused()
    await expect(page.getByTestId('user-dialog-check')).toBeVisible()
    await expect(page.getByTestId('user-dialog-submit')).toHaveCount(0)
    await onEveryWidth(page, 'edit-unknown', form(page))
  })

  test('a refused field: the message stands at it, and it has the focus', async ({
    asAdmin: page,
  }) => {
    await saveName(
      page,
      refuseFields([{ path: 'displayName', code: 'DISPLAY_NAME_MIN', message: 'English' }]),
    )
    const name = page.getByTestId('user-dialog-name')
    await expect(name).toBeFocused()
    await expect(name).toHaveAttribute('aria-invalid', 'true')
    await expect(form(page).getByText('Ім’я: мінімум 2 символи')).toBeVisible()
    await onEveryWidth(page, 'edit-field-refused', form(page))
  })

  test('a create without an answer', async ({ asAdmin: page }) => {
    await answer(page, 'POST', /\/api\/users$/, lose)
    await create(page)
    await page.getByTestId('user-dialog-submit').click()
    await expect(page.getByTestId('user-create-unknown')).toBeVisible()
    await onEveryWidth(page, 'create-unknown', form(page))
  })

  test('no exchange rate: the reason and the retry at the salary', async ({ asAdmin: page }) => {
    test.slow()
    await page.route(/\/api\/finance\/exchange-rate/, gatewayDown)
    await create(page)
    await page.getByLabel('Валюта').click()
    await page.getByRole('option', { name: 'UAH' }).click()
    const retry = page.getByTestId('user-salary-rate-retry')
    await onEveryWidth(page, 'create-no-rate', form(page), async () => {
      // Another container asks for the rate anew, so every width waits for its failure.
      await expect(form(page).getByText(/Не вдалося завантажити курс валют/)).toBeVisible({
        timeout: 20_000,
      })
      // Without a rate there is no strip for it (V-3).
      await expect(page.getByTestId('amount-currency-rate')).toHaveCount(0)
      await retry.scrollIntoViewIfNeeded()
    })
  })

  test('after the create: the result, with no way back to the steps', async ({ asAdmin: page }) => {
    await create(page)
    await page.getByTestId('user-dialog-submit').click()
    await expect(page.getByTestId('user-create-result')).toBeVisible()
    await onEveryWidth(page, 'create-result', form(page), async (width) => {
      if (width >= 640) return
      // Frame create-result-375: in the middle of the sheet (V-1).
      const box = await page.getByTestId('user-create-add-contract').boundingBox()
      expect(Math.abs((box?.x ?? 0) + (box?.width ?? 0) / 2 - width / 2)).toBeLessThanOrEqual(1)
    })
    await expect(page.getByTestId('wizard-back-btn')).toHaveCount(0)
  })

  // DS-M-8 (PR #1857): a long value stuck out of its row on the narrowest phone.
  test('after the create at 320: a long name and email wrap inside the result', async ({
    asAdmin: page,
  }) => {
    const long = {
      name: 'Олександра Константинопольська-Переяславська',
      email: 'oleksandra.konstantynopolska.pereiaslavska@cheekycheese-people.example.com',
    }
    await page.setViewportSize({ width: 320, height: 720 })
    await create(page, long)
    await page.getByTestId('user-dialog-submit').click()
    const result = page.getByTestId('user-create-result')
    await expect(result).toBeVisible()
    await expect(result).toContainText(long.email)
    await expect(result).toContainText(long.name)
    expect(await stickingOut(result)).toEqual([])
    const box = (await result.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(320)
    const shots = process.env['USERS_SCREENSHOTS_DIR']
    if (shots) await page.screenshot({ path: `${shots}/create-result-long-320.png` })
  })
})

test.describe('Users: states of the archive confirm', () => {
  const CASES = [
    ['archive-unknown', lose],
    ['archive-failed', forbid],
  ] as const
  for (const [state, how] of CASES) {
    test(`${state}: the reason stays in the dialog`, async ({ asAdmin: page }) => {
      await answer(page, 'DELETE', new RegExp(`/api/users/${HR.id}$`), how)
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${HR.id}`).click()
      await page.getByTestId(`user-row-archive-${HR.id}`).click()
      await page.getByTestId('archive-confirm-name-input').fill(HR.displayName)
      await page.getByTestId('archive-confirm-submit').click()
      await expect(page.getByTestId(state)).toBeVisible()
      const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'))
      await onEveryWidth(page, state, dialog, async (width) => {
        if (width < 1024) return
        // The reason came above the name: the field still stands whole over the buttons.
        const body = (await page.getByTestId('archive-body').boundingBox())!
        const field = (await page.getByTestId('archive-confirm-name-input').boundingBox())!
        expect(field.y + field.height, `the name at ${width}`).toBeLessThanOrEqual(
          body.y + body.height,
        )
      })
    })
  }
})

test.describe('Users: the consequences are read before the answer', () => {
  const WINDOWS = [
    ['list', 320, 640],
    ['list', 375, 812],
    ['list', 768, 1024],
    ['list', 1440, 900],
    ['list', 1440, 700],
    ['profile', 320, 640],
    ['profile', 768, 1024],
    ['profile', 1440, 700],
  ] as const
  for (const [from, width, height] of WINDOWS) {
    test(`${from}, ${width} x ${height}: the question about a senior opens at its top`, async ({
      asAdmin: page,
    }) => {
      const { id } = USERS.senior
      await page.route(new RegExp(`/api/users/${id}/archive-impact$`), (route) =>
        jsonValid(route, archiveImpactSchema, {
          type: 'user',
          role: 'SENIOR',
          teamName: 'Команда Альфа',
          projectsCount: 3,
          projectNames: ['Проєкт Перший', 'Проєкт Другий', 'Проєкт Третій'],
          hrAccountantsOnTeam: 1,
          juniorsAffected: 1,
          pendingTransactions: [1, 2, 3].map((n) => ({
            id: `00000000-0000-4000-8000-00000000000${n}`,
            type: 'SENIOR_INCOME',
            salaryMonth: null,
            txDate: `2026-12-0${n}`,
            amount: '1500.00',
            currency: 'USD',
          })),
        }),
      )
      await page.setViewportSize({ width, height })
      const archive = assertInCatalog(uk, 'Архівувати')
      if (from === 'profile') {
        await page.goto(`/profile/${id}`)
        await page.getByTestId('admin-actions-trigger').click()
        await page.getByRole('menuitem', { name: archive }).click()
      } else {
        await page.goto('/users')
        if (width === 768) {
          await page
            .getByTestId(`user-row-${id}`)
            .getByRole('button', { name: /^Дії: / })
            .click()
          await page.getByRole('menuitem', { name: new RegExp(`^${archive}`) }).click()
        } else if (width < 1024) {
          // A touch row opens its actions by a long press; the context-menu gesture is the same.
          await page.getByTestId(`user-row-${id}`).click({ button: 'right' })
          await page.getByRole('button', { name: new RegExp(`^${archive}`) }).click()
        } else {
          await page.getByTestId(`user-row-menu-${id}`).click()
          await page.getByTestId(`user-row-archive-${id}`).click()
        }
      }

      const text = page.getByTestId('archive-warning-senior')
      await expect(text).toBeVisible()
      // The box and the focus have come to rest.
      await page.waitForTimeout(600)
      const seen = await text.evaluate((el) => {
        let box = el.parentElement!
        while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
        return {
          top: box.scrollTop,
          hidden: box.scrollHeight - box.clientHeight,
          firstLine: el.getBoundingClientRect().top - box.getBoundingClientRect().top,
        }
      })
      expect(seen.top).toBe(0)
      expect(seen.firstLine).toBeGreaterThanOrEqual(0)
      // A window with room for all of it hides nothing.
      const roomy = width >= 768 && height >= 900
      expect(roomy ? seen.hidden : 0).toBeLessThanOrEqual(0)
      await expect(page.getByTestId('archive-confirm-submit')).toBeInViewport({ ratio: 1 })
    })
  }
})

test.describe('Users: the steps of the create form on a phone', () => {
  for (const locale of ['uk', 'en'] as const)
    for (const width of [320, 375])
      test(`${locale}, ${width} px: the name of a step keeps its words whole`, async ({ page }) => {
        await mockAuthAs(page, { ...USERS.admin, locale })
        await page.setViewportSize({ width, height: 812 })
        await page.goto('/users')
        await page.getByRole('button', { name: /^(Додати користувача|Add user)/ }).click()
        await fillPerson(page)
        for (const step of [1, 2, 3] as const) {
          await toStep(page, step)
          // One line for each word at most: a word that breaks inside adds a line.
          const broken = await page.getByTestId('wizard-stepper').evaluate((el) => {
            const found: string[] = []
            const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
            while (texts.nextNode()) {
              const text = texts.currentNode as Text
              for (const word of text.data.matchAll(/\S+/g)) {
                const range = document.createRange()
                range.setStart(text, word.index)
                range.setEnd(text, word.index + word[0].length)
                if (new Set([...range.getClientRects()].map(({ top }) => top)).size > 1)
                  found.push(word[0])
              }
            }
            return found
          })
          expect(broken).toEqual([])
        }
      })
})
