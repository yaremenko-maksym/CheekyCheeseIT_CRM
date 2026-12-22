/**
 * admin-company-details.spec.ts — AC 14 of task-admin-company-details, against the RUNNING API.
 *
 * Nothing is mocked: an ADMIN edits the company details in the browser and sees the new values in
 * the template editor and in a rendered template preview; a SENIOR is refused.
 *
 * The details are one row shared by the whole database, so the original values are put back in
 * `afterAll`, and a lock keeps parallel copies of this file (`--repeat-each`) from overlapping.
 */

import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:net'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'
import { test, expect, REAL_API_BASE, SEED_EMAILS, loginViaApi, type Page } from './fixtures'
import { withThrottleRetry } from './fixtures/api-helpers/common'

const DETAILS_API = `${REAL_API_BASE}/api/company-details`
const TEMPLATES_API = `${REAL_API_BASE}/api/contracts/templates`

interface CompanyDetails extends Record<string, unknown> {
  version: number
}

const suffix = randomUUID().slice(0, 8)
const REG_NUMBER = `TEST-REG-${suffix}`
const BANK_LINES = ['Test Bank', `TEST-ACCOUNT-${suffix}`]

// A listening port, not a lock file: the system frees it even when the worker is killed.
const LOCK_PORT = 45_871
// `AdminWriteThrottle` counts per 60 s and `withThrottleRetry` waits 10 s between tries.
const RESTORE_TRIES = 8
const HOOK_TIMEOUT = 120_000

let lock: Server | undefined
let original: CompanyDetails | undefined

function tryLock(): Promise<Server | undefined> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', (err: NodeJS.ErrnoException) =>
      err.code === 'EADDRINUSE' ? resolve(undefined) : reject(err),
    )
    server.listen({ port: LOCK_PORT, host: '127.0.0.1', exclusive: true }, () => resolve(server))
  })
}

async function readDetails(page: Page): Promise<CompanyDetails> {
  const res = await page.request.get(DETAILS_API)
  expect(res.status()).toBe(200)
  return (await res.json()) as CompanyDetails
}

const field = (page: Page, key: string) => page.getByTestId(`company-details-${key}`)

test.describe.configure({ mode: 'serial' })

