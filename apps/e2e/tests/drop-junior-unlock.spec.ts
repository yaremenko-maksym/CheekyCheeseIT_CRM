/**
 * drop-junior-unlock.spec.ts — task-drop-phase2-e2e (AC4).
 *
 * Covers: an ADMIN validates a DROP_INCOME, and the row is then listed as
 * VALIDATED among the project's transactions.
 *
 * The names of this file and its test are historical. A junior's salary used to
 * be created LOCKED until the project had a validated income. That mechanic is
 * gone: the monthly accrual (`SalaryAccrualService.createMonthlySalaries`)
 * creates every JUNIOR salary as PENDING and reads no project income, and
 * validating an income unlocks nothing. Who gets a salary and how much is
 * decided in `SalaryService.resolveJuniorSalaryPopulation`; backend specs cover
 * it, not this file.
 *
 * Cleanup: cascade-archive the drop.
 */

import { test, expect } from './fixtures'
import {
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  loginViaApi,
  createDropViaAPI,
  cleanupDropViaAPI,
  createDropProjectViaAPI,
  createDropIncomeViaAPI,
  onboardDropViaAPI,
  validateTransactionViaAPI,
  listTransactionsByProjectViaAPI,
} from './fixtures'

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

test.describe('Drop income → junior salary unlock signal (AC4)', () => {
  test('VALIDATED DROP_INCOME visible on /transactions — cron predicate satisfied', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `drop-junior-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `Drop Junior ${suffix}`,
    })

    try {
      // Backlog item 139: onboard the fresh DROP (contract + ToS) before ANY
      // non-bypassed route lets them through — see `onboardDropViaAPI`'s
      // jsdoc. `createDropIncomeViaAPI` below is not on the bypass list.
      await onboardDropViaAPI(page, { dropId, dropEmail })

      const { projectId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
      })

      // DROP posts DROP_INCOME $1000 → ADMIN validates.
      await loginViaApi(page, dropEmail)
      const { txId } = await createDropIncomeViaAPI(page, { projectId, amount: 1000 })

      await loginViaApi(page, SEED_EMAILS.admin)
      // the DROP-payout company account task (backlog item 139): validate now
      // ONLY flips PENDING → VALIDATED for both SENIOR_INCOME and
      // DROP_INCOME — it no longer auto-creates a payout_request (so
      // `payoutRequestId` is always null here, not a meaningful signal
      // anymore). `validateTransactionViaAPI` itself throws on any non-200
      // response, so simply reaching the line below already proves the
      // validation succeeded.
      await validateTransactionViaAPI(page, txId)

      // Verify the project HAS a VALIDATED DROP_INCOME row.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const txs = await listTransactionsByProjectViaAPI(page, projectId)
      const validatedDropIncome = txs.find(
        (t) => t.type === 'DROP_INCOME' && t.status === 'VALIDATED',
      )
      expect(validatedDropIncome).toBeTruthy()
      expect(parseFloat(validatedDropIncome!.amount)).toBeCloseTo(1000, 2)

      // NOTE (backlog item 139): this used to also assert a placeholder
      // PAYOUT (PENDING_PAYMENT) row existed here — that coverage MOVED, not
      // lost: the placeholder PAYOUT is now created by the DROP's own
      // explicit `POST /api/payout-requests` call (createPayoutRequestViaAPI
      // in fixtures.ts), which is out of scope for THIS test (it stops at
      // validation, before any payout_request exists) and is covered directly by drop-confirm-payout*.spec.ts and
      // drop-distribution*.spec.ts.
    } finally {
      await cleanupDropViaAPI(page, dropId)
    }
  })
})
