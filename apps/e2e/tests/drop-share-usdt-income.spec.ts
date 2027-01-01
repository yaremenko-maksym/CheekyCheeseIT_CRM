/**
 * drop-share-usdt-income.spec.ts — task-drop-share-e2e (Flow 1, AC1).
 *
 * ADR `docs/architecture/2026-07-13-payment-type-income-routing.md` (D0/D3/D4/D5).
 * task-admin-income-unified (2026-08-12): the separate «USDT-приход» type is
 * GONE — there is now ONE «Приход Admin» type, and the SELECTED PROJECT's
 * `paymentType` decides whether submit calls `declareUsdtProjectIncome`
 * (USDT project — this flow) or `createAdminIncome` (everything else). The
 * receiver Select ("Счёт получателя", `admin-income-receiver-trigger`) is
 * unconditional for ADMIN — no extra type-card click needed to reach it.
 *
 * Real-API + real-UI coverage of the admin-USDT income declaration flow:
 *
 *   1. ADMIN opens the finance «Новая транзакция» dialog (ADMIN_INCOME is
 *      the default/only admin-income type), selects a USDT-payment
 *      drop-project, picks the ADMIN receiver (since S2 the sole ADMIN, the
 *      declaring ADMIN himself), submits.
 *   2. The backend atomically books the gross ADMIN_INCOME row + TWO
 *      obligations: SENIOR_PENDING_PAYOUT (company owes the project's
 *      senior) and DROP_PENDING_PAYOUT (company owes the bound drop) —
 *      both visible on /finance.
 *   3. ADMIN settles EACH obligation via the «Выплатить» UI
 *      action (SettleSeniorPayoutDialog — reused verbatim for both row
 *      types since `settle-drop-btn`, a fix that landed on `main` before
 *      this PR: the earlier `task-drop-share-e2e` gap where a
 *      DROP_PENDING_PAYOUT row had no settle button is CLOSED).
 *
 * task-settle-in-place (ADR 2026-07-14, PR #379): settling used to INSERT a
 * second transaction (SENIOR_INCOME / PAYOUT_DROP), leaving the original
 * `*_PENDING_PAYOUT` row as a permanent «Ожидает выплаты» phantom with a
 * live «Выплатить» button. The fix flips the SOURCE row in place — same id,
 * final type + status=PAID — so there is exactly ONE row per obligation
 * before and after settle. The happy-path test below settles BOTH legs
 * (senior + drop) through the real UI dialog and proves the in-place
 * contract three ways per leg: (a) the settled row keeps the SOURCE id,
 * (b) the project's transaction COUNT does not grow, (c) the «Выплатить»
 * button is gone from the (now PAID) row — a repeat settle is impossible
 * through the UI. The self-receiver test below settles both legs from the
 * declaring ADMIN's ADMIN_PERSONAL account and proves he is the payer of
 * record (the company account was removed in S1).
 *
 * Per the purpose statement (feedback_mocked_e2e_guards lesson): RBAC 403 +
 * money invariants are already covered by backend integration tests
 * (task-drop-share-backend AC9-AC16, task-settle-in-place — real-DB, not
 * mocked). This spec proves the USER PATH through the real UI, not the
 * endpoint contract in isolation.
 */