test.describe('admin company details — real backend', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(HOOK_TIMEOUT)
    await expect
      .poll(async () => (lock = await tryLock()) !== undefined, { timeout: HOOK_TIMEOUT })
      .toBe(true)
    const page = await browser.newPage()
    await loginViaApi(page, SEED_EMAILS.admin)
    original = await readDetails(page)
    await page.close()
  })

  test.afterAll(async ({ browser }) => {
    test.setTimeout(HOOK_TIMEOUT)
    try {
      if (!original) return
      const { version: _version, updatedAt: _updatedAt, ...values } = original
      const page = await browser.newPage()
      await loginViaApi(page, SEED_EMAILS.admin)
      const { version } = await readDetails(page)
      const res = await withThrottleRetry(
        () => page.request.put(DETAILS_API, { data: { ...values, expectedVersion: version } }),
        'restore company details',
        RESTORE_TRIES,
      )
      expect(res.status(), await res.text()).toBe(200)
      expect(await readDetails(page)).toMatchObject(values)
      await page.close()
    } finally {
      lock?.close()
    }
  })

  test('ADMIN edits the details; the saved values survive a reload', async ({ page }) => {
    const uk = await loadMessages('uk')
    await loginViaApi(page, SEED_EMAILS.admin)
    await page.goto('/')
    await page
      .getByTestId('desktop-sidebar')
      .getByRole('link', { name: assertInCatalog(uk, 'Адмін'), exact: true })
      .click()
    await page
      .getByTestId('admin-tabs-nav')
      .getByRole('button', { name: assertInCatalog(uk, 'Реквізити компанії'), exact: true })
      .click()
    await expect(page).toHaveURL(/\/admin\/company$/)
    await expect(
      page
        .locator('main')
        .getByText(
          assertInCatalog(
            uk,
            'Збережені значення діють для контрактів, які ще не надіслано на підпис.',
          ),
        ),
    ).toBeVisible()

    const save = page.getByTestId('company-details-save')
    await expect(save).toBeDisabled()
    await field(page, 'companyRegNumber').fill(REG_NUMBER)
    await field(page, 'companyBank').fill(BANK_LINES.join('\n'))
    // The next test needs one empty company variable, whatever this database holds.
    await field(page, 'companyVat').fill('')
    await expect(save).toBeEnabled()
    await save.click()

    await expect(
      page.getByText(assertInCatalog(uk, 'Реквізити компанії збережено'), { exact: true }),
    ).toBeVisible()
    await expect(page.getByTestId('company-details-updated-at')).toBeVisible()
    await expect(save).toBeDisabled()

    await page.reload()
    await expect(field(page, 'companyRegNumber')).toHaveValue(REG_NUMBER)
    await expect(field(page, 'companyBank')).toHaveValue(BANK_LINES.join('\n'))
    await expect(save).toBeDisabled()
  })

  test('the template editor shows the new value and marks the empty one', async ({ page }) => {
    const uk = await loadMessages('uk')
    await loginViaApi(page, SEED_EMAILS.admin)
    await page.goto('/admin/contracts')
    await page.getByTestId('contract-template-edit-hr').click()
    await page.getByTestId('system-vars-toggle').click()

    const panel = page.getByTestId('variables-panel')
    await expect(panel.getByTestId('system-var-value-companyRegNumber')).toHaveText(REG_NUMBER)
    await expect(panel.getByTestId('system-var-empty-companyVat')).toHaveText(
      assertInCatalog(uk, 'Не заповнено'),
    )
  })

  test('the rendered template preview prints the new values', async ({ page }) => {
    await loginViaApi(page, SEED_EMAILS.admin)
    const current = await page.request.get(`${TEMPLATES_API}/current/HR`)
    expect(current.status()).toBe(200)
    const template = (await current.json()) as { id: string; bodyMarkdown: string }
    // Otherwise the checks below would not prove a substitution.
    expect(template.bodyMarkdown).toContain('{{companyRegNumber}}')
    expect(template.bodyMarkdown).toContain('{{companyBank}}')

    const preview = await page.request.get(`${TEMPLATES_API}/preview-rendered/${template.id}`)
    expect(preview.status()).toBe(200)
    const { bodyMarkdown } = (await preview.json()) as { bodyMarkdown: string }
    expect(bodyMarkdown).toContain(REG_NUMBER)
    // A line break inside a value is rendered as U+2028, so a table cell stays on one line.
    expect(bodyMarkdown).toContain(BANK_LINES.join('\u2028'))
  })

  test('SENIOR: GET and PUT → 403, no admin tab, the page redirects home', async ({ page }) => {
    await loginViaApi(page, SEED_EMAILS.seniorA)
    // An empty PUT body: a broken guard would answer 400 and still write nothing.
    for (const res of [
      await page.request.get(DETAILS_API),
      await page.request.put(DETAILS_API, { data: {} }),
    ]) {
      expect([res.status(), ((await res.json()) as { code?: string }).code]).toEqual([
        403,
        'FORBIDDEN_INSUFFICIENT_ROLE',
      ])
    }

    await page.goto('/admin/company')
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/?(\?.*)?$/)
    const sidebar = page.getByTestId('desktop-sidebar')
    // The profile link proves the menu is drawn before the admin link is called absent.
    await expect(sidebar.locator('a[href="/profile"]')).toBeVisible()
    await expect(sidebar.locator('a[href="/admin"]')).toHaveCount(0)
    await expect(page.getByTestId('admin-tabs-nav')).toHaveCount(0)
    await expect(page.getByTestId('company-details-form')).toHaveCount(0)
  })
})
