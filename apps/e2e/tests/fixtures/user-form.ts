import { expect, type Page, type Route } from '@playwright/test'
import { ALL_USERS, USERS } from './mock-data'

/**
 * The create form has three steps: 1 «Особа» (name, email, contacts), 2 «Роль і команда» (role,
 * technologies, team), 3 «Виплати» (salary or share, requisites, contract data). The fields of the
 * other steps are hidden, and «Далі» goes on only when its step is right.
 */
export type CreateStep = 1 | 2 | 3

export interface Person {
  email: string
  name: string
}

const SOMEONE: Person = { email: 'someone.new@cheekycheese.dev', name: 'Someone New' }

export const SECOND_HR = {
  ...USERS.hr,
  id: 'a0000000-0000-4000-8000-0000000000b2',
  email: 'hr2@cheekycheese.dev',
  displayName: 'Second HR',
}

/**
 * GET /users. Raw on purpose: no @crm/shared schema covers the row. `findAll` sends
 * USER_LIST_PROJECTION plus `hasActiveProject`, which `userProfileSchema` does not declare.
 */
export const answerUsersList = (route: Route, rows: ReadonlyArray<object>): Promise<void> =>
  route.fulfill({ json: rows })

/** Two HR in the system: only then can one be added or removed (ut-16). Call before `goto`. */
export async function withSecondHr(page: Page): Promise<void> {
  await page.route(/\/api\/users(\?.*)?$/, (route) =>
    route.request().method() === 'GET'
      ? answerUsersList(route, [...ALL_USERS, SECOND_HR])
      : route.fallback(),
  )
}

/** Opens the create form of the users list. A click before the list renders is lost. */
export async function openCreateForm(page: Page): Promise<void> {
  await expect(page.getByTestId('users-list')).toBeVisible()
  await page.getByRole('button', { name: 'Додати користувача' }).click()
  await expect(page.getByTestId('user-dialog')).toBeVisible()
}

export async function toStep(page: Page, step: CreateStep): Promise<void> {
  const stepper = page.getByTestId('wizard-stepper')
  for (;;) {
    const now = Number(await stepper.getAttribute('data-step'))
    if (now === step) return
    await page.getByTestId(now < step ? 'wizard-next-btn' : 'wizard-back-btn').click()
    await expect(stepper).toHaveAttribute('data-step', String(now < step ? now + 1 : now - 1))
    // «Створити» stands where «Далі» was: for half a second a press is the rest of a double one.
    if (now === 2 && step === 3) await page.waitForTimeout(500)
  }
}

export async function fillPerson(page: Page, person: Person = SOMEONE): Promise<void> {
  await page.getByTestId('user-dialog-name').fill(person.name)
  await page.getByTestId('user-dialog-email').fill(person.email)
}

/** From the first step: who it is, then the role on the second one. */
export async function pickRole(page: Page, role: string, person?: Person): Promise<void> {
  await fillPerson(page, person)
  await toStep(page, 2)
  await page.getByTestId('user-dialog-role-trigger').click()
  await page.getByRole('option', { name: role }).click()
}