import {
  test,
  expect,
  REAL_API_BASE,
  uniqueExplorerTxUrl,
  openRowMenu,
  openRowDetail,
  closeRowDetail,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { savedMessage } from '../fixtures/money-text'
import {
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  MAKSYM_ID,
  loginViaApi,
  createDropViaAPI,
  cleanupDropViaAPI,
  createDropProjectViaAPI,
  onboardDropViaAPI,
  findUserByEmailViaApi,
  listTransactionsByProjectViaAPI,
  settleObligationBySourceTransactionViaAPI,
  getDropSelfSummaryViaAPI,
} from './fixtures'

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

/**
 * Provision a fresh USDT drop-project: a new onboarded DROP bound to a
 * brand-new project whose senior is the seed non-ADMIN senior (seniorA).
 * Explicit `seniorSharePercentOverride` / `dropSharePercentOverride` make the
 * obligation math deterministic ($1000 × 20% = $200 senior, × 10% = $100 drop)
 * regardless of seed defaults.
 */
async function provisionUsdtDropProject(
  page: import('@playwright/test').Page,
  nameTail = '',
): Promise<{
  dropId: string
  dropEmail: string
  projectId: string
  projectName: string
  seniorId: string
}> {
  const suffix = uniqueSuffix()
  const dropEmail = `usdt-drop-${suffix}@cheekycheese.dev`
  // Unique per test (down to the ms+random suffix) — the ADMIN's project
  // Select shows EVERY USDT project across the whole seed/scratch DB, so
  // concurrently-running tests need distinguishable exact names (strict-mode
  // safe `getByRole('option', { name, exact: true })` at the call-site).
  const projectName = `USDT Flow1 ${suffix}${nameTail}`

  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const { dropId } = await createDropViaAPI(page, {
    email: dropEmail,
    displayName: `USDT Drop ${suffix}`,
  })
  await onboardDropViaAPI(page, { dropId, dropEmail })

  await loginViaApi(page, SEED_ADMIN_EMAIL)
  const { projectId } = await createDropProjectViaAPI(page, {
    dropId,
    seniorEmail: SEED_EMAILS.seniorA,
    name: projectName,
    rate: 5000,
    currency: 'USDT',
    paymentType: 'USDT',
    seniorSharePercentOverride: 20,
    dropSharePercentOverride: 10,
  })

  const senior = await findUserByEmailViaApi(page, SEED_EMAILS.seniorA)
  if (!senior) throw new Error('Seed senior A not found')

  return { dropId, dropEmail, projectId, projectName, seniorId: senior.id }
}

test.describe('Admin-USDT income declaration — happy path (Flow 1, AC1)', () => {
  test('ADMIN declares USDT income via UI (receiver = the sole ADMIN) → both obligations booked → senior + drop settle via UI flip the SAME row in place (no second transaction, no repeat settle)', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    const { dropId, dropEmail, projectId, projectName, seniorId } =
      await provisionUsdtDropProject(page)

    try {
      // Drop balance BEFORE any settle (should be 0 — a fresh drop has no
      // PAYOUT_DROP credits yet).
      await loginViaApi(page, dropEmail)
      const balanceBefore = await getDropSelfSummaryViaAPI(page)
      expect(balanceBefore.balance).toBe(0)

      // ── UI: ADMIN declares the USDT income ──────────────────────────────
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await page.goto('/finance')

      await page.getByTestId('finance-create-transaction-button').click()
      const dialog = page.getByTestId('create-transaction-dialog')
      await expect(dialog).toBeVisible()

      // ADMIN_INCOME is the default/only admin-income type — no type-card
      // click needed. Selecting a USDT-payment project is what routes submit
      // to declareUsdtProjectIncome (see the waitForResponse below).
      await dialog.getByTestId('create-transaction-project-trigger').click()
      await page.getByRole('option', { name: projectName, exact: true }).click()

      await dialog.getByTestId('admin-income-receiver-trigger').click()
      // Maksym — the sole active ADMIN (S2: the seed Kostya is a MANAGER and no
      // longer a cash party, so the "other ADMIN partner" receiver is gone).
      await page.getByRole('option', { name: 'Maksym Yaremenko', exact: true }).click()

      await dialog.getByTestId('amount-currency-amount-input').fill('1000')

      // task-receipts-e2e: a USDT-project declaration is a mandatory,
      // explorer-only receipt (design-spec §3.1/§4.3) — the dialog blocks
      // submit without a blockchain-explorer link (no file mode for USDT).
      await dialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())

      const declareRes = page.waitForResponse(
        (r) => r.url().includes('/finance/usdt-income') && r.request().method() === 'POST',
      )
      await dialog.getByTestId('create-transaction-submit').click()
      const res = await declareRes
      expect(res.status()).toBeLessThan(300)
      const incomeTx = (await res.json()) as { id: string; receiverId: string; status: string }
      expect(incomeTx.status).toBe('PAID')
      expect(incomeTx.receiverId).toBe(MAKSYM_ID)

      // Dialog closes on success (onSuccess → onClose + resetForm).
      await expect(dialog).not.toBeVisible()

      // ── Obligations booked atomically — verify via API ──────────────────
      const txsAfterDeclare = await listTransactionsByProjectViaAPI(page, projectId)
      const seniorPending = txsAfterDeclare.find(
        (t) => t.type === 'SENIOR_PENDING_PAYOUT' && t.status === 'PENDING_PAYMENT',
      )
      const dropPending = txsAfterDeclare.find(
        (t) => t.type === 'DROP_PENDING_PAYOUT' && t.status === 'PENDING_PAYMENT',
      )
      expect(seniorPending, 'SENIOR_PENDING_PAYOUT obligation must be booked').toBeTruthy()
      expect(dropPending, 'DROP_PENDING_PAYOUT obligation must be booked').toBeTruthy()
      expect(seniorPending!.receiverId).toBe(seniorId)
      expect(dropPending!.receiverId).toBe(dropId)
      expect(parseFloat(seniorPending!.amount)).toBeCloseTo(200, 2) // 1000 × 20%
      expect(parseFloat(dropPending!.amount)).toBeCloseTo(100, 2) // 1000 × 10%
      // task-settle-in-place: snapshot the project's row COUNT before any
      // settle — both settles below must leave it unchanged (in-place flip,
      // no second transaction per leg).
      const txCountBeforeSettle = txsAfterDeclare.length

      // ── Obligations are visible in the finance table (UI) ───────────────
      await page.goto('/finance')
      const seniorRow = page.getByTestId(`tx-row-${seniorPending!.id}`)
      const dropRow = page.getByTestId(`tx-row-${dropPending!.id}`)
      await expect(seniorRow).toBeVisible()
      await expect(dropRow).toBeVisible()
      await expect(seniorRow).toContainText(
        assertInCatalog(uk, 'Очікуваний розрахунок із сеньйором'),
      )
      await expect(dropRow).toContainText(assertInCatalog(uk, 'Очікуваний розрахунок із дропом'))

      // ── Settle the SENIOR obligation via the existing UI action ─────────
      // Fund from the sole ADMIN's ADMIN_PERSONAL account — the only funding
      // source since S1 removed the company account.
      await openRowMenu(page, seniorPending!.id)
      const settleSeniorBtn = page.getByTestId(`tx-row-settle-senior-payout-${seniorPending!.id}`)
      await expect(settleSeniorBtn).toBeVisible()
      await settleSeniorBtn.click()

      const settleDialog = page.getByTestId('settle-senior-dialog')
      await expect(settleDialog).toBeVisible()
      await settleDialog.getByTestId(`settle-senior-account-admin-${MAKSYM_ID}`).click()
      // task-receipts-e2e: SettleSeniorPayoutDialog now requires a mandatory
      // receipt too (design-spec §3.3); currency defaults/stays USDT after
      // picking the ADMIN_PERSONAL account → explorer-only.
      await settleDialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
      await settleDialog.getByTestId('settle-senior-submit').click()
      await expect(settleDialog).not.toBeVisible()
      await expect(
        savedMessage(page, uk, 'Розрахунок проведено', parseFloat(seniorPending!.amount), 'USDT'),
      ).toBeVisible({
        timeout: 10_000,
      })

      // task-settle-in-place (PR #379): the settle FLIPS the SOURCE
      // SENIOR_PENDING_PAYOUT row in place — same id, no second row. Proven
      // three ways: (a) the SAME row id now reads as a PAID SENIOR_INCOME,
      // (b) the project's transaction COUNT did not grow, (c) no lingering
      // SENIOR_PENDING_PAYOUT row remains.
      const txsAfterSeniorSettle = await listTransactionsByProjectViaAPI(page, projectId)
      expect(
        txsAfterSeniorSettle.length,
        'settling the senior leg in place must NOT create a second transaction row',
      ).toBe(txCountBeforeSettle)
      const seniorIncome = txsAfterSeniorSettle.find((t) => t.id === seniorPending!.id)
      expect(seniorIncome, 'the SOURCE IOU row must still exist under the SAME id').toBeTruthy()
      expect(seniorIncome!.type).toBe('SENIOR_INCOME')
      expect(seniorIncome!.status).toBe('PAID')
      expect(parseFloat(seniorIncome!.amount)).toBeCloseTo(200, 2)
      expect(
        txsAfterSeniorSettle.some((t) => t.type === 'SENIOR_PENDING_PAYOUT'),
        'no lingering «Ожидает выплаты» phantom for the senior leg',
      ).toBe(false)

      // The row (SAME testid, same id) now reads PAID and the «Выплатить»
      // action is gone — a repeat settle is impossible through the UI.
      // A PAID row draws no status pill; the status reads in the detail.
      await expect(seniorRow.getByTestId(/^tx-status-badge-/)).toHaveCount(0)
      await expect(await openRowDetail(page, seniorPending!.id)).toContainText(
        assertInCatalog(uk, 'Оплачено'),
      )
      await closeRowDetail(page)
      await openRowMenu(page, seniorPending!.id)
      await expect(
        page.getByTestId(`tx-row-settle-senior-payout-${seniorPending!.id}`),
      ).not.toBeAttached()

      // ── Settle the DROP obligation via the SAME UI action ───────────────
      // settle-drop-btn (already on `main` before this PR): TransactionRow
      // renders «Выплатить» for DROP_PENDING_PAYOUT rows too — settle through
      // the real UI (not just the API) to prove the in-place flip end-to-end
      // for the drop leg exactly like the senior leg above.
      await openRowMenu(page, dropPending!.id)
      const settleDropBtn = page.getByTestId(`tx-row-settle-senior-payout-${dropPending!.id}`)
      await expect(settleDropBtn).toBeVisible()
      await settleDropBtn.click()

      const settleDropDialog = page.getByTestId('settle-senior-dialog')
      await expect(settleDropDialog).toBeVisible()
      await expect(
        settleDropDialog.getByText(assertInCatalog(uk, 'Розрахунок із дропом')),
      ).toBeVisible()
      await settleDropDialog.getByTestId(`settle-senior-account-admin-${MAKSYM_ID}`).click()
      await settleDropDialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
      await settleDropDialog.getByTestId('settle-senior-submit').click()
      await expect(settleDropDialog).not.toBeVisible()
      await expect(
        savedMessage(page, uk, 'Розрахунок проведено', parseFloat(dropPending!.amount), 'USDT'),
      ).toBeVisible({
        timeout: 10_000,
      })

      const txsAfterDropSettle = await listTransactionsByProjectViaAPI(page, projectId)
      expect(
        txsAfterDropSettle.length,
        'settling the drop leg in place must NOT create a second transaction row either',
      ).toBe(txCountBeforeSettle)
      const payoutDrop = txsAfterDropSettle.find((t) => t.id === dropPending!.id)
      expect(payoutDrop, 'the SOURCE drop IOU row must still exist under the SAME id').toBeTruthy()
      expect(payoutDrop!.type).toBe('PAYOUT_DROP')
      expect(payoutDrop!.status).toBe('PAID')
      expect(parseFloat(payoutDrop!.amount)).toBeCloseTo(100, 2)
      expect(
        txsAfterDropSettle.some((t) => t.type === 'DROP_PENDING_PAYOUT'),
        'no lingering «Ожидает выплаты» phantom for the drop leg',
      ).toBe(false)

      await expect(dropRow.getByTestId(/^tx-status-badge-/)).toHaveCount(0)
      await expect(await openRowDetail(page, dropPending!.id)).toContainText(
        assertInCatalog(uk, 'Оплачено'),
      )
      await closeRowDetail(page)
      await openRowMenu(page, dropPending!.id)
      await expect(
        page.getByTestId(`tx-row-settle-senior-payout-${dropPending!.id}`),
      ).not.toBeAttached()

      // ── Repeat settle is impossible (idempotency, direct-API defense) ───
      // The UI button is already gone for both rows (asserted above); confirm
      // the backend also rejects a second settle call on either flipped
      // source row (the reused helper throws on a non-2xx response).
      await expect(
        settleObligationBySourceTransactionViaAPI(page, seniorPending!.id, {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: MAKSYM_ID,
          currency: 'USDT',
          receiptExternalUrl: uniqueExplorerTxUrl(),
        }),
      ).rejects.toThrow()
      await expect(
        settleObligationBySourceTransactionViaAPI(page, dropPending!.id, {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: MAKSYM_ID,
          currency: 'USDT',
          receiptExternalUrl: uniqueExplorerTxUrl(),
        }),
      ).rejects.toThrow()

      // The drop's own aggregate balance moved by exactly the settled amount.
      await loginViaApi(page, dropEmail)
      const balanceAfter = await getDropSelfSummaryViaAPI(page)
      expect(balanceAfter.balance).toBeCloseTo(balanceBefore.balance + 100, 2)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  test('ADMIN declares USDT income via UI naming HIMSELF as receiver → gross is his personal credit; settling BOTH obligations from his ADMIN_PERSONAL account stamps him as payer, in place', async ({
    page,
  }) => {
    // S1 (company account removed): the «Рахунок компанії» receiver and the
    // company-funded settle are gone. This branch now covers the declaring
    // ADMIN (Maksym) as both the receiver and the payer — the self-credit
    // path, asserting the settle request body and the payer of record.
    const uk = await loadMessages('uk')
    const { dropId, dropEmail, projectId, projectName, seniorId } =
      await provisionUsdtDropProject(page)

    try {
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      await page.goto('/finance')
      await page.getByTestId('finance-create-transaction-button').click()
      const dialog = page.getByTestId('create-transaction-dialog')
      await expect(dialog).toBeVisible()

      // ADMIN_INCOME is the default/only admin-income type — selecting the
      // USDT-payment project is what routes submit to declareUsdtProjectIncome.
      await dialog.getByTestId('create-transaction-project-trigger').click()
      await page.getByRole('option', { name: projectName, exact: true }).click()

      await dialog.getByTestId('admin-income-receiver-trigger').click()
      await page.getByRole('option', { name: 'Maksym Yaremenko', exact: true }).click()

      await dialog.getByTestId('amount-currency-amount-input').fill('1000')

      // task-receipts-e2e: mandatory explorer-only receipt (same as the other
      // USDT-project declaration test above).
      await dialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())

      const declareRes = page.waitForResponse(
        (r) => r.url().includes('/finance/usdt-income') && r.request().method() === 'POST',
      )
      await dialog.getByTestId('create-transaction-submit').click()
      const res = await declareRes
      expect(res.status()).toBeLessThan(300)
      const incomeTx = (await res.json()) as { id: string; receiverId: string; status: string }
      // The gross is booked to the named ADMIN: receiverId = Maksym and no
      // company funding, which is exactly the HOLDING credit predicate
      // (`creditsHolding`, apps/api/src/finance/holding.ts).
      expect(incomeTx.receiverId).toBe(MAKSYM_ID)
      expect(incomeTx.status).toBe('PAID')
      await expect(dialog).not.toBeVisible()

      // Obligations still booked identically (receiver choice doesn't affect
      // the obligation math — only where the gross lands).
      const txs = await listTransactionsByProjectViaAPI(page, projectId)
      const seniorPending = txs.find((t) => t.type === 'SENIOR_PENDING_PAYOUT')
      const dropPending = txs.find((t) => t.type === 'DROP_PENDING_PAYOUT')
      expect(seniorPending).toBeTruthy()
      expect(dropPending).toBeTruthy()
      expect(seniorPending!.receiverId).toBe(seniorId)
      expect(dropPending!.receiverId).toBe(dropId)
      const txCountBeforeSettle = txs.length

      // ── task-settle-in-place: settle BOTH obligations from Maksym's
      // ADMIN_PERSONAL account. The ADMIN's payer defaults to himself (S1); the
      // admin account is still clicked explicitly; the request body is the proof of
      // the funding choice (the list DTO does not expose fundingSource).
      const isSettleCall = (r: { url(): string; method(): string }): boolean =>
        r.url().includes('/settle-admin') && r.method() === 'POST'

      await page.goto('/finance')
      await openRowMenu(page, seniorPending!.id)
      const settleSeniorBtn = page.getByTestId(`tx-row-settle-senior-payout-${seniorPending!.id}`)
      await expect(settleSeniorBtn).toBeVisible()
      await settleSeniorBtn.click()
      const settleSeniorDialog = page.getByTestId('settle-senior-dialog')
      await expect(settleSeniorDialog).toBeVisible()
      await settleSeniorDialog.getByTestId(`settle-senior-account-admin-${MAKSYM_ID}`).click()
      await settleSeniorDialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
      const seniorSettleReq = page.waitForRequest(isSettleCall)
      await settleSeniorDialog.getByTestId('settle-senior-submit').click()
      expect((await seniorSettleReq).postDataJSON()).toMatchObject({
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: MAKSYM_ID,
      })
      await expect(settleSeniorDialog).not.toBeVisible()
      await expect(
        savedMessage(page, uk, 'Розрахунок проведено', parseFloat(seniorPending!.amount), 'USDT'),
      ).toBeVisible({
        timeout: 10_000,
      })

      await openRowMenu(page, dropPending!.id)
      const settleDropBtn = page.getByTestId(`tx-row-settle-senior-payout-${dropPending!.id}`)
      await expect(settleDropBtn).toBeVisible()
      await settleDropBtn.click()
      const settleDropDialog = page.getByTestId('settle-senior-dialog')
      await expect(settleDropDialog).toBeVisible()
      await settleDropDialog.getByTestId(`settle-senior-account-admin-${MAKSYM_ID}`).click()
      await settleDropDialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
      const dropSettleReq = page.waitForRequest(isSettleCall)
      await settleDropDialog.getByTestId('settle-senior-submit').click()
      expect((await dropSettleReq).postDataJSON()).toMatchObject({
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: MAKSYM_ID,
      })
      await expect(settleDropDialog).not.toBeVisible()
      await expect(
        savedMessage(page, uk, 'Розрахунок проведено', parseFloat(dropPending!.amount), 'USDT'),
      ).toBeVisible({
        timeout: 10_000,
      })

      // In-place proof: still exactly the same rows for this project (no
      // second transaction per leg), both flipped rows keep their SOURCE id.
      const txsAfterSettles = await listTransactionsByProjectViaAPI(page, projectId)
      expect(
        txsAfterSettles.length,
        'settling both legs in place must NOT grow the project transaction count',
      ).toBe(txCountBeforeSettle)
      const seniorIncome = txsAfterSettles.find((t) => t.id === seniorPending!.id)
      const payoutDrop = txsAfterSettles.find((t) => t.id === dropPending!.id)
      expect(seniorIncome!.type).toBe('SENIOR_INCOME')
      expect(seniorIncome!.status).toBe('PAID')
      expect(payoutDrop!.type).toBe('PAYOUT_DROP')
      expect(payoutDrop!.status).toBe('PAID')
      // ADMIN_PERSONAL settle writes the payer as sender
      // (pending-settlement.service.ts), and HOLDING debits every PAID row an
      // admin sent (`debitsHolding`): both legs land on Maksym's personal ledger.
      expect(seniorIncome!.senderId).toBe(MAKSYM_ID)
      expect(payoutDrop!.senderId).toBe(MAKSYM_ID)

      // The drop's own aggregate balance moved by exactly the settled amount.
      await loginViaApi(page, dropEmail)
      const dropBalanceAfter = await getDropSelfSummaryViaAPI(page)
      expect(dropBalanceAfter.balance).toBeCloseTo(100, 2)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  // Issue #1994: an archived project still receives a late client payment.
  test('ADMIN records an income on an ARCHIVED project: the select marks it, the income and both obligations are booked', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    const { dropId, projectId, projectName, seniorId } = await provisionUsdtDropProject(
      page,
      ' long client platform name'.repeat(4),
    )

    try {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const archived = await page.request.delete(`${REAL_API_BASE}/api/projects/${projectId}`)
      expect(archived.ok(), 'the project must be archived first').toBe(true)

      await page.goto('/finance')
      await page.getByTestId('finance-create-transaction-button').click()
      const dialog = page.getByTestId('create-transaction-dialog')
      await expect(dialog).toBeVisible()

      // The mark is part of the option's name; the bare name is not offered.
      await dialog.getByTestId('create-transaction-project-trigger').click()
      const mark = assertInCatalog(uk, '(в архіві)')
      await expect(
        page.getByRole('option', { name: `${projectName} ${mark}`, exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('option', { name: projectName, exact: true })).toHaveCount(0)
      await page.getByRole('option', { name: `${projectName} ${mark}`, exact: true }).click()

      // On a phone the name is longer than the closed select: the name is cut after two lines, never the mark,
      // and the chevron keeps its size.
      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: 320, height: 720 })
      // The closing list renders the chosen text again, so a node read before that is detached.
      await expect(page.getByRole('listbox')).toHaveCount(0)
      const trigger = dialog.getByTestId('create-transaction-project-trigger')
      const name = trigger.getByText(projectName, { exact: true })
      await expect(name).toHaveCSS('-webkit-line-clamp', '2')
      await expect(name).toHaveCSS('overflow-y', 'hidden')
      expect(await name.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
      const markBox = (await trigger.getByText(mark, { exact: true }).boundingBox())!
      const chevronBox = (await trigger.locator('svg').boundingBox())!
      expect(markBox.x + markBox.width).toBeLessThan(chevronBox.x)
      expect(chevronBox.width).toBe(16)
      await page.setViewportSize(viewport)

      await dialog.getByTestId('admin-income-receiver-trigger').click()
      await page.getByRole('option', { name: 'Maksym Yaremenko', exact: true }).click()
      await dialog.getByTestId('amount-currency-amount-input').fill('1000')
      await dialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())

      const declareRes = page.waitForResponse(
        (r) => r.url().includes('/finance/usdt-income') && r.request().method() === 'POST',
      )
      await dialog.getByTestId('create-transaction-submit').click()
      const res = await declareRes
      expect(res.status()).toBeLessThan(300)
      await expect(dialog).not.toBeVisible()

      const txs = await listTransactionsByProjectViaAPI(page, projectId)
      expect(txs.find((t) => t.type === 'ADMIN_INCOME')?.receiverId).toBe(MAKSYM_ID)
      expect(txs.find((t) => t.type === 'SENIOR_PENDING_PAYOUT')?.receiverId).toBe(seniorId)
      expect(txs.find((t) => t.type === 'DROP_PENDING_PAYOUT')?.receiverId).toBe(dropId)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })
})
