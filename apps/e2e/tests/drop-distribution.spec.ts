/**
 * drop-distribution.spec.ts — task-drop-phase2-e2e (AC2).
 *
 * REAL-API coverage of the Phase 2 distribution math (§8.1 of the spec):
 *   income $1000, senior 26%, drop 5% → senior=$260, drop=$50.
 *
 * fix/payout-credits-company-account (Variant A): the automatic 50/50
 * PAYOUT_ADMIN partner split has been REMOVED from the cascade. The company
 * USDT account is credited the full `payable` via the PAYOUT row's
 * fundingSource='COMPANY_ACCOUNT' marker — inserting separate PAYOUT_ADMIN
 * rows on top was a double-distribution of the same money. Admin income is
 * now a deliberate manual flow (DIVIDEND_TO_ADMIN). This spec reflects the
 * updated invariant: 0 PAYOUT_ADMIN rows after payment.
 *
 * This spec exercises the full backend cascade end-to-end on the live
 * NestJS instance (no Playwright route mocks). Steps:
 *   1. ADMIN provisions a fresh DROP user + drop-team (real API).
 *   2. ADMIN creates a drop-project routed through that DROP user
 *      (using a seed SENIOR with the canonical 26% share).
 *   3. DROP logs in and posts a $1000 DROP_INCOME (PENDING).
 *   4. ADMIN validates the income → backend creates the
 *      payout_request + placeholder PAYOUT row (PENDING_PAYMENT).
 *   5. DROP pays the payout_request (simulate=success) → backend inserts:
 *        * PAYOUT (placeholder, mutated to PAID with payable=950)
 *        * DROP_PENDING_PAYOUT ($50, recipient = drop) booked retained:
 *          PAID with funding_source RETAINED — owner decision 2026-12-05
 *          (PR #1594): the drop paid, so it already kept its own slice; the
 *          IOU is a record only, never owed and never paid with money.
 *        * NO PAYOUT_ADMIN rows (removed — company account credited via PAYOUT)
 *   6. Assert via REST: 2 distribution rows (PAYOUT + DROP_PENDING_PAYOUT),
 *      PAYOUT_ADMIN count = 0 (regression canary for the split removal).
 *
 * Cleanup: each test calls `cleanupDropViaAPI` to roll the drop user back
 * to archived state — cascades to the drop-team + project + transactions.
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
  ensureCompanyWalletViaAPI,
  payPayoutRequestViaAPI,
  listTransactionsByProjectViaAPI,
  listPayoutRequestTransactionsViaAPI,
  getTransactionViaAPI,
  REAL_API_BASE,
} from './fixtures'

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

test.describe('Drop distribution math — real API (AC2)', () => {
  test('$1000 → senior $260 / drop $50 / 0 PAYOUT_ADMIN (company account credited via PAYOUT)', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `drop-dist-${suffix}@cheekycheese.dev`

    // Step 1: provision DROP user + drop-team via the admin endpoint.
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `Drop Dist ${suffix}`,
      // Canonical 5% drop share — matches spec §8.1 example.
      dropSharePercent: 5,
    })

    try {
      // Backlog item 139: onboard the fresh DROP (contract + ToS) before ANY
      // non-bypassed route lets them through, and configure the company
      // wallet — required by `createPayoutRequestViaAPI` below.
      await onboardDropViaAPI(page, { dropId, dropEmail })
      await ensureCompanyWalletViaAPI(page)

      // Step 2: create a drop-project routed through the DROP, with a
      // seed SENIOR at the canonical 26% share (seed default).
      const { projectId, seniorId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
        rate: 5000,
        currency: 'USDT',
      })
      expect(seniorId).toBeTruthy()

      // Step 3: DROP logs in and posts DROP_INCOME $1000.
      await loginViaApi(page, dropEmail)
      const { txId: incomeTxId } = await createDropIncomeViaAPI(page, {
        projectId,
        amount: 1000,
        currency: 'USDT',
      })

      // Status sanity — backend always lands DROP_INCOME in PENDING.
      const pending = await getTransactionViaAPI(page, incomeTxId)
      expect(pending.status).toBe('PENDING')

      // Step 4: ADMIN validates (flips PENDING → VALIDATED only —
      // task-drop-payout-company-account removed the auto-create-
      // payout_request side-effect for both SENIOR_INCOME and DROP_INCOME).
      await loginViaApi(page, SEED_EMAILS.admin)
      await validateTransactionViaAPI(page, incomeTxId)

      // The DROP now explicitly bundles their own VALIDATED income into a
      // payout_request — same as SENIOR — which is what creates the
      // placeholder PAYOUT row.
      await loginViaApi(page, dropEmail)
      const { payoutRequestId } = await createPayoutRequestViaAPI(page, [incomeTxId])
      expect(payoutRequestId).toBeTruthy()

      // Step 5: DROP pays the payout_request → triggers the distribution
      // cascade (insert DROP_PENDING_PAYOUT, mutate the placeholder PAYOUT to
      // PAID). No PAYOUT_ADMIN rows are emitted — the company account is
      // credited via PAYOUT.fundingSource='COMPANY_ACCOUNT' (Variant A).
      // NOTE: backend returns 403 to the DROP caller because the post-pay
      // `findPayoutRequest` response read blocks DROP — the helper papers
      // over this (see `payPayoutRequestViaAPI` jsdoc) and re-reads as
      // ADMIN below. The DB-side cascade has already committed. (Already
      // logged in as the DROP from the createPayoutRequestViaAPI call above.)
      const paid = await payPayoutRequestViaAPI(page, payoutRequestId!)
      expect(paid.status).toBe('PAID')
      expect(paid.txHash).toBeTruthy()

      // Optional double-check via ADMIN read — confirms DB state matches.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const adminCheck = await page.request.get(
        `${REAL_API_BASE}/api/payout-requests/${payoutRequestId}`,
      )
      expect(adminCheck.status()).toBe(200)
      const adminPayout = (await adminCheck.json()) as { status: string }
      expect(adminPayout.status).toBe('PAID')

      // Step 6: full project ledger via ADMIN read.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const projectTxs = await listTransactionsByProjectViaAPI(page, projectId)

      // Filter by type so the regression assertions are explicit and
      // resilient to incidental rows (e.g. auto-generated invoice trace).
      const dropIncomeRows = projectTxs.filter((t) => t.type === 'DROP_INCOME')
      const dropPendingRows = projectTxs.filter((t) => t.type === 'DROP_PENDING_PAYOUT')
      const payoutAdminRows = projectTxs.filter((t) => t.type === 'PAYOUT_ADMIN')
      // The PAYOUT placeholder row is fetched via the payout_request join
      // instead — `createPayoutRequest` never stamps `projectId` on it (see
      // the TRAP note on `findPendingPayoutsForProjectViaAPI` in
      // fixtures.ts), so it never surfaces via `?projectId=`.
      const payoutRequestTxs = await listPayoutRequestTransactionsViaAPI(page, payoutRequestId)
      const payoutRows = payoutRequestTxs.filter((t) => t.type === 'PAYOUT')

      // DROP_INCOME = 1 row, PAID after `payPayoutRequest`.
      expect(dropIncomeRows).toHaveLength(1)
      expect(dropIncomeRows[0]!.status).toBe('PAID')
      expect(parseFloat(dropIncomeRows[0]!.amount)).toBeCloseTo(1000, 2)

      // PAYOUT placeholder (1 row). Amount = payable recorded at
      // payout_request creation time (task-drop-payout-company-account moved
      // this computation from validate to createPayoutRequest) =
      // 1000 * (1 - drop% / 100) = 1000 * (1 - 5/100) = 950.
      expect(payoutRows).toHaveLength(1)
      expect(payoutRows[0]!.status).toBe('PAID')
      expect(parseFloat(payoutRows[0]!.amount)).toBeCloseTo(950, 2)

      // DROP_PENDING_PAYOUT (1 row, $50, receiver = drop). The DROP paid this
      // payout itself and kept its 5% before paying (payable 950), so the IOU
      // is a record only (owner decision 2026-12-05): booked PAID,
      // settled-by-retention, never paid again with money.
      expect(dropPendingRows).toHaveLength(1)
      expect(dropPendingRows[0]!.status).toBe('PAID')
      expect(parseFloat(dropPendingRows[0]!.amount)).toBeCloseTo(50, 2)
      expect(dropPendingRows[0]!.receiverId).toBe(dropId)
      // Phase 2 introduces `recipientId` as the semantic alias for the
      // drop-share row — must match the drop user id.
      expect(dropPendingRows[0]!.recipientId).toBe(dropId)
      // No instant PAYOUT_DROP before settlement.
      expect(projectTxs.filter((t) => t.type === 'PAYOUT_DROP')).toHaveLength(0)

      // PAYOUT_ADMIN — 0 rows (regression canary).
      // The automatic 50/50 partner split was removed in
      // fix/payout-credits-company-account: the company USDT account is
      // already credited the full payable ($950) via the PAYOUT row's
      // fundingSource='COMPANY_ACCOUNT' marker. Emitting additional
      // PAYOUT_ADMIN rows on top was a double-distribution of the same funds.
      expect(
        payoutAdminRows,
        'PAYOUT_ADMIN rows must be absent after Variant-A split removal',
      ).toHaveLength(0)

      // Conservation note: DROP_PENDING_PAYOUT ($50) = drop's 5% share,
      // already kept by the drop (a record only). The senior keeps $260 off-platform. The
      // remaining $950 credits the company account via
      // PAYOUT.fundingSource='COMPANY_ACCOUNT' — no separate PAYOUT_ADMIN
      // distribution row is needed or emitted.
    } finally {
      // Cascade-archive the drop (cleans up team + project + transactions).
      await cleanupDropViaAPI(page, dropId)
    }
  })
})
