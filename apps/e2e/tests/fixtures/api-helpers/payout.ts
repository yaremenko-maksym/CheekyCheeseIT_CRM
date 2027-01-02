import type { Page } from '@playwright/test'
import { REAL_API_BASE } from './common'

/**
 * Create a payout_request via POST /api/payout-requests and return its id.
 *
 * Call as a SENIOR with own VALIDATED SENIOR_INCOME rows, or as a DROP with own
 * VALIDATED DROP_INCOME rows. Exact rules: `PayoutRequestService.createPayoutRequest`.
 */
export async function createPayoutRequestViaAPI(
  page: Page,
  transactionIds: string[],
): Promise<{ payoutRequestId: string }> {
  const res = await page.request.post(`${REAL_API_BASE}/api/payout-requests`, {
    data: { transactionIds },
  })
  if (res.status() !== 201) {
    throw new Error(`createPayoutRequestViaAPI failed: HTTP ${res.status()} — ${await res.text()}`)
  }
  const body = (await res.json()) as { id: string }
  return { payoutRequestId: body.id }
}

/**
 * Mark a PENDING payout_request as PAID via PATCH /api/payout-requests/:id/pay.
 *
 * Caller must be SENIOR or DROP (the seniorId/dropId on the payout_request
 * must match the caller). The backend books the distribution obligations:
 * for a drop-project, SENIOR_PENDING_PAYOUT + DROP_PENDING_PAYOUT (both
 * COMPANY debts, pending settle-with-receipt — task-drop-share-pending-parity,
 * 2026-07-27); a senior-project books nothing extra (the PAYOUT credit alone
 * is the whole settlement). No PAYOUT_ADMIN rows on either branch.
 *
 * Uses the dev simulate=success path so we don't need a real on-chain hash.
 */
