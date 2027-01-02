/**
 * drop-distribution-edge.spec.ts — task-drop-phase2-e2e (AC3).
 *
 * Edge cases for the Phase 2 distribution math (§8.1):
 *
 *   - senior 50% + drop 50% → remainder = $0, 0 PAYOUT_ADMIN rows.
 *     the payout-credits company account fix: the 50/50 partner split is removed.
 *     Only PAYOUT placeholder + DROP_PENDING_PAYOUT still created (the
 *     drop paid the payout and kept its slice, so the IOU is a retained
 *     record — owner decision 2026-12-05 — not an instant PAYOUT_DROP); the sole ADMIN is credited via
 *     one PAYOUT_CONFIRMED row (S2).
 *   - senior 60% + drop 50% → backend 400 BadRequest at pay-time
 *     ("Sum of senior+drop shares exceeds 100%"). The income lives PENDING /
 *     VALIDATED but the payout never completes.
 *   - senior 0% + drop 0% → 0 PAYOUT_ADMIN rows; full payable ($1000) credits
 *     company account. DROP_PENDING_PAYOUT $0 still emitted (drop's 0% slice).
 *
 * To avoid mutating the seed seniors across parallel runs each scenario
 * creates a *fresh* drop user with the appropriate `dropSharePercent`
 * and bumps the chosen seed senior's share via `patchUserSharePercentViaAPI`.
 * Tests serialise the senior share mutations by using DIFFERENT seed seniors
 * per scenario (seniorA / seniorB) and run `test.describe.configure({ mode:
 * 'serial' })` so a half-finished cleanup can't bleed into the next case.
 *
 * Cleanup: each scenario restores the senior's seniorSharePercent to the seed
 * default (26) and cascade-archives the drop.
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
  validateTransactionViaAPI,
  createPayoutRequestViaAPI,
  onboardDropViaAPI,
  signContractAndAcceptTosViaAPI,
  payPayoutRequestViaAPI,
  listTransactionsByProjectViaAPI,
  listPayoutRequestTransactionsViaAPI,
  findUserByEmailViaApi,
  patchUserSharePercentViaAPI,
  approveUserSeniorShareViaAPI,
  REAL_API_BASE,
} from './fixtures'
import { finishAfterTest, type TestFailure } from './fixtures/finish-after-test'
import type { Page } from '@playwright/test'

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

const SEED_DEFAULT_SHARE = 26

/** Puts a seed senior's base share back to the seed default and makes it live. */
async function restoreSeniorShare(
  page: Page,
  seniorId: string,
  seniorEmail: string,
): Promise<void> {
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  await patchUserSharePercentViaAPI(page, seniorId, { seniorSharePercent: SEED_DEFAULT_SHARE })
  await loginViaApi(page, seniorEmail)
  await approveUserSeniorShareViaAPI(page, seniorId)
  await loginViaApi(page, SEED_ADMIN_EMAIL)
}

/** Archives the test's own drop. Runs as ADMIN, whatever session the test left behind. */
async function cleanupTestDrop(page: Page, dropId: string | undefined): Promise<void> {
  if (!dropId) return
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  await cleanupDropViaAPI(page, dropId)
}

test.describe.configure({ mode: 'serial' })

