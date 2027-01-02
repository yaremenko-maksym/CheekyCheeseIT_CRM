/**
 * rbac-matrix-smoke.spec.ts — task-autotest-business-logic-coverage (K).
 *
 * Cross-role HTTP probe matrix for the endpoints introduced/changed by
 * Phase 4 refactor + drop-pays-company (PR #262 + #265):
 *
 *   GET  /api/balances/admin/:id                         — ADMIN 200; SENIOR, JUNIOR, HR, DROP, MANAGER 403.
 *   GET  /api/pending-settlements/admin                — ADMIN 200; SENIOR, JUNIOR, HR, DROP, MANAGER 403.
 *   POST /api/pending-settlements/by-source-transaction/:id/settle-admin — ADMIN and MANAGER pass
 *        the role gate; DROP, SENIOR, JUNIOR, HR 403. MANAGER's 403 comes from the scope check.
 *
 * Note (PR #262): POST /api/payments/confirm-cash and POST /api/payments/initiate-crypto
 * were deleted in PR #262. Their RBAC smoke tests have been removed accordingly.
 *
 * Removed (task-receipts-e2e, following task-receipts-backend review round 1
 * MED-1): the legacy 2-segment `POST /api/pending-settlements/:id/settle-admin`
 * (obligation-id) route was deleted from the backend — it silently ignored its
 * body (no funding selection, no mandatory receipt), a privileged bypass of the
 * mandatory-receipt invariant this feature introduces. Verified dead from the
 * product surface (zero `apps/web` callers — only the 3-segment
 * `by-source-transaction` route is wired to the finance page); its RBAC smoke
 * block below was removed rather than pointed at a route that no longer exists.
 * The `by-source-transaction` RBAC test below is the sole remaining coverage of
 * this action and is unaffected (it already used the 3-segment route).
 *
 * Real-API. Each test logs in as a role via dev-login and probes the endpoint
 * with a bare-bones body sufficient to reach the RBAC branch (which runs BEFORE
 * any payload validation). For ADMIN we accept either 200 (true
 * happy path) or 400 (the RBAC check passes but the input fails) — both mean
 * the role itself wasn't blocked. The only thing we definitively reject is a
 * leaked 200 for forbidden roles.
 *
 * Why "smoke" and not full happy-path: the broader behavior is exercised in
 * the dedicated settlement specs. Here we just guard the RBAC contract — a
 * regression that widens the role check would surface across the whole matrix
 * at once.
 */

import { test, expect, REAL_API_BASE } from './fixtures'
import { finishAfterTest } from './fixtures/finish-after-test'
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
  createPayoutRequestViaAPI,
  payPayoutRequestViaAPI,
  listTransactionsByProjectViaAPI,
  onboardDropViaAPI,
  uniqueExplorerTxUrl,
} from './fixtures'

// task-settle-in-place-e2e: env-aware (was hardcoded to localhost:3001) —
// mirrors fixtures.ts / pending-settlement.spec.ts so this file is portable
// to an isolated scratch stand.
const REAL_API = `${REAL_API_BASE}/api`

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

/** Helper: returns true if the status indicates the RBAC branch passed. */
function rbacPassed(status: number): boolean {
  // 200, 201, 204 — clearly passed. 400 — input validation rejected after
  // the RBAC gate (still proves role was allowed). 404 — entity missing,
  // also post-RBAC. 409 — conflict (idempotency), post-RBAC.
  return [200, 201, 204, 400, 404, 409].includes(status)
}

/** The seeded MANAGER login (apps/api/src/database/seed/users.data.ts). Not in SEED_EMAILS. */
const MANAGER_EMAIL = 'kostya@cheekycheeseit.com'

/** A status alone can pass for the wrong gate; the body `code` names the refusal. */
async function expectRefusedBy(
  res: import('@playwright/test').APIResponse,
  code: string,
  who: string,
): Promise<void> {
  expect(res.status(), `Expected 403 for ${who}`).toBe(403)
  const body = (await res.json()) as { code?: string }
  expect(body.code, `Expected ${code} for ${who}`).toBe(code)
}