export async function payPayoutRequestViaAPI(
  page: Page,
  payoutRequestId: string,
): Promise<{ status: string; txHash: string | null }> {
  // The pay endpoint runs the distribution cascade inside a long-running
  // transaction (multiple INSERTs + UPDATEs). Bump the per-request timeout
  // so we don't trip Playwright's default 30s/8s deadlines on busy CI.
  const res = await page.request.patch(
    `${REAL_API_BASE}/api/payout-requests/${payoutRequestId}/pay`,
    { data: { simulateResult: 'success' }, timeout: 60_000 },
  )
  // Backlog AC4 fix: the `payPayoutRequest` endpoint now returns 200 for
  // both SENIOR and DROP — `findPayoutRequest` was widened to let DROP read
  // their OWN payout_request (matching the SENIOR rule). Anything other
  // than 200 here is a real error.
  if (res.status() !== 200) {
    throw new Error(
      `payPayoutRequestViaAPI failed for ${payoutRequestId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
  const body = (await res.json()) as { status: string; txHash: string | null }
  return { status: body.status, txHash: body.txHash }
}

/**
 * List the transactions linked to one payout_request via
 * GET /api/payout-requests/:id.
 *
 * Call as ADMIN, or as the SENIOR/DROP who owns the request
 * (`PayoutRequestReadService.findPayoutRequest`).
 */
export async function listPayoutRequestTransactionsViaAPI(
  page: Page,
  payoutRequestId: string,
): Promise<
  Array<{
    id: string
    type: string
    status: string
    amount: string
    currency: string
    receiverId: string | null
    recipientId: string | null
    projectId: string | null
  }>
> {
  const res = await page.request.get(`${REAL_API_BASE}/api/payout-requests/${payoutRequestId}`)
  if (res.status() !== 200) {
    throw new Error(
      `listPayoutRequestTransactionsViaAPI failed for ${payoutRequestId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
  const body = (await res.json()) as {
    transactions: Array<{
      id: string
      type: string
      status: string
      amount: string
      currency: string
      receiverId: string | null
      recipientId: string | null
      projectId: string | null
    }>
  }
  return body.transactions
}

/**
 * List a project's transactions via GET /api/transactions?projectId=.
 *
 * Call as ADMIN for the full list: other roles see only their part of it.
 */
export async function listTransactionsByProjectViaAPI(
  page: Page,
  projectId: string,
): Promise<
  Array<{
    id: string
    type: string
    status: string
    amount: string
    createdAt: string
    txDate: string | null
    currency: string
    senderId: string | null
    receiverId: string | null
    recipientId: string | null
    projectId: string | null
    // `TransactionsService.mapTx` has always returned this (transactions.service.ts
    // — `payoutRequestId: tx.payoutRequestId`); the shape above just never
    // declared it. senior-payout-no-dup.spec.ts asserts on it to prove a
    // SENIOR_INCOME is linked to the payout request that settled it — the
    // regression this whole spec exists for. Undeclared, that assertion was a
    // TS2339 nobody ran, so the link went unchecked. (task-lint-teeth)
    payoutRequestId: string | null
  }>
> {
  const res = await page.request.get(`${REAL_API_BASE}/api/transactions?projectId=${projectId}`)
  if (res.status() !== 200) {
    throw new Error(
      `listTransactionsByProjectViaAPI failed for ${projectId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
  return (await res.json()) as Awaited<ReturnType<typeof listTransactionsByProjectViaAPI>>
}

/**
 * Change a user's share via PATCH /api/users/:id. Call as ADMIN or as the
 * user's MANAGER.
 *
 * `dropSharePercent` applies at once. `seniorSharePercent` only opens a proposal:
 * the senior must approve it (`approveUserSeniorShareViaAPI`).
 *
 * This mutates a seed user: restore the value or use a throwaway user.
 */
export async function patchUserSharePercentViaAPI(
  page: Page,
  userId: string,
  opts: { seniorSharePercent?: number; dropSharePercent?: number },
): Promise<void> {
  const data: Record<string, number> = {}
  if (opts.seniorSharePercent !== undefined) data.seniorSharePercent = opts.seniorSharePercent
  if (opts.dropSharePercent !== undefined) data.dropSharePercent = opts.dropSharePercent
  const res = await page.request.patch(`${REAL_API_BASE}/api/users/${userId}`, { data })
  if (res.status() !== 200) {
    throw new Error(
      `patchUserSharePercentViaAPI failed for ${userId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
}

/**
 * task-pending-share fix-round-1 (CR-H-2). Confirms a PENDING base-share
 * proposal (opened by `patchUserSharePercentViaAPI` above, which now only
 * proposes — it doesn't apply `seniorSharePercent` immediately any more) on
 * behalf of the SENIOR whose share it is.
 *
 * `POST /users/:id/senior-share/approve` requires the caller to BE the
 * invited approver — `ApprovalsService.approveInTx` matches the live row on
 * `approverUserId` taken from the SESSION, not from the request body — so
 * the caller of this helper must already be logged in (`loginViaApi`) as
 * that same senior before calling it. Default NestJS POST status is 201
 * (no `@HttpCode` override on this route, same as its `approveDraft`
 * sibling), asserted here rather than left implicit so a future
 * `@HttpCode(200)` change fails loudly instead of silently.
 */
export async function approveUserSeniorShareViaAPI(page: Page, userId: string): Promise<void> {
  const res = await page.request.post(`${REAL_API_BASE}/api/users/${userId}/senior-share/approve`)
  if (res.status() !== 201) {
    throw new Error(
      `approveUserSeniorShareViaAPI failed for ${userId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
}

/**
 * task-pending-share fix-round-4. The PROJECT twin of
 * `approveUserSeniorShareViaAPI` above — round 1 (CR-H-2) added the user half
 * because `patchUserSharePercentViaAPI` had stopped applying immediately, and
 * the project half needed the same helper for the same reason. It was missed
 * because the ONE spec that PATCHes a project override against the real API
 * (`team-share-override.spec.ts`) is unsharded debt: CI has never executed it
 * (`scripts/devops/check-e2e-shard-coverage.py`, "Known unsharded"), so the
 * regression stayed green all the way to round 4 and only a local run found
 * it.
 *
 * Same session rule as its user-half twin: `ApprovalsService.approveInTx`
 * matches the live row on `approverUserId` taken from the SESSION, so the
 * caller must already be logged in as the project's SENIOR. 201 is asserted
 * rather than assumed, so a future `@HttpCode(200)` fails loudly.
 */
export async function approveProjectSeniorShareViaAPI(
  page: Page,
  projectId: string,
): Promise<void> {
  const res = await page.request.post(
    `${REAL_API_BASE}/api/projects/${projectId}/senior-share/approve`,
  )
  if (res.status() !== 201) {
    throw new Error(
      `approveProjectSeniorShareViaAPI failed for ${projectId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
}

/**
 * Fetch a single transaction by id via GET /api/transactions/:id. Used
 * by helpers that need to read the status mutation after validation/pay.
 */
export async function getTransactionViaAPI(
  page: Page,
  txId: string,
): Promise<{
  id: string
  type: string
  status: string
  amount: string
  payoutRequestId: string | null
}> {
  const res = await page.request.get(`${REAL_API_BASE}/api/transactions/${txId}`)
  if (res.status() !== 200) {
    throw new Error(
      `getTransactionViaAPI failed for ${txId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
  return (await res.json()) as Awaited<ReturnType<typeof getTransactionViaAPI>>
}

// ---------------------------------------------------------------------------
// Phase 3 real-API helpers (task-drop-phase3-e2e — AC1)
// ---------------------------------------------------------------------------
//
// Manual confirmation of a payout: `PayoutConfirmationService.confirmPayout`.

/**
 * Confirm a PAYOUT via POST /api/transactions/:id/confirm-payout, method CASH.
 *
 * Call as ADMIN, or as the MANAGER whom the payout belongs to. `payoutTxId` is a
 * PAYOUT row in PENDING_PAYMENT. Rules for the caller and for `recipientAdminId`:
 * `PayoutConfirmationService.confirmPayout`.
 *
 * Throws on any non-2xx status. To assert one, use `confirmPayoutRawViaAPI`.
 */
export async function confirmPayoutViaAPI(
  page: Page,
  payoutTxId: string,
  recipientAdminId: string,
): Promise<{
  payout: { id: string; status: string; validatedBy: string | null; validatedAt: string | null }
  confirmed: {
    id: string
    type: string
    status: string
    amount: string
    recipientId: string | null
    receiverId: string | null
    projectId: string | null
  } | null
}> {
  // The API defaults `method` to CRYPTO, which needs a txHash. CASH needs none.
  const res = await page.request.post(
    `${REAL_API_BASE}/api/transactions/${payoutTxId}/confirm-payout`,
    { data: { recipientAdminId, method: 'CASH' } },
  )
  if (res.status() !== 200 && res.status() !== 201) {
    throw new Error(
      `confirmPayoutViaAPI failed for ${payoutTxId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
  return (await res.json()) as Awaited<ReturnType<typeof confirmPayoutViaAPI>>
}

/**
 * Raw variant of `confirmPayoutViaAPI` — does NOT throw on non-2xx.
 *
 * Returns the HTTP status + parsed body (best-effort, falls back to text).
 * Used by RBAC + edge-case specs that need to assert "this role gets 403"
 * or "wrong tx type → 400 with backend message".
 */
export async function confirmPayoutRawViaAPI(
  page: Page,
  payoutTxId: string,
  recipientAdminId: string,
): Promise<{ status: number; body: unknown }> {
  // CASH, as in `confirmPayoutViaAPI`.
  const res = await page.request.post(
    `${REAL_API_BASE}/api/transactions/${payoutTxId}/confirm-payout`,
    { data: { recipientAdminId, method: 'CASH' } },
  )
  let body: unknown
  try {
    body = await res.json()
  } catch {
    body = await res.text()
  }
  return { status: res.status(), body }
}

/**
 * Find a project's PAYOUT rows in PENDING_PAYMENT via
 * GET /api/transactions?projectId=. A row carries the project of the first income
 * in its batch (`PayoutRequestService.createPayoutRequest`).
 *
 * Call as ADMIN: other roles see only their part of the rows.
 */
export async function findPendingPayoutsForProjectViaAPI(
  page: Page,
  projectId: string,
): Promise<
  Array<{
    id: string
    type: string
    status: string
    amount: string
    currency: string
    senderId: string | null
    receiverId: string | null
    recipientId: string | null
    projectId: string | null
    payoutRequestId: string | null
  }>
> {
  const res = await page.request.get(`${REAL_API_BASE}/api/transactions?projectId=${projectId}`)
  if (res.status() !== 200) {
    throw new Error(
      `findPendingPayoutsForProjectViaAPI failed for ${projectId}: HTTP ${res.status()} — ${await res.text()}`,
    )
  }
  const rows = (await res.json()) as Array<{
    id: string
    type: string
    status: string
    amount: string
    currency: string
    senderId: string | null
    receiverId: string | null
    recipientId: string | null
    projectId: string | null
    payoutRequestId: string | null
  }>
  return rows.filter((t) => t.type === 'PAYOUT' && t.status === 'PENDING_PAYMENT')
}
