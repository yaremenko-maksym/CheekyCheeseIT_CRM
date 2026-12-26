/**
 * finance-funding-source.spec.ts — E2E coverage for who funds / receives money in
 * CreateTransactionDialog.
 *
 * S1 (the company account removal task): the company account is gone from the web UI. The
 * EXPENSE funding toggle and the «Рахунок компанії» receiver option no longer exist:
 *  - EXPENSE always sends `fundingSource: 'ADMIN_PERSONAL'` (paid from an admin's own funds).
 *  - ADMIN_INCOME as ADMIN must pick an ADMIN receiver explicitly; the list holds admins only.
 *  - SALARY (task-salary-pay-flow) carries no funding fields at creation — the payer is
 *    chosen at pay time, in PaySalaryDialog.
 *
 * Strategy: all tests are mocked (route.fulfill only, NO route.continue).
 */

import { test, expect, USERS, API_RE } from './fixtures'
import type { Page, Route } from '@playwright/test'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'

function jsonOk(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

const MANAGER = {
  id: 'a0000000-0000-4000-8000-0000000000f1',
  displayName: 'Manager Kostya',
  email: 'manager-kostya@example.com',
  role: 'MANAGER',
}

// ---------------------------------------------------------------------------
// Helper: register the routes needed to open CreateTransactionDialog as ADMIN.
// Must be called AFTER mockAuthAs() so LIFO ordering keeps these handlers on
// top of the default fixtures.ts stubs.
// ---------------------------------------------------------------------------
async function mockAdminDialogRoutes(page: Page) {
  // Users list — admin + HR + senior + manager (receiver / settlement pickers).
  await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) => {
    if (r.request().method() === 'POST') return jsonOk(r, {}, 201)
    return jsonOk(r, [
      {
        id: USERS.admin.id,
        displayName: USERS.admin.displayName,
        email: USERS.admin.email,
        role: 'ADMIN',
      },
      {
        id: USERS.hr.id,
        displayName: USERS.hr.displayName,
        email: USERS.hr.email,
        role: 'HR',
      },
      {
        id: USERS.senior.id,
        displayName: USERS.senior.displayName,
        email: USERS.senior.email,
        role: 'SENIOR',
      },
      MANAGER,
    ])
  })
  // Transactions list — empty so finance page renders without data rows.
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => {
    if (r.request().method() === 'POST') return jsonOk(r, { id: 'tx-new', status: 'PENDING' }, 201)
    return jsonOk(r, [])
  })
  // Projects — empty (project selector not exercised in this spec).
  await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) => {
    if (r.request().method() === 'POST') return jsonOk(r, {}, 201)
    return jsonOk(r, [])
  })
}

