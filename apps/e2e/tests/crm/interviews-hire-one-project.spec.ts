/**
 * QA-M-40 (#1724): a hire made two projects — the move to HIRED seeded one, and the dialog that
 * opened after it created a second. Now the dialog opens BEFORE the move and Save sends one move
 * that creates the project with the dialog's values.
 *
 * Real stack (real Postgres, real guards, no mocks): an HR of the senior's team hires from the
 * detail sheet, and ADMIN then counts the projects of that company. Cancel moves nothing.
 */
import { test, expect } from '../fixtures'
import type { Locator, Page } from '@playwright/test'
import {
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  REAL_API_BASE,
  loginViaApi,
  findUserByEmailViaApi,
  releaseCompanyName,
} from '../fixtures'
import { loadMessages, assertInCatalog } from '../../fixtures/catalog'
import { softCleanup } from '../fixtures/finish-after-test'

const API = `${REAL_API_BASE}/api`

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

type Interview = { id: string; stage: string; createdProjectId?: string | null }
type Project = { id: string; companyName: string; rate: number; currency: string }

/** ADMIN creates an interview for seed senior A; the caller is left logged in as HR A. */
async function interviewForHr(page: Page, companyName: string) {
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const senior = await findUserByEmailViaApi(page, SEED_EMAILS.seniorA)
  if (!senior) throw new Error(`Seed senior not found: ${SEED_EMAILS.seniorA}`)
  const res = await page.request.post(`${API}/interviews`, {
    data: { seniorId: senior.id, companyName },
  })
  expect(res.status(), await res.text()).toBe(201)
  const interview = (await res.json()) as Interview
  await loginViaApi(page, SEED_EMAILS.hrA)
  return { seniorId: senior.id, interview }
}

async function openSheet(page: Page, seniorId: string, companyName: string) {
  await page.goto(`/interviews?seniorId=${seniorId}`)
  await expect(page.getByTestId('interviews-page')).toBeVisible()
  const card = page.getByRole('button').filter({ hasText: companyName }).first()
  await expect(card).toBeVisible()
  const sheet = page.getByTestId('interview-detail-sheet')
  // One bounded re-click: the first click can land mid column-entry animation.
  await expect(async () => {
    if (!(await sheet.isVisible())) await card.click()
    await expect(sheet).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 10_000 })
  return sheet
}

/** The redesigned detail: its «Стадія» row opens the stage picker, which offers «Найнято». */
async function pickHired(page: Page, sheet: Locator) {
  await sheet
    .getByRole('button', { name: new RegExp(`^${assertInCatalog(uk, 'Стадія')} `) })
    .click()
  await page
    .getByRole('dialog', { name: assertInCatalog(uk, 'Перемістити на стадію') })
    .getByRole('button', { name: assertInCatalog(uk, 'Найнято'), exact: true })
    .click()
}

/** ADMIN's view: drafts are listed for ADMIN only. */
async function projectsOf(page: Page, companyName: string) {
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const res = await page.request.get(`${API}/projects`)
  expect(res.status()).toBe(200)
  return ((await res.json()) as Project[]).filter((p) => p.companyName === companyName)
}

async function interviewNow(page: Page, seniorId: string, id: string) {
  const res = await page.request.get(`${API}/interviews?seniorId=${seniorId}`)
  expect(res.status()).toBe(200)
  return ((await res.json()) as Interview[]).find((i) => i.id === id)
}

test.describe('QA-M-40: one hire makes one project (real stack)', () => {
  test('HR hires from the sheet: exactly one project, holding the typed rate', async ({ page }) => {
    const company = `Hire Once ${Date.now()}`
    const { seniorId, interview } = await interviewForHr(page, company)

    try {
      const sheet = await openSheet(page, seniorId, company)
      await pickHired(page, sheet)
      const dialog = page.getByTestId('create-project-from-hired-dialog')
      await expect(dialog).toBeVisible()
      await dialog.getByTestId('amount-currency-amount-input').fill('1500')
      await dialog.getByRole('button', { name: assertInCatalog(uk, 'Створити проєкт') }).click()
      await expect(dialog).not.toBeVisible()

      const hired = await interviewNow(page, seniorId, interview.id)
      expect(hired?.stage).toBe('HIRED')
      const projects = await projectsOf(page, company)
      expect(projects).toHaveLength(1)
      expect(projects[0]?.rate).toBe(1500)
      expect(hired?.createdProjectId).toBe(projects[0]?.id)
    } finally {
      await softCleanup('release the hire company', async () => {
        for (const p of await projectsOf(page, company)) await releaseCompanyName(page, p.id)
      })
    }
  })

  test('Cancel in the hire dialog moves nothing and creates nothing', async ({ page }) => {
    const company = `Hire Cancel ${Date.now()}`
    const { seniorId, interview } = await interviewForHr(page, company)

    const sheet = await openSheet(page, seniorId, company)
    await pickHired(page, sheet)
    const dialog = page.getByTestId('create-project-from-hired-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
    await expect(dialog).not.toBeVisible()

    expect((await interviewNow(page, seniorId, interview.id))?.stage).toBe(interview.stage)
    expect(await projectsOf(page, company)).toHaveLength(0)
  })
})
