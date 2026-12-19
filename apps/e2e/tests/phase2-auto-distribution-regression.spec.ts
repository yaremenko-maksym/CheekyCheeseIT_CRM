/**
 * phase2-auto-distribution-regression.spec.ts — task-drop-phase3-e2e (AC6).
 *
 * Regression guard: the Phase 2 auto-distribution cascade (DROP_PENDING_PAYOUT
 * booked by `payPayoutRequest`) still works after Phase 3 (spec §8.4)
 * introduced the alternative manual `confirmPayout` flow.
 *
 * The two flows are mutually exclusive on a single PAYOUT row (the manual
 * confirm idempotency guard requires PENDING_PAYMENT, and `payPayoutRequest`
 * itself flips PAYOUT to PAID). The regression coverage therefore lives on
 * TWO independent drop projects in the same spec:
 *
 *   Project A — Phase 2 flow:
 *     DROP_INCOME → validate → payPayoutRequest (simulate=success) →
 *     assert 2 distribution rows (PAYOUT PAID @ $950, DROP_PENDING_PAYOUT
 *     PAID @ $50 — the DROP paid this payout and kept its 5% first, so the
 *     IOU is a record only, booked settled-by-retention (owner decision
 *     2026-12-05)), PAYOUT_ADMIN = 0 (removed by
 *     the payout-credits fix), and since S2 one PAYOUT_CONFIRMED credit to
 *     the sole ADMIN (the cascade books it too).
 *     Mirrors drop-distribution.spec.ts but re-runs the assertions here so
 *     any Phase 3 regression in the cascade surfaces in THIS spec too.
 *
 *   Project B — Phase 3 flow:
 *     DROP_INCOME → validate → confirmPayout (Maksym) →
 *     assert the same rows as Project A: PAYOUT PAID, PAYOUT_CONFIRMED for
 *     Maksym, and the drop's 5% IOU (DROP_PENDING_PAYOUT PAID @ $50). Both
 *     ways of settling a payout share their steps since issue #1696.
 *
 * Bonus assertion: the GET /api/transactions?projectId= response is
 * disjoint between the two projects (no row from A pollutes B).
 */

import { test, expect } from './fixtures'
import {
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  MAKSYM_ID,
  loginViaApi,
  createDropViaAPI,
  cleanupDropViaAPI,
  createDropProjectViaAPI,
  createDropIncomeViaAPI,
  validateTransactionViaAPI,
  payPayoutRequestViaAPI,
  findPendingPayoutsForProjectViaAPI,
  listTransactionsByProjectViaAPI,
  confirmPayoutViaAPI,
  createPayoutRequestViaAPI,
  onboardDropViaAPI,
} from './fixtures'

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