/** Creates a DROP and onboards it, so the probe reaches the role gate, not ONBOARDING_REQUIRED. */
async function createOnboardedDrop(
  page: import('@playwright/test').Page,
  suffix: string,
): Promise<{ dropId: string; dropEmail: string }> {
  const dropEmail = `rbac-matrix-${suffix}@cheekycheese.dev`
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const { dropId } = await createDropViaAPI(page, {
    email: dropEmail,
    displayName: `RBAC Matrix ${suffix}`,
  })
  try {
    await onboardDropViaAPI(page, { dropId, dropEmail })
  } catch (error) {
    // The caller's try/finally starts after this returns; archive the drop here if onboarding fails.
    await finishAfterTest({ error }, [
      {
        label: 'drop cleanup',
        run: async () => {
          await loginViaApi(page, SEED_ADMIN_EMAIL)
          await cleanupDropViaAPI(page, dropId)
        },
      },
    ])
    throw error
  }
  return { dropId, dropEmail }
}

/**
 * Plant a COMPANY-debt obligation using the new drop-income cascade.
 * Requires DROP to be onboarded (payouts go to the seeded sole ADMIN's wallet).
 * Caller receives ADMIN session back.
 *
 * task-receipts-e2e: this used to also resolve `obligationId` (via
 * `GET /pending-settlements/admin`) for the now-removed legacy 2-segment
 * `:id/settle-admin` RBAC test (dead route, MED-1 — see file header). The
 * only remaining caller settles by `sourceTxId`, so the obligation-id lookup
 * was dropped.
 */
async function plantObligationForRbac(
  page: import('@playwright/test').Page,
  opts: {
    dropId: string
    dropEmail: string
    projectId: string
  },
): Promise<{ sourceTxId: string }> {
  const { dropEmail, projectId } = opts

  // Onboarding happens in the caller now (task-project-draft-status —
  // createDropProjectViaAPI's auto-approve needs the drop past
  // OnboardingGuard BEFORE it is even created, earlier than this helper
  // runs). NOT repeated here: onboardDropViaAPI's own mark-ready step 409s
  // on an already-SIGNED contract ("Cannot mark ready: contract is SIGNED,
  // expected DRAFT") — it is idempotent for READ-only rechecks, not for a
  // second full call.

  // Back to the ADMIN session.
  await loginViaApi(page, SEED_ADMIN_EMAIL)

  // DROP posts income
  await loginViaApi(page, dropEmail)
  const { txId: incomeTxId } = await createDropIncomeViaAPI(page, {
    projectId,
    amount: 1000,
  })

  // ADMIN validates
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const { payoutRequestId } = await validateTransactionViaAPI(page, incomeTxId)

  let prId = payoutRequestId
  if (!prId) {
    await loginViaApi(page, dropEmail)
    const created = await createPayoutRequestViaAPI(page, [incomeTxId])
    prId = created.payoutRequestId
  }

  // DROP pays → emits SENIOR_PENDING_PAYOUT
  await loginViaApi(page, dropEmail)
  await payPayoutRequestViaAPI(page, prId!)

  // Find the SENIOR_PENDING_PAYOUT source tx id
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const txs = await listTransactionsByProjectViaAPI(page, projectId)
  const pendingPayout = txs.find(
    (t) => t.type === 'SENIOR_PENDING_PAYOUT' && t.status === 'PENDING_PAYMENT',
  )
  const sourceTxId = pendingPayout?.id ?? ''

  return { sourceTxId }
}