test.describe('Drop distribution edge cases — real API (AC3)', () => {
  test('senior 50% + drop 50% → remainder 0, 0 PAYOUT_ADMIN (sole ADMIN credited via PAYOUT)', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `drop-edge-50-50-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const senior = await findUserByEmailViaApi(page, SEED_EMAILS.seniorA)
    if (!senior) throw new Error('Seed senior not found')

    let testFailure: TestFailure | undefined
    let dropId: string | undefined
    try {
      // Bump senior to 50%.
      await patchUserSharePercentViaAPI(page, senior.id, { seniorSharePercent: 50 })
      // The PATCH only proposes the share. The senior approves it, so 50% is live at pay-time.
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await approveUserSeniorShareViaAPI(page, senior.id)
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      // Drop with 50% share.
      const drop = await createDropViaAPI(page, {
        email: dropEmail,
        displayName: `Drop Edge 50/50 ${suffix}`,
        dropSharePercent: 50,
      })
      dropId = drop.dropId
      // Backlog item 139: onboard the fresh DROP + configure the company
      // wallet — required by `createPayoutRequestViaAPI` below.
      await onboardDropViaAPI(page, { dropId, dropEmail })

      const { projectId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
      })

      // DROP posts $1000, ADMIN validates, DROP bundles + pays.
      await loginViaApi(page, dropEmail)
      const { txId } = await createDropIncomeViaAPI(page, { projectId, amount: 1000 })

      await loginViaApi(page, SEED_EMAILS.admin)
      await validateTransactionViaAPI(page, txId)

      // the DROP-payout company account task (backlog item 139): validate no
      // longer auto-creates the payout_request — the DROP bundles their own
      // VALIDATED income explicitly, same as SENIOR.
      await loginViaApi(page, dropEmail)
      const { payoutRequestId } = await createPayoutRequestViaAPI(page, [txId])
      expect(payoutRequestId).toBeTruthy()

      const paid = await payPayoutRequestViaAPI(page, payoutRequestId)
      expect(paid.status).toBe('PAID')

      // Assertions.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const txs = await listTransactionsByProjectViaAPI(page, projectId)
      const dropPendings = txs.filter((t) => t.type === 'DROP_PENDING_PAYOUT')
      const payoutAdmins = txs.filter((t) => t.type === 'PAYOUT_ADMIN')
      // The PAYOUT placeholder is fetched via the payout_request join —
      // `createPayoutRequest` never stamps `projectId` on it (see the TRAP
      // note on `findPendingPayoutsForProjectViaAPI` in fixtures.ts).
      const payoutRequestTxs = await listPayoutRequestTransactionsViaAPI(page, payoutRequestId)
      const payouts = payoutRequestTxs.filter((t) => t.type === 'PAYOUT')

      // PAYOUT placeholder = income * (1 - dropShare/100) = 1000 * 0.5 = 500.
      expect(payouts).toHaveLength(1)
      expect(parseFloat(payouts[0]!.amount)).toBeCloseTo(500, 2)

      // DROP_PENDING_PAYOUT = 50% of income = 500. The DROP paid the payout and
      // kept its share first, so the IOU is a record only (owner decision
      // 2026-12-05): booked PAID, settled-by-retention, never paid with money.
      expect(dropPendings).toHaveLength(1)
      expect(dropPendings[0]!.status).toBe('PAID')
      expect(parseFloat(dropPendings[0]!.amount)).toBeCloseTo(500, 2)
      expect(txs.filter((t) => t.type === 'PAYOUT_DROP')).toHaveLength(0)

      // PAYOUT_ADMIN — 0 rows (regression canary).
      // The automatic 50/50 partner split was removed in
      // the payout-credits company account fix: the sole ADMIN is credited the
      // full payable via one PAYOUT_CONFIRMED row (S2).
      // (Previously, with remainder=0, two $0-amount rows were emitted; now
      // no rows are emitted at all regardless of the remainder amount.)
      expect(
        payoutAdmins,
        'PAYOUT_ADMIN rows must be absent after Variant-A split removal',
      ).toHaveLength(0)
    } catch (error) {
      testFailure = { error }
      throw error
    } finally {
      // Restore seed senior% to default, then archive the drop.
      await finishAfterTest(testFailure, [
        {
          label: 'restore seniorA share',
          run: () => restoreSeniorShare(page, senior.id, SEED_EMAILS.seniorA),
        },
        { label: 'drop cleanup', run: () => cleanupTestDrop(page, dropId) },
      ])
    }
  })

  test('senior 60% + drop 50% → pay-time 400 BadRequest "exceeds 100%"', async ({ page }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `drop-edge-60-50-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    // Use seniorB to avoid cross-test interference if the 50/50 cleanup lags.
    const senior = await findUserByEmailViaApi(page, SEED_EMAILS.seniorB)
    if (!senior) throw new Error('Seed senior not found')

    // task-project-draft-status: seniorB (dmytro) is seeded READY_TO_SIGN,
    // not SIGNED (deliberately, for the onboarding-wizard specs) —
    // `createDropProjectViaAPI` below now auto-approves the DRAFT project
    // as its invited senior, which needs him past OnboardingGuard first.
    // `onboardDropViaAPI` would 409 on him (its mark-ready step requires
    // DRAFT, he's already one step past it); this is the tail-only helper.
    await signContractAndAcceptTosViaAPI(page, SEED_EMAILS.seniorB)

    let testFailure: TestFailure | undefined
    let dropId: string | undefined
    try {
      await patchUserSharePercentViaAPI(page, senior.id, { seniorSharePercent: 60 })

      // The PATCH above only proposes the new base share. It takes effect after the senior
      // approves. This test needs 60% live at pay-time (60 + drop's 50 > 100%), so the senior
      // approves here. The approve call matches the proposal on the caller's own session.
      // The ≤100% invariant is still enforced at pay-time. This scenario runs propose →
      // approve → pay, the same path an admin's share change takes in production.
      await loginViaApi(page, SEED_EMAILS.seniorB)
      await approveUserSeniorShareViaAPI(page, senior.id)
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      const drop = await createDropViaAPI(page, {
        email: dropEmail,
        displayName: `Drop Edge 60/50 ${suffix}`,
        dropSharePercent: 50,
      })
      dropId = drop.dropId
      // Backlog item 139: onboard the fresh DROP + configure the company
      // wallet — required by `createPayoutRequestViaAPI` below.
      await onboardDropViaAPI(page, { dropId, dropEmail })

      const { projectId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorB,
      })

      await loginViaApi(page, dropEmail)
      const { txId } = await createDropIncomeViaAPI(page, { projectId, amount: 1000 })

      // Validate flips PENDING → VALIDATED only (task-drop-payout-company-
      // account) — the DROP then bundles it into a payout_request
      // themselves. Bundling succeeds — payable = 1000 * 0.5 = 500 (drop
      // only, computed from the DROP's OWN dropSharePercent; the senior's
      // 60% doesn't factor in until pay-time). The 60+50 violation is caught
      // later, at pay-time, when the backend attempts the senior/drop share
      // math for the distribution cascade.
      await loginViaApi(page, SEED_EMAILS.admin)
      await validateTransactionViaAPI(page, txId)

      await loginViaApi(page, dropEmail)
      const { payoutRequestId } = await createPayoutRequestViaAPI(page, [txId])
      expect(payoutRequestId).toBeTruthy()

      // Now try to pay → expect 400 BadRequest with the exceeds-100% body.
      const res = await page.request.patch(
        `${REAL_API_BASE}/api/payout-requests/${payoutRequestId}/pay`,
        { data: { simulateResult: 'success' } },
      )
      expect(res.status()).toBe(400)
      // i18n stage 4 Task 2: assert on the api-error code, not a message
      // regex — the catalog wording no longer matches this literal (was
      // "Sum of senior+drop shares exceeds 100%", now the api-errors
      // registry text via FINANCE_SHARES_SUM_EXCEEDS_100).
      const body = (await res.json()) as { code?: string }
      expect(body.code).toBe('FINANCE_SHARES_SUM_EXCEEDS_100')

      // Sanity: no DROP_PENDING_PAYOUT / PAYOUT_DROP / PAYOUT_ADMIN rows were
      // inserted (the whole cascade runs in ONE DB transaction — the
      // exceeds-100% throw rolls back everything, so the distribution rows
      // must NOT exist even though the placeholder PAYOUT survives from the
      // earlier createPayoutRequest call — the pay-time throw only rolls
      // back payPayoutRequest's own transaction, not createPayoutRequest's).
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const txs = await listTransactionsByProjectViaAPI(page, projectId)
      expect(txs.filter((t) => t.type === 'DROP_PENDING_PAYOUT')).toHaveLength(0)
      expect(txs.filter((t) => t.type === 'PAYOUT_DROP')).toHaveLength(0)
      expect(txs.filter((t) => t.type === 'PAYOUT_ADMIN')).toHaveLength(0)
    } catch (error) {
      testFailure = { error }
      throw error
    } finally {
      await finishAfterTest(testFailure, [
        {
          label: 'restore seniorB share',
          run: () => restoreSeniorShare(page, senior.id, SEED_EMAILS.seniorB),
        },
        { label: 'drop cleanup', run: () => cleanupTestDrop(page, dropId) },
      ])
    }
  })

  test('senior 0% + drop 0% → 0 PAYOUT_ADMIN, DROP_PENDING_PAYOUT $0, PAYOUT $1000 credits company account', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `drop-edge-0-0-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const senior = await findUserByEmailViaApi(page, SEED_EMAILS.seniorA)
    if (!senior) throw new Error('Seed senior not found')

    let testFailure: TestFailure | undefined
    let dropId: string | undefined
    try {
      await patchUserSharePercentViaAPI(page, senior.id, { seniorSharePercent: 0 })
      // The PATCH only proposes the share. The senior approves it, so 0% is live at pay-time.
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await approveUserSeniorShareViaAPI(page, senior.id)
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      const drop = await createDropViaAPI(page, {
        email: dropEmail,
        displayName: `Drop Edge 0/0 ${suffix}`,
        dropSharePercent: 0,
      })
      dropId = drop.dropId
      // Backlog item 139: onboard the fresh DROP + configure the company
      // wallet — required by `createPayoutRequestViaAPI` below.
      await onboardDropViaAPI(page, { dropId, dropEmail })

      const { projectId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
      })

      await loginViaApi(page, dropEmail)
      const { txId } = await createDropIncomeViaAPI(page, { projectId, amount: 1000 })

      await loginViaApi(page, SEED_EMAILS.admin)
      await validateTransactionViaAPI(page, txId)

      // the DROP-payout company account task (backlog item 139): validate no
      // longer auto-creates the payout_request — the DROP bundles their own
      // VALIDATED income explicitly, same as SENIOR.
      await loginViaApi(page, dropEmail)
      const { payoutRequestId } = await createPayoutRequestViaAPI(page, [txId])
      expect(payoutRequestId).toBeTruthy()

      await payPayoutRequestViaAPI(page, payoutRequestId)

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const txs = await listTransactionsByProjectViaAPI(page, projectId)
      const dropPendings = txs.filter((t) => t.type === 'DROP_PENDING_PAYOUT')
      const payoutAdmins = txs.filter((t) => t.type === 'PAYOUT_ADMIN')

      // DROP_PENDING_PAYOUT = $0 (drop kept 0% share) — still booked; the DROP
      // paid the payout, so it is a retained record (PAID), never paid again.
      expect(dropPendings).toHaveLength(1)
      expect(dropPendings[0]!.status).toBe('PAID')
      expect(parseFloat(dropPendings[0]!.amount)).toBeCloseTo(0, 2)
      expect(txs.filter((t) => t.type === 'PAYOUT_DROP')).toHaveLength(0)

      // PAYOUT_ADMIN — 0 rows (regression canary).
      // The automatic 50/50 partner split was removed in
      // the payout-credits company account fix: the sole ADMIN is credited the
      // full payable ($1000 when both shares are 0%) via one PAYOUT_CONFIRMED
      // row (S2). Previously $500/$500 rows
      // were emitted; now no PAYOUT_ADMIN rows are emitted at all.
      expect(
        payoutAdmins,
        'PAYOUT_ADMIN rows must be absent after Variant-A split removal',
      ).toHaveLength(0)
    } catch (error) {
      testFailure = { error }
      throw error
    } finally {
      await finishAfterTest(testFailure, [
        {
          label: 'restore seniorA share',
          run: () => restoreSeniorShare(page, senior.id, SEED_EMAILS.seniorA),
        },
        { label: 'drop cleanup', run: () => cleanupTestDrop(page, dropId) },
      ])
    }
  })
})
