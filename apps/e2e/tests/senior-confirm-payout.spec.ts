/**
 * senior-confirm-payout.spec.ts — task-drop-phase3-e2e (AC3).
 *
 * REAL-API + UI coverage of the Phase 3 manual payout confirmation flow
 * (spec §8.4) for a SENIOR-project (no DROP in the chain):
 *
 *   1. ADMIN creates a senior-project (no dropId).
 *   2. SENIOR posts a $1000 SENIOR_INCOME (PENDING).
 *   3. ADMIN validates → backend creates payout_request +
 *      placeholder PAYOUT row (PENDING_PAYMENT).
 *   4. ADMIN opens /finance, narrows the table to the test's own project
 *      with the table search, clicks «Подтвердить оплату» on the
 *      PAYOUT row, picks Maksym (the sole ADMIN), submits — Phase 3 manual
 *      confirmation records that money already arrived to him off-platform.
 *   5. Asserts:
 *      - DB: PAYOUT row → PAID + validatedBy/At set.
 *      - DB: new PAYOUT_CONFIRMED row exists with recipientId=Maksym,
 *        amount=PAYOUT.amount, projectId=PAYOUT.projectId.
 *      - UI: success toast, PAYOUT badge «Оплачено», new row visible.
 *
 * NOTE: Phase 3 confirm runs BEFORE `payPayoutRequest` — the idempotency
 * guard requires PAYOUT.status=PENDING_PAYMENT. Both paths settle the
 * payout with the same steps (issue #1696).
 *
 * Cleanup: archive the project owner-side via the spec helper (none needed
 * for the senior — the SENIOR is a seed user, just delete the project).
 */