/** Navigate to finance page, open CreateTransactionDialog, return dialog locator. */
async function openDialog(page: Page) {
  await page.goto('/finance')
  await expect(page.getByTestId('finance-page')).toBeVisible()
  await page.getByTestId('finance-create-transaction-button').click()
  const dialog = page.getByTestId('create-transaction-dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

// ═══════════════════════════════════════════════════════════════════════════
// SALARY: no funding fields at creation (funding chosen at pay time)
// ═══════════════════════════════════════════════════════════════════════════

test.describe('SALARY carries no funding source at creation', () => {
  test('ADMIN: submitting SALARY sends NO fundingSource / payerAdminId (neutral reminder)', async ({
    asAdmin,
  }) => {
    await mockAdminDialogRoutes(asAdmin)

    // Intercept salary POST to capture the request body.
    let capturedBody: Record<string, unknown> | null = null
    await asAdmin.route(new RegExp(`${API_RE}/transactions/salary$`), (r) => {
      if (r.request().method() === 'POST') {
        capturedBody = JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>
        return r.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ id: 'tx-salary-new', status: 'PENDING' }),
        })
      }
      return r.fallback()
    })

    const dialog = await openDialog(asAdmin)
    await dialog.getByTestId('create-transaction-type-salary').click()

    // Pick a receiver from the Radix Select dropdown.
    await dialog.getByTestId('create-transaction-receiver-trigger').click()
    const listbox = asAdmin.locator('[role="listbox"]')
    await expect(listbox).toBeVisible()
    await listbox.getByText(USERS.hr.displayName, { exact: false }).click()

    // AmountCurrencyInput (task-mobile-keyboards.md: type="text" +
    // inputMode="decimal", not type="number" — target by its stable testid).
    const amountInput = dialog.getByTestId('amount-currency-amount-input')
    await amountInput.fill('500')

    await dialog.getByTestId('create-transaction-submit').click()
    await expect(dialog).not.toBeVisible()

    // Payload is a neutral reminder — no funding source / payer at creation.
    expect(capturedBody).not.toBeNull()
    expect(capturedBody!['fundingSource']).toBeUndefined()
    expect(capturedBody!['payerAdminId']).toBeUndefined()
    expect(capturedBody!['amount']).toBe(500)
    // The server refuses a salary part without a key (it is what makes a retry safe).
    expect(capturedBody!['idempotencyKey']).toMatch(/^[0-9a-f-]{36}$/)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// EXPENSE: always paid from an admin's own funds
// ═══════════════════════════════════════════════════════════════════════════

test.describe('EXPENSE funding source', () => {
  test('ADMIN: EXPENSE body always carries fundingSource ADMIN_PERSONAL', async ({ asAdmin }) => {
    const uk = await loadMessages('uk')
    await mockAdminDialogRoutes(asAdmin)
    let posted: Record<string, unknown> | undefined
    await asAdmin.route(new RegExp(`${API_RE}/transactions/expense$`), (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      posted = r.request().postDataJSON() as Record<string, unknown>
      return r.fulfill({ status: 201, contentType: 'application/json', body: '{}' })
    })

    const dialog = await openDialog(asAdmin)
    await dialog.getByTestId('create-transaction-type-expense').click()

    // Same fill path as finance.spec.ts (MANAGER_SETTLEMENT scope needs no project).
    await dialog.getByTestId('create-transaction-expense-scope-trigger').click()
    await asAdmin.getByRole('option', { name: assertInCatalog(uk, 'Спільно з менеджером') }).click()
    await dialog.getByTestId('manager-payout-receiver-trigger').click()
    await asAdmin.getByRole('option', { name: MANAGER.displayName }).click()
    await dialog.getByTestId('create-transaction-expense-kind-trigger').click()
    await asAdmin.getByRole('option', { name: assertInCatalog(uk, 'Податок') }).click()
    await dialog.getByTestId('amount-currency-amount-input').fill('40')
    await dialog.getByTestId('create-transaction-expense-category-input').fill('Bank fee')
    await dialog.getByTestId('receipt-input-mode-url').click()
    await dialog.getByTestId('receipt-input-url-field').fill('https://drive.google.com/receipt.pdf')
    await dialog.getByTestId('create-transaction-submit').click()

    await expect.poll(() => posted).toMatchObject({ fundingSource: 'ADMIN_PERSONAL' })
    // The ADMIN pays himself: no separate payer is sent.
    expect(posted).not.toHaveProperty('payerAdminId')
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// ADMIN_INCOME «Рахунок отримувача» — an ADMIN receiver is picked explicitly
// ═══════════════════════════════════════════════════════════════════════════

test.describe('ADMIN_INCOME receiver (task-admin-income-unified §2)', () => {
  test('ADMIN: the receiver Select lists only ADMIN accounts', async ({ asAdmin }) => {
    await mockAdminDialogRoutes(asAdmin)
    const dialog = await openDialog(asAdmin)

    // ADMIN_INCOME is selected by default — the flat Select must already be visible.
    await dialog.getByTestId('admin-income-receiver-trigger').click()
    const options = asAdmin.locator('[role="listbox"]').getByRole('option')
    // No project picked → no project-manager option; the company account option is gone.
    await expect(options).toHaveText([USERS.admin.displayName])
  })

  test('ADMIN: submit without a receiver is blocked with a receiver error', async ({ asAdmin }) => {
    await mockAdminDialogRoutes(asAdmin)
    let posted = false
    await asAdmin.route(new RegExp(`${API_RE}/transactions/admin-income$`), (r) => {
      posted = true
      return r.fulfill({ status: 201, contentType: 'application/json', body: '{}' })
    })
    const dialog = await openDialog(asAdmin)

    await dialog.getByTestId('amount-currency-amount-input').fill('100')
    await dialog.getByTestId('create-transaction-submit').click()

    await expect(dialog.getByTestId('admin-income-error-receiver')).toBeVisible()
    await expect(dialog).toBeVisible()
    expect(posted).toBe(false)
  })
})
