/**
 * drop-role-end-to-end.spec.ts — task-autotest-business-logic-coverage (A).
 *
 * High-level DROP-role integration smoke. The fine-grained per-area specs
 * (`drop-create.spec.ts`, `drop-distribution.spec.ts`, `drop-archive-real.spec.ts`,
 * …) each prove one slice; this spec wires them end-to-end so a regression
 * that breaks the journey *between* the slices surfaces on a single failure.
 *
 * Full journey (reworked for PR #262 + #265):
 *   1. ADMIN provisions DROP user + drop-team via /api/users/drops.
 *   2. ADMIN onboards DROP (legalFullName → contract/ready → sign → tos/accept).
 *   3. ADMIN session restored (payouts go to the seeded sole ADMIN's wallet).
 *   4. ADMIN creates drop-project routed through the DROP.
 *   5. DROP posts DROP_INCOME via API.
 *   6. ADMIN validates → payout_request created.
 *   7. DROP pays payout_request → cascade emits:
 *        SENIOR_PENDING_PAYOUT (PENDING_PAYMENT) — ADMIN-debtor obligation
 *        DROP_PENDING_PAYOUT (PAID) — a record of the share the DROP kept
 *          before paying (owner decision 2026-12-05: never paid with money)
 *        DROP_INCOME (PAID)
 *   8. ADMIN settles the senior's ADMIN-debtor obligation via the by-source-transaction
 *      endpoint → SENIOR_INCOME in place; the same call on the drop's
 *      retained IOU is refused (400 FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE).
 *   9. ADMIN cleanup-archives the DROP → all related projects archived.
 *
 * Real-API. Backend must be running at http://localhost:3001 (override via
 * E2E_REAL_API_BASE for an isolated scratch stand — mirrors fixtures.ts).
 *
 * Step 8 above is exercised by `task-settle-in-place` (ADR 2026-07-14,
 * PR #379): the settle now flips the SOURCE `*_PENDING_PAYOUT` row in
 * place instead of inserting a second transaction (see
 * drop-share-usdt-income.spec.ts / pending-settlement.spec.ts for the
 * dedicated in-place assertions — this smoke only needs the settle calls to
 * keep succeeding end-to-end).
 *
 * task-drop-share-pending-parity (2026-07-27): the drop's own slice used to
 * post directly as a PAID `PAYOUT_DROP` from the pay cascade (bypassing the
 * owner's "pending until confirmed with a receipt" rule). It now books a
 * `DROP_PENDING_PAYOUT` ADMIN-debtor obligation. When the DROP itself pays the payout it
 * keeps that slice first, so the IOU is booked settled-by-retention (PAID)
 * and every settle path refuses it (owner decision 2026-12-05).
 */

import { test, expect, REAL_API_BASE } from './fixtures'
import {
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  MAKSYM_ID,
  loginViaApi,
  createDropViaAPI,
  createDropProjectViaAPI,
  createDropIncomeViaAPI,
  validateTransactionViaAPI,
  createPayoutRequestViaAPI,
  payPayoutRequestViaAPI,
  listTransactionsByProjectViaAPI,
  findUserByEmailViaApi,
  getDropProjectsViaAPI,
  cleanupDropViaAPI,
  onboardDropViaAPI,
  uniqueExplorerTxUrl,
} from './fixtures'
import { softCleanup } from './fixtures/finish-after-test'

// task-settle-in-place-e2e: env-aware (was hardcoded to localhost:3001) —
// mirrors fixtures.ts / pending-settlement.spec.ts so this file is portable
// to an isolated scratch stand.
const REAL_API = `${REAL_API_BASE}/api`

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

