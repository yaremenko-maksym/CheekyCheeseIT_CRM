import { expect, type Page } from '@playwright/test'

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