test.describe('Phase 2 distribution still works post-Phase 3 (AC6)', () => {
  test('cascade emits PAYOUT+DROP_PENDING_PAYOUT on validate+pay (0 PAYOUT_ADMIN); manual confirm path emits 2 rows; both paths co-exist', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropAEmail = `drop-regression-a-${suffix}@cheekycheese.dev`
    const dropBEmail = `drop-regression-b-${suffix}@cheekycheese.dev`

    // ── Project A — Phase 2 cascade ───────────────────────────────────
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId: dropIdA } = await createDropViaAPI(page, {
      email: dropAEmail,
      displayName: `Drop Regression A ${suffix}`,
      dropSharePercent: 5,
    })
    await onboardDropViaAPI(page, { dropId: dropIdA, dropEmail: dropAEmail })
    await loginViaApi(page, SEED_ADMIN_EMAIL)

    let dropIdB: string | null = null

    try {
      const { projectId: projectIdA } = await createDropProjectViaAPI(page, {
        dropId: dropIdA,
        seniorEmail: SEED_EMAILS.seniorA,
        rate: 5000,
        currency: 'USDT',
      })

      await loginViaApi(page, dropAEmail)
      const { txId: incomeTxIdA } = await createDropIncomeViaAPI(page, {
        projectId: projectIdA,
        amount: 1000,
        currency: 'USDT',
      })

      await loginViaApi(page, SEED_EMAILS.admin)
      await validateTransactionViaAPI(page, incomeTxIdA)

      // Validate only flips the income to VALIDATED (the DROP-payout company account task);
      // the DROP bundles it into a payout_request themselves.
      await loginViaApi(page, dropAEmail)
      const { payoutRequestId: payoutReqIdA } = await createPayoutRequestViaAPI(page, [incomeTxIdA])
      expect(payoutReqIdA).toBeTruthy()

      // DROP pays → cascade books a DROP_PENDING_PAYOUT COMPANY debt (no
      // longer an instant PAYOUT_DROP — task-drop-share-pending-parity),
      // flips PAYOUT to PAID.
      // No PAYOUT_ADMIN rows emitted (removed by the payout-credits company account fix).
      await loginViaApi(page, dropAEmail)
      const paid = await payPayoutRequestViaAPI(page, payoutReqIdA!)
      expect(paid.status).toBe('PAID')

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const txA = await listTransactionsByProjectViaAPI(page, projectIdA)
      const payoutA = txA.filter((t) => t.type === 'PAYOUT')
      const dropPendingA = txA.filter((t) => t.type === 'DROP_PENDING_PAYOUT')
      const payoutAdminA = txA.filter((t) => t.type === 'PAYOUT_ADMIN')
      const payoutConfirmedA = txA.filter((t) => t.type === 'PAYOUT_CONFIRMED')

      // PAYOUT placeholder (1 row, $950 = payable after 5% drop share).
      expect(payoutA).toHaveLength(1)
      expect(payoutA[0]!.status).toBe('PAID')
      expect(parseFloat(payoutA[0]!.amount)).toBeCloseTo(950, 2)

      // DROP_PENDING_PAYOUT (1 row, $50 = drop's 5% share). The DROP paid this
      // payout and kept its 5% before paying (payable 950), so the IOU is a
      // record only (owner decision 2026-12-05): booked PAID, settled-by-
      // retention, never paid again with money.
      expect(dropPendingA).toHaveLength(1)
      expect(dropPendingA[0]!.status).toBe('PAID')
      expect(parseFloat(dropPendingA[0]!.amount)).toBeCloseTo(50, 2)
      expect(dropPendingA[0]!.recipientId).toBe(dropIdA)
      expect(txA.filter((t) => t.type === 'PAYOUT_DROP')).toHaveLength(0)

      // PAYOUT_ADMIN — 0 rows (regression canary).
      // the payout-credits fix removed the automatic 50/50 split; since S2 the
      // credit is one PAYOUT_CONFIRMED row to the sole ADMIN (asserted below).
      expect(
        payoutAdminA,
        'PAYOUT_ADMIN rows must be absent after Variant-A split removal',
      ).toHaveLength(0)

      // S2 (company account removal, D9): the cascade (on-chain pay) now books
      // exactly ONE PAYOUT_CONFIRMED credit to the sole ADMIN, like the manual path.
      expect(payoutConfirmedA).toHaveLength(1)
      expect(payoutConfirmedA[0]!.recipientId).toBe(MAKSYM_ID)
      expect(payoutConfirmedA[0]!.status).toBe('PAID')
      expect(parseFloat(payoutConfirmedA[0]!.amount)).toBeCloseTo(950, 2)

      // ── Project B — Phase 3 manual confirmation path ─────────────────
      const { dropId: dropIdBLocal } = await createDropViaAPI(page, {
        email: dropBEmail,
        displayName: `Drop Regression B ${suffix}`,
        dropSharePercent: 5,
      })
      await onboardDropViaAPI(page, { dropId: dropIdBLocal, dropEmail: dropBEmail })
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      dropIdB = dropIdBLocal

      const { projectId: projectIdB } = await createDropProjectViaAPI(page, {
        dropId: dropIdBLocal,
        seniorEmail: SEED_EMAILS.seniorC,
        rate: 5000,
        currency: 'USDT',
      })

      await loginViaApi(page, dropBEmail)
      const { txId: incomeTxIdB } = await createDropIncomeViaAPI(page, {
        projectId: projectIdB,
        amount: 1000,
        currency: 'USDT',
      })

      await loginViaApi(page, SEED_EMAILS.admin)
      await validateTransactionViaAPI(page, incomeTxIdB)

      // Validate only flips the income to VALIDATED — the DROP creates the
      // payout_request, which plants the PENDING_PAYMENT PAYOUT.
      await loginViaApi(page, dropBEmail)
      await createPayoutRequestViaAPI(page, [incomeTxIdB])

      // ADMIN confirms-payout → Maksym. It settles the same things as the cascade.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const pendingB = await findPendingPayoutsForProjectViaAPI(page, projectIdB)
      expect(pendingB).toHaveLength(1)
      const payoutTxB = pendingB[0]!
      await confirmPayoutViaAPI(page, payoutTxB.id, MAKSYM_ID)

      const txB = await listTransactionsByProjectViaAPI(page, projectIdB)
      const payoutB = txB.filter((t) => t.type === 'PAYOUT')
      const payoutDropB = txB.filter((t) => t.type === 'PAYOUT_DROP')
      const payoutAdminB = txB.filter((t) => t.type === 'PAYOUT_ADMIN')
      const payoutConfirmedB = txB.filter((t) => t.type === 'PAYOUT_CONFIRMED')

      // PAYOUT flipped to PAID by Phase 3.
      expect(payoutB).toHaveLength(1)
      expect(payoutB[0]!.status).toBe('PAID')
      expect(payoutB[0]!.id).toBe(payoutTxB.id)

      // The drop's 5% is recorded exactly as on Project A.
      const dropPendingB = txB.filter((t) => t.type === 'DROP_PENDING_PAYOUT')
      expect(dropPendingB).toHaveLength(1)
      expect(dropPendingB[0]!.status).toBe('PAID')
      expect(parseFloat(dropPendingB[0]!.amount)).toBeCloseTo(50, 2)
      expect(dropPendingB[0]!.recipientId).toBe(dropIdBLocal)

      // Legacy row types are never written.
      expect(payoutDropB).toHaveLength(0)
      expect(payoutAdminB).toHaveLength(0)

      // Exactly one PAYOUT_CONFIRMED, crediting Maksym.
      expect(payoutConfirmedB).toHaveLength(1)
      expect(payoutConfirmedB[0]!.recipientId).toBe(MAKSYM_ID)
      expect(payoutConfirmedB[0]!.status).toBe('PAID')
      expect(parseFloat(payoutConfirmedB[0]!.amount)).toBeCloseTo(950, 2)

      // ── Bonus: Project A's transactions are NOT visible on Project B ─
      // GET /api/transactions?projectId=B returns ONLY B's rows.
      // The only project id allowed on these rows is B's.
      //
      // Flatly asserted, with no branch. My first rewrite read
      // `toEqual(projectIdsB.size === 0 ? [] : [projectIdB])`, which derives
      // the expectation from the actual value and so cannot fail on the empty
      // path (code-review MED-3) — a subtler version of the `if (size === 1)`
      // it replaced. The branch was dead anyway: `payoutB` (length 1) and
      // `payoutConfirmedB` (length 1) above both come out of `txB`, so `txB` is
      // provably non-empty by the time we get here.
      const projectIdsB = new Set(txB.map((t) => t.projectId))
      expect([...projectIdsB]).toEqual([projectIdB])
    } finally {
      await cleanupDropViaAPI(page, dropIdA)
      if (dropIdB) {
        await cleanupDropViaAPI(page, dropIdB)
      }
    }
  })
})