import { test, expect, REAL_API_BASE } from './fixtures'
import {
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  MAKSYM_ID,
  acceptTosViaAPI,
  loginViaApi,
  createSeniorProjectViaAPI,
  createSeniorIncomeViaAPI,
  validateTransactionViaAPI,
  createPayoutRequestViaAPI,
  findPendingPayoutsForProjectViaAPI,
  listTransactionsByProjectViaAPI,
  getTransactionViaAPI,
  VALID_USDT_WALLET,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { softCleanup } from './fixtures/finish-after-test'

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

const REAL_API = `${REAL_API_BASE}/api`

test.describe('Senior confirm-payout — manual confirmation (AC3)', () => {
  test('ADMIN confirms senior PAYOUT → row PAID + PAYOUT_CONFIRMED for the sole ADMIN', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    const suffix = uniqueSuffix()

    // ── Setup ────────────────────────────────────────────────────────────
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const projectName = `Senior Confirm Project ${suffix}`
    const { projectId, seniorId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: projectName,
    })
    expect(seniorId).toBeTruthy()

    try {
      // SENIOR posts $1000 SENIOR_INCOME (PENDING).
      await loginViaApi(page, SEED_EMAILS.seniorA)
      const { txId: incomeTxId } = await createSeniorIncomeViaAPI(page, {
        projectId,
        amount: 1000,
        currency: 'USDT',
      })

      // ADMIN validates → SENIOR_INCOME becomes VALIDATED (no auto-payout).
      // feat/finance-payout-flow (#7): SENIOR must manually create the payout.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await validateTransactionViaAPI(page, incomeTxId)

      // SENIOR creates the payout_request. We deliberately SKIP payPayoutRequest
      // because Phase 3 manual confirmation needs PAYOUT in PENDING_PAYMENT
      // (the idempotency guard would 400 a second confirm).
      await loginViaApi(page, SEED_EMAILS.seniorA)
      const { payoutRequestId } = await createPayoutRequestViaAPI(page, [incomeTxId])
      expect(payoutRequestId).toBeTruthy()

      // Switch back to ADMIN for the UI confirmation flow.
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      // ── Pre-confirmation invariant ───────────────────────────────────
      const pendingPayouts = await findPendingPayoutsForProjectViaAPI(page, projectId)
      expect(pendingPayouts).toHaveLength(1)
      const payoutTx = pendingPayouts[0]!
      const payoutAmount = parseFloat(payoutTx.amount)
      expect(payoutAmount).toBeGreaterThan(0)

      // ── UI: ADMIN opens /finance and confirms ───────────────
      // ADMIN's list is global and paged client-side, so rows from parallel tests can push this
      // payout off page 1. The table's own search matches the project name, and the suffix makes
      // that name unique, so the filter leaves only this test's rows.
      await page.goto('/finance')
      await page.getByPlaceholder(assertInCatalog(uk, 'Пошук…')).fill(projectName)
      const confirmButton = page.getByTestId(`confirm-payout-button-${payoutTx.id}`)
      await expect(confirmButton).toBeVisible({ timeout: 15_000 })
      await confirmButton.click()

      const dialog = page.getByTestId('confirm-payout-dialog')
      await expect(dialog).toBeVisible()

      // Pick Maksym (the sole active ADMIN, S2) in the select. Phase 4 refactor (AC10): pick CASH method
      // to skip the now-required txHash entry.
      await page.getByTestId('confirm-payout-admin-select').click()
      await page.getByRole('option', { name: /Maksym/i }).click()
      await page.getByTestId('confirm-payout-method-cash').click()

      const submit = page.getByTestId('confirm-payout-submit')
      await expect(submit).toBeEnabled()
      await submit.click()

      // Manual CASH-confirm to an individual admin (Maksym), not the company
      // account — the `t\`Оплату підтверджено\`` branch of
      // ConfirmPayoutDialog's onSuccess.
      await expect(page.getByText(assertInCatalog(uk, 'Оплату підтверджено'))).toBeVisible({
        timeout: 10_000,
      })

      // ── DB asserts ───────────────────────────────────────────────────
      const updatedPayout = await getTransactionViaAPI(page, payoutTx.id)
      expect(updatedPayout.status).toBe('PAID')

      const payoutRaw = await page.request.get(`${REAL_API}/transactions/${payoutTx.id}`)
      const payoutBody = (await payoutRaw.json()) as {
        validatedBy: string | null
        validatedAt: string | null
      }
      expect(payoutBody.validatedBy).not.toBeNull()
      expect(payoutBody.validatedAt).not.toBeNull()

      // The bundled income is settled together with the payout (issue #1696).
      expect((await getTransactionViaAPI(page, incomeTxId)).status).toBe('PAID')

      const projectTxs = await listTransactionsByProjectViaAPI(page, projectId)
      const confirmedRows = projectTxs.filter((t) => t.type === 'PAYOUT_CONFIRMED')
      expect(confirmedRows).toHaveLength(1)
      const confirmedRow = confirmedRows[0]!
      expect(confirmedRow.status).toBe('PAID')
      expect(parseFloat(confirmedRow.amount)).toBeCloseTo(payoutAmount, 2)
      expect(confirmedRow.recipientId).toBe(MAKSYM_ID)
      expect(confirmedRow.projectId).toBe(projectId)
    } finally {
      // No archive needed — the project is throwaway and the senior is a
      // seed user. Test parallelism is bounded by unique project names per
      // suffix.
      await softCleanup('cleanup login', () => loginViaApi(page, SEED_ADMIN_EMAIL))
      await page.request.delete(`${REAL_API}/projects/${projectId}`).catch(() => undefined)
    }
  })

  // Owner decision 2026-12-15: a MANAGER confirms a payout of his own snapshot, recipient = himself.
  // Real API end to end: the row button, the dialog's self option and the server's scope check.
  test('MANAGER confirms a PAYOUT of his project to himself -> PAID + PAYOUT_CONFIRMED for him', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    const suffix = uniqueSuffix()
    const managerEmail = `e2e.mgrconfirm.${suffix}@cheekycheese.dev`
    const managerName = `Manager Confirm ${suffix}`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const created = await page.request.post(`${REAL_API}/users`, {
      data: {
        email: managerEmail,
        displayName: managerName,
        role: 'MANAGER',
        managerSharePercent: 40,
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: VALID_USDT_WALLET,
      },
    })
    expect(created.status(), 'POST /users (MANAGER)').toBeLessThan(400)
    const managerId = ((await created.json()) as { id: string }).id
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `Manager Confirm Project ${suffix}`,
    })

    try {
      // The income takes the project's manager as its snapshot, so he is set before it exists.
      const assigned = await page.request.patch(`${REAL_API}/projects/${projectId}`, {
        data: { managerId },
      })
      expect(assigned.status(), 'PATCH /projects/:id managerId').toBeLessThan(400)

      await loginViaApi(page, SEED_EMAILS.seniorA)
      const { txId: incomeTxId } = await createSeniorIncomeViaAPI(page, {
        projectId,
        amount: 1000,
        currency: 'USDT',
      })
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await validateTransactionViaAPI(page, incomeTxId)
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await createPayoutRequestViaAPI(page, [incomeTxId])

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const pendingPayouts = await findPendingPayoutsForProjectViaAPI(page, projectId)
      expect(pendingPayouts).toHaveLength(1)
      const payoutTx = pendingPayouts[0]!
      const payoutAmount = parseFloat(payoutTx.amount)

      // A MANAGER's onboarding is the ToS only (owner 2026-12-09).
      await loginViaApi(page, managerEmail)
      const tos = await acceptTosViaAPI(page)
      expect(tos.status(), 'POST /tos/accept').toBeLessThan(400)

      // No search filter needed: the API scopes a MANAGER's list to his own snapshot, and this
      // manager is created by this test, so only this project's rows reach his table.
      await page.goto('/finance')
      const confirmButton = page.getByTestId(`confirm-payout-button-${payoutTx.id}`)
      await expect(confirmButton).toBeVisible({ timeout: 15_000 })
      await confirmButton.click()

      const dialog = page.getByTestId('confirm-payout-dialog')
      await expect(dialog).toBeVisible()
      await page.getByTestId('confirm-payout-admin-select').click()
      await page.getByRole('option', { name: managerName }).click()
      await page.getByTestId('confirm-payout-method-cash').click()
      const submit = page.getByTestId('confirm-payout-submit')
      await expect(submit).toBeEnabled()
      await submit.click()
      await expect(page.getByText(assertInCatalog(uk, 'Оплату підтверджено'))).toBeVisible({
        timeout: 10_000,
      })

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const updatedPayout = await getTransactionViaAPI(page, payoutTx.id)
      expect(updatedPayout.status).toBe('PAID')
      const projectTxs = await listTransactionsByProjectViaAPI(page, projectId)
      const confirmedRows = projectTxs.filter((t) => t.type === 'PAYOUT_CONFIRMED')
      expect(confirmedRows).toHaveLength(1)
      expect(confirmedRows[0]!.recipientId).toBe(managerId)
      expect(parseFloat(confirmedRows[0]!.amount)).toBeCloseTo(payoutAmount, 2)
    } finally {
      await softCleanup('cleanup login', () => loginViaApi(page, SEED_ADMIN_EMAIL))
      await page.request.delete(`${REAL_API}/projects/${projectId}`).catch(() => undefined)
      await page.request.delete(`${REAL_API}/users/${managerId}`).catch(() => undefined)
    }
  })
})