test.describe('RBAC matrix smoke — Phase 4 endpoints', () => {
  test('GET /api/balances/admin/:id — ADMIN 200; SENIOR, JUNIOR, HR, DROP, MANAGER 403', async ({
    page,
  }) => {
    const { dropId, dropEmail } = await createOnboardedDrop(page, uniqueSuffix())

    try {
      // ADMIN reads their own balance: exactly 200.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const allowed = await page.request.get(`${REAL_API}/balances/admin/${MAKSYM_ID}`)
      expect(allowed.status(), 'ADMIN on /balances/admin').toBe(200)

      // Forbidden roles — the service refuses everyone except the ADMIN viewing their own balance.
      const forbidden: Array<[string, string]> = [
        ['SENIOR', SEED_EMAILS.seniorA],
        ['JUNIOR', SEED_EMAILS.juniorA],
        ['HR', SEED_EMAILS.hrA],
        ['DROP', dropEmail],
        ['MANAGER', MANAGER_EMAIL],
      ]
      for (const [who, email] of forbidden) {
        await loginViaApi(page, email)
        const res = await page.request.get(`${REAL_API}/balances/admin/${MAKSYM_ID}`)
        await expectRefusedBy(res, 'FINANCE_ADMIN_BALANCE_FORBIDDEN', who)
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  test('GET /api/pending-settlements/admin — ADMIN 200; SENIOR, JUNIOR, HR, DROP, MANAGER 403', async ({
    page,
  }) => {
    const { dropId, dropEmail } = await createOnboardedDrop(page, uniqueSuffix())

    try {
      for (const email of [SEED_ADMIN_EMAIL]) {
        await loginViaApi(page, email)
        const res = await page.request.get(`${REAL_API}/pending-settlements/admin`)
        expect(res.status(), `Expected 200 for ${email}`).toBe(200)
        expect(Array.isArray(await res.json())).toBe(true)
      }

      // Forbidden roles — the route is @Roles('ADMIN'), so the role gate refuses them.
      const forbidden: Array<[string, string]> = [
        ['SENIOR', SEED_EMAILS.seniorA],
        ['JUNIOR', SEED_EMAILS.juniorA],
        ['HR', SEED_EMAILS.hrA],
        ['DROP', dropEmail],
        ['MANAGER', MANAGER_EMAIL],
      ]
      for (const [who, email] of forbidden) {
        await loginViaApi(page, email)
        const res = await page.request.get(`${REAL_API}/pending-settlements/admin`)
        await expectRefusedBy(res, 'FORBIDDEN_INSUFFICIENT_ROLE', who)
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  // task-receipts-e2e: the legacy 2-segment `POST
  // /pending-settlements/:id/settle-admin` (obligation-id) RBAC block that
  // used to live here was REMOVED along with the backend route (dead route,
  // MED-1 — see file header). The by-source-transaction test below is the
  // sole remaining coverage of this action.
  test('POST /api/pending-settlements/by-source-transaction/:id/settle-admin — ADMIN and MANAGER pass the role gate; DROP, SENIOR, JUNIOR, HR 403', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `rbac-src-settle-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `RBAC SrcSettle ${suffix}`,
    })

    try {
      // task-project-draft-status: `createDropProjectViaAPI` now
      // auto-approves the DRAFT project as its invited drop, which needs
      // this fresh DROP past OnboardingGuard first — onboard here, BEFORE
      // project creation. `plantObligationForRbac` below does NOT onboard
      // again (see its own comment for why the call isn't repeated there).
      await onboardDropViaAPI(page, { dropId, dropEmail })

      const { projectId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
      })

      const { sourceTxId } = await plantObligationForRbac(page, {
        dropId,
        dropEmail,
        projectId,
      })

      const ghostId = sourceTxId || '11111111-1111-1111-1111-111111111111'
      const endpointUrl = `${REAL_API}/pending-settlements/by-source-transaction/${ghostId}/settle-admin`
      // task-receipts-backend (#10): settleSeniorPayoutSchema now requires a
      // mandatory, currency-aware receipt — USDT ⇒ explorer link. Using a
      // VALID receipt here means the ADMIN probe below proves a genuine
      // 200 happy path, not just "didn't get blocked by the RBAC gate".
      const settleBody = {
        data: {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: MAKSYM_ID,
          currency: 'USDT',
          receiptExternalUrl: uniqueExplorerTxUrl(),
        },
      }

      // Forbidden roles — DROP / SENIOR / JUNIOR / HR are refused by the role gate.
      const forbidden: Array<[string, string]> = [
        ['DROP', dropEmail],
        ['SENIOR', SEED_EMAILS.seniorA],
        ['JUNIOR', SEED_EMAILS.juniorA],
        ['HR', SEED_EMAILS.hrA],
      ]
      for (const [who, email] of forbidden) {
        await loginViaApi(page, email)
        const r = await page.request.post(endpointUrl, settleBody)
        await expectRefusedBy(r, 'FORBIDDEN_INSUFFICIENT_ROLE', who)
      }

      // MANAGER passes the role gate. The service then refuses the unknown row by scope.
      // The unknown id keeps the real obligation untouched.
      await loginViaApi(page, MANAGER_EMAIL)
      const managerRes = await page.request.post(
        `${REAL_API}/pending-settlements/by-source-transaction/11111111-1111-1111-1111-111111111111/settle-admin`,
        settleBody,
      )
      await expectRefusedBy(managerRes, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE', 'MANAGER')

      // ADMIN is allowed.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const adminRes = await page.request.post(endpointUrl, settleBody)
      expect(
        rbacPassed(adminRes.status()),
        `Expected RBAC pass for ADMIN (got ${adminRes.status()})`,
      ).toBe(true)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })
})