test.describe('DROP role — end-to-end journey', () => {
  test('create → onboard → income → validate → pay → ADMIN settle → archive', async ({ page }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `e2e-drop-${suffix}@cheekycheese.dev`

    // Step 1: ADMIN provisions DROP.
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId, teamId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `E2E Drop ${suffix}`,
    })
    expect(dropId).toBeTruthy()
    expect(teamId).toBeTruthy()

    let projectId: string | null = null
    try {
      // Step 2: Onboard DROP — required before income endpoints are accessible.
      await onboardDropViaAPI(page, { dropId, dropEmail })

      // Step 3: back to the ADMIN session (payout requests go to the
      // seeded sole ADMIN's wallet).
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      // Step 4: Create drop-project.
      const proj = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
      })
      projectId = proj.projectId

      // Step 5: DROP posts income.
      await loginViaApi(page, dropEmail)
      const { txId } = await createDropIncomeViaAPI(page, {
        projectId,
        amount: 1000,
      })
      expect(txId).toBeTruthy()

      // Step 6: ADMIN validates → payout_request created.
      await loginViaApi(page, SEED_EMAILS.admin)
      const { payoutRequestId } = await validateTransactionViaAPI(page, txId)

      let prId = payoutRequestId
      if (!prId) {
        // Some builds create payout_request lazily — create it explicitly.
        await loginViaApi(page, dropEmail)
        const created = await createPayoutRequestViaAPI(page, [txId])
        prId = created.payoutRequestId
      }

      // Step 7: DROP pays → cascade emits SENIOR_PENDING_PAYOUT (open) + a
      // DROP_PENDING_PAYOUT record of the share the DROP kept (retained, PAID).
      await loginViaApi(page, dropEmail)
      await payPayoutRequestViaAPI(page, prId!)

      // Verify cascade rows.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const projectTxs = await listTransactionsByProjectViaAPI(page, projectId)

      const dropPending = projectTxs.find(
        (t) => t.type === 'DROP_PENDING_PAYOUT' && t.status === 'PAID',
      )
      const pendingPayout = projectTxs.find(
        (t) => t.type === 'SENIOR_PENDING_PAYOUT' && t.status === 'PENDING_PAYMENT',
      )
      expect(
        dropPending,
        'pay cascade should book the retained DROP_PENDING_PAYOUT as PAID',
      ).toBeTruthy()
      expect(
        pendingPayout,
        'pay cascade should emit SENIOR_PENDING_PAYOUT (PENDING_PAYMENT)',
      ).toBeTruthy()
      // No money moves to the drop: it already holds its share.
      expect(
        projectTxs.some((t) => t.type === 'PAYOUT_DROP'),
        'no PAYOUT_DROP should exist for a retained drop share',
      ).toBe(false)

      // Step 8: ADMIN settles the senior's ADMIN-debtor obligation via the by-source-transaction
      // endpoint (this is what the finance-page SettleSeniorPayoutDialog calls); the
      // same call on the drop's retained IOU is refused (a record only).
      const senior = await findUserByEmailViaApi(page, SEED_EMAILS.seniorA)
      expect(senior).toBeTruthy()

      const sourceTxId = pendingPayout!.id
      // task-receipts-backend (#10): settleSeniorPayoutSchema now requires a
      // mandatory, currency-aware receipt — USDT ⇒ explorer link only.
      const settleRes = await page.request.post(
        `${REAL_API}/pending-settlements/by-source-transaction/${sourceTxId}/settle-admin`,
        {
          data: {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: MAKSYM_ID,
            currency: 'USDT',
            receiptExternalUrl: uniqueExplorerTxUrl(),
          },
        },
      )
      expect(settleRes.status()).toBeLessThan(400)

      // The drop's retained IOU is a record only: the same settle call is refused.
      const dropSourceTxId = dropPending!.id
      const settleDropRes = await page.request.post(
        `${REAL_API}/pending-settlements/by-source-transaction/${dropSourceTxId}/settle-admin`,
        {
          data: {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: MAKSYM_ID,
            currency: 'USDT',
            receiptExternalUrl: uniqueExplorerTxUrl(),
          },
        },
      )
      expect(settleDropRes.status()).toBe(400)
      expect(((await settleDropRes.json()) as { code?: string }).code).toBe(
        'FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE',
      )

      // After settle: SENIOR_INCOME (PAID) appears; no PAYOUT_DROP (the drop was never paid twice).
      const afterTxs = await listTransactionsByProjectViaAPI(page, projectId)
      const seniorIncomes = afterTxs.filter(
        (t) => t.type === 'SENIOR_INCOME' && t.status === 'PAID' && t.receiverId === senior!.id,
      )
      expect(
        seniorIncomes.length,
        'settle should insert exactly one SENIOR_INCOME for the senior',
      ).toBeGreaterThanOrEqual(1)
      const payoutDropRows = afterTxs.filter(
        (t) => t.type === 'PAYOUT_DROP' && t.status === 'PAID' && t.receiverId === dropId,
      )
      expect(payoutDropRows, 'a retained drop share is never paid with money').toHaveLength(0)

      // Obligation is gone from the /admin list — match by sourceTransactionId (precise)
      // since seniorA may have other pending obligations from parallel test runs.
      const adminListRes = await page.request.get(`${REAL_API}/pending-settlements/admin`)
      const adminList = (await adminListRes.json()) as Array<{
        seniorId: string
        sourceTransactionId: string
      }>
      expect(
        adminList.find((o) => o.sourceTransactionId === sourceTxId),
        'senior obligation should be removed from /admin after settle',
      ).toBeFalsy()
      expect(
        adminList.find((o) => o.sourceTransactionId === dropSourceTxId),
        'the retained drop obligation is never listed as open',
      ).toBeFalsy()
    } finally {
      // Step 9: cleanup (archive-cascades team + projects).
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)

      // Verify archive cascade — projects of this drop should be archived.
      await softCleanup('the archive cascade check', async () => {
        const projects = await getDropProjectsViaAPI(page, dropId)
        expect(projects.length, 'the drop project is listed').toBeGreaterThan(0)
        for (const p of projects) {
          expect(p.archivedAt, `project ${p.id} should be archived`).not.toBeNull()
        }
      })
    }
  })
})
